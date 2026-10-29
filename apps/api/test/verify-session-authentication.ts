import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { createMySqlAuthenticationService, hashSessionToken } from '@weaveoffice/auth'
import type { AppDatabase } from '@weaveoffice/database'
import { FileServiceError, type FileService, type UploadedFile } from '@weaveoffice/files'

import { createApiServer, type ApiServer, type InjectResponse } from '../src/routes/index.js'

const token = 'session-authentication-regression-token'
const cookie = `weaveoffice_session=${token}`
const userId = 'session_test_user'
const userName = 'Session regression user'
const fileId = randomUUID()
const documentId = randomUUID()
const filePath = `/api/v1/documents/session-test-document/files/${fileId}`
const uploadPath = '/api/v1/documents/session-test-document/files?fileName=image.png&purpose=image'
let checks = 0

interface FixtureOptions {
  affectedRows?: number
  lookupEmpty?: boolean
  allowDocument?: boolean
  viewer?: boolean
  missingFile?: boolean
  updateError?: Error
  lookupError?: Error
}

function makeFixture(options: FixtureOptions) {
  const statements: string[] = []
  let downloads = 0
  let uploads = 0
  const database: AppDatabase = {
    async check() {},
    async close() {},
    async getConnection() { throw new Error('Authentication must not introduce a transaction') },
    async execute(sql, values) {
      statements.push(sql)
      assert.match(sql, /update sessions\s+set last_seen_at = utc_timestamp\(3\)/u)
      assert.ok(sql.includes('expires_at > utc_timestamp(3)'))
      assert.deepEqual(values, [hashSessionToken(token)])
      if (options.updateError) throw options.updateError
      return { affectedRows: options.affectedRows ?? 1, insertId: 0 }
    },
    async queryRows<Row extends object>(sql: string, values?: readonly unknown[]): Promise<Row[]> {
      statements.push(sql)
      assert.ok(sql.includes('join sys_user u') && sql.includes('u.status = 1'))
      assert.ok(sql.includes('s.expires_at > utc_timestamp(3)'))
      let rows: object[]
      if (sql.includes('document_members')) {
        assert.deepEqual(values, [hashSessionToken(token), 'session-test-document'])
        rows = options.allowDocument === false ? [] : [{
          user_id: userId, user_name: userName, role: options.viewer ? 'viewer' : 'owner',
          document_id: documentId, title: 'Session test document', type: 'spreadsheet',
          collaboration_generation: 1, session_expires_at: new Date(Date.now() + 60_000),
        }]
      } else {
        assert.deepEqual(values, [hashSessionToken(token)])
        if (options.lookupError) throw options.lookupError
        rows = options.lookupEmpty ? [] : [{ user_id: userId, user_name: userName }]
      }
      return rows as Row[]
    },
  }
  const authentication = createMySqlAuthenticationService(database)
  const file: UploadedFile = {
    id: fileId, documentId, ownerId: userId, originalName: 'attachment.txt',
    contentType: 'text/plain', byteSize: 3, sha256: 'a'.repeat(64), bucket: 'test',
    objectKey: 'session-test/attachment.txt', etag: null, purpose: 'attachment', status: 'ready',
    createdAt: new Date(), updatedAt: new Date(), deletedAt: null,
  }
  const files: FileService = {
    async prepareDocumentDownload(id, collaborationKey) {
      assert.equal(id, fileId)
      assert.equal(collaborationKey, 'session-test-document')
      if (options.missingFile) return null
      return { file, publicImage: false, download: () => files.download(id, documentId) }
    },
    async download(id, expectedDocumentId) {
      downloads++
      assert.equal(id, fileId)
      assert.equal(expectedDocumentId, documentId)
      if (options.missingFile) throw new FileServiceError('FILE_NOT_FOUND', 'Not found')
      return { file, body: Buffer.from('png') }
    },
    async remove() { throw new Error('Not used') },
    async upload(input) {
      uploads++
      assert.equal(input.documentId, documentId)
      assert.equal(input.ownerId, userId)
      return file
    },
  }
  const api = createApiServer({ authentication, files })
  return { api, authentication, statements, downloads: () => downloads, uploads: () => uploads }
}

async function withFixture(
  options: FixtureOptions,
  run: (fixture: ReturnType<typeof makeFixture>) => Promise<void>,
): Promise<void> {
  const fixture = makeFixture(options)
  try { await run(fixture); checks++ }
  finally { await fixture.api.close() }
}

const getFile = (api: ApiServer, suppliedCookie = cookie) => api.inject({
  method: 'GET', url: filePath, headers: { cookie: suppliedCookie },
})

function assertRejected(response: InjectResponse): void {
  assert.equal(response.statusCode, 401)
  assert.deepEqual(response.json(), { error: {
    code: 'AUTHENTICATION_REQUIRED', message: '请先登录后再访问文件。',
  } })
}

for (const affectedRows of [0, 1]) {
  await withFixture({ affectedRows }, async ({ api, statements, downloads }) => {
    const response = await getFile(api)
    assert.equal(response.statusCode, 200)
    assert.equal(response.body, 'png')
    assert.equal(downloads(), 1)
    assert.equal(statements.length, 3, 'One activity UPDATE, one session SELECT, one document authorization; no extra probe')
  })

  await withFixture({ affectedRows, lookupEmpty: true }, async ({ api, statements, downloads }) => {
    assertRejected(await getFile(api))
    assert.equal(statements.length, 2, 'An empty session SELECT rejects even after a one-row UPDATE')
    assert.equal(downloads(), 0)
  })

  await withFixture({ affectedRows, allowDocument: false }, async ({ api, statements, downloads }) => {
    assert.equal((await getFile(api)).statusCode, 403)
    assert.equal(statements.length, 3)
    assert.equal(downloads(), 0, 'A valid session cannot bypass document authorization')
  })

  await withFixture({ affectedRows, missingFile: true }, async ({ api }) => {
    assert.equal((await getFile(api)).statusCode, 404)
  })

  await withFixture({ affectedRows }, async ({ api, statements }) => {
    const response = await api.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } })
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.json(), { user: { userId, userName } })
    assert.equal(statements.length, 2, 'The shared authenticator also fixes non-file API routes')
  })

  await withFixture({ affectedRows }, async ({ api, statements, uploads }) => {
    const response = await api.inject({
      method: 'POST', url: uploadPath,
      headers: { cookie, 'content-type': 'image/png' }, payload: Buffer.from('png'),
    })
    assert.equal(response.statusCode, 201)
    assert.equal(statements.length, 3)
    assert.equal(uploads(), 1)
  })

  await withFixture({ affectedRows, viewer: true }, async ({ api, uploads }) => {
    assert.equal((await getFile(api)).statusCode, 200, 'Viewers may still read authorized attachments')
    const response = await api.inject({
      method: 'POST', url: uploadPath,
      headers: { cookie, 'content-type': 'image/png' }, payload: Buffer.from('png'),
    })
    assert.equal(response.statusCode, 403)
    assert.equal(uploads(), 0, 'The zero-row fix must not grant write access to viewers')
  })
}

for (const suppliedCookie of ['', 'host_session=other-cookie', 'weaveoffice_session=', 'weaveoffice_session=%E0%A4%A']) {
  await withFixture({}, async ({ api, statements, downloads }) => {
    assertRejected(await getFile(api, suppliedCookie))
    assert.equal(statements.length, 0)
    assert.equal(downloads(), 0)
  })
}

await withFixture({ affectedRows: 0 }, async ({ api, statements, downloads }) => {
  await api.listen({ host: '127.0.0.1', port: 0 })
  const responses = await Promise.all(Array.from({ length: 30 }, () => getFile(api)))
  assert.ok(responses.every(response => response.statusCode === 200))
  assert.equal(statements.length, 90, 'Concurrent valid requests have no retry or background SQL')
  assert.equal(downloads(), 30)
})

await withFixture({ affectedRows: 0, lookupEmpty: true }, async ({ api, statements, uploads }) => {
  const response = await api.inject({
    method: 'POST', url: uploadPath,
    headers: { cookie, 'content-type': 'image/png' }, payload: Buffer.from('png'),
  })
  assertRejected(response)
  assert.equal(statements.length, 2)
  assert.equal(uploads(), 0)
})

for (const stage of ['updateError', 'lookupError'] as const) {
  const failure = new Error(`Expected ${stage}`)
  await withFixture({ [stage]: failure }, async ({ authentication, statements }) => {
    await assert.rejects(authentication.authenticate(token), error => error === failure)
    assert.equal(statements.length, stage === 'updateError' ? 1 : 2, 'SQL errors propagate without retry or fallback')
  })
}

console.log(`Session authentication regression passed: ${checks} scenarios; both UPDATE counts, authoritative SELECT, file read/write permissions, missing cookies, concurrent attachments, non-file API and SQL error propagation.`)
