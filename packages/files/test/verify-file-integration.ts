import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  createMySqlDatabase,
  readDatabaseConfig,
  type AppDatabase,
} from '@weaveoffice/database'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'

import {
  createFileService,
  createMySqlUploadedFileMetadataService,
  type UploadedFile,
} from '../src/index.js'

async function verify(): Promise<void> {
  const storageConfig = readOptionalObjectStorageConfig()
  if (!storageConfig) {
    throw new Error(
      'OBJECT_STORAGE_ENABLED=true is required for the file integration test.',
    )
  }

  const database = createMySqlDatabase(readDatabaseConfig())
  const storage = createS3ObjectStorage(storageConfig)
  const connection = await database.getConnection()
  let uploadedFile: UploadedFile | null = null

  try {
    await storage.check()
    await connection.beginTransaction()
    const userId = randomUUID()
    const documentId = randomUUID()
    await connection.execute(
      `insert into users (id, email, display_name, password_hash)
       values (?, ?, ?, ?)`,
      [
        userId,
        `file-integration-${randomUUID()}@example.test`,
        'File Integration Test',
        'not-a-real-password-hash',
      ],
    )
    await connection.execute(
      `insert into documents (id, owner_id, collaboration_key, title)
       values (?, ?, ?, ?)`,
      [documentId, userId, documentId, 'File Integration Test'],
    )
    await connection.execute(
      `insert into document_members (document_id, user_id, role)
       values (?, ?, 'owner')`,
      [documentId, userId],
    )

    const transactionalDatabase: AppDatabase = {
      async check() {},
      async close() {},
      execute: (sql, values) => connection.execute(sql, values),
      async getConnection() {
        throw new Error('Nested transactions are not supported by this test.')
      },
      queryRows: (sql, values) => connection.queryRows(sql, values),
    }
    const metadata = createMySqlUploadedFileMetadataService(
      transactionalDatabase,
    )
    const files = createFileService({
      bucket: storageConfig.bucket,
      metadata,
      storage,
    })
    const body = new TextEncoder().encode('WeaveOffice MySQL + MinIO check')
    uploadedFile = await files.upload({
      body,
      contentType: 'text/plain; charset=utf-8',
      documentId,
      originalName: 'integration.txt',
      ownerId: userId,
      purpose: 'attachment',
    })

    assert.equal(uploadedFile.status, 'ready')
    assert.equal(uploadedFile.documentId, documentId)
    assert.ok(uploadedFile.etag)
    assert.deepEqual(
      (await files.download(uploadedFile.id, documentId)).body,
      body,
    )
  } finally {
    try {
      if (uploadedFile) {
        await storage.deleteObject(uploadedFile.objectKey)
      }
    } finally {
      try {
        await connection.rollback()
      } finally {
        connection.release()
        await storage.close()
        await database.close()
      }
    }
  }

  console.log(
    'File integration verification passed: MySQL metadata and MinIO content completed a clean upload/download lifecycle.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
