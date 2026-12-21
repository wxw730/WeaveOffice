import assert from 'node:assert/strict'

import {
  AuthUserIdAlreadyRegisteredError,
  hashPassword,
  type AuthenticationService,
  verifyPassword,
} from '@weaveoffice/auth'
import { readDatabaseConfig } from '@weaveoffice/database'
import type { DocumentVersionService } from '@weaveoffice/document-versions'
import type { FileService, UploadedFile } from '@weaveoffice/files'
import { readOptionalObjectStorageConfig } from '@weaveoffice/object-storage'
import type { SpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import * as Y from 'yjs'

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
    authenticationMode: 'local',
    decryptGdtUserId: undefined,
    hostSessionTtlMs: 2_592_000_000,
    sessionCleanupIntervalMs: 600_000,
    sessionCleanupBatchSize: 500,
    collaborationInternalToken: 'weaveoffice-local-internal-token',
    collaborationInternalUrl: 'http://127.0.0.1:1234',
    collaborationShards: [],
    host: '0.0.0.0',
    port: 3000,
    secureCookies: false,
  })
  assert.deepEqual(
    readApiServerRuntimeConfig({
      API_HOST: ' 127.0.0.1 ',
      API_PORT: '0',
      COLLABORATION_INTERNAL_TOKEN: 'production-internal-token',
      COLLABORATION_INTERNAL_URL: 'http://collaboration:1234/',
      NODE_ENV: 'production',
    }),
    {
      authenticationMode: 'local',
      decryptGdtUserId: undefined,
      hostSessionTtlMs: 2_592_000_000,
      sessionCleanupIntervalMs: 600_000,
      sessionCleanupBatchSize: 500,
      collaborationInternalToken: 'production-internal-token',
      collaborationInternalUrl: 'http://collaboration:1234',
      collaborationShards: [],
      host: '127.0.0.1',
      port: 0,
      secureCookies: true,
    },
  )
  assert.throws(
    () => readApiServerRuntimeConfig({ NODE_ENV: 'production' }),
    /COLLABORATION_INTERNAL_TOKEN/,
  )
  assert.equal(parseSecureCookies(' false ', 'production'), false)
  assert.equal(parseSecureCookies('TRUE', 'development'), true)
  assert.throws(
    () => parseSecureCookies('yes', 'production'),
    /SESSION_COOKIE_SECURE/,
  )
  assert.equal(readOptionalObjectStorageConfig({}), null)
  assert.deepEqual(
    readOptionalObjectStorageConfig({
      OBJECT_STORAGE_ACCESS_KEY: 'local-access-key',
      OBJECT_STORAGE_BUCKET: 'weaveoffice',
      OBJECT_STORAGE_ENABLED: 'true',
      OBJECT_STORAGE_ENDPOINT: 'http://127.0.0.1:9000/',
      OBJECT_STORAGE_FORCE_PATH_STYLE: 'false',
      OBJECT_STORAGE_REGION: 'ap-shanghai',
      OBJECT_STORAGE_SECRET_KEY: 'local-secret-key',
    }),
    {
      accessKeyId: 'local-access-key',
      bucket: 'weaveoffice',
      connectionTimeoutMs: 10000,
      endpoint: 'http://127.0.0.1:9000',
      forcePathStyle: false,
      region: 'ap-shanghai',
      requestTimeoutMs: 120000,
      secretAccessKey: 'local-secret-key',
    },
  )
  assert.throws(
    () =>
      readOptionalObjectStorageConfig({
        OBJECT_STORAGE_ENABLED: 'true',
      }),
    /OBJECT_STORAGE_ACCESS_KEY/,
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
      dependencies: {
        database: 'not_configured',
        objectStorage: 'not_configured',
      },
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
      dependencies: {
        database: 'connected',
        objectStorage: 'not_configured',
      },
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
      dependencies: {
        database: 'unavailable',
        objectStorage: 'not_configured',
      },
    })
  } finally {
    await databaseUnavailableServer.close()
  }
  assert.equal(unavailableDatabaseCloseCount, 1)

  let objectStorageCloseCount = 0
  const objectStorageReadyServer = createApiServer({
    database: {
      async check() {},
      async close() {},
    },
    objectStorage: {
      async check() {},
      async close() {
        objectStorageCloseCount += 1
      },
    },
  })

  try {
    const readinessResponse = await objectStorageReadyServer.inject({
      method: 'GET',
      url: '/ready',
    })
    assert.equal(readinessResponse.statusCode, 200)
    assert.deepEqual(readinessResponse.json(), {
      status: 'ready',
      service: 'weave-office-api',
      dependencies: {
        database: 'connected',
        objectStorage: 'connected',
      },
    })
  } finally {
    await objectStorageReadyServer.close()
  }
  assert.equal(objectStorageCloseCount, 1)

  const objectStorageUnavailableServer = createApiServer({
    database: {
      async check() {},
      async close() {},
    },
    objectStorage: {
      async check() {
        throw new Error('Injected object storage outage.')
      },
      async close() {},
    },
  })

  try {
    const readinessResponse = await objectStorageUnavailableServer.inject({
      method: 'GET',
      url: '/ready',
    })
    assert.equal(readinessResponse.statusCode, 503)
    assert.deepEqual(readinessResponse.json(), {
      status: 'not_ready',
      service: 'weave-office-api',
      dependencies: {
        database: 'connected',
        objectStorage: 'unavailable',
      },
    })
  } finally {
    await objectStorageUnavailableServer.close()
  }

  const user = {
    userId: 'api-user',
    userName: 'API User',
  }
  const validToken = 'valid-session-token'
  let logoutToken: string | null = null
  const authentication: AuthenticationService = {
    async register(input) {
      if (input.userId === 'existing-user') {
        throw new AuthUserIdAlreadyRegisteredError()
      }

      return {
        expiresAt: new Date('2030-01-01T00:00:00.000Z'),
        token: validToken,
        user,
      }
    },
    async login(userId, password) {
      return userId === user.userId && password === 'valid-password'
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
      return token === validToken &&
        ['demo', 'demo-editor', 'demo-owner'].includes(collaborationKey)
        ? {
            document: {
              collaborationGeneration: 1,
              id: user.userId,
              title: 'API Test Document',
              type: 'spreadsheet',
            },
            role:
              collaborationKey === 'demo-owner'
                ? 'owner'
                : collaborationKey === 'demo-editor'
                  ? 'editor'
                  : 'viewer',
            user,
          }
        : null
    },
    async logout(token) {
      logoutToken = token
    },
  }
  const storedFileBody = Buffer.from([0x89, 0x50, 0x4e, 0x47])
  const storedFile: UploadedFile = {
    bucket: 'weaveoffice',
    byteSize: storedFileBody.byteLength,
    contentType: 'image/png',
    createdAt: new Date('2026-09-10T00:00:00.000Z'),
    deletedAt: null,
    documentId: user.userId,
    etag: 'api-test-etag',
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    objectKey: 'documents/api/image/api-test.png',
    originalName: '测试图片.png',
    ownerId: user.userId,
    purpose: 'image',
    sha256: 'b'.repeat(64),
    status: 'ready',
    updatedAt: new Date('2026-09-10T00:00:00.000Z'),
  }
  let uploadedFileOwnerId: string | null = null
  const files: FileService = {
    async prepareDocumentDownload(fileId, collaborationKey) {
      assert.equal(fileId, storedFile.id)
      assert.equal(collaborationKey, 'demo')
      return { file: storedFile, publicImage: true,
        download: () => files.download(fileId, user.userId) }
    },
    async download(fileId, documentId) {
      assert.equal(fileId, storedFile.id)
      assert.equal(documentId, user.userId)
      return { body: storedFileBody, file: storedFile }
    },
    async remove() {},
    async upload(input) {
      uploadedFileOwnerId = input.ownerId
      assert.equal(input.documentId, user.userId)
      assert.equal(input.originalName, '测试图片.png')
      assert.equal(input.purpose, 'image')
      return storedFile
    },
  }
  let exportResolvedImageBytes = 0
  const spreadsheetExporter: SpreadsheetExporter = {
    async exportXlsx(collaborationKey, options) {
      assert.equal(collaborationKey, 'demo')
      assert.deepEqual(options?.readAccess, {
        currentUserId: user.userId,
        isOwner: false,
      })
      const resolved = await options?.resolveImage?.(
        `weaveoffice-file://${storedFile.id}/image.png`,
      )
      exportResolvedImageBytes = resolved?.bytes.byteLength ?? 0
      assert.equal(resolved?.contentType, 'image/png')
      return { data: new Uint8Array([0x50, 0x4b]), warnings: [] }
    },
  }
  const versionDocument = new Y.Doc()
  versionDocument.getMap('collaborationMeta').set('schemaVersion', 1)
  versionDocument.getMap<Y.Map<unknown>>('sheets').set('sheet-1', new Y.Map())
  const versionSnapshot = Y.encodeStateAsUpdate(versionDocument)
  versionDocument.destroy()
  const testVersion = {
    byteSize: versionSnapshot.byteLength,
    createdAt: new Date('2026-09-12T01:02:03.000Z'),
    createdBy: { userId: user.userId, userName: user.userName },
    documentId: user.userId,
    id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  }
  let createdVersionCount = 0
  let deletedVersionCount = 0
  let restoredVersionCount = 0
  const versions: DocumentVersionService = {
    async create(input) {
      assert.equal(input.createdBy, user.userId)
      assert.equal(input.documentId, user.userId)
      assert.deepEqual(input.snapshot, versionSnapshot)
      createdVersionCount += 1
      return testVersion
    },
    async delete(documentId, versionId) {
      assert.equal(documentId, user.userId)
      assert.equal(versionId, testVersion.id)
      deletedVersionCount += 1
    },
    async get(documentId, versionId) {
      assert.equal(documentId, user.userId)
      assert.equal(versionId, testVersion.id)
      return { snapshot: versionSnapshot, version: testVersion }
    },
    async list(documentId) {
      assert.equal(documentId, user.userId)
      return [testVersion]
    },
  }
  const authServer = createApiServer({
    authentication,
    files,
    spreadsheetExporter,
    versionRestorer: {
      async restore(collaborationKey, snapshot) {
        assert.equal(collaborationKey, 'demo-owner')
        assert.deepEqual(snapshot, versionSnapshot)
        restoredVersionCount += 1
        return 2
      },
    },
    versions,
  })

  try {
    const invalidLogin = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { userId: user.userId, password: 'invalid-password' },
    })
    assert.equal(invalidLogin.statusCode, 401)
    assert.equal(invalidLogin.json().error.code, 'INVALID_CREDENTIALS')
    assert.equal(
      invalidLogin.json().error.message,
      '工号或密码不正确，请重新输入。',
    )

    const login = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { userId: user.userId, password: 'valid-password' },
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

    const spreadsheetExport = await authServer.inject({
      method: 'GET',
      url: '/api/v1/documents/demo/export/xlsx',
      headers: { cookie: cookieHeader },
    })
    assert.equal(spreadsheetExport.statusCode, 200)
    assert.deepEqual(spreadsheetExport.rawPayload, Buffer.from([0x50, 0x4b]))
    assert.equal(exportResolvedImageBytes, storedFileBody.byteLength)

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
        collaborationGeneration: 1,
        id: user.userId,
        title: 'API Test Document',
        type: 'spreadsheet',
      },
      role: 'viewer',
      user,
    })

    const unauthenticatedUpload = await authServer.inject({
      method: 'POST',
      url: '/api/v1/documents/demo-editor/files?fileName=test.png&purpose=image',
      headers: { 'content-type': 'image/png' },
      payload: storedFileBody,
    })
    assert.equal(unauthenticatedUpload.statusCode, 401)

    const viewerUpload = await authServer.inject({
      method: 'POST',
      url: '/api/v1/documents/demo/files?fileName=test.png&purpose=image',
      headers: { cookie: cookieHeader, 'content-type': 'image/png' },
      payload: storedFileBody,
    })
    assert.equal(viewerUpload.statusCode, 403)
    assert.equal(viewerUpload.json().error.code, 'FILE_ACCESS_DENIED')

    const unsupportedUpload = await authServer.inject({
      method: 'POST',
      url: '/api/v1/documents/demo-editor/files?fileName=test.svg&purpose=image',
      headers: { cookie: cookieHeader, 'content-type': 'image/svg+xml' },
      payload: '<svg></svg>',
    })
    assert.equal(unsupportedUpload.statusCode, 415)

    const upload = await authServer.inject({
      method: 'POST',
      url: '/api/v1/documents/demo-editor/files?fileName=%E6%B5%8B%E8%AF%95%E5%9B%BE%E7%89%87.png&purpose=image',
      headers: { cookie: cookieHeader, 'content-type': 'image/png' },
      payload: storedFileBody,
    })
    assert.equal(upload.statusCode, 201)
    assert.equal(upload.json().file.id, storedFile.id)
    assert.equal(uploadedFileOwnerId, user.userId)

    const download = await authServer.inject({
      method: 'GET',
      url: `/api/v1/documents/demo/files/${storedFile.id}`,
      headers: { cookie: cookieHeader },
    })
    assert.equal(download.statusCode, 200)
    assert.deepEqual(download.rawPayload, storedFileBody)
    assert.equal(download.headers['content-type'], 'image/png')
    assert.match(download.headers['content-disposition'] ?? '', /^inline;/u)
    assert.equal(download.headers['x-content-type-options'], 'nosniff')

    const viewerVersionCreate = await authServer.inject({
      method: 'POST',
      url: '/api/v1/documents/demo/versions',
      headers: {
        cookie: cookieHeader,
        'content-type': 'application/vnd.weaveoffice.yjs-update',
      },
      payload: Buffer.from(versionSnapshot),
    })
    assert.equal(viewerVersionCreate.statusCode, 403)

    const editorVersionCreate = await authServer.inject({
      method: 'POST',
      url: '/api/v1/documents/demo-editor/versions',
      headers: {
        cookie: cookieHeader,
        'content-type': 'application/vnd.weaveoffice.yjs-update',
      },
      payload: Buffer.from(versionSnapshot),
    })
    assert.equal(editorVersionCreate.statusCode, 201)
    assert.equal(editorVersionCreate.json().version.id, testVersion.id)
    assert.equal(createdVersionCount, 1)

    const versionList = await authServer.inject({
      method: 'GET',
      url: '/api/v1/documents/demo/versions',
      headers: { cookie: cookieHeader },
    })
    assert.equal(versionList.statusCode, 200)
    assert.deepEqual(versionList.json().versions, [
      {
        ...testVersion,
        createdAt: testVersion.createdAt.toISOString(),
      },
    ])

    const versionContent = await authServer.inject({
      method: 'GET',
      url: `/api/v1/documents/demo/versions/${testVersion.id}/content`,
      headers: { cookie: cookieHeader },
    })
    assert.equal(versionContent.statusCode, 200)
    assert.deepEqual(versionContent.rawPayload, Buffer.from(versionSnapshot))

    const editorRestore = await authServer.inject({
      method: 'POST',
      url: `/api/v1/documents/demo-editor/versions/${testVersion.id}/restore`,
      headers: { cookie: cookieHeader },
    })
    assert.equal(editorRestore.statusCode, 403)
    const ownerRestore = await authServer.inject({
      method: 'POST',
      url: `/api/v1/documents/demo-owner/versions/${testVersion.id}/restore`,
      headers: { cookie: cookieHeader },
    })
    assert.equal(ownerRestore.statusCode, 200)
    assert.deepEqual(ownerRestore.json(), { collaborationGeneration: 2 })
    assert.equal(restoredVersionCount, 1)

    const editorDelete = await authServer.inject({
      method: 'DELETE',
      url: `/api/v1/documents/demo-editor/versions/${testVersion.id}`,
      headers: { cookie: cookieHeader },
    })
    assert.equal(editorDelete.statusCode, 403)
    const ownerDelete = await authServer.inject({
      method: 'DELETE',
      url: `/api/v1/documents/demo-owner/versions/${testVersion.id}`,
      headers: { cookie: cookieHeader },
    })
    assert.equal(ownerDelete.statusCode, 204)
    assert.equal(deletedVersionCount, 1)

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
        userId: 'new-user',
        userName: 'New User',
        password: 'valid-password',
      },
    })
    assert.equal(registration.statusCode, 201)

    const duplicateRegistration = await authServer.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: {
        userId: 'existing-user',
        userName: 'Existing User',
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
    'API verification passed: runtime configuration, readiness, password hashing, cookie sessions, auth routes, document/file access, response schemas, and cleanup.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
