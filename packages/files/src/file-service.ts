import { createHash, randomUUID } from 'node:crypto'
import { hasXlsContainerSignature, XLS_MIME_TYPE } from '@weaveoffice/shared'

import type { ObjectStorage } from '@weaveoffice/object-storage'

import type {
  UploadedFile,
  UploadedFileMetadataService,
} from './file-metadata-service.js'

export const FILE_UPLOAD_CONTENT_TYPES = [
  'application/vnd.weaveoffice.yjs-update',
  'image/png',
  'image/jpeg',
  'image/bmp',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/zip',
  XLS_MIME_TYPE,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const

export const MAX_IMAGE_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024
export const MAX_ATTACHMENT_UPLOAD_SIZE_BYTES = 25 * 1024 * 1024
export const MAX_FILE_UPLOAD_SIZE_BYTES = MAX_ATTACHMENT_UPLOAD_SIZE_BYTES
export const MAX_ARCHIVE_UPLOAD_SIZE_BYTES = 100 * 1024 * 1024
const FILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

export type FileUploadPurpose = 'image' | 'attachment'
export type FileStoragePurpose = FileUploadPurpose | 'archive' | 'import'

export type FileServiceErrorCode =
  | 'FILE_CONTENT_EMPTY'
  | 'FILE_CONTENT_INVALID'
  | 'FILE_CONTENT_TYPE_UNSUPPORTED'
  | 'FILE_CONTENT_UNAVAILABLE'
  | 'FILE_NAME_INVALID'
  | 'FILE_NOT_FOUND'
  | 'FILE_TOO_LARGE'

export class FileServiceError extends Error {
  readonly code: FileServiceErrorCode

  constructor(code: FileServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'FileServiceError'
    this.code = code
  }
}

export interface UploadFileInput {
  body: Uint8Array
  contentType: string
  documentId: string
  /** Optional preallocated UUID used by atomic document import references. */
  fileId?: string
  originalName: string
  ownerId: string
  purpose: FileStoragePurpose
}

export interface DownloadedFile {
  body: Uint8Array
  file: UploadedFile
}

export interface PreparedDocumentFileDownload {
  readonly file: UploadedFile
  /** Only image-purpose PNG/JPEG/GIF/WebP/BMP files may bypass HTTP authentication. */
  readonly publicImage: boolean
  /** Read object storage only after the HTTP caller applies the access policy. */
  download(): Promise<DownloadedFile>
}

export interface FileService {
  download(fileId: string, documentId: string): Promise<DownloadedFile>
  prepareDocumentDownload(
    fileId: string,
    collaborationKey: string,
  ): Promise<PreparedDocumentFileDownload | null>
  remove(fileId: string, documentId: string): Promise<void>
  upload(input: UploadFileInput): Promise<UploadedFile>
}

interface CreateFileServiceOptions {
  bucket: string
  metadata: UploadedFileMetadataService
  storage: ObjectStorage
}

const CONTENT_TYPE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'application/vnd.weaveoffice.yjs-update': ['yjs'],
  'application/pdf': ['pdf'],
  [XLS_MIME_TYPE]: ['xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/zip': ['zip'],
  'image/gif': ['gif'],
  'image/bmp': ['bmp'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'text/csv': ['csv'],
  'text/plain': ['txt'],
}

function normalizeContentType(value: string): string {
  return value.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function normalizeFileName(value: string): { extension: string; name: string } {
  const name = value.trim()
  if (
    name.length < 1 ||
    name.length > 255 ||
    /[\u0000-\u001f/\\]/u.test(name)
  ) {
    throw new FileServiceError('FILE_NAME_INVALID', '文件名格式不正确。')
  }
  const extension = name.includes('.')
    ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    : ''
  if (!extension || extension.length > 10) {
    throw new FileServiceError('FILE_NAME_INVALID', '文件名必须包含有效扩展名。')
  }

  return { extension, name }
}

function startsWith(body: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((value, index) => body[index] === value)
}

function hasValidSignature(contentType: string, body: Uint8Array): boolean {
  if (contentType === XLS_MIME_TYPE) return hasXlsContainerSignature(body)
  if (contentType === 'image/png') {
    return startsWith(body, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  }
  if (contentType === 'image/jpeg') return startsWith(body, [0xff, 0xd8, 0xff])
  if (contentType === 'image/bmp') return startsWith(body, [0x42, 0x4d])
  if (contentType === 'image/gif') {
    return startsWith(body, [0x47, 0x49, 0x46, 0x38])
  }
  if (contentType === 'image/webp') {
    return (
      startsWith(body, [0x52, 0x49, 0x46, 0x46]) &&
      String.fromCharCode(...body.slice(8, 12)) === 'WEBP'
    )
  }
  if (contentType === 'application/pdf') {
    return startsWith(body, [0x25, 0x50, 0x44, 0x46, 0x2d])
  }
  if (
    contentType === 'application/zip' ||
    contentType.startsWith('application/vnd.openxmlformats-officedocument.')
  ) {
    return (
      startsWith(body, [0x50, 0x4b, 0x03, 0x04]) ||
      startsWith(body, [0x50, 0x4b, 0x05, 0x06]) ||
      startsWith(body, [0x50, 0x4b, 0x07, 0x08])
    )
  }
  if (contentType === 'text/plain' || contentType === 'text/csv') {
    if (body.includes(0)) return false
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(body)
      return true
    } catch {
      return false
    }
  }
  return false
}

function validateUpload(input: UploadFileInput): {
  contentType: string
  extension: string
  originalName: string
} {
  const contentType = normalizeContentType(input.contentType)
  const allowedExtensions = CONTENT_TYPE_EXTENSIONS[contentType]
  if (!allowedExtensions) {
    throw new FileServiceError(
      'FILE_CONTENT_TYPE_UNSUPPORTED',
      '暂不支持上传这种文件类型。',
    )
  }
  if (input.purpose === 'image' && !contentType.startsWith('image/')) {
    throw new FileServiceError(
      'FILE_CONTENT_TYPE_UNSUPPORTED',
      '图片用途只能上传 PNG、JPEG、GIF、BMP 或 WebP 图片。',
    )
  }
  if (
    input.purpose === 'import' &&
    contentType !== XLS_MIME_TYPE &&
    !contentType.startsWith('application/vnd.openxmlformats-officedocument.')
  ) {
    throw new FileServiceError(
      'FILE_CONTENT_TYPE_UNSUPPORTED',
      '原始导入文件只能使用 XLS、XLSX 或 DOCX 格式。',
    )
  }
  if (
    input.purpose === 'archive' &&
    contentType !== 'application/vnd.weaveoffice.yjs-update'
  ) {
    throw new FileServiceError(
      'FILE_CONTENT_TYPE_UNSUPPORTED',
      '版本存档只能使用 Yjs 快照格式。',
    )
  }

  const { extension, name: originalName } = normalizeFileName(input.originalName)
  if (!allowedExtensions.includes(extension)) {
    throw new FileServiceError(
      'FILE_CONTENT_INVALID',
      '文件扩展名与内容类型不匹配。',
    )
  }
  if (input.body.byteLength === 0) {
    throw new FileServiceError('FILE_CONTENT_EMPTY', '不能上传空文件。')
  }

  const sizeLimit =
    input.purpose === 'image'
      ? MAX_IMAGE_UPLOAD_SIZE_BYTES
      : input.purpose === 'archive'
        ? MAX_ARCHIVE_UPLOAD_SIZE_BYTES
        : MAX_ATTACHMENT_UPLOAD_SIZE_BYTES
  if (input.body.byteLength > sizeLimit) {
    throw new FileServiceError(
      'FILE_TOO_LARGE',
      `文件不能超过 ${sizeLimit / 1024 / 1024} MB。`,
    )
  }
  if (
    contentType !== 'application/vnd.weaveoffice.yjs-update' &&
    !hasValidSignature(contentType, input.body)
  ) {
    throw new FileServiceError(
      'FILE_CONTENT_INVALID',
      '文件内容与声明的类型不匹配，或文件已经损坏。',
    )
  }

  return { contentType, extension, originalName }
}

function createObjectKey(
  documentId: string,
  purpose: FileStoragePurpose,
  fileId: string,
  extension: string,
  now = new Date(),
): string {
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  return `documents/${documentId}/${purpose}/${year}/${month}/${fileId}.${extension}`
}

async function compensateFailedUpload(
  metadata: UploadedFileMetadataService,
  storage: ObjectStorage,
  fileId: string,
  objectKey: string,
): Promise<void> {
  await Promise.allSettled([
    storage.deleteObject(objectKey),
    metadata.markDeleted(fileId),
  ])
}

export function createFileService(options: CreateFileServiceOptions): FileService {
  const { bucket, metadata, storage } = options

  async function readContent(file: UploadedFile): Promise<DownloadedFile> {
    try {
      const stored = await storage.getObject(file.objectKey)
      if (stored.body.byteLength !== file.byteSize) {
        throw new Error('Stored object size does not match its metadata.')
      }
      return { body: stored.body, file }
    } catch (error) {
      throw new FileServiceError(
        'FILE_CONTENT_UNAVAILABLE',
        '文件内容暂时无法读取，请稍后重试。',
        { cause: error },
      )
    }
  }

  return {
    async download(fileId, documentId) {
      const file = await metadata.findById(fileId)
      if (
        !file ||
        file.status !== 'ready' ||
        file.documentId !== documentId ||
        file.bucket !== bucket
      ) {
        throw new FileServiceError('FILE_NOT_FOUND', '文件不存在或已被删除。')
      }

      return readContent(file)
    },

    async prepareDocumentDownload(fileId, collaborationKey) {
      const file = await metadata.findByDocumentKey(fileId, collaborationKey)
      if (
        !file || !file.documentId || file.status !== 'ready' ||
        file.deletedAt !== null || file.bucket !== bucket
      ) return null

      // Use persisted purpose AND an exact raster-image allowlist. An image
      // attachment, SVG, or an import/archive must never become public here.
      const publicImage = file.purpose === 'image' && (
        file.contentType === 'image/png' || file.contentType === 'image/jpeg' ||
        file.contentType === 'image/gif' || file.contentType === 'image/webp' ||
        file.contentType === 'image/bmp'
      )
      return { file, publicImage, download: () => readContent(file) }
    },

    async remove(fileId, documentId) {
      const file = await metadata.findById(fileId)
      if (
        !file ||
        file.status === 'deleted' ||
        file.documentId !== documentId ||
        file.bucket !== bucket
      ) {
        throw new FileServiceError('FILE_NOT_FOUND', '文件不存在或已被删除。')
      }

      await metadata.markDeleted(fileId)
      try {
        await storage.deleteObject(file.objectKey)
      } catch (error) {
        throw new FileServiceError(
          'FILE_CONTENT_UNAVAILABLE',
          '文件已经标记删除，但对象存储清理暂时失败。',
          { cause: error },
        )
      }
    },

    async upload(input) {
      const validated = validateUpload(input)
      const fileId = input.fileId ?? randomUUID()
      if (!FILE_ID_PATTERN.test(fileId)) {
        throw new FileServiceError(
          'FILE_CONTENT_INVALID',
          '预分配文件标识格式不正确。',
        )
      }
      const objectKey = createObjectKey(
        input.documentId,
        input.purpose,
        fileId,
        validated.extension,
      )
      let file: UploadedFile | null = null

      try {
        file = await metadata.reserve({
          bucket,
          byteSize: input.body.byteLength,
          contentType: validated.contentType,
          documentId: input.documentId,
          id: fileId,
          objectKey,
          originalName: validated.originalName,
          ownerId: input.ownerId,
          purpose: input.purpose,
          sha256: createHash('sha256').update(input.body).digest('hex'),
        })
        const stored = await storage.putObject({
          body: input.body,
          contentType: validated.contentType,
          key: objectKey,
          metadata: {
            fileid: fileId,
            sha256: file.sha256,
          },
        })
        return await metadata.markReady(fileId, stored.etag, input.documentId)
      } catch (error) {
        if (file) {
          await compensateFailedUpload(metadata, storage, fileId, objectKey)
        }
        throw new FileServiceError(
          'FILE_CONTENT_UNAVAILABLE',
          '文件存储失败，请稍后重试。',
          { cause: error },
        )
      }
    },
  }
}
