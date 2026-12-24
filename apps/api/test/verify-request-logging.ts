import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AuthenticationService } from '@weaveoffice/auth'
import { createApiServer } from '../src/routes/index.js'
import { createExpressApiServer, type ApiServer } from '../src/routes/api-server.js'

const authentication: AuthenticationService = {
  async authenticate() { return null },
  async authorizeDocument() { return null },
  async login() { return null },
  async register() { throw new Error('not used') },
  async logout() {},
}

type LogRecord = Record<string, unknown>
async function capture(api: ApiServer, options: Parameters<ApiServer['inject']>[0]) {
  const lines: string[] = []
  const original = console.log
  console.log = (line: string) => { lines.push(line) }
  try {
    const response = await api.inject(options)
    assert.equal(lines.length, 1)
    assert.ok(!lines[0].includes('\n'))
    assert.ok(!lines[0].includes('PRIVATE'), 'sensitive value appeared in log')
    const record = JSON.parse(lines[0]) as LogRecord
    assert.equal(record.event, 'api_request')
    assert.equal(record.method, options.method)
    assert.equal(record.statusCode, response.statusCode)
    assert.equal(record.requestId, response.headers['x-request-id'])
    assert.ok(typeof record.durationMs === 'number')
    return { record, response }
  } finally { console.log = original }
}

await test('real 401 responses distinguish missing and unreadable cookies without leaking credentials', async () => {
  const api = createApiServer({ logger: true, authentication, authenticationMode: 'hybrid',
    hostLogin: { async login() { return null } } })
  try {
    for (const [cookie, present, readable] of [
      ['other=PRIVATE', false, false],
      ['weaveoffice_session=%PRIVATE', true, false],
      ['weaveoffice_session=PRIVATE', true, true],
    ] as const) {
      const { record, response } = await capture(api, {
        method: 'GET', url: '/api/v1/auth/me', headers: { cookie, authorization: 'Bearer PRIVATE' },
      })
      assert.equal(response.statusCode, 401)
      assert.equal(record.sessionCookiePresent, present)
      assert.equal(record.sessionTokenReadable, readable)
      assert.equal(record.requestBody, null)
      assert.deepEqual(record.responseBody, response.json())
    }
    const login = await capture(api, {
      method: 'POST', url: '/api/v1/auth/login', payload: { userId: 'PRIVATE0023', password: 'PRIVATEPASSWORD' },
    })
    assert.equal(login.response.statusCode, 401)
    assert.deepEqual(login.record.requestBody, { userId: '***0023', password: '[redacted]' })
    assert.deepEqual(login.record.responseBody, login.response.json())
    const gdt = await capture(api, { method: 'POST', url: '/api/v1/auth/gdt-login', payload: { token: 'PRIVATE' } })
    assert.equal(gdt.response.statusCode, 503)
    assert.deepEqual(gdt.record.requestBody, { token: '[redacted]' })
    const denied = await capture(api, { method: 'GET', url: '/api/v1/documents/test-doc/access?shareToken=' + 'PRIVATE'.repeat(5) })
    assert.equal(denied.response.statusCode, 401)
    assert.deepEqual(denied.record.params, { collaborationKey: 'test-doc' })
    assert.deepEqual(denied.record.query, { shareToken: '[redacted]' })
    const invalid = await capture(api, { method: 'POST', url: '/api/v1/auth/login', payload: { password: 'PRIVATE' } })
    const numeric = await capture(api, { method: 'POST', url: '/api/v1/auth/login', payload: { userId: 12345678 } })
    assert.deepEqual(numeric.record.requestBody, { userId: '[redacted]' })
    await capture(api, { method: 'POST', url: '/api/v1/auth/gdt-login?bad=PRIVATE', payload: { typo: 'PRIVATE' } })
    assert.equal(invalid.record.validationTarget, 'body')
    assert.equal(invalid.response.statusCode, 400)
    const ok = await capture(api, { method: 'GET', url: '/api/v1/status?token=PRIVATE' })
    assert.equal(ok.response.statusCode, 200)
    assert.ok(!('responseBody' in ok.record) && !('requestBody' in ok.record))
  } finally { await api.close() }
})

await test('malformed and large requests, binary, nested bodies, share URLs and failed handlers', async () => {
  const api = createExpressApiServer(true)
  api.post('/new', {}, (req, reply) => reply.code(201).send({ role: 'editor', nested: req.body, token: 'PRIVATE' }))
  api.post('/upload', { rawBody: { bodyLimit: 200, contentTypes: ['application/octet-stream'] } },
    (_req, reply) => reply.code(403).send({ error: { code: 'DENIED', message: '没有权限' } }))
  api.get('/api/v1/shares/:shareToken', {}, (_req, reply) => reply.code(204).send())
  api.get('/batch', {}, (_req, reply) => reply.code(400).send({
    error: { code: 'DOCUMENT_USER_NOT_FOUND', message: '未找到 2 名注册用户，工号包括：PRIVATE1001、PRIVATE1002。本批未添加任何成员。' },
  }))
  api.get('/failure', {}, () => { throw new Error('PRIVATE') })
  const errors: unknown[] = []
  api.log.error = error => { errors.push(error) }
  api.finalize()
  try {
    const created = await capture(api, { method: 'POST', url: '/new', payload: {
      members: [{ role: 'editor', session_token: 'PRIVATE', secretKey: 'PRIVATE' }], userIds: ['PRIVATE2222'],
    } })
    assert.equal(created.response.json().token, 'PRIVATE')
    assert.deepEqual(created.record.responseBody, { role: 'editor', nested: created.record.requestBody, token: '[redacted]' })
    const noContent = await capture(api, { method: 'GET', url: '/api/v1/shares/PRIVATE' })
    assert.equal(noContent.record.responseBody, null)
    assert.deepEqual(noContent.record.params, { shareToken: '[redacted]' })
    const upload = await capture(api, { method: 'POST', url: '/upload', payload: Buffer.from('PRIVATE'),
      headers: { 'content-type': 'application/octet-stream' } })
    assert.deepEqual(upload.record.requestBody, { binary: true, bytes: 7 })
    const missing = await capture(api, { method: 'POST', url: '/api/v1/shares/PRIVATE/other?exportTicket=PRIVATE',
      payload: { members: Array(500).fill({ role: 'viewer' }) } })
    assert.equal(missing.response.statusCode, 404)
    assert.match(JSON.stringify(missing.record.requestBody), /truncated/)
    for (const [payload, status] of [['{"token":"PRIVATE', 400], ['"PRIVATE' + 'a'.repeat(1024 * 1024) + '"', 413]] as const) {
      const { record, response } = await capture(api, { method: 'POST', url: '/new', payload,
        headers: { 'content-type': 'application/json' } })
      assert.equal(response.statusCode, status)
      assert.ok(record.bodyParseError)
      assert.deepEqual(record.responseBody, response.json())
    }
    const batch = await capture(api, { method: 'GET', url: '/batch' })
    assert.match(JSON.stringify(batch.record.responseBody), /\*\*\*1001、\*\*\*1002/)
    const failure = await capture(api, { method: 'GET', url: '/failure' })
    assert.equal(failure.response.statusCode, 500)
    assert.deepEqual(failure.record.responseBody, failure.response.json())
    assert.ok(!JSON.stringify(errors).includes('PRIVATE'))
  } finally { await api.close() }
})
