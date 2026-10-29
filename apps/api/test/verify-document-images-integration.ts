import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { createMySqlAuthenticationService, hashSessionToken } from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig, type AppDatabase } from '@weaveoffice/database'
import { createFileService, createMySqlUploadedFileMetadataService } from '@weaveoffice/files'
import { createS3ObjectStorage, readOptionalObjectStorageConfig } from '@weaveoffice/object-storage'

import { createTransactionalTestDatabase } from '../../../scripts/test-database-fixtures.js'
import { createApiServer } from '../src/routes/index.js'

const storageConfig = readOptionalObjectStorageConfig()
if (!storageConfig) throw new Error('Object storage must be enabled for integration verification')
const database = createMySqlDatabase(readDatabaseConfig())
const storage = createS3ObjectStorage(storageConfig)
const connection = await database.getConnection()
const objectKeys: string[] = []
const userId = randomUUID()
const documentId = randomUUID()
// A collaboration key is not necessarily the primary key of its document.
const key = `image-integration-${randomUUID()}`
const token = randomUUID()
const cookie = `weaveoffice_session=${token}`
const statements: string[] = []
let objectReads = 0
const transactionalDatabase = createTransactionalTestDatabase(database, connection)
const countedDatabase: AppDatabase = {
  ...transactionalDatabase,
  execute(sql, values) {
    statements.push(sql)
    return transactionalDatabase.execute(sql, values)
  },
  queryRows(sql, values) {
    statements.push(sql)
    return transactionalDatabase.queryRows(sql, values)
  },
}
const files = createFileService({
  bucket: storageConfig.bucket,
  metadata: createMySqlUploadedFileMetadataService(countedDatabase),
  storage: {
    ...storage,
    getObject(key, options) { objectReads++; return storage.getObject(key, options) },
    async putObject(input, options) {
      objectKeys.push(input.key)
      return storage.putObject(input, options)
    },
  },
})
const api = createApiServer({
  authentication: createMySqlAuthenticationService(countedDatabase), files,
})
let checks = 0

async function expectDownload(fileId: string, status: number, suppliedCookie?: string, expectedQueries?: number) {
  statements.length = 0
  objectReads = 0
  const response = await api.inject({
    method: 'GET', url: `/api/v1/documents/${key}/files/${fileId}`,
    headers: suppliedCookie ? { cookie: suppliedCookie } : {},
  })
  assert.equal(response.statusCode, status, response.body)
  if (expectedQueries !== undefined) assert.equal(statements.length, expectedQueries)
  assert.equal(objectReads, status === 200 || status === 503 ? 1 : 0)
  checks++
  return response
}

try {
  await storage.check()
  await connection.beginTransaction()
  await connection.execute(
    'insert into sys_user (user_name, real_name, password_hash) values (?, ?, ?)',
    [userId, 'Image integration fixture', 'not-a-password'],
  )
  await connection.execute(
    'insert into documents (id, owner_id, collaboration_key, title) values (?, ?, ?, ?)',
    [documentId, userId, key, 'Image integration fixture'],
  )
  await connection.execute(
    "insert into document_members (document_id, user_id, role) values (?, ?, 'owner')",
    [documentId, userId],
  )
  await connection.execute(
    'insert into sessions (id, user_id, token_hash, expires_at) values (?, ?, ?, utc_timestamp(3) + interval 1 hour)',
    [randomUUID(), userId, hashSessionToken(token)],
  )
  const imageBody = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+4QZJXwAAAABJRU5ErkJggg==',
    'base64',
  )
  const image = await files.upload({
    body: imageBody, documentId, ownerId: userId, purpose: 'image',
    contentType: 'image/png', originalName: 'integration.png',
  })
  const attachment = await files.upload({
    body: imageBody, documentId, ownerId: userId, purpose: 'attachment',
    contentType: 'image/png', originalName: 'protected-image-attachment.png',
  })
  await api.listen({ host: '127.0.0.1', port: 0 })
  for (const suppliedCookie of [undefined, 'weaveoffice_session=invalid', cookie]) {
    const response = await expectDownload(image.id, 200, suppliedCookie, 1)
    assert.deepEqual(response.rawPayload, imageBody)
    assert.ok(statements.every(sql => !/sessions|sys_user|document_members/u.test(sql)))
    assert.match(statements[0]!, /join documents d on d.id = f.document_id/u)
  }
  await expectDownload(attachment.id, 401, undefined, 1)
  await expectDownload(attachment.id, 401, 'weaveoffice_session=invalid', 3)
  await expectDownload(attachment.id, 200, cookie, 4)

  statements.length = 0
  objectReads = 0
  const concurrent = await Promise.all(Array.from({ length: 50 }, () => api.inject({
    method: 'GET', url: `/api/v1/documents/${key}/files/${image.id}`,
  })))
  assert.ok(concurrent.every(response => response.statusCode === 200))
  assert.equal(statements.length, 50)
  assert.ok(statements.every(sql => /from uploaded_files f/u.test(sql)))
  assert.equal(objectReads, 50)
  checks++

  // Revoking membership affects attachments, not the deliberately public image URL.
  await connection.execute('delete from document_members where document_id = ? and user_id = ?', [documentId, userId])
  await expectDownload(image.id, 200, cookie, 1)
  await expectDownload(attachment.id, 403, cookie, 4)
  await connection.execute(
    "insert into document_members (document_id, user_id, role) values (?, ?, 'owner')",
    [documentId, userId],
  )

  // Trashing, deleted documents, missing parents, and all nonready file states block reads.
  await connection.execute("update documents set status = 'trashed' where id = ?", [documentId])
  await expectDownload(image.id, 401, undefined, 1)
  await connection.execute("update documents set status = 'active' where id = ?", [documentId])
  for (const status of ['pending', 'deleted']) {
    await connection.execute('update uploaded_files set status = ? where id = ?', [status, image.id])
    await expectDownload(image.id, 404, cookie, 4)
  }
  await connection.execute("update uploaded_files set status = 'ready', deleted_at = utc_timestamp(3) where id = ?", [image.id])
  await expectDownload(image.id, 404, cookie, 4)
  await connection.execute('update uploaded_files set deleted_at = null, bucket = ? where id = ?', ['wrong-bucket', image.id])
  await expectDownload(image.id, 404, cookie, 4)
  await connection.execute('update uploaded_files set bucket = ? where id = ?', [storageConfig.bucket, image.id])

  const wrongDocument = await api.inject({
    method: 'GET', url: `/api/v1/documents/${randomUUID()}/files/${image.id}`,
  })
  assert.equal(wrongDocument.statusCode, 401)
  checks++
  await assert.rejects(() => files.download(image.id, randomUUID()), error =>
    error instanceof Error && 'code' in error && error.code === 'FILE_NOT_FOUND')
  assert.deepEqual(Buffer.from((await files.download(image.id, documentId)).body), imageBody)
  checks++

  await storage.deleteObject(image.objectKey)
  const missingObject = await expectDownload(image.id, 503, undefined, 1)
  assert.equal(missingObject.json().error.code, 'FILE_CONTENT_UNAVAILABLE')
  await connection.execute('delete from documents where id = ?', [documentId])
  await expectDownload(attachment.id, 401, undefined, 1)

  console.log(`Document image integration passed: ${checks} scenarios with real MySQL/MinIO, HTTP routing, 50 concurrent one-SELECT downloads, private attachments and internal download isolation. Fixtures are rolled back.`)
} finally {
  try { await api.close() }
  finally {
    try {
      for (const objectKey of objectKeys) await storage.deleteObject(objectKey)
    } finally {
      try { await connection.rollback() }
      finally {
        connection.release()
        await storage.close()
        await database.close()
      }
    }
  }
}
