import assert from 'node:assert/strict'

import {
  AuthEmailAlreadyRegisteredError,
  hashPassword,
  type AuthenticationService,
  verifyPassword,
} from '@weaveoffice/auth'
import { readDatabaseConfig } from '@weaveoffice/database'

import {
  parseApiServerPort,
  parseSecureCookies,
  readApiServerRuntimeConfig,
} from '../src/config.js'
import { createApiServer } from '../src/routes/index.js'

async function verify(): Promise<void> {
  const passwordHash = await hashPassword('correct horse battery staple')
  assert.equal(
    await verifyPassword('correct horse battery staple', passwordHash),
    true,
  )
  assert.equal(await verifyPassword('wrong password', passwordHash), false)
  assert.equal(await verifyPassword('wrong password', 'legacy-value'), false)

  assert.deepEqual(readApiServerRuntimeConfig({}), {
    host: '0.0.0.0',
    port: 3000,
    secureCookies: false,
  })
  assert.deepEqual(
    readApiServerRuntimeConfig({
      API_HOST: ' 127.0.0.1 ',
      API_PORT: '0',
      NODE_ENV: 'production',
    }),
    { host: '127.0.0.1', port: 0, secureCookies: true },
  )
  assert.equal(parseSecureCookies(' false ', 'production'), false)
  assert.equal(parseSecureCookies('TRUE', 'development'), true)
  assert.throws(
    () => parseSecureCookies('yes', 'production'),
    /SESSION_COOKIE_SECURE/,
  )
  assert.throws(() => parseApiServerPort('-1'), /between 0 and 65535/)
  assert.throws(() => parseApiServerPort('65536'), /between 0 and 65535/)
  assert.throws(() => parseApiServerPort('1.5'), /between 0 and 65535/)
  assert.deepEqual(
    readDatabaseConfig({
      DATABASE_POOL_MAX: '4',
      DATABASE_URL: 'mysql://user:password@127.0.0.1:3306/database',
    }),
    {
      database: 'database',
      host: '127.0.0.1',
      maxConnections: 4,
      password: 'password',
      port: 3306,
      user: 'user',
    },
  )
  assert.throws(() => readDatabaseConfig({}), /DATABASE_URL/)
  assert.throws(
    () => readDatabaseConfig({ DATABASE_URL: 'https://localhost/database' }),
    /mysql/,
  )
  assert.throws(
    () =>
      readDatabaseConfig({
        DATABASE_POOL_MAX: '0',
        DATABASE_URL: 'mysql://user@localhost/database',
      }),
    /DATABASE_POOL_MAX/,
  )

  const server = createApiServer()

  try {
    const healthResponse = await server.inject({
      method: 'GET',
      url: '/health',
    })
    assert.equal(healthResponse.statusCode, 200)
    assert.deepEqual(healthResponse.json(), {
      status: 'ok',
      service: 'weave-office-api',
    })

    const readinessResponse = await server.inject({
      method: 'GET',
      url: '/ready',
    })
    assert.equal(readinessResponse.statusCode, 503)
    assert.deepEqual(readinessResponse.json(), {
      status: 'not_ready',
      service: 'weave-office-api',
      dependencies: { database: 'not_configured' },
    })

    const apiStatusResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/status',
    })
    assert.equal(apiStatusResponse.statusCode, 200)
    assert.deepEqual(apiStatusResponse.json(), {
      status: 'ok',
      service: 'weave-office-api',
      apiVersion: 'v1',
    })

    const notFoundResponse = await server.inject({
      method: 'GET',
      url: '/api/v1/unknown',
    })
    assert.equal(notFoundResponse.statusCode, 404)
  } finally {
    await server.close()
  }

  let healthyDatabaseCloseCount = 0
  const databaseReadyServer = createApiServer({
    database: {
      async check() {},
      async close() {
        healthyDatabaseCloseCount += 1
      },
    },
  })

  try {
    const readinessResponse = await databaseReadyServer.inject({
      method: 'GET',
      url: '/ready',
    })
    assert.equal(readinessResponse.statusCode, 200)
    assert.deepEqual(readinessResponse.json(), {
      status: 'ready',
      service: 'weave-office-api',
      dependencies: { database: 'connected' },
    })
  } finally {
    await databaseReadyServer.close()
  }
  assert.equal(healthyDatabaseCloseCount, 1)

  let unavailableDatabaseCloseCount = 0
  const databaseUnavailableServer = createApiServer({
    database: {
      async check() {
        throw new Error('Injected database outage.')
      },
      async close() {
        unavailableDatabaseCloseCount += 1
      },
    },
  })

  try {
    const readinessResponse = await databaseUnavailableServer.inject({
      method: 'GET',
      url: '/ready',
    })
    assert.equal(readinessResponse.statusCode, 503)
    assert.deepEqual(readinessResponse.json(), {
      status: 'not_ready',
      service: 'weave-office-api',
      dependencies: { database: 'unavailable' },
    })
  } finally {
    await databaseUnavailableServer.close()
  }
  assert.equal(unavailableDatabaseCloseCount, 1)

  const user = {
    id: '5a40f094-7c9a-4b52-bc45-33ce29fbce8c',
    displayName: 'API User',
    email: 'api@example.test',
  }
  const validToken = 'valid-session-token'
  let logoutToken: string | null = null
  const authentication: AuthenticationService = {
    async register(input) {
      if (input.email === 'existing@example.test') {
        throw new AuthEmailAlreadyRegisteredError()
      }

      return {
        expiresAt: new Date('2030-01-01T00:00:00.000Z'),
        token: validToken,
        user,
      }
    },
    async login(email, password) {
      return email === user.email && password === 'valid-password'
        ? {
            expiresAt: new Date('2030-01-01T00:00:00.000Z'),
            token: validToken,
            user,
          }
        : null
    },
    async authenticate(token) {
      return token === validToken ? user : null
    },
    async authorizeDocument(token, collaborationKey) {
      return token === validToken && collaborationKey === 'demo'
        ? {
            document: {
              id: user.id,
              title: 'API Test Document',
              type: 'spreadsheet',
            },
            role: 'viewer',
            user,
          }
        : null
    },
    async logout(token) {
      logoutToken = token
    },
  }
  const authServer = createApiServer({ authentication })

  try {
    const invalidLogin = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: user.email, password: 'invalid-password' },
    })
    assert.equal(invalidLogin.statusCode, 401)
    assert.equal(invalidLogin.json().error.code, 'INVALID_CREDENTIALS')
    assert.equal(
      invalidLogin.json().error.message,
      '邮箱或密码不正确，请重新输入。',
    )

    const login = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: user.email, password: 'valid-password' },
    })
    assert.equal(login.statusCode, 200)
    assert.deepEqual(login.json(), { user })
    const sessionCookie = login.headers['set-cookie']
    assert.equal(typeof sessionCookie, 'string')
    assert.match(sessionCookie as string, /HttpOnly/)
    assert.match(sessionCookie as string, /SameSite=Lax/)
    assert.doesNotMatch(sessionCookie as string, /Secure/)
    const cookieHeader = (sessionCookie as string).split(';')[0]

    const currentUser = await authServer.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: cookieHeader },
    })
    assert.equal(currentUser.statusCode, 200)
    assert.deepEqual(currentUser.json(), { user })

    const unauthenticatedUser = await authServer.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
    })
    assert.equal(unauthenticatedUser.statusCode, 401)

    const access = await authServer.inject({
      method: 'GET',
      url: '/api/v1/documents/demo/access',
      headers: { cookie: cookieHeader },
    })
    assert.equal(access.statusCode, 200)
    assert.deepEqual(access.json(), {
      document: {
        id: user.id,
        title: 'API Test Document',
        type: 'spreadsheet',
      },
      role: 'viewer',
      user,
    })

    const deniedAccess = await authServer.inject({
      method: 'GET',
      url: '/api/v1/documents/private/access',
      headers: { cookie: cookieHeader },
    })
    assert.equal(deniedAccess.statusCode, 403)
    assert.deepEqual(deniedAccess.json().error, {
      code: 'DOCUMENT_ACCESS_DENIED',
      message: '文档已被删除、移入回收站，或你没有访问权限。',
    })

    const registration = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        displayName: 'New User',
        email: 'new@example.test',
        password: 'valid-password',
      },
    })
    assert.equal(registration.statusCode, 201)

    const duplicateRegistration = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        displayName: 'Existing User',
        email: 'existing@example.test',
        password: 'valid-password',
      },
    })
    assert.equal(duplicateRegistration.statusCode, 409)

    const logout = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: cookieHeader },
    })
    assert.equal(logout.statusCode, 204)
    assert.equal(logoutToken, validToken)
    assert.match(logout.headers['set-cookie'] as string, /Max-Age=0/)
  } finally {
    await authServer.close()
  }

  console.log(
    'API verification passed: runtime configuration, readiness, password hashing, cookie sessions, auth routes, document access, response schemas, and cleanup.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
