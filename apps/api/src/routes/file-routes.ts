import {
  readSessionToken,
  type AuthenticationService,
} from '@weaveoffice/auth'
import {
  FILE_UPLOAD_CONTENT_TYPES,
  FileServiceError,
  MAX_FILE_UPLOAD_SIZE_BYTES,
  type FileService,
  type FileUploadPurpose,
  type UploadedFile,
} from '@weaveoffice/files'

import type { ApiReply, ApiRequest, ApiServer } from './api-server.js'

interface FileDocumentParams {
  collaborationKey: string
}

interface FileDownloadParams extends FileDocumentParams {
  fileId: string
}

interface FileAccessQuery {
  shareToken?: string
}

interface FileUploadQuery extends FileAccessQuery {
  fileName: string
  purpose: FileUploadPurpose
}

const errorResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
      },
    },
  },
} as const

const fileSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'documentId',
    'originalName',
    'contentType',
    'byteSize',
    'sha256',
    'purpose',
    'createdAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    documentId: { type: 'string', format: 'uuid' },
    originalName: { type: 'string', minLength: 1, maxLength: 255 },
    contentType: { type: 'string', minLength: 1, maxLength: 255 },
    byteSize: { type: 'integer', minimum: 0 },
    sha256: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    purpose: { type: 'string', enum: ['image', 'attachment'] },
    createdAt: { type: 'string', format: 'date-time' },
  },
} as const

const fileResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['file'],
  properties: { file: fileSchema },
} as const

const documentParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['collaborationKey'],
  properties: {
    collaborationKey: { type: 'string', minLength: 1, maxLength: 128 },
  },
} as const

const fileParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['collaborationKey', 'fileId'],
  properties: {
    collaborationKey: { type: 'string', minLength: 1, maxLength: 128 },
    fileId: { type: 'string', format: 'uuid' },
  },
} as const

function toPublicFile(file: UploadedFile) {
  if (!file.documentId) {
    throw new Error(`Uploaded file ${file.id} is not attached to a document.`)
  }

  return {
    id: file.id,
    documentId: file.documentId,
    originalName: file.originalName,
    contentType: file.contentType,
    byteSize: file.byteSize,
    sha256: file.sha256,
    purpose: file.purpose,
    createdAt: file.createdAt,
  }
}

function sendAuthenticationRequired(reply: ApiReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再访问文件。',
    },
  })
}

function sendAccessDenied(reply: ApiReply, message = '你没有访问该文件的权限。') {
  return reply.code(403).send({
    error: { code: 'FILE_ACCESS_DENIED', message },
  })
}

function sendFileError(reply: ApiReply, error: FileServiceError) {
  if (error.code === 'FILE_TOO_LARGE') {
    return reply.code(413).send({
      error: { code: error.code, message: error.message },
    })
  }
  if (error.code === 'FILE_CONTENT_TYPE_UNSUPPORTED') {
    return reply.code(415).send({
      error: { code: error.code, message: error.message },
    })
  }
  if (error.code === 'FILE_NOT_FOUND') {
    return reply.code(404).send({
      error: { code: error.code, message: error.message },
    })
  }
  if (error.code === 'FILE_CONTENT_UNAVAILABLE') {
    return reply.code(503).send({
      error: { code: error.code, message: error.message },
    })
  }
  return reply.code(400).send({
    error: { code: error.code, message: error.message },
  })
}

function createContentDisposition(file: UploadedFile): string {
  const disposition = file.purpose === 'image' ? 'inline' : 'attachment'
  const encoded = encodeURIComponent(file.originalName).replaceAll("'", '%27')
  return `${disposition}; filename="CebOffice-file"; filename*=UTF-8''${encoded}`
}

async function readAuthorizedAccess(
  request: ApiRequest<unknown, FileDocumentParams, FileAccessQuery>,
  authentication: AuthenticationService,
) {
  const token = readSessionToken(request.headers.cookie)
  if (!token || !(await authentication.authenticate(token))) return null

  const access = await authentication.authorizeDocument(
    token,
    request.params.collaborationKey,
    request.query.shareToken,
  )
  return { access, token }
}

export interface RegisterFileRoutesOptions {
  authentication: AuthenticationService
  files: FileService
}

export function registerFileRoutes(
  server: ApiServer,
  options: RegisterFileRoutesOptions,
): void {
  const { authentication, files } = options

  server.post<{
    Body: Buffer
    Params: FileDocumentParams
    Querystring: FileUploadQuery
  }>(
    '/api/v1/documents/:collaborationKey/files',
    {
      rawBody: {
        bodyLimit: MAX_FILE_UPLOAD_SIZE_BYTES,
        contentTypes: FILE_UPLOAD_CONTENT_TYPES,
      },
      schema: {
        params: documentParamsSchema,
        querystring: {
          type: 'object',
          additionalProperties: false,
          required: ['fileName', 'purpose'],
          properties: {
            fileName: { type: 'string', minLength: 1, maxLength: 255 },
            purpose: { type: 'string', enum: ['image', 'attachment'] },
            shareToken: { type: 'string', minLength: 32, maxLength: 128 },
          },
        },
        response: {
          201: fileResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          413: errorResponseSchema,
          415: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const authorized = await readAuthorizedAccess(request, authentication)
      if (!authorized) return sendAuthenticationRequired(reply)
      if (!authorized.access) return sendAccessDenied(reply)
      if (authorized.access.role === 'viewer') {
        return sendAccessDenied(reply, '只读用户不能上传文件。')
      }
      if (!Buffer.isBuffer(request.body)) {
        return reply.code(415).send({
          error: {
            code: 'FILE_CONTENT_TYPE_UNSUPPORTED',
            message: '暂不支持上传这种文件类型。',
          },
        })
      }

      const contentType = request.headers['content-type']
      if (typeof contentType !== 'string') {
        return reply.code(415).send({
          error: {
            code: 'FILE_CONTENT_TYPE_UNSUPPORTED',
            message: '上传文件必须声明内容类型。',
          },
        })
      }

      try {
        const file = await files.upload({
          body: request.body,
          contentType,
          documentId: authorized.access.document.id,
          originalName: request.query.fileName,
          ownerId: authorized.access.user.userId,
          purpose: request.query.purpose,
        })
        return reply.code(201).send({ file: toPublicFile(file) })
      } catch (error) {
        if (error instanceof FileServiceError) {
          return sendFileError(reply, error)
        }
        throw error
      }
    },
  )

  server.get<{
    Params: FileDownloadParams
    Querystring: FileAccessQuery
  }>(
    '/api/v1/documents/:collaborationKey/files/:fileId',
    {
      schema: {
        params: fileParamsSchema,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            shareToken: { type: 'string', minLength: 32, maxLength: 128 },
          },
        },
        response: {
          400: errorResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          503: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      try {
        const prepared = await files.prepareDocumentDownload(
          request.params.fileId,
          request.params.collaborationKey,
        )
        // Image URLs deliberately work without a session or user-specific ACL.
        // The joined lookup still enforces active document/file association.
        // Other files (and missing files) retain the existing authentication.
        if (!prepared?.publicImage) {
          const authorized = await readAuthorizedAccess(request, authentication)
          if (!authorized) return sendAuthenticationRequired(reply)
          if (!authorized.access) return sendAccessDenied(reply)
          if (!prepared || prepared.file.documentId !== authorized.access.document.id) {
            throw new FileServiceError('FILE_NOT_FOUND', '文件不存在或已被删除。')
          }
        }
        const result = await prepared.download()
        return reply
          .header('cache-control', 'private, no-store')
          .header('content-disposition', createContentDisposition(result.file))
          .header('content-length', String(result.body.byteLength))
          .header('x-content-type-options', 'nosniff')
          .type(result.file.contentType)
          .send(Buffer.from(result.body))
      } catch (error) {
        if (error instanceof FileServiceError) {
          return sendFileError(reply, error)
        }
        throw error
      }
    },
  )
}
