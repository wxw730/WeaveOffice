import {
  DOCUMENT_VERSION_CONTENT_TYPE,
  DocumentVersionError,
  validateDocumentVersionSnapshot,
  type DocumentVersion,
  type DocumentVersionService,
} from '@weaveoffice/document-versions'
import {
  readSessionToken,
  type AuthenticationService,
  type DocumentAccess,
} from '@weaveoffice/auth'
import { MAX_ARCHIVE_UPLOAD_SIZE_BYTES } from '@weaveoffice/files'

import type { CollaborationDocumentRestorer } from '../collaboration-admin-client.js'
import type { ApiReply, ApiRequest, ApiServer } from './api-server.js'

interface DocumentParams {
  collaborationKey: string
}

interface VersionParams extends DocumentParams {
  versionId: string
}

interface VersionQuery {
  shareToken?: string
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

const paramsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['collaborationKey'],
  properties: {
    collaborationKey: { type: 'string', minLength: 1, maxLength: 128 },
  },
} as const

const versionParamsSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['collaborationKey', 'versionId'],
  properties: {
    ...paramsSchema.properties,
    versionId: { type: 'string', format: 'uuid' },
  },
} as const

const querySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    shareToken: { type: 'string', minLength: 32, maxLength: 128 },
  },
} as const

function serializeVersion(version: DocumentVersion) {
  return {
    ...version,
    createdAt: version.createdAt.toISOString(),
  }
}

function sendError(
  reply: ApiReply,
  status: number,
  code: string,
  message: string,
) {
  return reply.code(status).send({ error: { code, message } })
}

async function authorize(
  request: ApiRequest<unknown, DocumentParams, VersionQuery>,
  authentication: AuthenticationService,
  reply: ApiReply,
): Promise<DocumentAccess | null> {
  const token = readSessionToken(request.headers.cookie)
  if (!token) {
    sendError(reply, 401, 'AUTHENTICATION_REQUIRED', '请先登录后再继续操作。')
    return null
  }
  const access = await authentication.authorizeDocument(
    token,
    request.params.collaborationKey,
    request.query.shareToken,
  )
  if (!access) {
    sendError(reply, 403, 'DOCUMENT_ACCESS_DENIED', '你没有访问该文档版本的权限。')
    return null
  }
  return access
}

function sendVersionError(reply: ApiReply, error: DocumentVersionError) {
  return sendError(
    reply,
    error.code === 'DOCUMENT_VERSION_NOT_FOUND' ? 404 : 400,
    error.code,
    error.message,
  )
}

export function registerDocumentVersionRoutes(
  server: ApiServer,
  options: {
    authentication: AuthenticationService
    restorer: CollaborationDocumentRestorer
    versions: DocumentVersionService
  },
): void {
  const { authentication, restorer, versions } = options

  server.post<{
    Body: Buffer
    Params: DocumentParams
    Querystring: VersionQuery
  }>(
    '/api/v1/documents/:collaborationKey/versions',
    {
      rawBody: {
        bodyLimit: MAX_ARCHIVE_UPLOAD_SIZE_BYTES,
        contentTypes: [DOCUMENT_VERSION_CONTENT_TYPE],
      },
      schema: {
        params: paramsSchema,
        querystring: querySchema,
        response: { 201: { type: 'object' }, 400: errorResponseSchema },
      },
    },
    async (request, reply) => {
      const access = await authorize(request, authentication, reply)
      if (!access) return
      if (access.role === 'viewer') {
        return sendError(
          reply,
          403,
          'DOCUMENT_VERSION_CREATE_DENIED',
          '只有拥有编辑权限的用户可以保存文档版本。',
        )
      }

      try {
        const snapshot = validateDocumentVersionSnapshot(
          request.body,
          access.document.type,
        )
        const version = await versions.create({
          createdBy: access.user.userId,
          documentId: access.document.id,
          snapshot,
        })
        return reply.code(201).send({ version: serializeVersion(version) })
      } catch (error) {
        if (error instanceof DocumentVersionError) {
          return sendVersionError(reply, error)
        }
        throw error
      }
    },
  )

  server.get<{ Params: DocumentParams; Querystring: VersionQuery }>(
    '/api/v1/documents/:collaborationKey/versions',
    { schema: { params: paramsSchema, querystring: querySchema } },
    async (request, reply) => {
      const access = await authorize(request, authentication, reply)
      if (!access) return
      return {
        versions: (await versions.list(access.document.id)).map(serializeVersion),
      }
    },
  )

  server.get<{ Params: VersionParams; Querystring: VersionQuery }>(
    '/api/v1/documents/:collaborationKey/versions/:versionId/content',
    { schema: { params: versionParamsSchema, querystring: querySchema } },
    async (request, reply) => {
      const access = await authorize(request, authentication, reply)
      if (!access) return
      try {
        const result = await versions.get(
          access.document.id,
          request.params.versionId,
        )
        return reply.type(DOCUMENT_VERSION_CONTENT_TYPE).send(result.snapshot)
      } catch (error) {
        if (error instanceof DocumentVersionError) {
          return sendVersionError(reply, error)
        }
        throw error
      }
    },
  )

  server.post<{ Params: VersionParams; Querystring: VersionQuery }>(
    '/api/v1/documents/:collaborationKey/versions/:versionId/restore',
    { schema: { params: versionParamsSchema, querystring: querySchema } },
    async (request, reply) => {
      const access = await authorize(request, authentication, reply)
      if (!access) return
      if (access.role !== 'owner') {
        return sendError(
          reply,
          403,
          'DOCUMENT_VERSION_RESTORE_DENIED',
          '只有文档所有者可以切换文档版本。',
        )
      }
      try {
        const result = await versions.get(
          access.document.id,
          request.params.versionId,
        )
        validateDocumentVersionSnapshot(result.snapshot, access.document.type)
        const collaborationGeneration = await restorer.restore(
          request.params.collaborationKey,
          result.snapshot,
        )
        return { collaborationGeneration }
      } catch (error) {
        if (error instanceof DocumentVersionError) {
          return sendVersionError(reply, error)
        }
        throw error
      }
    },
  )

  server.delete<{ Params: VersionParams; Querystring: VersionQuery }>(
    '/api/v1/documents/:collaborationKey/versions/:versionId',
    { schema: { params: versionParamsSchema, querystring: querySchema } },
    async (request, reply) => {
      const access = await authorize(request, authentication, reply)
      if (!access) return
      if (access.role !== 'owner') {
        return sendError(
          reply,
          403,
          'DOCUMENT_VERSION_DELETE_DENIED',
          '只有文档所有者可以删除文档版本。',
        )
      }
      try {
        await versions.delete(access.document.id, request.params.versionId)
        return reply.code(204).send()
      } catch (error) {
        if (error instanceof DocumentVersionError) {
          return sendVersionError(reply, error)
        }
        throw error
      }
    },
  )
}
