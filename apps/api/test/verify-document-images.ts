import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import type { AuthenticationService } from '@weaveoffice/auth'
import type { AppDatabase } from '@weaveoffice/database'
import {
  createFileService, createMySqlUploadedFileMetadataService, type UploadedFile,
} from '@weaveoffice/files'
import type { ObjectStorage } from '@weaveoffice/object-storage'

import { createApiServer } from '../src/routes/index.js'

const key = 'document-image-policy'
const documentId = randomUUID()
const fileId = randomUUID()
const cookie = 'weaveoffice_session=valid-session'
const body = Buffer.from('image-content')
let checks = 0

interface FixtureOptions {
  file?: Partial<UploadedFile>
  missing?: boolean
  inactiveDocument?: boolean
  denied?: boolean
  viewer?: boolean
  wrongAccessDocument?: boolean
  storageFailure?: boolean
  wrongSize?: boolean
  databaseFailure?: boolean
}

function createFixture(options: FixtureOptions = {}) {
  const file: UploadedFile = {
    id: fileId, documentId, bucket: 'images-test', objectKey: 'documents/test/image.png',
    originalName: '图片.png', byteSize: body.byteLength, contentType: 'image/png',
    ownerId: 'test-owner', sha256: '0'.repeat(64), etag: null,
    purpose: 'image', status: 'ready', deletedAt: null,
    createdAt: new Date(), updatedAt: new Date(), ...options.file,
  }
  let queries = 0
  let authentications = 0
  let authorizations = 0
  let reads = 0
  const database: AppDatabase = {
    async check() {},
    async close() {},
    async execute() { throw new Error('Image GET must not write to MySQL') },
    async getConnection() { throw new Error('Image GET must not start a transaction') },
    async queryRows<Row extends object>(sql: string, values?: readonly unknown[]): Promise<Row[]> {
      queries++
      assert.match(sql, /from uploaded_files f\s+join documents d on d.id = f.document_id/u)
      assert.match(sql, /f.id = \? and d.collaboration_key = \? and d.status = 'active'/u)
      assert.match(sql, /f.status = 'ready' and f.deleted_at is null/u)
      assert.doesNotMatch(sql, /sessions|sys_user|document_members/u)
      if (options.databaseFailure) throw new Error('Injected database failure')
      if (options.missing || options.inactiveDocument || values?.[0] !== fileId ||
        values[1] !== key || file.status !== 'ready' || file.deletedAt !== null ||
        !file.documentId) return []
      return [{
        id: file.id, owner_id: file.ownerId, document_id: file.documentId,
        bucket: file.bucket, object_key: file.objectKey, original_name: file.originalName,
        content_type: file.contentType, byte_size: file.byteSize, sha256: file.sha256,
        etag: file.etag, purpose: file.purpose, status: file.status,
        created_at: file.createdAt, updated_at: file.updatedAt, deleted_at: file.deletedAt,
      }] as Row[]
    },
  }
  const user = { userId: 'image-reader', userName: 'Reader' }
  const authentication: AuthenticationService = {
    async authenticate(token) {
      authentications++
      return token === 'valid-session' ? user : null
    },
    async authorizeDocument(token, collaborationKey) {
      authorizations++
      assert.equal(token, 'valid-session')
      assert.equal(collaborationKey, key)
      return options.denied ? null : {
        document: {
          id: options.wrongAccessDocument ? randomUUID() : documentId,
          collaborationGeneration: 1, title: 'Image policy test', type: 'spreadsheet',
        },
        role: options.viewer ? 'viewer' : 'editor', user,
      }
    },
    async login() { return null },
    async logout() {},
    async register() { throw new Error('Not used') },
  }
  const storage: ObjectStorage = {
    async check() {},
    async close() {},
    async deleteObject() { throw new Error('GET must not delete objects') },
    async putObject() { throw new Error('Rejected upload must not write objects') },
    async headObject() { throw new Error('No additional object-storage request is needed') },
    async getObject(objectKey) {
      reads++
      assert.equal(objectKey, file.objectKey)
      if (options.storageFailure) throw new Error('Injected object-storage failure')
      return {
        body: options.wrongSize ? new Uint8Array() : body, contentLength: body.byteLength,
        contentType: file.contentType, metadata: {}, etag: null, lastModified: null,
      }
    },
  }
  const files = createFileService({
    bucket: 'images-test', metadata: createMySqlUploadedFileMetadataService(database), storage,
  })
  const api = createApiServer({ authentication, files })
  const get = (suppliedCookie?: string, suppliedKey = key, suppliedId = fileId, query = '') => api.inject({
    method: 'GET', url: `/api/v1/documents/${suppliedKey}/files/${suppliedId}${query}`,
    headers: suppliedCookie === undefined ? {} : { cookie: suppliedCookie },
  })
  return { api, get, counts: () => ({ queries, authentications, authorizations, reads }) }
}

async function withFixture(
  options: FixtureOptions,
  test: (fixture: ReturnType<typeof createFixture>) => Promise<void>,
) {
  const fixture = createFixture(options)
  try { await test(fixture); checks++ }
  finally { await fixture.api.close() }
}

for (const contentType of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']) {
  await withFixture({ file: { contentType } }, async ({ get, counts }) => {
    const response = await get()
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.rawPayload, body)
    assert.equal(response.headers['content-type'], contentType)
    assert.equal(response.headers['cache-control'], 'private, no-store')
    assert.equal(response.headers['x-content-type-options'], 'nosniff')
    assert.match(response.headers['content-disposition'] ?? '', /^inline;/u)
    assert.deepEqual(counts(), { queries: 1, authentications: 0, authorizations: 0, reads: 1 })
  })
}

for (const suppliedCookie of ['', cookie, 'weaveoffice_session=expired', 'weaveoffice_session=%E0%A4%A']) {
  await withFixture({ denied: true }, async ({ get, counts }) => {
    assert.equal((await get(suppliedCookie)).statusCode, 200)
    assert.deepEqual(counts(), { queries: 1, authentications: 0, authorizations: 0, reads: 1 })
  })
}

await withFixture({}, async ({ get, counts }) => {
  assert.equal((await get(undefined, key, fileId, `?shareToken=${'s'.repeat(64)}`)).statusCode, 200)
  assert.equal(counts().authentications, 0)
})

const protectedFiles: Partial<UploadedFile>[] = [
  ...(['attachment', 'import', 'archive', 'export', 'thumbnail'] as const)
    .map(purpose => ({ purpose, contentType: 'image/png' })),
  ...['image/svg+xml', 'text/html', 'image/avif', 'image/png; charset=utf-8', 'image/PNG']
    .map(contentType => ({ purpose: 'image' as const, contentType })),
  { purpose: 'attachment', contentType: 'application/pdf' },
]
for (const file of protectedFiles) {
  await withFixture({ file }, async ({ get, counts }) => {
    assert.equal((await get()).statusCode, 401, 'Not every image MIME or file purpose is public')
    assert.equal(counts().reads, 0)
    assert.equal((await get('weaveoffice_session=expired')).statusCode, 401)
    assert.equal(counts().reads, 0)
    const response = await get(cookie)
    assert.equal(response.statusCode, 200, 'Protected files still work for authorized users')
    assert.equal(counts().authentications, 2)
    assert.equal(counts().authorizations, 1)
    assert.equal(counts().queries, 3, 'Reuse metadata instead of reading it again after authorization')
    assert.equal(counts().reads, 1)
  })
}

for (const options of [
  { missing: true }, { inactiveDocument: true },
  { file: { status: 'pending' as const } }, { file: { status: 'deleted' as const } },
  { file: { deletedAt: new Date() } }, { file: { bucket: 'other-bucket' } },
  { file: { documentId: null } },
]) {
  await withFixture(options, async ({ get, counts }) => {
    assert.equal((await get(cookie)).statusCode, 404)
    assert.equal(counts().reads, 0)
    assert.equal((await get()).statusCode, 401, 'Missing files retain the old authentication response')
    assert.equal(counts().reads, 0)
  })
}

await withFixture({}, async ({ get, counts }) => {
  assert.equal((await get(undefined, 'another-document')).statusCode, 401)
  assert.equal((await get(cookie, key, randomUUID())).statusCode, 404)
  assert.equal(counts().reads, 0)
})

for (const [options, status] of [
  [{ denied: true }, 403], [{ wrongAccessDocument: true }, 404], [{ viewer: true }, 200],
] as const) {
  await withFixture({ ...options, file: { purpose: 'attachment' } }, async ({ get, counts }) => {
    assert.equal((await get(cookie)).statusCode, status)
    assert.equal(counts().reads, status === 200 ? 1 : 0)
  })
}

for (const options of [{ storageFailure: true }, { wrongSize: true }]) {
  await withFixture(options, async ({ get }) => {
    const response = await get()
    assert.equal(response.statusCode, 503)
    assert.equal(response.json().error.code, 'FILE_CONTENT_UNAVAILABLE')
  })
}

await withFixture({ databaseFailure: true }, async ({ get, counts }) => {
  assert.equal((await get()).statusCode, 500, 'Database failures must not bypass metadata validation')
  assert.equal(counts().reads, 0)
})

await withFixture({}, async ({ api, get, counts }) => {
  await api.listen({ host: '127.0.0.1', port: 0 })
  const responses = await Promise.all(Array.from({ length: 100 }, () => get()))
  assert.ok(responses.every(response => response.statusCode === 200))
  assert.deepEqual(counts(), { queries: 100, authentications: 0, authorizations: 0, reads: 100 })
})

for (const [options, suppliedCookie, status] of [
  [{}, undefined, 401], [{}, 'weaveoffice_session=expired', 401],
  [{ denied: true }, cookie, 403], [{ viewer: true }, cookie, 403],
] as const) {
  await withFixture(options, async ({ api, counts }) => {
    const response = await api.inject({
      method: 'POST', url: `/api/v1/documents/${key}/files?fileName=image.png&purpose=image`,
      headers: { 'content-type': 'image/png', ...(suppliedCookie ? { cookie: suppliedCookie } : {}) },
      payload: body,
    })
    assert.equal(response.statusCode, status)
    assert.equal(counts().queries, 0, 'Upload never enters the public download lookup')
    assert.equal(counts().reads, 0)
  })
}

console.log(`Document image download verification passed: ${checks} scenarios; one metadata SELECT, no session/ACL calls for raster images, protected nonimages/uploads, document/file isolation, failures and 100 concurrent reads.`)
