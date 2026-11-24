import assert from 'node:assert/strict'
import { createCipheriv } from 'node:crypto'

import {
  hashSessionToken, MAX_GDT_TOKEN_LENGTH, readSessionToken,
  type AuthenticationMode, type AuthenticationService, type HostLoginService,
} from '@weaveoffice/auth'

import { createApiServer } from '../src/routes/index.js'

const sample = 'ylohFARcnYPRqDUeOKAS44OvskR2KE0msCuurmzX3KU%3D'
const key = Buffer.from('MEQyQjE1N0E5RTE1Njk0Ng==', 'base64')
let checks = 0

function encrypt(plaintext: string): string {
  const cipher = createCipheriv('sm4-cbc', key, key)
  return Buffer.concat([cipher.update(plaintext), cipher.final()]).toString('base64')
}

interface FixtureOptions {
  unavailable?: boolean
  revoked?: boolean
  refreshFailure?: boolean
  loginFailure?: boolean
  reuseSession?: boolean
}

async function withFixture(
  mode: AuthenticationMode,
  options: FixtureOptions,
  test: (fixture: ReturnType<typeof makeFixture>) => Promise<void>,
): Promise<void> {
  const fixture = makeFixture(mode, options)
  try { await test(fixture); checks++ }
  finally { await fixture.api.close() }
}

function makeFixture(mode: AuthenticationMode, options: FixtureOptions) {
  const calls: Array<{ userId: string; currentToken: string | null | undefined }> = []
  const refreshedHashes: string[] = []
  const discardedTokens: string[] = []
  const hostLogin: HostLoginService = {
    async login(userId, currentToken) {
      calls.push({ userId, currentToken })
      if (options.loginFailure) throw new Error('Expected host service failure')
      return options.unavailable ? null : {
        user: { userId, userName: '数据库姓名' },
        token: options.reuseSession && currentToken ? currentToken : 'server-issued-session',
        expiresAt: new Date('2040-01-01T00:00:00.000Z'),
        revokedSessionTokenHash: options.revoked ? hashSessionToken('old-session') : undefined,
      }
    },
  }
  const authentication: AuthenticationService = {
    async authenticate() { throw new Error('Session lookup belongs to HostLoginService') },
    async authorizeDocument() { throw new Error('Login must not grant document access') },
    async login() { return null },
    async register() { throw new Error('Not used') },
    async logout(token) { discardedTokens.push(token) },
  }
  const api = createApiServer({
    authentication, authenticationMode: mode, hostLogin, secureCookies: true,
    accessRefresher: {
      async refresh(event) {
        assert.ok('sessionTokenHash' in event)
        assert.ok(event.sessionTokenHash)
        refreshedHashes.push(event.sessionTokenHash)
        if (options.refreshFailure) throw new Error('Expected shard notification failure')
      },
    },
  })
  const errors: unknown[] = []
  api.log.error = (error, message) => { errors.push({ error, message }) }
  const post = (payload: unknown, cookie?: string, url = '/api/v1/auth/gdt-login') => api.inject({
    method: 'POST', url, payload,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
  })
  return { api, post, calls, refreshedHashes, discardedTokens, errors }
}

for (const mode of ['local', 'host', 'hybrid'] as const) {
  await withFixture(mode, {}, async ({ post, calls }) => {
    const response = await post({ token: sample })
    assert.equal(response.statusCode, mode === 'local' ? 404 : 200)
    if (mode === 'local') { assert.equal(calls.length, 0); return }
    assert.deepEqual(calls, [{ userId: 'w14645', currentToken: null }])
    assert.deepEqual(response.json(), {
      user: { userId: 'w14645', userName: '数据库姓名' }, sessionToken: 'server-issued-session',
    })
    assert.equal(readSessionToken(response.headers['set-cookie']), 'server-issued-session')
    assert.match(response.headers['set-cookie']!, /HttpOnly; SameSite=Lax;.*Secure/u)
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.ok(!response.body.includes(sample) && !response.body.includes('20261029133928'))
  })
}

await withFixture('host', { reuseSession: true }, async ({ post, calls }) => {
  const response = await post({ token: sample }, 'weaveoffice_session=existing-session')
  assert.equal(response.statusCode, 200)
  assert.equal(response.json<{ sessionToken: string }>().sessionToken, 'existing-session')
  assert.equal(readSessionToken(response.headers['set-cookie']), 'existing-session')
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.deepEqual(calls, [{ userId: 'w14645', currentToken: 'existing-session' }])
})

for (const token of [sample, decodeURIComponent(sample)]) {
  await withFixture('hybrid', {}, async ({ post, calls, refreshedHashes }) => {
    assert.equal((await post({ token }, 'weaveoffice_session=old-session')).statusCode, 200)
    assert.deepEqual(calls, [{ userId: 'w14645', currentToken: 'old-session' }])
    assert.deepEqual(refreshedHashes, [])
  })
}

for (const plaintext of ['A10001,', '00123,old-timestamp', 'Case.ID_-9,more,fields']) {
  await withFixture('host', {}, async ({ post, calls }) => {
    assert.equal((await post({ token: encrypt(plaintext) })).statusCode, 200)
    assert.equal(calls[0]?.userId, plaintext.slice(0, plaintext.indexOf(',')))
  })
}

for (const payload of [
  {}, { userId: 'w14645' }, { token: null }, { token: 123 }, { token: '' },
  { token: 'a'.repeat(MAX_GDT_TOKEN_LENGTH + 1) },
  { token: sample, userId: 'other-user' }, { token: sample, real_name: 'spoof' },
  sample, [sample], null,
]) {
  await withFixture('host', {}, async ({ post, calls }) => {
    const response = await post(payload)
    assert.equal(response.statusCode, 400)
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
    assert.equal(calls.length, 0)
  })
}

for (const token of [
  'w14645', '%', 'AAAA', 'not-an-encrypted-token', encodeURIComponent(sample),
  ...['w14645', ',20261029133928', ' user,tail', 'user ,tail', '用户,tail', '_user,tail', `${'a'.repeat(37)},tail`]
    .map(encrypt),
]) {
  await withFixture('host', {}, async ({ post, calls, errors, refreshedHashes }) => {
    const response = await post({ token }, 'weaveoffice_session=existing-session')
    assert.equal(response.statusCode, 401)
    assert.equal(response.json().error.code, 'GDT_TOKEN_INVALID')
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
    assert.equal(calls.length, 0, 'Invalid credentials must not create or revoke any session')
    assert.equal(errors.length, 0, 'Invalid tokens must not expose cryptographic error logs')
    assert.equal(refreshedHashes.length, 0)
  })
}

await withFixture('host', { unavailable: true }, async ({ post, calls, refreshedHashes }) => {
  const response = await post({ token: sample }, 'weaveoffice_session=old-session')
  assert.equal(response.statusCode, 401)
  assert.equal(response.json().error.code, 'HOST_USER_UNAVAILABLE')
  assert.equal(response.headers['set-cookie'], undefined)
  assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
  assert.equal(calls.length, 1)
  assert.equal(refreshedHashes.length, 0)
})

await withFixture('hybrid', { revoked: true }, async ({ post, refreshedHashes }) => {
  const response = await post({ token: sample }, 'weaveoffice_session=old-session')
  assert.equal(response.statusCode, 200)
  assert.equal(response.json<{ sessionToken: string }>().sessionToken, 'server-issued-session')
  assert.equal(readSessionToken(response.headers['set-cookie']), 'server-issued-session')
  assert.deepEqual(refreshedHashes, [hashSessionToken('old-session')])
})

await withFixture('host', { revoked: true, refreshFailure: true }, async ({ post, discardedTokens }) => {
  const response = await post({ token: sample }, 'weaveoffice_session=old-session')
  assert.equal(response.statusCode, 503)
  assert.equal(response.json().error.code, 'HOST_SESSION_SWITCH_REFRESH_FAILED')
  assert.equal(response.headers['set-cookie'], undefined)
  assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
  assert.equal(response.body.includes('server-issued-session'), false)
  assert.deepEqual(discardedTokens, ['server-issued-session'])
})

await withFixture('host', { loginFailure: true }, async ({ post, errors }) => {
  const response = await post({ token: sample })
  assert.equal(response.statusCode, 500)
  assert.equal(response.headers['set-cookie'], undefined)
  assert.equal(Object.hasOwn(response.json(), 'sessionToken'), false)
  assert.equal(response.body.includes('server-issued-session'), false)
  assert.equal(errors.length, 1, 'Infrastructure failures are not invalid-token failures')
})

await withFixture('hybrid', {}, async ({ post, calls }) => {
  const response = await post({ userId: 'A10001' }, undefined, '/api/v1/auth/host-login')
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), { user: { userId: 'A10001', userName: '数据库姓名' } })
  assert.equal(readSessionToken(response.headers['set-cookie']), 'server-issued-session')
  assert.deepEqual(calls, [{ userId: 'A10001', currentToken: null }])
})

console.log(`GDT login HTTP verification passed: ${checks} scenarios; supplied sample, JSON/token validation, mode gating, identity prefix, matching JSON/cookie session tokens, session reuse, unchanged host-login response and shared session-switch failures.`)
