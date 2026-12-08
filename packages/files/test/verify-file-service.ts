import assert from 'node:assert/strict'
import { XLS_MIME_TYPE } from '@weaveoffice/shared'

import type { ObjectStorage, StoredObject } from '@weaveoffice/object-storage'

import {
  createFileService,
  FileServiceError,
  type ReserveUploadedFileInput,
  type UploadedFile,
  type UploadedFileMetadataService,
} from '../src/index.js'

interface Harness {
  deletedObjectKeys: string[]
  files: Map<string, UploadedFile>
  service: ReturnType<typeof createFileService>
}

function createHarness(failUpload = false): Harness {
  const files = new Map<string, UploadedFile>()
  const objects = new Map<string, StoredObject>()
  const deletedObjectKeys: string[] = []
  const metadata: UploadedFileMetadataService = {
    async findById(id) {
      return files.get(id) ?? null
    },
    async findByDocumentKey(id, collaborationKey) {
      const file = files.get(id)
      return file?.documentId === collaborationKey ? file : null
    },
    async listCleanupCandidates() {
      return []
    },
    async markDeleted(id) {
      const file = files.get(id)
      if (!file) throw new Error('Missing test metadata.')
      files.set(id, {
        ...file,
        deletedAt: new Date('2026-09-10T01:00:00.000Z'),
        status: 'deleted',
      })
    },
    async markReady(id, etag = null) {
      const file = files.get(id)
      if (!file) throw new Error('Missing test metadata.')
      const ready: UploadedFile = { ...file, etag, status: 'ready' }
      files.set(id, ready)
      return ready
    },
    async reserve(input: ReserveUploadedFileInput) {
      if (!input.id) throw new Error('File service must provide a stable id.')
      const file: UploadedFile = {
        bucket: input.bucket,
        byteSize: input.byteSize,
        contentType: input.contentType,
        createdAt: new Date('2026-09-10T00:00:00.000Z'),
        deletedAt: null,
        documentId: input.documentId ?? null,
        etag: null,
        id: input.id,
        objectKey: input.objectKey,
        originalName: input.originalName,
        ownerId: input.ownerId,
        purpose: input.purpose,
        sha256: input.sha256,
        status: 'pending',
        updatedAt: new Date('2026-09-10T00:00:00.000Z'),
      }
      files.set(file.id, file)
      return file
    },
  }
  const storage: ObjectStorage = {
    async check() {},
    async close() {},
    async deleteObject(key) {
      deletedObjectKeys.push(key)
      objects.delete(key)
    },
    async getObject(key) {
      const object = objects.get(key)
      if (!object) throw new Error('Missing test object.')
      return object
    },
    async headObject(key) {
      return objects.get(key) ?? null
    },
    async putObject(input) {
      if (failUpload) throw new Error('Injected object storage failure.')
      objects.set(input.key, {
        body: input.body,
        contentLength: input.body.byteLength,
        contentType: input.contentType,
        etag: 'test-etag',
        lastModified: new Date('2026-09-10T00:00:00.000Z'),
        metadata: input.metadata ?? {},
      })
      return { etag: 'test-etag' }
    },
  }

  return {
    deletedObjectKeys,
    files,
    service: createFileService({ bucket: 'weaveoffice', metadata, storage }),
  }
}

async function verify(): Promise<void> {
  const harness = createHarness()
  const body = new TextEncoder().encode('WeaveOffice attachment')
  const file = await harness.service.upload({
    body,
    contentType: 'text/plain; charset=utf-8',
    documentId: '11111111-1111-4111-8111-111111111111',
    originalName: '说明.txt',
    ownerId: '22222222-2222-4222-8222-222222222222',
    purpose: 'attachment',
  })

  assert.equal(file.status, 'ready')
  assert.equal(file.etag, 'test-etag')
  assert.equal(file.contentType, 'text/plain')
  assert.match(
    file.objectKey,
    /^documents\/11111111-1111-4111-8111-111111111111\/attachment\/\d{4}\/\d{2}\/[0-9a-f-]+\.txt$/u,
  )
  assert.equal(file.sha256.length, 64)

  const imported = await harness.service.upload({
    body: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
    contentType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    documentId: '11111111-1111-4111-8111-111111111111',
    originalName: 'source.xlsx',
    ownerId: '22222222-2222-4222-8222-222222222222',
    purpose: 'import',
  })
  assert.equal(imported.purpose, 'import')
  assert.match(imported.objectKey, /\/import\//u)

  const legacy = await harness.service.upload({
    body: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    contentType: XLS_MIME_TYPE, documentId: imported.documentId!, originalName: 'source.xls',
    ownerId: imported.ownerId, purpose: 'import',
  })
  assert.equal(legacy.contentType, XLS_MIME_TYPE)
  assert.match(legacy.objectKey, /\.xls$/u)
  await assert.rejects(harness.service.upload({
    body: new TextEncoder().encode('<html>not a binary workbook</html>'),
    contentType: XLS_MIME_TYPE, documentId: imported.documentId!, originalName: 'renamed.xls',
    ownerId: imported.ownerId, purpose: 'import',
  }), (error: unknown) => error instanceof FileServiceError && error.code === 'FILE_CONTENT_INVALID')

  const preallocatedImageId = '33333333-3333-4333-8333-333333333333'
  const importedImage = await harness.service.upload({
    body: new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]),
    contentType: 'image/png',
    documentId: '11111111-1111-4111-8111-111111111111',
    fileId: preallocatedImageId,
    originalName: 'excel-image-1.png',
    ownerId: '22222222-2222-4222-8222-222222222222',
    purpose: 'image',
  })
  assert.equal(importedImage.id, preallocatedImageId)
  assert.match(importedImage.objectKey, new RegExp(`${preallocatedImageId}\\.png$`, 'u'))

  const preparedImage = await harness.service.prepareDocumentDownload(importedImage.id, importedImage.documentId!)
  assert.equal(preparedImage?.publicImage, true)
  assert.deepEqual((await preparedImage?.download())?.body, new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]))
  const preparedAttachment = await harness.service.prepareDocumentDownload(file.id, file.documentId!)
  assert.equal(preparedAttachment?.publicImage, false)
  assert.deepEqual((await preparedAttachment?.download())?.body, body)
  assert.equal(await harness.service.prepareDocumentDownload(file.id, 'another-document'), null)

  const archived = await harness.service.upload({
    body: new Uint8Array([1, 2, 3, 4]),
    contentType: 'application/vnd.weaveoffice.yjs-update',
    documentId: '11111111-1111-4111-8111-111111111111',
    originalName: 'version.yjs',
    ownerId: '22222222-2222-4222-8222-222222222222',
    purpose: 'archive',
  })
  assert.equal(archived.purpose, 'archive')
  assert.match(archived.objectKey, /\/archive\//u)
  await harness.service.remove(
    archived.id,
    '11111111-1111-4111-8111-111111111111',
  )
  assert.equal(harness.files.get(archived.id)?.status, 'deleted')
  assert.equal(await harness.service.prepareDocumentDownload(archived.id, archived.documentId!), null)

  const downloaded = await harness.service.download(
    file.id,
    '11111111-1111-4111-8111-111111111111',
  )
  assert.deepEqual(downloaded.body, body)

  await assert.rejects(
    () =>
      harness.service.download(
        file.id,
        '33333333-3333-4333-8333-333333333333',
      ),
    (error: unknown) =>
      error instanceof FileServiceError && error.code === 'FILE_NOT_FOUND',
  )
  await assert.rejects(
    () =>
      harness.service.upload({
        body: new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        ]),
        contentType: 'image/png',
        documentId: '11111111-1111-4111-8111-111111111111',
        fileId: 'invalid-file-id',
        originalName: 'invalid.png',
        ownerId: '22222222-2222-4222-8222-222222222222',
        purpose: 'image',
      }),
    (error: unknown) =>
      error instanceof FileServiceError &&
      error.code === 'FILE_CONTENT_INVALID',
  )
  await assert.rejects(
    () =>
      harness.service.upload({
        body: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        contentType: 'application/pdf',
        documentId: '11111111-1111-4111-8111-111111111111',
        originalName: 'not-an-import.pdf',
        ownerId: '22222222-2222-4222-8222-222222222222',
        purpose: 'import',
      }),
    (error: unknown) =>
      error instanceof FileServiceError &&
      error.code === 'FILE_CONTENT_TYPE_UNSUPPORTED',
  )
  await assert.rejects(
    () =>
      harness.service.upload({
        body: new TextEncoder().encode('not a png'),
        contentType: 'image/png',
        documentId: '11111111-1111-4111-8111-111111111111',
        originalName: 'fake.png',
        ownerId: '22222222-2222-4222-8222-222222222222',
        purpose: 'image',
      }),
    (error: unknown) =>
      error instanceof FileServiceError &&
      error.code === 'FILE_CONTENT_INVALID',
  )

  const failingHarness = createHarness(true)
  await assert.rejects(
    () =>
      failingHarness.service.upload({
        body,
        contentType: 'text/plain',
        documentId: '11111111-1111-4111-8111-111111111111',
        originalName: 'failure.txt',
        ownerId: '22222222-2222-4222-8222-222222222222',
        purpose: 'attachment',
      }),
    (error: unknown) =>
      error instanceof FileServiceError &&
      error.code === 'FILE_CONTENT_UNAVAILABLE',
  )
  assert.equal(failingHarness.files.size, 1)
  assert.equal([...failingHarness.files.values()][0]?.status, 'deleted')
  assert.equal(failingHarness.deletedObjectKeys.length, 1)

  console.log(
    'File service verification passed: validation, object keys, digest, upload, download, document isolation, and failure compensation.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
