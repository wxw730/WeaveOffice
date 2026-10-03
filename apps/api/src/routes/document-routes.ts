import type { ApiReply, ApiRequest, ApiServer } from './api-server.js'

import {
  readSessionToken,
  type AuthenticatedUser,
  type AuthenticationService,
} from '@weaveoffice/auth'
import {
  DocumentMemberError,
  type DocumentService,
} from '@weaveoffice/documents'
import { DOCUMENT_TYPES, type DocumentType } from '@weaveoffice/shared'
import type { CollaborationAccessRefresher } from '../collaboration-admin-client.js'
import { notifyCollaborationAccess } from './notify-collaboration-access.js'

interface CreateDocumentBody {
  title: string
  type?: DocumentType
}

interface RenameDocumentBody {
  title: string
}

interface DocumentParams {
  documentId: string
}

interface DocumentMemberParams extends DocumentParams {
  memberUserId: string
}

interface AddDocumentMemberBody {
  userId: string
  role: 'editor' | 'viewer'
}

interface UpdateDocumentMemberBody {
  role: 'editor' | 'viewer'
}

interface TransferDocumentOwnershipBody {
  memberUserId: string
}

interface ListDocumentsQuery {
  status?: 'active' | 'trashed'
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

const documentSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'collaborationKey',
    'title',
    'type',
    'status',
    'role',
    'createdAt',
    'updatedAt',
    'trashedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    collaborationKey: { type: 'string', minLength: 1, maxLength: 255 },
    title: { type: 'string', minLength: 1, maxLength: 255 },
    type: { type: 'string', enum: ['spreadsheet', 'document'] },
    status: { type: 'string', enum: ['active', 'trashed'] },
    role: { type: 'string', enum: ['owner', 'editor', 'viewer'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    trashedAt: {
      anyOf: [
        { type: 'string', format: 'date-time' },
        { type: 'null' },
      ],
    },
  },
} as const

const documentResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['document'],
  properties: { document: documentSchema },
} as const

const documentListResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documents'],
  properties: {
    documents: { type: 'array', items: documentSchema },
  },
} as const

const documentMemberSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'userId',
    'userName',
    'role',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    userId: { type: 'string', minLength: 1, maxLength: 36 },
    userName: { type: 'string', minLength: 1, maxLength: 120 },
    role: { type: 'string', enum: ['owner', 'editor', 'viewer'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const

const documentMemberResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['member'],
  properties: { member: documentMemberSchema },
} as const

const documentMemberListResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['members'],
  properties: {
    members: { type: 'array', items: documentMemberSchema },
  },
} as const

const titleSchema = {
  type: 'string',
  minLength: 1,
  maxLength: 255,
  pattern: '.*\\S.*',
} as const

function sendAuthenticationRequired(reply: ApiReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再继续操作。',
    },
  })
}

function sendDocumentMemberError(reply: ApiReply, error: DocumentMemberError) {
  const statusCode =
    error.code === 'DOCUMENT_USER_NOT_FOUND' ||
    error.code === 'DOCUMENT_MEMBER_NOT_FOUND'
      ? 404
      : error.code === 'DOCUMENT_MEMBER_ALREADY_EXISTS' ||
          error.code === 'DOCUMENT_MEMBER_OWNER_IMMUTABLE' ||
          error.code === 'DOCUMENT_OWNER_TRANSFER_TARGET_INVALID'
        ? 409
        : 403

  return reply.code(statusCode).send({
    error: {
      code: error.code,
      message: error.message,
    },
  })
}

async function authenticateRequest(
  request: ApiRequest,
  authentication: AuthenticationService,
): Promise<AuthenticatedUser | null> {
  const token = readSessionToken(request.headers.cookie)

  return token ? authentication.authenticate(token) : null
}

export interface RegisterDocumentRoutesOptions {
  accessRefresher?: CollaborationAccessRefresher
  authentication: AuthenticationService
  documents: DocumentService
}

export function registerDocumentRoutes(
  server: ApiServer,
  options: RegisterDocumentRoutesOptions,
): void {
  const { authentication, documents } = options

  server.get<{ Querystring: ListDocumentsQuery }>(
    '/api/v1/documents',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', enum: ['active', 'trashed'] },
          },
        },
        response: {
          200: documentListResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      return user
        ? {
            documents: await documents.list(user.userId, {
              status: request.query.status ?? 'active',
            }),
          }
        : sendAuthenticationRequired(reply)
    },
  )

  server.post<{ Body: CreateDocumentBody }>(
    '/api/v1/documents',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['title'],
          properties: {
            title: titleSchema,
            type: {
              type: 'string',
              enum: DOCUMENT_TYPES,
            },
          },
        },
        response: {
          201: documentResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      const document = await documents.create(user.userId, {
        title: request.body.title,
        type: request.body.type ?? 'spreadsheet',
      })
      return reply.code(201).send({ document })
    },
  )

  server.get<{ Params: DocumentParams }>(
    '/api/v1/documents/:documentId/members',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        response: {
          200: documentMemberListResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      try {
        return {
          members: await documents.listMembers(
            user.userId,
            request.params.documentId,
          ),
        }
      } catch (error) {
        if (error instanceof DocumentMemberError) {
          return sendDocumentMemberError(reply, error)
        }
        throw error
      }
    },
  )

  server.post<{ Body: AddDocumentMemberBody; Params: DocumentParams }>(
    '/api/v1/documents/:documentId/members',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['userId', 'role'],
          properties: {
            userId: {
              type: 'string',
              minLength: 1,
              maxLength: 36,
              pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
            },
            role: { type: 'string', enum: ['editor', 'viewer'] },
          },
        },
        response: {
          201: documentMemberResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      try {
        const member = await documents.addMember(
          user.userId,
          request.params.documentId,
          request.body.userId,
          request.body.role,
        )
        if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
          documentId: request.params.documentId, userIds: [member.userId],
        })) return reply
        return reply.code(201).send({ member })
      } catch (error) {
        if (error instanceof DocumentMemberError) {
          return sendDocumentMemberError(reply, error)
        }
        throw error
      }
    },
  )

  server.patch<{
    Body: UpdateDocumentMemberBody
    Params: DocumentMemberParams
  }>(
    '/api/v1/documents/:documentId/members/:memberUserId',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId', 'memberUserId'],
          properties: {
            documentId: { type: 'string', format: 'uuid' },
            memberUserId: { type: 'string', minLength: 1, maxLength: 36 },
          },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['role'],
          properties: {
            role: { type: 'string', enum: ['editor', 'viewer'] },
          },
        },
        response: {
          200: documentMemberResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      try {
        const member = await documents.updateMemberRole(
          user.userId,
          request.params.documentId,
          request.params.memberUserId,
          request.body.role,
        )
        if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
          documentId: request.params.documentId, userIds: [member.userId],
        })) return reply
        return { member }
      } catch (error) {
        if (error instanceof DocumentMemberError) {
          return sendDocumentMemberError(reply, error)
        }
        throw error
      }
    },
  )

  server.delete<{ Params: DocumentMemberParams }>(
    '/api/v1/documents/:documentId/members/:memberUserId',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId', 'memberUserId'],
          properties: {
            documentId: { type: 'string', format: 'uuid' },
            memberUserId: { type: 'string', minLength: 1, maxLength: 36 },
          },
        },
        response: {
          204: { type: 'null' },
          401: errorResponseSchema,
          403: errorResponseSchema,
          404: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      try {
        await documents.removeMember(
          user.userId,
          request.params.documentId,
          request.params.memberUserId,
        )
        if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
          documentId: request.params.documentId, userIds: [request.params.memberUserId],
        })) return reply
        return reply.code(204).send()
      } catch (error) {
        if (error instanceof DocumentMemberError) {
          return sendDocumentMemberError(reply, error)
        }
        throw error
      }
    },
  )

  server.post<{ Body: TransferDocumentOwnershipBody; Params: DocumentParams }>(
    '/api/v1/documents/:documentId/transfer-ownership',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['memberUserId'],
          properties: {
            memberUserId: { type: 'string', minLength: 1, maxLength: 36 },
          },
        },
        response: {
          200: documentMemberListResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
          409: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      try {
        const members = await documents.transferOwnership(
          user.userId,
          request.params.documentId,
          request.body.memberUserId,
        )
        if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
          documentId: request.params.documentId, userIds: [user.userId, request.body.memberUserId],
        })) return reply
        return { members }
      } catch (error) {
        if (error instanceof DocumentMemberError) {
          return sendDocumentMemberError(reply, error)
        }
        throw error
      }
    },
  )

  server.patch<{ Body: RenameDocumentBody; Params: DocumentParams }>(
    '/api/v1/documents/:documentId',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['title'],
          properties: { title: titleSchema },
        },
        response: {
          200: documentResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      const document = await documents.rename(
        user.userId,
        request.params.documentId,
        request.body.title,
      )

      if (!document) {
        return reply.code(403).send({
          error: {
            code: 'DOCUMENT_RENAME_DENIED',
            message: '你没有权限重命名该文档，或文档已被删除。',
          },
        })
      }

      return { document }
    },
  )

  server.delete<{ Params: DocumentParams }>(
    '/api/v1/documents/:documentId',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        response: {
          200: documentResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      const document = await documents.trash(
        user.userId,
        request.params.documentId,
      )

      if (!document) {
        return reply.code(403).send({
          error: {
            code: 'DOCUMENT_TRASH_DENIED',
            message: '只有文档所有者可以将文档移入回收站。',
          },
        })
      }

      if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
        documentId: document.collaborationKey,
      })) return reply
      return { document }
    },
  )

  server.post<{ Params: DocumentParams }>(
    '/api/v1/documents/:documentId/restore',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        response: {
          200: documentResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      const document = await documents.restore(
        user.userId,
        request.params.documentId,
      )

      if (!document) {
        return reply.code(403).send({
          error: {
            code: 'DOCUMENT_RESTORE_DENIED',
            message: '只有文档所有者可以恢复该文档。',
          },
        })
      }

      if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
        documentId: document.collaborationKey,
      })) return reply
      return { document }
    },
  )

  server.delete<{ Params: DocumentParams }>(
    '/api/v1/documents/:documentId/permanent',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        response: {
          204: { type: 'null' },
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      const deleted = await documents.permanentlyDelete(
        user.userId,
        request.params.documentId,
      )

      if (!deleted) {
        return reply.code(403).send({
          error: {
            code: 'DOCUMENT_DELETE_DENIED',
            message: '只有文档所有者可以永久删除回收站中的文档。',
          },
        })
      }

      if (!await notifyCollaborationAccess(server, reply, options.accessRefresher, {
        documentId: request.params.documentId,
      })) return reply
      return reply.code(204).send()
    },
  )
}
