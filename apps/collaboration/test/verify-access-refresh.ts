import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import {
  hashSessionToken, readSessionToken, SESSION_COOKIE_NAME,
  type AuthenticationService, type DocumentMemberRole,
} from '@weaveoffice/auth'
import { DocumentMemberError, type DocumentService } from '@weaveoffice/documents'
import type { CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { createCollaborationRoomName, DOCUMENT_ACCESS_CHANGED_CLOSE_CODE } from '@weaveoffice/shared'
import { createCollaborationAccessRefresher } from '../../api/src/collaboration-admin-client.js'
import { createApiServer } from '../../api/src/routes/create-api-server.js'
import { createCollaborationServer } from '../src/main.js'
import { createSessionDocumentAuthorizer } from '../src/session-document-authorizer.js'

async function until(condition: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${description}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

async function verify(): Promise<void> {
  const documentId = randomUUID(), otherId = randomUUID()
  const internalToken = 'verification-internal-token'
  const members = new Map<string, DocumentMemberRole>([['owner', 'owner'], ['alice', 'editor'], ['bob', 'editor']])
  const sessions = new Map<string, { userId: string; expiresAt: Date }>()
  for (const token of ['owner', 'alice', 'alice-second-session', 'bob', 'guest']) {
    sessions.set(token, { userId: token.startsWith('alice') ? 'alice' : token, expiresAt: new Date(Date.now() + 60_000) })
  }
  const shares = new Map<string, { role: DocumentMemberRole; expiresAt?: Date }>([['test-share', { role: 'viewer' }]])
  const counts = new Map<string, number>()
  let active = true, authorizationFault = false, holdCheck: (() => Promise<void>) | undefined
  const authentication: AuthenticationService = {
    async authenticate(token) { const session = sessions.get(token); return session ? { userId: session.userId, userName: session.userId } : null },
    async authorizeDocument(token, key, shareToken) {
      counts.set(token, (counts.get(token) ?? 0) + 1)
      const session = sessions.get(token)
      const share = shareToken ? shares.get(shareToken) : undefined
      const role = key === documentId ? members.get(session?.userId ?? '') ?? share?.role : 'editor'
      const expiry = role && members.has(session?.userId ?? '') ? session?.expiresAt :
        share?.expiresAt && session && share.expiresAt < session.expiresAt ? share.expiresAt : session?.expiresAt
      const allowed = session && role && expiry && expiry.getTime() > Date.now() && (key !== documentId || active)
      await holdCheck?.()
      if (authorizationFault) throw new Error('Injected auth database fault')
      return allowed ? {
        document: { id: key, title: 'verification', type: 'spreadsheet', collaborationGeneration: 1 },
        role, user: { userId: session.userId, userName: session.userId }, expiresAt: expiry,
      } : null
    },
    async logout(token) { sessions.delete(token) },
    async login() { return null },
    async register() { throw new Error('Not used') },
  }
  const requireOwner = (userId: string) => {
    if (members.get(userId) !== 'owner') throw new DocumentMemberError('DOCUMENT_MEMBER_MANAGE_DENIED', 'Denied')
  }
  const member = (userId: string) => ({ userId, userName: userId, role: members.get(userId)!, createdAt: new Date(), updatedAt: new Date() })
  const summary = () => ({ id: documentId, collaborationKey: documentId, title: 'verification', type: 'spreadsheet' as const,
    status: active ? 'active' as const : 'trashed' as const, role: 'owner' as const,
    createdAt: new Date(), updatedAt: new Date(), trashedAt: active ? null : new Date() })
  const documents: DocumentService = {
    async create() { return summary() }, async list() { return [summary()] },
    async listMembers() { return [...members.keys()].map(member) }, async rename() { return summary() },
    async addMember(owner, _id, id, role) { requireOwner(owner); members.set(id, role); return member(id) },
    async addMembers(owner, _id, inputs) {
      requireOwner(owner)
      const addedUserIds: string[] = [], existingUserIds: string[] = []
      for (const { userId, role } of inputs) {
        if (members.has(userId)) existingUserIds.push(userId)
        else { members.set(userId, role); addedUserIds.push(userId) }
      }
      return { members: inputs.map(({ userId }) => member(userId)), addedUserIds, existingUserIds }
    },
    async updateMembers(owner, _id, inputs) {
      requireOwner(owner)
      if (inputs.some(({ userId }) => members.get(userId) === 'owner')) throw new DocumentMemberError('DOCUMENT_MEMBER_OWNER_IMMUTABLE', 'Denied')
      if (inputs.some(({ userId }) => !members.has(userId))) throw new DocumentMemberError('DOCUMENT_MEMBER_NOT_FOUND', 'Missing')
      const updatedUserIds = inputs.filter(({ userId, role }) => members.get(userId) !== role).map(({ userId }) => userId)
      const unchangedUserIds = inputs.filter(({ userId, role }) => members.get(userId) === role).map(({ userId }) => userId)
      for (const { userId, role } of inputs) members.set(userId, role)
      return { members: inputs.map(({ userId }) => member(userId)), updatedUserIds, unchangedUserIds }
    },
    async removeMembers(owner, _id, userIds) {
      requireOwner(owner)
      if (userIds.some(id => members.get(id) === 'owner')) throw new DocumentMemberError('DOCUMENT_MEMBER_OWNER_IMMUTABLE', 'Denied')
      const removedUserIds = userIds.filter(id => members.has(id)), absentUserIds = userIds.filter(id => !members.has(id))
      for (const id of removedUserIds) members.delete(id)
      return { removedUserIds, absentUserIds }
    },
    async updateMemberRole(owner, _id, id, role) { requireOwner(owner); members.set(id, role); return member(id) },
    async removeMember(owner, _id, id) { requireOwner(owner); members.delete(id) },
    async transferOwnership(owner, _id, id) { requireOwner(owner); members.set(owner, 'editor'); members.set(id, 'owner'); return [...members.keys()].map(member) },
    async trash(owner) { requireOwner(owner); active = false; return summary() },
    async restore(owner) { requireOwner(owner); active = true; return summary() },
    async permanentlyDelete(owner) { requireOwner(owner); active = false; return true },
  }
  const authorizer = createSessionDocumentAuthorizer(authentication)
  const server = createCollaborationServer({ host: '127.0.0.1', port: 0, internalToken,
    idleRoomTimeoutMs: 20, authorize: authorizer })
  const { port } = await server.listen()
  const baseUrl = `http://127.0.0.1:${port}`
  const refresher = createCollaborationAccessRefresher({ baseUrl, token: internalToken })
  let notifications = 0
  const api = createApiServer({ authentication, documents, accessRefresher: {
    async refresh(event, signal) { notifications++; await refresher.refresh(event, signal) },
  } })
  const clients: { provider: WebsocketProvider; document: Y.Doc; closeCodes: number[] }[] = []
  const connect = async (token: string, id = documentId, shareToken?: string, role?: DocumentMemberRole) => {
    class CookieWebSocket extends WebSocket {
      constructor(url: string | URL) { super(url, { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } }) }
    }
    const document = new Y.Doc(), closeCodes: number[] = []
    const params: Record<string, string> = { generation: '1' }
    if (shareToken) params.shareToken = shareToken
    if (role) params.role = role
    const provider = new WebsocketProvider(`ws://127.0.0.1:${port}/collaboration`, createCollaborationRoomName(id), document,
      { WebSocketPolyfill: CookieWebSocket as unknown as typeof globalThis.WebSocket, disableBc: true, params })
    provider.messageHandlers[4] = () => undefined // Persistence notices tested separately.
    provider.on('connection-close', (event: { code: number } | null) => {
      if (event) closeCodes.push(event.code)
      // Production Web does this before creating a fresh model.
      if (event?.code === DOCUMENT_ACCESS_CHANGED_CLOSE_CODE) {
        provider.disconnect()
        queueMicrotask(() => { provider.destroy(); document.destroy() })
      }
    })
    const client = { provider, document, closeCodes }
    clients.push(client)
    await until(() => provider.synced || closeCodes.includes(DOCUMENT_ACCESS_CHANGED_CLOSE_CODE), 'sync/permission close')
    return client
  }
  const request = (method: 'POST' | 'PATCH' | 'DELETE', path: string, payload?: object, token = 'owner') => api.inject({
    method, url: path, payload, headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
  })
  const refresh = (userIds?: string[]) => refresher.refresh({ documentId, userIds })
  const closed = (client: typeof clients[number]) => until(() => client.closeCodes.includes(DOCUMENT_ACCESS_CHANGED_CLOSE_CODE), 'permission close')
  try {
    const owner = await connect('owner'), a1 = await connect('alice'), a2 = await connect('alice'), a3 = await connect('alice-second-session')
    const bob = await connect('bob'), guest = await connect('guest', documentId, 'test-share')
    const other = await connect('bob', otherId)
    const baseline = new Map(counts)
    for (let index = 0; index < 25; index++) owner.document.getMap('test').set('normal', String(index))
    await until(() => bob.document.getMap('test').get('normal') === '24', 'ordinary edit broadcast')
    assert.deepEqual(counts, baseline, 'normal editing must not reauthorize')

    const denied = await request('PATCH', `/api/v1/documents/${documentId}/members/alice`, { role: 'viewer' }, 'bob')
    assert.equal(denied.statusCode, 403); assert.equal(notifications, 0)
    const down = await request('PATCH', `/api/v1/documents/${documentId}/members/alice`, { role: 'viewer' })
    assert.equal(down.statusCode, 200); assert.equal(notifications, 1)
    await Promise.all([a1, a2, a3].map(closed))
    assert.equal(counts.get('alice'), baseline.get('alice')! + 2)
    assert.equal(counts.get('alice-second-session'), baseline.get('alice-second-session')! + 1)
    for (const token of ['owner', 'bob', 'guest']) assert.equal(counts.get(token), baseline.get(token))
    assert.equal(other.closeCodes.length, 0)
    const viewer = await connect('alice', documentId, undefined, 'viewer')
    viewer.document.getMap('test').set('forbidden', 'viewer write')
    owner.document.getMap('test').set('barrier', 'done')
    await until(() => viewer.document.getMap('test').get('barrier') === 'done', 'viewer continues reading')
    assert.equal(owner.document.getMap('test').get('forbidden'), undefined)
    await request('PATCH', `/api/v1/documents/${documentId}/members/alice`, { role: 'editor' })
    await closed(viewer)
    const editor = await connect('alice', documentId, undefined, 'editor')
    editor.document.getMap('test').set('editor', 'allowed')
    await until(() => bob.document.getMap('test').get('editor') === 'allowed', 'upgrade edit broadcast')
    const noOpCount = counts.get('alice')!
    await request('PATCH', `/api/v1/documents/${documentId}/members/alice`, { role: 'editor' })
    assert.equal(counts.get('alice'), noOpCount + 1)
    assert.equal(editor.closeCodes.length, 0, 'unchanged role remains connected')
    await request('DELETE', `/api/v1/documents/${documentId}/members/alice`)
    await closed(editor)
    const invalidInitial = await connect('alice', documentId, undefined, 'editor')
    assert.equal(invalidInitial.provider.synced, false, 'revoked grant must not receive room content')

    members.set('alice', 'viewer')
    const fallback = await connect('alice', documentId, 'test-share', 'viewer')
    await request('DELETE', `/api/v1/documents/${documentId}/members/alice`)
    assert.equal(fallback.closeCodes.length, 0, 'membership removal preserves equivalent share grant')
    shares.set('test-share', { role: 'editor' })
    await refresh(['alice', 'guest'])
    await Promise.all([fallback, guest].map(closed))
    const sharedEditor = await connect('guest', documentId, 'test-share', 'editor')
    const beforeBatch = notifications, beforeBobBatch = counts.get('bob')!
    const batch = await request('POST', `/api/v1/documents/${documentId}/members/batch`, { members: [
      // The active connection is in the second 100-user notification group.
      ...Array.from({ length: 100 }, (_, i) => ({ userId: `batch-${i}`, role: 'viewer' })),
      { userId: 'guest', role: 'viewer' }, { userId: 'owner', role: 'viewer' },
    ] })
    assert.equal(batch.statusCode, 200)
    assert.equal(notifications, beforeBatch + 2)
    assert.equal(counts.get('bob'), beforeBobBatch, 'batch refresh must not recheck unrelated users')
    assert.equal(members.get('owner'), 'owner', 'batch add must preserve existing ownership')
    await closed(sharedEditor)
    const batchViewer = await connect('guest', documentId, 'test-share', 'viewer')
    const repeatedBatch = await request('POST', `/api/v1/documents/${documentId}/members/batch`, { members: [
      { userId: 'guest', role: 'editor' },
    ] })
    assert.equal(repeatedBatch.statusCode, 200)
    assert.deepEqual(repeatedBatch.json<{ addedUserIds: string[] }>().addedUserIds, [])
    assert.equal(members.get('guest'), 'viewer', 'repeat must not overwrite existing permissions')
    assert.equal(batchViewer.closeCodes.length, 0, 'unchanged grant must remain connected')
    const afterBatchChecks = new Map(counts)
    owner.document.getMap('test').set('batch-barrier', 'after grant')
    await until(() => batchViewer.document.getMap('test').get('batch-barrier') === 'after grant', 'batch viewer continues receiving content')
    assert.deepEqual(counts, afterBatchChecks, 'batch grants must not add per-edit authorization checks')
    const staleRole = await connect('guest', documentId, 'test-share', 'editor')
    assert.equal(staleRole.provider.synced, false, 'HTTP/WS stale-role boundary')

    // Both new bulk endpoints must reach active users beyond the first
    // notification group; leave unrelated connections and normal edits alone.
    sessions.set('bulk-user', { userId: 'bulk-user', expiresAt: new Date(Date.now() + 60_000) })
    members.set('bulk-user', 'editor')
    const bulkEditor = await connect('bulk-user', documentId, undefined, 'editor')
    const bulkSecondTab = await connect('bulk-user', documentId, undefined, 'editor')
    const ghostInputs = Array.from({ length: 100 }, (_, i) => ({ userId: `batch-${i}`, role: 'viewer' }))
    const bulkInput = [...ghostInputs, { userId: 'bulk-user', role: 'viewer' }]
    const beforeUpdateBatch = notifications, beforeUnrelated = counts.get('bob')!
    const bulkDowngrade = await request('POST', `/api/v1/documents/${documentId}/members/batch-update`, { members: bulkInput })
    assert.equal(bulkDowngrade.statusCode, 200)
    assert.equal(notifications, beforeUpdateBatch + 2)
    await Promise.all([bulkEditor, bulkSecondTab].map(closed))
    const bulkViewer = await connect('bulk-user', documentId, undefined, 'viewer')
    const bulkNoOp = await request('POST', `/api/v1/documents/${documentId}/members/batch-update`, { members: bulkInput })
    assert.equal(bulkNoOp.statusCode, 200)
    assert.deepEqual(bulkNoOp.json<{ updatedUserIds: string[] }>().updatedUserIds, [])
    assert.equal(bulkViewer.closeCodes.length, 0, 'unchanged bulk role stays connected')
    const beforeNormalBulk = new Map(counts)
    bulkViewer.document.getMap('test').set('bulk-forbidden', 'must reject')
    owner.document.getMap('test').set('bulk-role-barrier', 'done')
    await until(() => bulkViewer.document.getMap('test').get('bulk-role-barrier') === 'done', 'downgraded bulk viewer continues reading')
    assert.equal(owner.document.getMap('test').get('bulk-forbidden'), undefined)
    assert.deepEqual(counts, beforeNormalBulk, 'bulk operations add no per-edit auth work')
    const protectedRemoval = await request('POST', `/api/v1/documents/${documentId}/members/batch-remove`, { userIds: ['bulk-user', 'owner'] })
    assert.equal(protectedRemoval.statusCode, 409)
    assert.equal(members.get('bulk-user'), 'viewer', 'owner rejection must leave all other grants untouched')
    const beforeRemoveBatch = notifications
    const bulkRemoval = await request('POST', `/api/v1/documents/${documentId}/members/batch-remove`, {
      userIds: [...ghostInputs.map(({ userId }) => userId), 'bulk-user'],
    })
    assert.equal(bulkRemoval.statusCode, 200)
    assert.equal(notifications, beforeRemoveBatch + 2)
    await closed(bulkViewer)
    const bulkRevoked = await connect('bulk-user', documentId, undefined, 'viewer')
    assert.equal(bulkRevoked.provider.synced, false, 'bulk removal must reject new admissions too')
    assert.equal(counts.get('bob'), beforeUnrelated)
    assert.equal(bob.closeCodes.length, 0)
    const removeReplay = await request('POST', `/api/v1/documents/${documentId}/members/batch-remove`, { userIds: ['bulk-user'] })
    assert.deepEqual(removeReplay.json<{ absentUserIds: string[] }>().absentUserIds, ['bulk-user'])
    members.set('bulk-user', 'viewer')
    const beforeBulkUpgrade = await connect('bulk-user', documentId, undefined, 'viewer')
    assert.equal((await request('POST', `/api/v1/documents/${documentId}/members/batch-update`, {
      members: [{ userId: 'bulk-user', role: 'editor' }],
    })).statusCode, 200)
    await closed(beforeBulkUpgrade)
    const bulkSharedEditor = await connect('bulk-user', documentId, 'test-share', 'editor')
    bulkSharedEditor.document.getMap('test').set('bulk-upgraded', 'editable')
    await until(() => bob.document.getMap('test').get('bulk-upgraded') === 'editable', 'bulk role upgrade allows edits')
    assert.equal((await request('POST', `/api/v1/documents/${documentId}/members/batch-remove`, { userIds: ['bulk-user'] })).statusCode, 200)
    assert.equal(bulkSharedEditor.closeCodes.length, 0, 'bulk removal must preserve equivalent valid share authorization')

    const aliceShared = await connect('alice', documentId, 'test-share', 'editor')
    const aliceOtherSession = await connect('alice-second-session', documentId, 'test-share', 'editor')
    const beforeLogout = counts.get('alice-second-session')!
    const logout = await request('POST', '/api/v1/auth/logout', undefined, 'alice')
    assert.equal(logout.statusCode, 204)
    await closed(aliceShared)
    assert.equal(aliceOtherSession.closeCodes.length, 0)
    assert.equal(counts.get('alice-second-session'), beforeLogout)
    assert.match(logout.headers['set-cookie']!, /Max-Age=0/u)

    // Grant expiry checks only the expired connection; member precedence must
    // ignore an expired share token supplied by a valid member.
    sessions.set('expiring', { userId: 'guest-expiry', expiresAt: new Date(Date.now() + 160) })
    const expiring = await connect('expiring', documentId, 'test-share', 'editor')
    await closed(expiring)
    shares.set('short-share', { role: 'viewer', expiresAt: new Date(Date.now() + 160) })
    const shareExpiry = await connect('guest', documentId, 'short-share', 'viewer') // member takes precedence
    await new Promise(resolve => setTimeout(resolve, 180))
    assert.equal(shareExpiry.closeCodes.length, 0)
    members.delete('guest')
    shares.set('short-share', { role: 'viewer', expiresAt: new Date(Date.now() + 160) })
    const nonmemberExpiry = await connect('guest', documentId, 'short-share', 'viewer')
    await closed(nonmemberExpiry)

    const transfer = await request('POST', `/api/v1/documents/${documentId}/transfer-ownership`, { memberUserId: 'bob' })
    assert.equal(transfer.statusCode, 200)
    await Promise.all([owner, bob].map(closed))
    assert.equal(other.closeCodes.length, 0)
    const newOwner = await connect('bob', documentId, undefined, 'owner')
    const trash = await request('DELETE', `/api/v1/documents/${documentId}`, undefined, 'bob')
    assert.equal(trash.statusCode, 200)
    await Promise.all([newOwner, aliceOtherSession, shareExpiry].map(closed))
    await request('POST', `/api/v1/documents/${documentId}/restore`, undefined, 'bob')

    // Reject mutations arriving during a slow recheck; don't keep a client whose
    // Yjs clock now includes an ignored update, even when its role is unchanged.
    const raceWriter = await connect('bob', documentId, undefined, 'owner')
    let release!: () => void, checkStarted = false
    holdCheck = () => { checkStarted = true; return new Promise<void>(resolve => { release = resolve }) }
    const racing = refresh(['BOB'])
    await until(() => checkStarted, 'slow permission check started')
    raceWriter.document.getMap('test').set('race-write', 'must reject')
    await closed(raceWriter)
    release(); holdCheck = undefined; await racing
    const afterRace = await connect('bob')
    assert.equal(afterRace.document.getMap('test').get('race-write'), undefined)
    authorizationFault = true
    await assert.rejects(() => refresh(['bob']))
    await closed(afterRace)
    authorizationFault = false

    const badToken = await fetch(`${baseUrl}/internal/access/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ documentId }) })
    assert.equal(badToken.status, 401)
    for (const body of [{}, { documentId, userIds: [] }, { sessionTokenHash: 'raw-session-token' }, { documentId, extra: true }]) {
      const response = await fetch(`${baseUrl}/internal/access/refresh`, { method: 'POST', headers: { authorization: `Bearer ${internalToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      assert.equal(response.status, 400)
    }
    // Committed API mutations cannot be disguised as rolled-back failures.
    const failedApi = createApiServer({ authentication, documents, accessRefresher: {
      async refresh() { throw new Error('Injected control-channel outage') },
    } })
    try {
      const response = await failedApi.inject({ method: 'PATCH', url: `/api/v1/documents/${documentId}/members/guest`,
        headers: { cookie: `${SESSION_COOKIE_NAME}=bob` }, payload: { role: 'viewer' } })
      assert.equal(response.statusCode, 503)
      assert.equal(response.json<{ error: { code: string } }>().error.code, 'COLLABORATION_ACCESS_REFRESH_FAILED')
      assert.equal(members.get('guest'), 'viewer')
    } finally { await failedApi.close() }
    console.log('Access refresh verified: targeted tabs/sessions, roles, shares, expiry, owner transfer, trash, write races, failed notifications and no per-edit authorization.')
  } finally {
    for (const client of clients) { client.provider.destroy(); client.document.destroy() }
    await api.close(); await server.close()
  }

  // Admission races are tested with an intentionally delayed persistence load.
  let finishLoad!: () => void, loading = false, permitted = true, checks = 0
  const persistence: CollaborationPersistence = {
    async load() { loading = true; await new Promise<void>(resolve => { finishLoad = resolve }); return null },
    async save() {}, async compact() {}, async replace() { return 1 }, async close() {},
  }
  const admissionServer = createCollaborationServer({ host: '127.0.0.1', port: 0, internalToken, persistence,
    authorize() { checks++; return permitted ? { canWrite: true, role: 'editor', userId: 'alice' } : false },
  })
  const address = await admissionServer.listen()
  const websocket = new WebSocket(`ws://127.0.0.1:${address.port}/collaboration/${encodeURIComponent(createCollaborationRoomName('admission-race'))}?role=editor`)
  let receivedMessages = 0
  websocket.on('message', () => receivedMessages++)
  const closeEvent = new Promise<number>(resolve => websocket.once('close', code => resolve(code)))
  try {
    await until(() => loading, 'admission persistence wait')
    permitted = false
    const response = await fetch(`http://127.0.0.1:${address.port}/internal/access/refresh`, { method: 'POST',
      headers: { authorization: `Bearer ${internalToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ documentId: 'admission-race', userIds: ['alice'] }) })
    assert.equal(response.status, 200)
    finishLoad()
    assert.equal(await closeEvent, DOCUMENT_ACCESS_CHANGED_CLOSE_CODE)
    assert.equal(receivedMessages, 0); assert.equal(checks, 2)
  } finally { websocket.terminate(); await admissionServer.close() }
  assert.equal(hashSessionToken('example').length, 64)
  assert.equal(readSessionToken(`${SESSION_COOKIE_NAME}=example`), 'example')
  console.log('Admission race verified: a notification invalidates a pre-load authorization before room data is exposed.')
}

await verify()
