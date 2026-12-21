import assert from 'node:assert/strict'
import { randomBytes, createCipheriv, randomUUID } from 'node:crypto'

import {
  createMySqlAuthenticationService, createMySqlHostLoginService,
  hashSessionToken, readSessionToken,
} from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'

import { createTransactionalTestDatabase } from '../../../scripts/test-database-fixtures.js'
import { readApiServerRuntimeConfig } from '../src/config.js'
import { createApiServer, type InjectResponse } from '../src/routes/index.js'

const key = randomBytes(16)
const database = createMySqlDatabase(readDatabaseConfig())
const connection = await database.getConnection()
const fixtureDatabase = createTransactionalTestDatabase(database, connection)
const authentication = createMySqlAuthenticationService(fixtureDatabase)
const hostLogin = createMySqlHostLoginService(fixtureDatabase, { sessionTtlMs: 3_600_000 })
const suffix = randomUUID().slice(0, 8)
const userA = `GdtA_${suffix}`, userB = `GdtB_${suffix}`, disabledUser = `GdtDisabled_${suffix}`
const documentId = randomUUID(), collaborationKey = `gdt-${randomUUID()}`
const refreshed: string[] = []
let failRefresh = false
let checks = 0
const api = createApiServer({
  authenticationMode: 'hybrid', authentication, hostLogin,
  decryptGdtUserId: readApiServerRuntimeConfig({
    AUTH_MODE: 'hybrid', GDT_SECRET_KEY_BASE64: key.toString('base64'),
  }).decryptGdtUserId,
  accessRefresher: {
    async refresh(event) {
      assert.ok('sessionTokenHash' in event)
      assert.ok(event.sessionTokenHash)
      refreshed.push(event.sessionTokenHash)
      if (failRefresh) throw new Error('Expected notification failure')
    },
  },
})
api.log.error = (_error, message) => {
  assert.equal(message, 'Host session switch committed, but collaboration refresh failed.')
}

function encrypt(userId: string): string {
  // The suffix is deliberately old: no unconfirmed token-expiry policy is added.
  const cipher = createCipheriv('sm4-cbc', key, key)
  return Buffer.concat([cipher.update(`${userId},20000101000000`), cipher.final()]).toString('base64')
}

function tokenFrom(response: InjectResponse, includeSessionToken = true): string {
  assert.equal(response.statusCode, 200, response.body)
  const token = readSessionToken(response.headers['set-cookie'])
  assert.ok(token)
  assert.equal(response.headers['cache-control'], 'no-store')
  if (includeSessionToken) {
    assert.equal(response.json<{ sessionToken: string }>().sessionToken, token)
  } else {
    assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
  }
  return token
}

const postGdt = (userId: string, session?: string) => api.inject({
  method: 'POST', url: '/api/v1/auth/gdt-login', payload: { token: encrypt(userId) },
  headers: session ? { cookie: `weaveoffice_session=${session}` } : {},
})

async function sessionCount(userId: string): Promise<number> {
  const rows = await connection.queryRows<{ count: number | string }>(
    'select count(*) as count from sessions where user_id = ?', [userId],
  )
  return Number(rows[0]?.count)
}

async function expiresAt(token: string): Promise<number> {
  const rows = await connection.queryRows<{ expires_at: Date }>(
    'select expires_at from sessions where token_hash = ?', [hashSessionToken(token)],
  )
  assert.ok(rows[0])
  return rows[0].expires_at.getTime()
}

try {
  await connection.beginTransaction()
  for (const [userId, name, status] of [
    [userA, '甲用户 Jack', 1], [userB, '乙用户 Alice', 1], [disabledUser, '停用用户', 0],
  ] as const) {
    await connection.execute(
      'insert into sys_user (user_name, real_name, status, password_hash) values (?, ?, ?, ?)',
      [userId, name, status, 'not-a-password'],
    )
  }
  await connection.execute(
    'insert into documents (id, owner_id, collaboration_key, title) values (?, ?, ?, ?)',
    [documentId, userA, collaborationKey, 'GDT login fixture'],
  )
  await connection.execute(
    "insert into document_members (document_id, user_id, role) values (?, ?, 'owner')", [documentId, userA],
  )
  await api.listen({ host: '127.0.0.1', port: 0 })

  const first = await postGdt(userA)
  const firstToken = tokenFrom(first)
  assert.deepEqual(first.json(), {
    user: { userId: userA, userName: '甲用户 Jack' }, sessionToken: firstToken,
  })
  const meFromBody = await api.inject({
    method: 'GET', url: '/api/v1/auth/me',
    headers: { cookie: `weaveoffice_session=${first.json<{ sessionToken: string }>().sessionToken}` },
  })
  assert.equal(meFromBody.statusCode, 200)
  assert.deepEqual(meFromBody.json(), { user: { userId: userA, userName: '甲用户 Jack' } })
  assert.equal(await sessionCount(userA), 1)
  const deadline = await expiresAt(firstToken)
  assert.ok(deadline > Date.now() + 3_590_000 && deadline < Date.now() + 3_601_000)
  checks++

  const repeated = await Promise.all(Array.from({ length: 8 }, () => postGdt(userA, firstToken)))
  assert.ok(repeated.every(response => tokenFrom(response) === firstToken))
  assert.equal(await sessionCount(userA), 1)
  assert.equal(await expiresAt(firstToken), deadline)
  checks++

  const hostResponse = await api.inject({
    method: 'POST', url: '/api/v1/auth/host-login', payload: { userId: userA },
    headers: { cookie: `weaveoffice_session=${firstToken}` },
  })
  assert.equal(tokenFrom(hostResponse, false), firstToken)
  assert.deepEqual(hostResponse.json(), { user: { userId: userA, userName: '甲用户 Jack' } })
  assert.equal(tokenFrom(await postGdt(userA, tokenFrom(hostResponse, false))), firstToken)
  assert.equal(await sessionCount(userA), 1, 'The two login entry points share one session policy')
  checks++

  const otherDevice = tokenFrom(await postGdt(userA))
  assert.notEqual(otherDevice, firstToken)
  assert.equal(await sessionCount(userA), 2)
  checks++

  const switched = tokenFrom(await postGdt(userB, firstToken))
  assert.equal(await authentication.authenticate(firstToken), null)
  assert.equal((await authentication.authenticate(otherDevice))?.userId, userA)
  assert.equal(await sessionCount(userA), 1)
  assert.equal((await authentication.authenticate(switched))?.userId, userB)
  assert.equal(await authentication.authorizeDocument(switched, collaborationKey), null, 'Login cannot create document membership')
  assert.equal((await authentication.authorizeDocument(otherDevice, collaborationKey))?.role, 'owner')
  assert.equal(refreshed.at(-1), hashSessionToken(firstToken))
  checks++

  await connection.execute('update sessions set expires_at = utc_timestamp(3) - interval 1 second where token_hash = ?', [hashSessionToken(switched)])
  const renewed = tokenFrom(await postGdt(userB, switched))
  assert.notEqual(renewed, switched)
  assert.equal(await authentication.authenticate(switched), null)
  checks++

  failRefresh = true
  const failed = await postGdt(userA, renewed)
  assert.equal(failed.statusCode, 503)
  assert.equal(failed.headers['set-cookie'], undefined)
  assert.equal(Object.hasOwn(failed.json(), 'sessionToken'), false)
  assert.equal(await sessionCount(userA), 1, 'The unissued session must be discarded')
  assert.equal(await authentication.authenticate(renewed), null)
  checks++
  failRefresh = false
  const retried = tokenFrom(await postGdt(userA, renewed))
  assert.deepEqual(refreshed.slice(-2), [hashSessionToken(renewed), hashSessionToken(renewed)])
  assert.equal((await authentication.authenticate(retried))?.userId, userA)
  checks++

  for (const userId of [`Missing_${suffix}`, disabledUser]) {
    const response = await postGdt(userId, retried)
    assert.equal(response.statusCode, 401)
    assert.equal(response.json().error.code, 'HOST_USER_UNAVAILABLE')
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
    assert.equal((await authentication.authenticate(retried))?.userId, userA)
    checks++
  }
  const rejected = await api.inject({
    method: 'POST', url: '/api/v1/auth/gdt-login', payload: { token: 'invalid' },
    headers: { cookie: `weaveoffice_session=${retried}` },
  })
  assert.equal(rejected.statusCode, 401)
  assert.equal(Object.hasOwn(rejected.json(), 'sessionToken'), false)
  assert.equal((await authentication.authenticate(retried))?.userId, userA)
  checks++

  const me = await api.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: `weaveoffice_session=${retried}` } })
  assert.equal(me.statusCode, 200)
  assert.deepEqual(me.json(), { user: { userId: userA, userName: '甲用户 Jack' } })
  const logout = await api.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie: `weaveoffice_session=${retried}` } })
  assert.equal(logout.statusCode, 204)
  assert.equal(await authentication.authenticate(retried), null)
  assert.equal((await authentication.authenticate(otherDevice))?.userId, userA)
  checks++

  console.log(`GDT login MySQL integration passed: ${checks} scenarios; JSON/cookie session equality and authentication, fixed-expiry concurrent reuse, unchanged host-login response, independent devices, canonical users/status, no implicit document permissions, account switch, notification failure/retry, expiry and logout. Fixture writes roll back.`)
} finally {
  try { await api.close() }
  finally {
    try { await connection.rollback() }
    finally { connection.release(); await database.close() }
  }
}
