import {
  IImageIoService,
  IURLImageService,
  ImageSourceType,
  ImageUploadStatusType,
  type DependencyOverride,
  type IDisposable,
  type IImageIoService as IImageIoServiceContract,
  type IImageIoServiceParam,
  type IURLImageService as IURLImageServiceContract,
} from '@univerjs/core'
import {
  createDocumentFileSource,
  parseDocumentFileSource,
} from '@weaveoffice/shared'
import { Subject, type Observable } from 'rxjs'

import { ApiError, readApiError, requestApi } from '../../lib/api-client'

export const DOCUMENT_IMAGE_MAX_BYTES = 10 * 1024 * 1024

const DOCUMENT_IMAGE_CONTENT_TYPES = new Set([
  'image/bmp',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
])

export interface DocumentImageStorageContext {
  collaborationKey: string
  shareToken?: string
}

interface UploadedDocumentImage {
  id: string
  originalName: string
  contentType: string
}

interface UploadedDocumentImageResponse {
  file: UploadedDocumentImage
}

function fileExtension(file: UploadedDocumentImage): string {
  const fromName = file.originalName.match(/\.([a-z0-9]+)$/iu)?.[1]
  if (fromName) return fromName

  const extensions: Readonly<Record<string, string>> = {
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
  }
  return extensions[file.contentType] ?? 'png'
}

function documentFilePath(
  context: DocumentImageStorageContext,
  fileId: string,
): string {
  const query = new URLSearchParams()
  if (context.shareToken) query.set('shareToken', context.shareToken)
  const suffix = query.size > 0 ? `?${query.toString()}` : ''
  return `/api/v1/documents/${encodeURIComponent(context.collaborationKey)}/files/${encodeURIComponent(fileId)}${suffix}`
}

async function uploadDocumentImage(
  context: DocumentImageStorageContext,
  file: File,
): Promise<UploadedDocumentImage> {
  const query = new URLSearchParams({
    fileName: file.name,
    purpose: 'image',
  })
  if (context.shareToken) query.set('shareToken', context.shareToken)

  const response = await requestApi(
    `/api/v1/documents/${encodeURIComponent(context.collaborationKey)}/files?${query.toString()}`,
    {
      method: 'POST',
      body: file,
      headers: { 'content-type': file.type },
    },
  )
  if (!response.ok) throw await readApiError(response)
  return ((await response.json()) as UploadedDocumentImageResponse).file
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Unable to read image file.'))
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('Unable to read image file.'))
    }
    reader.readAsDataURL(file)
  })
}

function uploadStatusFromError(error: unknown): ImageUploadStatusType {
  if (error instanceof ApiError) {
    if (error.code === 'FILE_TOO_LARGE') {
      return ImageUploadStatusType.ERROR_EXCEED_SIZE
    }
    if (error.code === 'FILE_CONTENT_TYPE_UNSUPPORTED') {
      return ImageUploadStatusType.ERROR_IMAGE_TYPE
    }
  }
  return ImageUploadStatusType.ERROR_IMAGE
}

/** Uploads editor images before Univer creates the drawing model. */
export class DocumentImageIoService implements IImageIoServiceContract {
  private readonly changes = new Subject<number>()
  private readonly imageSources = new Map<string, HTMLImageElement>()
  private readonly objectUrls = new Set<string>()
  private waitCount = 0

  readonly change$: Observable<number> = this.changes.asObservable()

  constructor(private readonly context: DocumentImageStorageContext) {}

  setWaitCount(count: number): void {
    this.waitCount = count
    this.changes.next(count)
  }

  getImage(imageId: string): Promise<string> {
    const reference = parseDocumentFileSource(imageId)
    return Promise.resolve(
      reference ? documentFilePath(this.context, reference.fileId) : imageId,
    )
  }

  async saveImage(imageFile: File): Promise<IImageIoServiceParam | null> {
    if (!DOCUMENT_IMAGE_CONTENT_TYPES.has(imageFile.type)) {
      this.finishWaiting()
      throw new Error(ImageUploadStatusType.ERROR_IMAGE_TYPE)
    }
    if (imageFile.size > DOCUMENT_IMAGE_MAX_BYTES) {
      this.finishWaiting()
      throw new Error(ImageUploadStatusType.ERROR_EXCEED_SIZE)
    }

    try {
      let uploaded: UploadedDocumentImage
      try {
        uploaded = await uploadDocumentImage(this.context, imageFile)
      } catch (error) {
        // Object storage is optional in lightweight deployments. If the file
        // route is not installed, retain Univer's former Base64 behavior.
        if (error instanceof ApiError && error.status === 404) {
          const source = await readFileAsDataUrl(imageFile)
          return {
            imageId: globalThis.crypto.randomUUID(),
            imageSourceType: ImageSourceType.BASE64,
            source,
            base64Cache: source,
            status: ImageUploadStatusType.SUCCUSS,
          }
        }
        throw error
      }
      const source = createDocumentFileSource(
        uploaded.id,
        fileExtension(uploaded),
      )
      const objectUrl = URL.createObjectURL(imageFile)
      this.objectUrls.add(objectUrl)
      return {
        imageId: uploaded.id,
        // Univer's drawing update controller sends URL sources straight to
        // HTMLImageElement.changeSource() after a move or resize, bypassing
        // IURLImageService. UUID sources consistently go through
        // IImageIoService instead, where the stable file marker is resolved
        // to the authenticated HTTP endpoint.
        imageSourceType: ImageSourceType.UUID,
        source,
        base64Cache: objectUrl,
        status: ImageUploadStatusType.SUCCUSS,
      }
    } catch (error) {
      throw new Error(uploadStatusFromError(error))
    } finally {
      this.finishWaiting()
    }
  }

  getImageSourceCache(
    source: string,
    imageSourceType: ImageSourceType,
  ): HTMLImageElement | null {
    if (imageSourceType === ImageSourceType.BASE64) {
      const image = new Image()
      image.src = source
      return image
    }
    return this.imageSources.get(source) ?? null
  }

  addImageSourceCache(
    source: string,
    imageSourceType: ImageSourceType,
    imageSource: HTMLImageElement | null,
  ): void {
    if (imageSourceType === ImageSourceType.BASE64 || !imageSource) return
    this.imageSources.set(source, imageSource)
  }

  resolveUrl(source: string): Promise<string> {
    const reference = parseDocumentFileSource(source)
    return Promise.resolve(
      reference ? documentFilePath(this.context, reference.fileId) : source,
    )
  }

  dispose(): void {
    for (const url of this.objectUrls) URL.revokeObjectURL(url)
    this.objectUrls.clear()
    this.imageSources.clear()
    this.changes.complete()
  }

  private finishWaiting(): void {
    this.waitCount = Math.max(0, this.waitCount - 1)
    this.changes.next(this.waitCount)
  }
}

/**
 * Older object-storage builds persisted stable file markers as URL images.
 * Normalize them at the Univer boundary so moving an existing image cannot
 * hand the custom protocol directly to the browser. The stable source itself
 * is unchanged and remains safe to persist in Yjs.
 */
export function normalizeDocumentImageDrawing<
  T extends object,
>(drawing: T): T {
  const sourceData = drawing as Record<string, unknown>
  if (
    typeof sourceData.source !== 'string' ||
    !parseDocumentFileSource(sourceData.source) ||
    sourceData.imageSourceType === ImageSourceType.UUID
  ) {
    return drawing
  }

  return {
    ...drawing,
    imageSourceType: ImageSourceType.UUID,
  }
}

export function normalizeDocumentImageDrawings<
  T extends object,
>(drawings: Record<string, T> | undefined): Record<string, T> | undefined {
  if (!drawings) return undefined

  return Object.fromEntries(
    Object.entries(drawings).map(([drawingId, drawing]) => [
      drawingId,
      normalizeDocumentImageDrawing(drawing),
    ]),
  )
}

class DocumentUrlImageService implements IURLImageServiceContract {
  private downloader: ((url: string) => Promise<string>) | null = null

  constructor(private readonly context: DocumentImageStorageContext) {}

  async getImage(url: string): Promise<string> {
    if (this.downloader) return this.downloader(url)
    const reference = parseDocumentFileSource(url)
    return reference ? documentFilePath(this.context, reference.fileId) : url
  }

  async downloadImage(url: string): Promise<Blob> {
    const resolved = await this.getImage(url)
    const response = await fetch(resolved, { credentials: 'include' })
    if (!response.ok) throw await readApiError(response)
    return response.blob()
  }

  registerURLImageDownloader(
    downloader: (url: string) => Promise<string>,
  ): IDisposable {
    this.downloader = downloader
    return {
      dispose: () => {
        if (this.downloader === downloader) this.downloader = null
      },
    }
  }
}

export function createDocumentImageIoOverride(
  context: DocumentImageStorageContext,
): {
  imageIoService: DocumentImageIoService
  override: DependencyOverride
} {
  const imageIoService = new DocumentImageIoService(context)
  const urlImageService = new DocumentUrlImageService(context)
  return {
    imageIoService,
    override: [
      [IImageIoService, { useValue: imageIoService }],
      [IURLImageService, { useValue: urlImageService }],
    ],
  }
}
