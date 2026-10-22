import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import WebSocket from 'ws'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'
import {
  createMySqlAuthenticationService, createMySqlHostLoginService,
  deleteExpiredSessions, hashSessionToken, readSessionToken,
  SESSION_COOKIE_NAME, startSessionCleanup,
} from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createCollaborationRoomName, DOCUMENT_ACCESS_CHANGED_CLOSE_CODE } from '@weaveoffice/shared'
import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'
import { createCollaborationServer } from '../../collaboration/src/main.js'
import { createSessionDocumentAuthorizer } from '../../collaboration/src/session-document-authorizer.js'
import { createCollaborationAccessRefresher, type CollaborationAccessRefresher } from '../src/collaboration-admin-client.js'
import { readApiServerRuntimeConfig } from '../src/config.js'
import { createApiServer, type ApiServer, type InjectResponse } from '../src/routes/index.js'

async function until(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function tokenFrom(response: InjectResponse): string {
  const cookie = response.headers['set-cookie']
  const token = readSessionToken(Array.isArray(cookie) ? cookie[0] : cookie)
  assert.ok(token)
  return token
}

async function verify(): Promise<void> {
  const schema = await readFile(new URL('../../../deploy/kubernetes/mysql/weaveoffice-schema-v0010.sql', import.meta.url), 'utf8')
  const checksums = [...schema.matchAll(/\('(\d{4}_[^']+\.sql)', '([a-f0-9]{64})'\)/gu)]
  assert.equal(checksums.length, 10, 'fresh schema must record every migration')
  for (const [, migration, expected] of checksums) {
    const source = await readFile(new URL(`../../../packages/database/migrations/mysql/${migration}`, import.meta.url))
    assert.equal(createHash('sha256').update(source).digest('hex'), expected, migration)
  }
  const config = readApiServerRuntimeConfig({ AUTH_MODE: ' HYBRID ', HOST_SESSION_TTL_MS: '3600000' })
  assert.equal(config.authenticationMode, 'hybrid')
  assert.equal(config.hostSessionTtlMs, 3600000)
  for (const environment of [
    { AUTH_MODE: 'unknown' }, { HOST_SESSION_TTL_MS: '' }, { HOST_SESSION_TTL_MS: '1.5' },
    { HOST_SESSION_TTL_MS: '2592000001' }, { SESSION_CLEANUP_BATCH_SIZE: '0' },
    { SESSION_CLEANUP_INTERVAL_MS: '2147483648' },
  ]) assert.throws(() => readApiServerRuntimeConfig(environment))
  assert.throws(() => createApiServer({ authenticationMode: 'host' }), /requires/)

  let running = 0, calls = 0, finish: (() => void) | undefined
  const cleanup = startSessionCleanup({ intervalMs: 5,
    async runBatch() { calls++; assert.equal(running++, 0); await new Promise<void>(resolve => { finish = resolve }); running--; return 0 },
    onError(error) { throw error },
  })
  await until(() => calls === 1, 'cleanup starts')
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(calls, 1, 'cleanup batches must not overlap')
  const stopped = cleanup.stop()
  finish!()
  await stopped
  await new Promise(resolve => setTimeout(resolve, 15))
  assert.equal(calls, 1, 'stopped maintenance must not run again')
  let attempts = 0, errors = 0
  const retryCleanup = startSessionCleanup({ intervalMs: 5,
    async runBatch() { if (++attempts === 1) throw new Error('Injected cleanup fault'); return 0 },
    onError() { errors++ },
  })
  await until(() => attempts >= 2, 'cleanup retries only on next scheduled interval')
  await retryCleanup.stop()
  assert.equal(errors, 1)

  const database = createMySqlDatabase(readDatabaseConfig())
  const authentication = createMySqlAuthenticationService(database)
  const hostLogin = createMySqlHostLoginService(database, { sessionTtlMs: 3600000 })
  const documents = createMySqlDocumentService(database)
  const suffix = randomUUID().slice(0, 8)
  const ids = [`HostA_${suffix}`, `HostB_${suffix}`, `hosta_${suffix}`]
  const apis: ApiServer[] = []
  const clients: Array<{ provider: WebsocketProvider; document: Y.Doc; closeCodes: number[] }> = []
  let collaboration: ReturnType<typeof createCollaborationServer> | undefined
  try {
    const columns = await database.queryRows<{ columnName: string }>(
      "select column_name as columnName from information_schema.columns where table_schema = database() and table_name = 'sys_user' order by ordinal_position",
    )
    assert.deepEqual(columns.map(row => row.columnName), ['user_name', 'real_name', 'status', 'password_hash', 'created_at', 'updated_at'])
    for (const [index, userId] of ids.entries()) await authentication.register({ userId, userName: `测试 Host ${index}`, password: 'host-fixture-password' })
    const sessionCount = async (id: string) => {
      const rows = await database.queryRows<{ count: number }>('select count(*) as count from sessions where user_id = ?', [id])
      return Number(rows[0]!.count)
    }
    const makeApi = (mode: 'local' | 'host' | 'hybrid', refresh?: CollaborationAccessRefresher) => {
      const api = createApiServer({ authentication, hostLogin, authenticationMode: mode, documents, secureCookies: true, accessRefresher: refresh })
      apis.push(api)
      return api
    }
    const post = (api: ApiServer, userId: string, token?: string) => api.inject({ method: 'POST', url: '/api/v1/auth/host-login', payload: { userId },
      headers: token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : undefined })
    const local = makeApi('local'), host = makeApi('host'), hybrid = makeApi('hybrid')
    for (const [api, mode] of [[local, 'local'], [host, 'host'], [hybrid, 'hybrid']] as const) {
      const configuration = await api.inject({ method: 'GET', url: '/api/v1/auth/config' })
      assert.equal(configuration.statusCode, 200)
      assert.deepEqual(configuration.json(), { mode })
      assert.equal(configuration.headers['cache-control'], 'no-store')
    }
    assert.equal((await post(local, ids[0]!)).statusCode, 404)
    for (const url of ['/api/v1/auth/login', '/api/v1/auth/register']) {
      assert.equal((await host.inject({ method: 'POST', url, payload: { userId: ids[0], password: 'host-fixture-password' } })).statusCode, 404)
    }
    const standard = await hybrid.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { userId: ids[0], password: 'host-fixture-password' } })
    assert.equal(standard.statusCode, 200)
    const before = await sessionCount(ids[0]!)
    const first = await post(host, ids[0]!)
    assert.equal(first.statusCode, 200)
    assert.deepEqual(first.json(), { user: { userId: ids[0], userName: '测试 Host 0' } })
    assert.equal(first.headers['cache-control'], 'no-store')
    assert.match(String(first.headers['set-cookie']), /HttpOnly; SameSite=Lax;.*Secure/)
    const firstToken = tokenFrom(first)
    assert.equal(await sessionCount(ids[0]!), before + 1)
    const deadline = (await database.queryRows<{ expires_at: Date }>('select expires_at from sessions where token_hash = ?', [hashSessionToken(firstToken)]))[0]!.expires_at
    assert.ok(deadline.getTime() - Date.now() > 3_590_000)
    const repeated = await Promise.all(Array.from({ length: 8 }, () => post(host, ids[0]!, firstToken)))
    for (const response of repeated) assert.equal(tokenFrom(response), firstToken)
    assert.equal(await sessionCount(ids[0]!), before + 1)
    assert.equal((await database.queryRows<{ expires_at: Date }>('select expires_at from sessions where token_hash = ?', [hashSessionToken(firstToken)]))[0]!.expires_at.getTime(), deadline.getTime())
    assert.equal(tokenFrom(await post(hybrid, ids[0]!, tokenFrom(standard))), tokenFrom(standard), 'same-user normal session is reusable')
    const sameCookie = { cookie: `${SESSION_COOKIE_NAME}=${firstToken}` }
    const me = await host.inject({ method: 'GET', url: '/api/v1/auth/me', headers: sameCookie })
    assert.equal(me.statusCode, 200)
    for (const payload of [{}, { userId: 123 }, { userId: '' }, { userId: 'a'.repeat(37) }, { userId: 'test@example' }, { userId: ids[0], real_name: 'spoof' }]) {
      assert.equal((await host.inject({ method: 'POST', url: '/api/v1/auth/host-login', payload })).statusCode, 400)
    }
    assert.equal((await post(host, `missing_${suffix}`, firstToken)).statusCode, 401)
    assert.ok(await authentication.authenticate(firstToken), 'failed host login preserves the old identity')
    const caseToken = tokenFrom(await post(host, ids[2]!))
    assert.equal((await authentication.authenticate(caseToken))?.userId, ids[2], 'case-distinct IDs remain distinct')
    await database.execute('update sys_user set real_name = ? where user_name = ?', ['新姓名 Jack', ids[0]!])
    assert.deepEqual((await post(host, ids[0]!, firstToken)).json(), { user: { userId: ids[0], userName: '新姓名 Jack' } })
    await database.execute('update sys_user set status = 0 where user_name = ?', [ids[0]!])
    assert.equal((await post(host, ids[0]!, firstToken)).statusCode, 401)
    assert.equal(await authentication.authenticate(firstToken), null)
    assert.equal(await authentication.login(ids[0]!, 'host-fixture-password'), null)
    await database.execute('update sys_user set status = 1 where user_name = ?', [ids[0]!])

    const failingDatabase = { ...database, async getConnection() {
      const connection = await database.getConnection()
      return { ...connection, async execute(sql: string, values?: Parameters<typeof connection.execute>[1]) {
        if (sql.includes('insert into sessions')) throw new Error('Injected session insert failure')
        return connection.execute(sql, values)
      } }
    } }
    const beforeRollback = await sessionCount(ids[1]!)
    await assert.rejects(createMySqlHostLoginService(failingDatabase).login(ids[1]!, firstToken), /Injected session insert/)
    assert.ok(await authentication.authenticate(firstToken), 'failed session replacement must roll back old-session deletion')
    assert.equal(await sessionCount(ids[1]!), beforeRollback)

    const document = await documents.create(ids[0]!, { title: 'Host login permission fixture', type: 'spreadsheet' })
    await documents.addMember(ids[0]!, document.id, ids[1]!, 'viewer')
    assert.equal((await documents.listMembers(ids[0]!, document.id))[0]!.userName, '新姓名 Jack')
    await database.execute('update sys_user set status = 2 where user_name = ?', [ids[1]!])
    await assert.rejects(documents.addMember(ids[0]!, document.id, ids[1]!, 'editor'))
    assert.equal(await hostLogin.login(ids[1]!), null)
    await database.execute('update sys_user set status = 1 where user_name = ?', [ids[1]!])
    const internalToken = 'host-login-fixture-internal-token'
    collaboration = createCollaborationServer({ host: '127.0.0.1', port: 0, internalToken,
      authorize: createSessionDocumentAuthorizer(authentication), idleRoomTimeoutMs: 20 })
    const address = await collaboration.listen()
    const connect = async (token: string) => {
      class CookieWebSocket extends WebSocket {
        constructor(url: string | URL) { super(url, { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } }) }
      }
      const doc = new Y.Doc(), closeCodes: number[] = []
      const provider = new WebsocketProvider(`ws://127.0.0.1:${address.port}/collaboration`, createCollaborationRoomName(document.collaborationKey), doc,
        { WebSocketPolyfill: CookieWebSocket as unknown as typeof globalThis.WebSocket, disableBc: true, params: { generation: '1' } })
      provider.messageHandlers[4] = () => undefined
      provider.on('connection-close', (event: { code: number } | null) => { if (event) { closeCodes.push(event.code); provider.disconnect() } })
      const client = { provider, document: doc, closeCodes }
      clients.push(client)
      await until(() => provider.synced, 'host websocket sync')
      return client
    }
    const a1 = await connect(firstToken), a2 = await connect(firstToken), otherDevice = await connect(tokenFrom(standard))
    a1.document.getMap('test').set('value', 'host-edit')
    await until(() => otherDevice.document.getMap('test').get('value') === 'host-edit', 'host editing collaboration')
    const refresher = createCollaborationAccessRefresher({ baseUrl: `http://127.0.0.1:${address.port}`, token: internalToken })
    let failRefresh = false
    const switchApi = makeApi('hybrid', { async refresh(event, signal) { if (failRefresh) throw new Error('Injected notify fault'); await refresher.refresh(event, signal) } })
    const switched = await post(switchApi, ids[1]!, firstToken)
    assert.equal(switched.statusCode, 200)
    const bToken = tokenFrom(switched)
    assert.equal(await authentication.authenticate(firstToken), null)
    await until(() => [a1, a2].every(client => client.closeCodes.includes(DOCUMENT_ACCESS_CHANGED_CLOSE_CODE)), 'both old-session connections revoked')
    assert.deepEqual(otherDevice.closeCodes, [], 'same user on another device stays connected')
    assert.equal((await authentication.authorizeDocument(bToken, document.collaborationKey))?.role, 'viewer')
    assert.equal(await authentication.authorizeDocument(caseToken, document.collaborationKey), null, 'host login does not grant document membership')
    assert.equal((await authentication.authorizeDocument(tokenFrom(standard), document.collaborationKey))?.role, 'owner')
    const viewer = await connect(bToken)
    viewer.document.getMap('test').set('forbidden', 'viewer write')
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(otherDevice.document.getMap('test').has('forbidden'), false)

    failRefresh = true
    const beforeFailure = await sessionCount(ids[0]!)
    const failedSwitch = await post(switchApi, ids[0]!, bToken)
    assert.equal(failedSwitch.statusCode, 503)
    assert.equal(failedSwitch.headers['set-cookie'], undefined)
    assert.equal(await sessionCount(ids[0]!), beforeFailure, 'unissued new session discarded')
    assert.equal(await authentication.authenticate(bToken), null)
    failRefresh = false
    assert.equal((await post(switchApi, ids[0]!, bToken)).statusCode, 200)
    await until(() => viewer.closeCodes.includes(DOCUMENT_ACCESS_CHANGED_CLOSE_CODE), 'retry refreshes already-deleted old token')

    await database.execute('update sessions set expires_at = utc_timestamp(3) - interval 1 second where token_hash = ?', [hashSessionToken(caseToken)])
    const renewed = await post(host, ids[2]!, caseToken)
    assert.equal(renewed.statusCode, 200)
    assert.notEqual(tokenFrom(renewed), caseToken)
    assert.equal(await authentication.authenticate(caseToken), null)
    const forgedToken = 'unrecognized-cookie'
    const forged = tokenFrom(await post(host, ids[2]!, forgedToken))
    assert.notEqual(forged, forgedToken, 'session fixation must not be accepted')
    assert.ok(await authentication.authenticate(forged))

    // Exercise the real cleanup SQL on a connection-local fixture table only.
    const connection = await database.getConnection()
    try {
      await connection.execute('create temporary table host_session_cleanup_fixture like sessions')
      for (let index = 0; index < 4; index++) await connection.execute(
        'insert into host_session_cleanup_fixture (id,user_id,token_hash,expires_at) values (?,?,?,?)',
        [randomUUID(), ids[0]!, hashSessionToken(`fixture-${index}`), new Date(Date.now() + (index === 3 ? 60000 : -60000))],
      )
      const executor = { ...connection, execute: (sql: string) => connection.execute(sql.replace('from sessions', 'from host_session_cleanup_fixture')) }
      assert.equal(await deleteExpiredSessions(executor, 2), 2)
      assert.equal(await deleteExpiredSessions(executor, 2), 1)
      assert.equal(await deleteExpiredSessions(executor, 2), 0)
      assert.equal(Number((await connection.queryRows<{ count: number }>('select count(*) as count from host_session_cleanup_fixture'))[0]!.count), 1)
    } finally { await connection.execute('drop temporary table if exists host_session_cleanup_fixture'); connection.release() }
    assert.equal((await host.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: `${SESSION_COOKIE_NAME}=${forged}` } })).statusCode, 204)
    assert.equal(await authentication.authenticate(forged), null)
    console.log('Host login passed: modes, validation, alphabetic/case-sensitive IDs, canonical names/status, fixed-expiry reuse, normal-login coexistence, multi-device isolation, real WebSocket editing/viewer protection/account switching, notification failure/retry, expiry, session fixation, bounded cleanup and logout.')
  } finally {
    for (const client of clients) { client.provider.destroy(); client.document.destroy() }
    await collaboration?.close()
    for (const api of apis) await api.close()
    await cleanupDatabaseTestUsers(database, ids)
    await database.close()
  }
}

void verify().catch(error => { console.error(error); process.exitCode = 1 })
