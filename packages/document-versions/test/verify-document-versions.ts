import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import {
  createFileService,
  createMySqlUploadedFileMetadataService,
} from '@weaveoffice/files'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'
import * as Y from 'yjs'

import {
  createMySqlDocumentVersionService,
  DocumentVersionError,
} from '../src/index.js'

async function verify(): Promise<void> {
  const storageConfig = readOptionalObjectStorageConfig()
  if (!storageConfig) {
    console.log('Document version integration skipped: object storage is disabled.')
    return
  }

  const database = createMySqlDatabase(readDatabaseConfig())
  const storage = createS3ObjectStorage(storageConfig)
  const files = createFileService({
    bucket: storageConfig.bucket,
    metadata: createMySqlUploadedFileMetadataService(database),
    storage,
  })
  const versions = createMySqlDocumentVersionService(database, files)
  const userId = randomUUID()
  const documentId = randomUUID()
  const collaborationKey = `version-verification-${randomUUID()}`
  let versionId: string | null = null
  let fileId: string | null = null

  try {
    await database.execute(
      `insert into users (id, email, display_name, password_hash)
       values (?, ?, ?, ?)`,
      [
        userId,
        `version-verification-${randomUUID()}@example.test`,
        'Version Verification',
        'not-a-real-password-hash',
      ],
    )
    await database.execute(
      `insert into documents (id, owner_id, collaboration_key, title)
       values (?, ?, ?, ?)`,
      [documentId, userId, collaborationKey, 'Version Verification'],
    )

    const yDocument = new Y.Doc()
    yDocument.getMap('collaborationMeta').set('schemaVersion', 1)
    yDocument.getMap<Y.Map<unknown>>('sheets').set('sheet-1', new Y.Map())
    const snapshot = Y.encodeStateAsUpdate(yDocument)
    yDocument.destroy()

    const created = await versions.create({
      createdBy: userId,
      documentId,
      snapshot,
    })
    versionId = created.id
    assert.equal(created.documentId, documentId)
    assert.equal(created.createdBy.id, userId)
    assert.equal(created.byteSize, snapshot.byteLength)

    const metadataRows = await database.queryRows<{
      file_id: string
      object_key: string
      purpose: string
      status: string
    }>(
      `select v.file_id, f.object_key, f.purpose, f.status
       from document_versions v
       join uploaded_files f on f.id = v.file_id
       where v.id = ?`,
      [created.id],
    )
    const metadata = metadataRows[0]
    assert.ok(metadata)
    fileId = metadata.file_id
    assert.equal(metadata.purpose, 'archive')
    assert.equal(metadata.status, 'ready')
    assert.match(metadata.object_key, /\/archive\//u)

    const listed = await versions.list(documentId)
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.id, created.id)
    const downloaded = await versions.get(documentId, created.id)
    assert.deepEqual(downloaded.snapshot, snapshot)

    await versions.delete(documentId, created.id)
    assert.deepEqual(await versions.list(documentId), [])
    await assert.rejects(
      () => versions.get(documentId, created.id),
      (error: unknown) =>
        error instanceof DocumentVersionError &&
        error.code === 'DOCUMENT_VERSION_NOT_FOUND',
    )
    const deletedRows = await database.queryRows<{ status: string }>(
      'select status from uploaded_files where id = ?',
      [fileId],
    )
    assert.equal(deletedRows[0]?.status, 'deleted')

    console.log(
      'Document version integration passed: immutable Yjs snapshot upload, MySQL metadata, list/download, and object deletion.',
    )
  } finally {
    if (versionId) {
      await database.execute('delete from document_versions where id = ?', [
        versionId,
      ])
    }
    if (fileId) {
      await database.execute('delete from uploaded_files where id = ?', [fileId])
    }
    await database.execute('delete from documents where id = ?', [documentId])
    await database.execute('delete from users where id = ?', [userId])
    await Promise.allSettled([storage.close(), database.close()])
  }
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
