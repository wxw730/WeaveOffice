import type { ApiReply, ApiRequest, ApiServer } from './api-server.js'

import {
  AuthUserIdAlreadyRegisteredError,
  createExpiredSessionCookie,
  createSessionCookie,
  GdtTokenDecryptionError,
  MAX_GDT_TOKEN_LENGTH,
  readSessionToken,
  hashSessionToken,
  type AuthenticatedUser,
  type AuthenticationService,
  type AuthenticationMode,
  type HostLoginService,
} from '@weaveoffice/auth'
import type { CollaborationAccessRefresher } from '../collaboration-admin-client.js'
import { notifyCollaborationAccess } from './notify-collaboration-access.js'

interface LoginBody {
  userId: string
  password: string
}

interface RegisterBody extends LoginBody {
  userName: string
}

interface DocumentAccessParams {
  collaborationKey: string
}

interface DocumentAccessQuery {
  shareToken?: string
}

const userSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['userId', 'userName'],
  properties: {
    userId: { type: 'string', minLength: 1, maxLength: 36 },
    userName: { type: 'string', minLength: 1, maxLength: 120 },
  },
} as const

const authResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['user'],
  properties: { user: userSchema },
} as const

const gdtAuthResponseSchema = {
  ...authResponseSchema,
  required: ['user', 'sessionToken'],
  properties: {
    ...authResponseSchema.properties,
    sessionToken: { type: 'string', minLength: 1 },
  },
} as const

const documentAccessResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['document', 'role', 'user'],
  properties: {
    document: {
      type: 'object',
      additionalProperties: false,
      required: ['collaborationGeneration', 'id', 'title', 'type'],
      properties: {
        collaborationGeneration: { type: 'integer', minimum: 1 },
        id: { type: 'string', format: 'uuid' },
        title: { type: 'string' },
        type: { type: 'string', enum: ['spreadsheet', 'document'] },
      },
    },
    role: { type: 'string', enum: ['owner', 'editor', 'viewer'] },
    user: userSchema,
  },
} as const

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

const loginBodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['userId', 'password'],
  properties: {
    userId: {
      type: 'string',
      minLength: 1,
      maxLength: 36,
      pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$',
    },
    password: { type: 'string', minLength: 8, maxLength: 128 },
  },
} as const

const registerBodySchema = {
  ...loginBodySchema,
  required: ['userId', 'password', 'userName'],
  properties: {
    ...loginBodySchema.properties,
    userName: {
      type: 'string',
      minLength: 1,
      maxLength: 120,
      pattern: '.*\\S.*',
    },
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

function setSessionCookie(
  reply: ApiReply,
  grant: { expiresAt: Date; token: string },
  secureCookies: boolean,
): void {
  reply.header(
    'set-cookie',
    createSessionCookie(grant.token, grant.expiresAt, secureCookies),
  )
}

async function authenticateRequest(
  request: ApiRequest,
  authentication: AuthenticationService,
): Promise<AuthenticatedUser | null> {
  const token = readSessionToken(request.headers.cookie)

  return token ? authentication.authenticate(token) : null
}

export interface RegisterAuthRoutesOptions {
  authenticationMode?: AuthenticationMode
  hostLogin?: HostLoginService
  decryptGdtUserId?: (token: string) => string
  accessRefresher?: CollaborationAccessRefresher
  authentication: AuthenticationService
  secureCookies: boolean
}

export function registerAuthRoutes(
  server: ApiServer,
  options: RegisterAuthRoutesOptions,
): void {
  const { authentication, secureCookies } = options
  const mode = options.authenticationMode ?? 'local'

  // Public UI capabilities only. Never expose credentials or deployment secrets.
  server.get('/api/v1/auth/config', { schema: { response: { 200: {
    type: 'object', additionalProperties: false, required: ['mode'],
    properties: { mode: { type: 'string', enum: ['local', 'host', 'hybrid'] } },
  } } } }, async (_request, reply) => {
    reply.header('cache-control', 'no-store')
    return { mode }
  })

  if (mode !== 'host') {
    server.post<{ Body: RegisterBody }>(
      '/api/v1/auth/register',
      {
        schema: {
          body: registerBodySchema,
          response: {
            201: authResponseSchema,
            409: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        try {
          const grant = await authentication.register(request.body)
          setSessionCookie(reply, grant, secureCookies)
          return reply.code(201).send({ user: grant.user })
        } catch (error) {
          if (error instanceof AuthUserIdAlreadyRegisteredError) {
            return reply.code(409).send({
              error: {
                code: 'USER_ID_ALREADY_REGISTERED',
                message: '该工号已注册，请直接登录或更换工号。',
              },
            })
          }

          throw error
        }
      },
    )

    server.post<{ Body: LoginBody }>(
      '/api/v1/auth/login',
      {
        schema: {
          body: loginBodySchema,
          response: {
            200: authResponseSchema,
            401: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const grant = await authentication.login(
          request.body.userId,
          request.body.password,
        )

        if (!grant) {
          return reply.code(401).send({
            error: {
              code: 'INVALID_CREDENTIALS',
              message: '工号或密码不正确，请重新输入。',
            },
          })
        }

        setSessionCookie(reply, grant, secureCookies)
        return { user: grant.user }
      },
    )
  }

  if (mode !== 'local' && options.hostLogin) {
    const hostLogin = options.hostLogin
    async function completeHostLogin(
      userId: string,
      currentToken: string | null,
      reply: ApiReply,
      includeSessionToken = false,
    ) {
      reply.header('cache-control', 'no-store')
      const grant = await hostLogin.login(userId, currentToken)
      if (!grant) return reply.code(401).send({ error: {
        code: 'HOST_USER_UNAVAILABLE', message: '宿主用户不存在或已停用。',
      } })
      if (grant.revokedSessionTokenHash && options.accessRefresher) {
        try {
          await options.accessRefresher.refresh({ sessionTokenHash: grant.revokedSessionTokenHash })
        } catch {
          // Keep the original cookie so a retry can re-notify the revoked hash.
          // Do not leave a fresh, undisclosed session behind on normal failures.
          try { await authentication.logout(grant.token) } catch {
            server.log.error(null, 'Failed to discard an unissued host session; it will expire normally.')
          }
          server.log.error(null, 'Host session switch committed, but collaboration refresh failed.')
          return reply.code(503).send({ error: {
            code: 'HOST_SESSION_SWITCH_REFRESH_FAILED',
            message: '旧会话已撤销，但协作连接更新未完成。请重试宿主登录；若仍失败请联系管理员。',
          } })
        }
      }
      setSessionCookie(reply, grant, secureCookies)
      return includeSessionToken
        ? { user: grant.user, sessionToken: grant.token }
        : { user: grant.user }
    }

    server.post<{ Body: { userId: string } }>(
      '/api/v1/auth/host-login',
      { schema: {
        body: { type: 'object', additionalProperties: false, required: ['userId'],
          properties: { userId: loginBodySchema.properties.userId } },
        response: { 200: authResponseSchema, 401: errorResponseSchema, 503: errorResponseSchema },
      } },
      async (request, reply) => {
        return completeHostLogin(request.body.userId, readSessionToken(request.headers.cookie), reply)
      },
    )

    server.post<{ Body: { token: string } }>(
      '/api/v1/auth/gdt-login',
      { schema: {
        body: { type: 'object', additionalProperties: false, required: ['token'],
          properties: { token: { type: 'string', minLength: 1, maxLength: MAX_GDT_TOKEN_LENGTH } } },
        response: { 200: gdtAuthResponseSchema, 401: errorResponseSchema, 503: errorResponseSchema },
      } },
      async (request, reply) => {
        reply.header('cache-control', 'no-store')
        if (!options.decryptGdtUserId) {
          return reply.code(503).send({ error: {
            code: 'GDT_LOGIN_NOT_CONFIGURED', message: '当前环境未配置 GDT 登录。',
          } })
        }
        let userId: string
        try {
          userId = options.decryptGdtUserId(request.body.token)
        } catch (error) {
          if (error instanceof GdtTokenDecryptionError) {
            return reply.code(401).send({ error: {
              code: 'GDT_TOKEN_INVALID', message: '登录凭证无效，请重新从宿主进入。',
            } })
          }
          throw error
        }
        return completeHostLogin(userId, readSessionToken(request.headers.cookie), reply, true)
      },
    )
  }

  server.get(
    '/api/v1/auth/me',
    {
      schema: {
        response: {
          200: authResponseSchema,
          401: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)

      return user ? { user } : sendAuthenticationRequired(reply)
    },
  )

  server.get<{ Params: DocumentAccessParams; Querystring: DocumentAccessQuery }>(
    '/api/v1/documents/:collaborationKey/access',
    {
      schema: {
        params: {
          type: 'object',
          additionalProperties: false,
          required: ['collaborationKey'],
          properties: {
            collaborationKey: {
              type: 'string',
              minLength: 1,
              maxLength: 128,
            },
          },
        },
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            shareToken: {
              type: 'string',
              minLength: 32,
              maxLength: 128,
            },
          },
        },
        response: {
          200: documentAccessResponseSchema,
          401: errorResponseSchema,
          403: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const token = readSessionToken(request.headers.cookie)

      if (!token || !(await authentication.authenticate(token))) {
        return sendAuthenticationRequired(reply)
      }

      const access = await authentication.authorizeDocument(
        token,
        request.params.collaborationKey,
        request.query.shareToken,
      )

      if (!access) {
        return reply.code(403).send({
          error: {
            code: 'DOCUMENT_ACCESS_DENIED',
            message: '文档已被删除、移入回收站，或你没有访问权限。',
          },
        })
      }

      // Expiry is internal authorization metadata, not part of the public API.
      return { document: access.document, role: access.role, user: access.user }
    },
  )

  server.post(
    '/api/v1/auth/logout',
    {
      schema: {
        response: {
          204: { type: 'null' },
        },
      },
    },
    async (request, reply) => {
      const token = readSessionToken(request.headers.cookie)

      if (token) {
        await authentication.logout(token)
      }

      reply.header('set-cookie', createExpiredSessionCookie(secureCookies))
      if (token && !await notifyCollaborationAccess(server, reply, options.accessRefresher, {
        sessionTokenHash: hashSessionToken(token),
      })) return reply
      return reply.code(204).send()
    },
  )
}
