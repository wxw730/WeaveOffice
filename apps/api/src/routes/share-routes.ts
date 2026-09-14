import type { ApiReply, ApiRequest, ApiServer } from './api-server.js'

import {
  readSessionToken,
  type AuthenticatedUser,
  type AuthenticationService,
} from '@weaveoffice/auth'
import {
  DocumentShareError,
  type DocumentShareService,
} from '@weaveoffice/sharing'

interface DocumentParams {
  documentId: string
}

interface ShareTokenParams {
  shareToken: string
}

interface CreateShareBody {
  role: 'editor' | 'viewer'
  expiresAt?: string | null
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

const shareSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'documentId',
    'createdBy',
    'tokenHint',
    'role',
    'expiresAt',
    'createdAt',
    'updatedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    documentId: { type: 'string', format: 'uuid' },
    createdBy: { type: 'string', minLength: 1, maxLength: 36 },
    tokenHint: { type: 'string', minLength: 8, maxLength: 12 },
    role: { type: 'string', enum: ['editor', 'viewer'] },
    expiresAt: {
      anyOf: [
        { type: 'string', format: 'date-time' },
        { type: 'null' },
      ],
    },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
} as const

const createdShareResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['share', 'token'],
  properties: {
    share: shareSchema,
    token: { type: 'string', minLength: 32, maxLength: 128 },
  },
} as const

const shareListResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['shares'],
  properties: { shares: { type: 'array', items: shareSchema } },
} as const

const resolvedShareResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['document', 'share'],
  properties: {
    document: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'collaborationKey', 'title', 'type'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        collaborationKey: { type: 'string', minLength: 1, maxLength: 255 },
        title: { type: 'string', minLength: 1, maxLength: 255 },
        type: { type: 'string', enum: ['spreadsheet', 'document'] },
      },
    },
    share: shareSchema,
  },
} as const

function sendAuthenticationRequired(reply: ApiReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再继续操作。',
    },
  })
}

function sendShareError(reply: ApiReply, error: DocumentShareError) {
  const statusCode =
    error.code === 'DOCUMENT_SHARE_NOT_FOUND'
      ? 404
      : error.code === 'DOCUMENT_SHARE_EXPIRES_AT_INVALID'
        ? 400
        : 403

  return reply.code(statusCode).send({
    error: { code: error.code, message: error.message },
  })
}

async function authenticateRequest(
  request: ApiRequest,
  authentication: AuthenticationService,
): Promise<AuthenticatedUser | null> {
  const token = readSessionToken(request.headers.cookie)

  return token ? authentication.authenticate(token) : null
}

export interface RegisterShareRoutesOptions {
  authentication: AuthenticationService
  shares: DocumentShareService
}

export function registerShareRoutes(
  server: ApiServer,
  options: RegisterShareRoutesOptions,
): void {
  const { authentication, shares } = options

  server.get<{ Params: DocumentParams }>(
    '/api/v1/documents/:documentId/shares',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['documentId'],
          properties: { documentId: { type: 'string', format: 'uuid' } },
        },
        response: {
          200: shareListResponseSchema,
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
          shares: await shares.list(user.userId, request.params.documentId),
        }
      } catch (error) {
        if (error instanceof DocumentShareError) {
          return sendShareError(reply, error)
        }
        throw error
      }
    },
  )

  server.post<{ Body: CreateShareBody; Params: DocumentParams }>(
    '/api/v1/documents/:documentId/shares',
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
          required: ['role'],
          properties: {
            role: { type: 'string', enum: ['editor', 'viewer'] },
            expiresAt: {
              anyOf: [
                { type: 'string', format: 'date-time' },
                { type: 'null' },
              ],
            },
          },
        },
        response: {
          201: createdShareResponseSchema,
          400: errorResponseSchema,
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
        const created = await shares.create(user.userId, request.params.documentId, {
          role: request.body.role,
          expiresAt: request.body.expiresAt
            ? new Date(request.body.expiresAt)
            : null,
        })
        return reply.code(201).send(created)
      } catch (error) {
        if (error instanceof DocumentShareError) {
          return sendShareError(reply, error)
        }
        throw error
      }
    },
  )

  server.get<{ Params: ShareTokenParams }>(
    '/api/v1/shares/:shareToken',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['shareToken'],
          properties: {
            shareToken: { type: 'string', minLength: 32, maxLength: 128 },
          },
        },
        response: {
          200: resolvedShareResponseSchema,
          401: errorResponseSchema,
          404: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      const resolved = await shares.resolve(request.params.shareToken)

      if (!resolved) {
        return sendShareError(
          reply,
          new DocumentShareError(
            'DOCUMENT_SHARE_NOT_FOUND',
            '分享链接不存在或已过期。',
          ),
        )
      }

      return resolved
    },
  )
}
