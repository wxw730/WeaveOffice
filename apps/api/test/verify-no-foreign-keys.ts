import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { createMySqlAuthenticationService } from '@weaveoffice/auth'
import { createMySqlCollaborationPersistence, createObjectStorageCollaborationSnapshotStore } from '@weaveoffice/collaboration-core'
import { type AppDatabase, type DatabaseConnection, createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createMySqlDocumentVersionService } from '@weaveoffice/document-versions'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createFileService, createMySqlUploadedFileMetadataService } from '@weaveoffice/files'
import type { ObjectStorage, StoredObject } from '@weaveoffice/object-storage'
import { createMySqlDocumentShareService } from '@weaveoffice/sharing'
import * as Y from 'yjs'

import { cleanupDatabaseTestUsers } from '../../../scripts/test-database-fixtures.js'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function promptly<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Unrelated work was blocked by a document/object-storage lock.')), 2_000)
    })])
  } finally { clearTimeout(timer) }
}

function wrapConnections(database: AppDatabase, wrap: (connection: DatabaseConnection) => DatabaseConnection): AppDatabase {
  return { ...database, async getConnection() { return wrap(await database.getConnection()) } }
}

async function verify(): Promise<void> {
  const database = createMySqlDatabase(readDatabaseConfig())
  const userIds: string[] = []
  const objects = new Map<string, StoredObject>()
  let duringPut: (() => Promise<void>) | undefined
  const storage: ObjectStorage = {
    async check() {}, async close() {},
    async deleteObject(key) { objects.delete(key) },
    async getObject(key) { const value = objects.get(key); assert.ok(value); return value },
    async headObject(key) { return objects.get(key) ?? null },
    async putObject(input) {
      objects.set(input.key, { body: input.body, contentLength: input.body.byteLength, contentType: input.contentType, etag: 'test', lastModified: new Date(), metadata: input.metadata ?? {} })
      await duringPut?.()
      return { etag: 'test' }
    },
  }
  const snapshots = createObjectStorageCollaborationSnapshotStore(storage)
  const documents = createMySqlDocumentService(database, snapshots)
  const metadata = createMySqlUploadedFileMetadataService(database)
  const files = createFileService({ bucket: 'verification', metadata, storage })
  const versions = createMySqlDocumentVersionService(database, files)
  const shares = createMySqlDocumentShareService(database)
  const persistence = createMySqlCollaborationPersistence(database, { snapshots })
  const ydoc = new Y.Doc()
  ydoc.getMap('test').set('value', 'initial')
  const update = Y.encodeStateAsUpdate(ydoc)
  ydoc.destroy()
  try {
    const fkRows = await database.queryRows<{ count: string }>('select count(*) as count from information_schema.referential_constraints where constraint_schema = database()')
    assert.equal(Number(fkRows[0]?.count), 0)
    const auth = createMySqlAuthenticationService(database)
    const owner = await auth.register({ userId: `no-fk-${randomUUID().slice(0, 8)}`, userName: 'No-FK test', password: 'verification-password' })
    const userId = owner.user.userId
    userIds.push(userId)
    assert.ok(await auth.login(userId, 'verification-password'))
    assert.equal(await auth.login('missing-user', 'verification-password'), null)
    await assert.rejects(documents.create('missing-user', { title: 'denied', type: 'spreadsheet' }), /user does not exist/)
    const input = { title: 'Relations', type: 'spreadsheet' } as const
    const metadataFailure = wrapConnections(database, connection => ({ ...connection, async execute(sql, values) {
      if (sql.includes('insert into yjs_document_snapshots')) throw new Error('Injected initial snapshot metadata failure')
      return connection.execute(sql, values)
    } }))
    await assert.rejects(createMySqlDocumentService(metadataFailure, snapshots).create(userId, input, update), /Injected/)
    assert.equal(objects.size, 0)
    assert.deepEqual(await documents.list(userId), [])
    let loseReply = true
    const uncertain = wrapConnections(database, connection => ({ ...connection, async commit() {
      await connection.commit()
      if (loseReply) { loseReply = false; throw new Error('Lost commit reply') }
    } }))
    const doc = await createMySqlDocumentService(uncertain, snapshots).create(userId, input, update)
    assert.equal(objects.size, 1)
    assert.equal(await persistence.load(doc.collaborationKey), update, 'Verified initial snapshot should pass through unchanged')
    const key = [...objects.keys()][0]!
    const original = objects.get(key)!
    objects.set(key, { ...original, body: new Uint8Array(update.length) })
    await assert.rejects(persistence.load(doc.collaborationKey), /checksum/)
    objects.set(key, original)
    const noIO = createMySqlCollaborationPersistence(database, { snapshots: {
      ...snapshots,
      async load() { throw new Error('Unexpected download') },
      async save() { throw new Error('Unexpected upload') },
    } })
    await noIO.compact(doc.collaborationKey)
    assert.equal(noIO.getCompactionDiagnostics?.().last?.skipped, 'snapshot_current')
    await noIO.close()
    const other = await documents.create(userId, { title: 'Independent', type: 'document' })
    await assert.rejects(documents.addMember(userId, doc.id, 'missing-user', 'editor'))
    const upload = { body: new Uint8Array([1, 2]), contentType: 'application/vnd.weaveoffice.yjs-update', documentId: doc.id, originalName: 'test.yjs', ownerId: userId, purpose: 'archive' as const }
    await assert.rejects(files.upload({ ...upload, documentId: randomUUID() }))
    await assert.rejects(files.upload({ ...upload, ownerId: 'missing-user' }))
    await shares.create(userId, doc.id, { role: 'viewer' })
    const version = await versions.create({ documentId: doc.id, createdBy: userId, snapshot: update })
    const fileRows = await database.queryRows<{ file_id: string }>('select file_id from document_versions where id = ?', [version.id])
    const fileId = fileRows[0]!.file_id
    const edited = new Y.Doc()
    Y.applyUpdate(edited, update)
    const vector = Y.encodeStateVector(edited)
    edited.getMap('test').set('value', 'edited')
    await persistence.save(doc.collaborationKey, Y.encodeStateAsUpdate(edited, vector))
    edited.destroy()
    const revisions = await database.queryRows<{ revision_no: string }>(
      'select revision_no from yjs_document_updates where document_id = ?', [doc.id],
    )
    assert.deepEqual(revisions.map(row => Number(row.revision_no)), [2])
    const verifyEdit = async () => {
      const reader = new Y.Doc()
      Y.applyUpdate(reader, (await persistence.load(doc.collaborationKey))!)
      assert.equal(reader.getMap('test').get('value'), 'edited')
      reader.destroy()
    }
    await verifyEdit()
    await persistence.compact(doc.collaborationKey)
    await verifyEdit()
    await persistence.save(doc.collaborationKey, update)
    assert.ok(await persistence.load(doc.collaborationKey))
    assert.equal(await documents.permanentlyDelete(userId, doc.id), false, 'Active document cannot be permanently deleted.')
    await documents.trash(userId, doc.id)
    await assert.rejects(shares.create(userId, doc.id, { role: 'viewer' }))
    await assert.rejects(files.upload(upload))

    const failing = wrapConnections(database, connection => ({ ...connection, async execute(sql, values) {
      if (sql.startsWith('update uploaded_files set document_id')) throw new Error('Injected cleanup failure')
      return connection.execute(sql, values)
    } }))
    await assert.rejects(createMySqlDocumentService(failing, snapshots).permanentlyDelete(userId, doc.id), /Injected/)
    for (const table of ['document_members', 'document_shares', 'document_versions', 'yjs_document_snapshots', 'yjs_document_updates']) {
      const rows = await database.queryRows<{ count: string }>(`select count(*) as count from ${table} where document_id = ?`, [doc.id])
      assert.ok(Number(rows[0]?.count) > 0, `${table} cleanup must roll back`)
    }
    assert.equal((await metadata.findById(fileId))?.documentId, doc.id)

    await verifyEdit()
    const locked = deferred(), release = deferred(), attempted = deferred()
    const deleting = wrapConnections(database, connection => ({ ...connection, async queryRows<Row extends object>(sql: string, values?: Parameters<DatabaseConnection['queryRows']>[1]) {
      const rows = await connection.queryRows<Row>(sql, values)
      if (sql.includes("d.status = 'trashed'") && sql.includes('for update')) { locked.resolve(); await release.promise }
      return rows
    } }))
    const deletingPromise = createMySqlDocumentService(deleting, snapshots).permanentlyDelete(userId, doc.id)
    await locked.promise
    let waitingUpload: Promise<unknown> | undefined
    let waitingSave: Promise<unknown> | undefined
    try {
      const waitingDb = wrapConnections(database, connection => ({ ...connection, async queryRows<Row extends object>(sql: string, values?: Parameters<DatabaseConnection['queryRows']>[1]) {
        if (sql === 'select status from documents where id = ? for update') attempted.resolve()
        return connection.queryRows<Row>(sql, values)
      } }))
      const waitingFiles = createFileService({ bucket: 'verification', metadata: createMySqlUploadedFileMetadataService(waitingDb), storage })
      waitingUpload = assert.rejects(waitingFiles.upload(upload))
      await attempted.promise
      waitingSave = assert.rejects(persistence.save(doc.collaborationKey, update))
      const independent = await promptly(files.upload({ ...upload, documentId: other.id }))
      await files.remove(independent.id, other.id)
    } finally { release.resolve() }
    assert.equal(await deletingPromise, true)
    assert.equal([...objects.keys()].some(key => key.startsWith(`documents/${doc.id}/collaboration-snapshots/`)), false)
    await Promise.all([waitingUpload, waitingSave])
    assert.equal(await documents.permanentlyDelete(userId, doc.id), false)
    assert.equal((await metadata.findById(fileId))?.documentId, null)
    for (const table of ['document_members', 'document_shares', 'document_versions', 'yjs_document_snapshots', 'yjs_document_updates']) {
      const rows = await database.queryRows<{ count: string }>(`select count(*) as count from ${table} where document_id = ?`, [doc.id])
      assert.equal(Number(rows[0]?.count), 0, `${table} must not retain orphan rows`)
    }

    // S3 latency must hold no parent lock; deleting during an upload is safe.
    const late = await documents.create(userId, { title: 'Late upload', type: 'document' })
    duringPut = async () => {
      await promptly(documents.trash(userId, late.id))
      assert.equal(await promptly(documents.permanentlyDelete(userId, late.id)), true)
    }
    await assert.rejects(files.upload({ ...upload, documentId: late.id }))
    duringPut = undefined
    const lateRows = await database.queryRows<{ status: string, document_id: string | null }>('select status, document_id from uploaded_files where owner_id = ? and object_key like ?', [userId, `documents/${late.id}/%`])
    assert.equal(lateRows[0]?.status, 'deleted')
    assert.equal(lateRows[0]?.document_id, null)
    assert.equal([...objects.keys()].some(key => key.startsWith(`documents/${late.id}/`)), false)

    const lateVersion = await documents.create(userId, { title: 'Late version', type: 'document' })
    const raceVersions = createMySqlDocumentVersionService(database, { ...files, async upload(input) {
      const file = await files.upload(input)
      await documents.trash(userId, lateVersion.id)
      await documents.permanentlyDelete(userId, lateVersion.id)
      return file
    } })
    await assert.rejects(raceVersions.create({ documentId: lateVersion.id, createdBy: userId, snapshot: update }))
    assert.deepEqual(await versions.list(lateVersion.id), [])

    // A file returned by a storage adapter must still be a real ready archive
    // belonging to this document/user, not a stale or cross-document reference.
    const wrong = await files.upload({ ...upload, documentId: other.id })
    const target = await documents.create(userId, { title: 'Wrong archive', type: 'document' })
    const invalidVersions = createMySqlDocumentVersionService(database, { ...files, async upload() { return wrong } })
    await assert.rejects(invalidVersions.create({ documentId: target.id, createdBy: userId, snapshot: update }))
    assert.deepEqual(await versions.list(target.id), [])
    console.log('No-FK verification passed: zero constraints, reference validation, delete rollback/cleanup, concurrent upload/save, independent rooms, late upload compensation, and version archive validation.')
  } finally {
    await persistence.close()
    await cleanupDatabaseTestUsers(database, userIds)
    await database.close()
  }
}

void verify().catch((error: unknown) => { console.error(error); process.exitCode = 1 })
