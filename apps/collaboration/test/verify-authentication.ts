import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import {
  AuthUserIdAlreadyRegisteredError,
  createMySqlAuthenticationService,
  SESSION_COOKIE_NAME,
  type AuthenticationGrant,
} from '@weaveoffice/auth'
import {
  createMySqlCollaborationPersistence,
  createObjectStorageCollaborationSnapshotStore,
} from '@weaveoffice/collaboration-core'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createCollaborationRoomName } from '@weaveoffice/shared'
import { createMySqlDocumentShareService } from '@weaveoffice/sharing'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'

import { createCollaborationServer } from '../src/main.js'
import { createSessionDocumentAuthorizer } from '../src/session-document-authorizer.js'

const VERIFY_TIMEOUT_MS = 5_000

interface TestClient {
  document: Y.Doc
  provider: WebsocketProvider
}

function createAuthenticatedWebSocketPolyfill(
  token: string,
): typeof globalThis.WebSocket {
  class AuthenticatedWebSocket extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols ?? [], {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
      })
    }
  }

  return AuthenticatedWebSocket as unknown as typeof globalThis.WebSocket
}

function createClient(
  serverUrl: string,
  collaborationKey: string,
  token: string,
  shareToken?: string,
): TestClient {
  const document = new Y.Doc()
  const provider = new WebsocketProvider(
    serverUrl,
    createCollaborationRoomName(collaborationKey),
    document,
    {
      WebSocketPolyfill: createAuthenticatedWebSocketPolyfill(token),
      disableBc: true,
      params: shareToken
        ? { generation: '1', shareToken }
        : { generation: '1' },
    },
  )

  return { document, provider }
}

function waitForSync(provider: WebsocketProvider): Promise<void> {
  if (provider.synced) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for authenticated document sync.'))
    }, VERIFY_TIMEOUT_MS)
    const handleSync = (synced: boolean): void => {
      if (synced) {
        cleanup()
        resolve()
      }
    }
    const cleanup = (): void => {
      clearTimeout(timeout)
      provider.off('sync', handleSync)
    }

    provider.on('sync', handleSync)
  })
}

function waitForValue(
  document: Y.Doc,
  expectedValue: string,
): Promise<void> {
  const values = document.getMap<string>('authentication')

  if (values.get('value') === expectedValue) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for value: ${expectedValue}`))
    }, VERIFY_TIMEOUT_MS)
    const handleChange = (): void => {
      if (values.get('value') === expectedValue) {
        cleanup()
        resolve()
      }
    }
    const cleanup = (): void => {
      clearTimeout(timeout)
      values.unobserve(handleChange)
    }

    values.observe(handleChange)
  })
}

function expectRejectedUpgrade(
  url: string,
  token?: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const websocket = new WebSocket(url, {
      headers: token
        ? { Cookie: `${SESSION_COOKIE_NAME}=${token}` }
        : undefined,
    })
    const timeout = setTimeout(() => {
      cleanup()
      websocket.terminate()
      reject(new Error('Timed out waiting for rejected authenticated upgrade.'))
    }, VERIFY_TIMEOUT_MS)
    const cleanup = (): void => {
      clearTimeout(timeout)
      websocket.removeAllListeners()
    }

    websocket.once('unexpected-response', (_request, response) => {
      const statusCode = response.statusCode ?? 0
      response.resume()
      cleanup()
      resolve(statusCode)
    })
    websocket.once('open', () => {
      cleanup()
      websocket.terminate()
      reject(new Error('Authenticated WebSocket upgrade unexpectedly succeeded.'))
    })
    websocket.once('error', (error) => {
      cleanup()
      reject(error)
    })
  })
}

function destroyClient(client: TestClient): void {
  client.provider.destroy()
  client.document.destroy()
}

async function registerTestUser(
  suffix: string,
  label: string,
  authentication: ReturnType<typeof createMySqlAuthenticationService>,
): Promise<AuthenticationGrant> {
  return authentication.register({
    userName: `${label} Authentication User`,
    userId: `${label}-${suffix}`,
    password: 'verification-password',
  })
}

async function verify(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const storageConfig = readOptionalObjectStorageConfig()
  if (!storageConfig) {
    await database.close()
    throw new Error('Object storage is required for authentication verification.')
  }
  const objectStorage = createS3ObjectStorage(storageConfig)
  const snapshots = createObjectStorageCollaborationSnapshotStore(objectStorage)
  const authentication = createMySqlAuthenticationService(database)
  const shares = createMySqlDocumentShareService(database)
  const suffix = randomUUID().slice(0, 8)
  const collaborationKey = `auth-${suffix}`
  let server: ReturnType<typeof createCollaborationServer> | null = null
  const clients = new Set<TestClient>()
  const userIds: string[] = []

  try {
    const owner = await registerTestUser(suffix, 'owner', authentication)
    const viewer = await registerTestUser(suffix, 'viewer', authentication)
    const outsider = await registerTestUser(suffix, 'outsider', authentication)
    userIds.push(owner.user.userId, viewer.user.userId, outsider.user.userId)

    await assert.rejects(
      authentication.register({
        userName: 'Duplicate Owner',
        userId: owner.user.userId,
        password: 'verification-password',
      }),
      AuthUserIdAlreadyRegisteredError,
    )
    assert.equal(
      await authentication.login(owner.user.userId, 'incorrect-password'),
      null,
    )
    const ownerLogin = await authentication.login(
      owner.user.userId,
      'verification-password',
    )
    assert.ok(ownerLogin)
    assert.deepEqual(await authentication.authenticate(ownerLogin.token), owner.user)

    const documentId = randomUUID()
    await database.execute(
      `insert into documents (id, owner_id, collaboration_key, title)
       values (?, ?, ?, ?)`,
      [documentId, owner.user.userId, collaborationKey, 'Authentication Verification'],
    )
    await database.execute(
      `insert into document_members (document_id, user_id, role)
       values (?, ?, 'owner'), (?, ?, 'viewer')`,
      [documentId, owner.user.userId, documentId, viewer.user.userId],
    )
    const viewerShare = await shares.create(owner.user.userId, documentId, {
      role: 'viewer',
      expiresAt: new Date(Date.now() + 60_000),
    })
    const editorShare = await shares.create(owner.user.userId, documentId, {
      role: 'editor',
      expiresAt: new Date(Date.now() + 60_000),
    })
    const ownerAccess = await authentication.authorizeDocument(ownerLogin.token, collaborationKey, viewerShare.token)
    assert.equal(ownerAccess?.expiresAt?.getTime(), ownerLogin.expiresAt.getTime(), 'member grant uses session expiry, not supplied share expiry')
    const outsiderShareAccess = await authentication.authorizeDocument(outsider.token, collaborationKey, viewerShare.token)
    assert.ok(outsiderShareAccess?.expiresAt instanceof Date)
    assert.equal(outsiderShareAccess.expiresAt.getTime(), viewerShare.share.expiresAt!.getTime(), 'share grant uses earlier share expiry')
    assert.equal(
      (await authentication.authorizeDocument(ownerLogin.token, collaborationKey))
        ?.role,
      'owner',
    )
    assert.equal(
      (await authentication.authorizeDocument(viewer.token, collaborationKey))
        ?.role,
      'viewer',
    )
    assert.equal(
      await authentication.authorizeDocument(outsider.token, collaborationKey),
      null,
    )

    server = createCollaborationServer({
      host: '127.0.0.1',
      port: 0,
      persistence: createMySqlCollaborationPersistence(database, { snapshots }),
      authorize: createSessionDocumentAuthorizer(authentication),
    })
    const address = await server.listen()
    const serverUrl = `ws://127.0.0.1:${address.port}/collaboration`
    const roomUrl = `${serverUrl}/${createCollaborationRoomName(collaborationKey)}`
    assert.equal(await expectRejectedUpgrade(roomUrl), 403)
    assert.equal(await expectRejectedUpgrade(roomUrl, outsider.token), 403)
    assert.equal(await expectRejectedUpgrade(roomUrl, ownerLogin.token), 409)
    assert.equal(
      await expectRejectedUpgrade(`${roomUrl}?generation=2`, ownerLogin.token),
      409,
    )

    const ownerClient = createClient(serverUrl, collaborationKey, ownerLogin.token)
    clients.add(ownerClient)
    await waitForSync(ownerClient.provider)
    ownerClient.document
      .getMap<string>('authentication')
      .set('value', 'owner update')

    const viewerClient = createClient(serverUrl, collaborationKey, viewer.token)
    clients.add(viewerClient)
    await waitForSync(viewerClient.provider)
    await waitForValue(viewerClient.document, 'owner update')
    viewerClient.document
      .getMap<string>('authentication')
      .set('value', 'blocked viewer update')
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(
      ownerClient.document.getMap('authentication').get('value'),
      'owner update',
    )

    destroyClient(viewerClient)
    clients.delete(viewerClient)
    const refreshedViewer = createClient(serverUrl, collaborationKey, viewer.token)
    clients.add(refreshedViewer)
    await waitForSync(refreshedViewer.provider)
    assert.equal(
      refreshedViewer.document.getMap('authentication').get('value'),
      'owner update',
    )

    const sharedViewerClient = createClient(
      serverUrl,
      collaborationKey,
      outsider.token,
      viewerShare.token,
    )
    clients.add(sharedViewerClient)
    await waitForSync(sharedViewerClient.provider)
    await waitForValue(sharedViewerClient.document, 'owner update')
    sharedViewerClient.document
      .getMap<string>('authentication')
      .set('value', 'blocked shared viewer update')
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(
      ownerClient.document.getMap('authentication').get('value'),
      'owner update',
    )

    const sharedEditorClient = createClient(
      serverUrl,
      collaborationKey,
      outsider.token,
      editorShare.token,
    )
    clients.add(sharedEditorClient)
    await waitForSync(sharedEditorClient.provider)
    sharedEditorClient.document
      .getMap<string>('authentication')
      .set('value', 'shared editor update')
    await waitForValue(ownerClient.document, 'shared editor update')

    await authentication.logout(ownerLogin.token)
    assert.equal(await authentication.authenticate(ownerLogin.token), null)

    console.log(
      'Authentication verification passed: registration, sessions, member/share authorization, rejected upgrades, and protocol-enforced member/share viewer read-only access.',
    )
  } finally {
    for (const client of clients) {
      destroyClient(client)
    }
    await server?.close().catch(() => undefined)

    try {
      if (userIds.length > 0) {
        const placeholders = userIds.map(() => '?').join(', ')
        const snapshotRows = await database.queryRows<{ object_key: string }>(
          `select s.object_key
           from yjs_document_snapshots s
           join documents d on d.id = s.document_id
           where d.owner_id in (${placeholders})`,
          userIds,
        )
        await Promise.all(
          snapshotRows.map((row) => objectStorage.deleteObject(row.object_key)),
        )
        await database.execute(
          `delete from documents where owner_id in (${placeholders})`,
          userIds,
        )
        await database.execute(
          `delete from users where user_id in (${placeholders})`,
          userIds,
        )
      }
    } finally {
      await objectStorage.close()
      await database.close()
    }
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
