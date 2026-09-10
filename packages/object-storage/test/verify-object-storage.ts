import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  assertSafeObjectKey,
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '../src/index.js'

async function verify(): Promise<void> {
  assert.equal(readOptionalObjectStorageConfig({}), null)
  assert.throws(
    () =>
      readOptionalObjectStorageConfig({
        OBJECT_STORAGE_ENABLED: 'true',
      }),
    /OBJECT_STORAGE_ACCESS_KEY/,
  )
  assert.throws(() => assertSafeObjectKey('../secret'), /Object key/)
  assert.throws(() => assertSafeObjectKey('/absolute'), /Object key/)

  const config = readOptionalObjectStorageConfig(process.env)
  if (!config) {
    throw new Error(
      'OBJECT_STORAGE_ENABLED=true is required for the object storage integration test.',
    )
  }

  const storage = createS3ObjectStorage(config)
  const key = `verification/${randomUUID()}/hello.txt`
  const body = new TextEncoder().encode('WeaveOffice object storage check')

  try {
    await storage.check()
    assert.equal(await storage.headObject(key), null)

    const putResult = await storage.putObject({
      body,
      contentType: 'text/plain; charset=utf-8',
      key,
      metadata: { verification: 'true' },
    })
    assert.ok(putResult.etag)

    const metadata = await storage.headObject(key)
    assert.ok(metadata)
    assert.equal(metadata.contentLength, body.byteLength)
    assert.equal(metadata.contentType, 'text/plain; charset=utf-8')
    assert.equal(metadata.metadata.verification, 'true')

    const stored = await storage.getObject(key)
    assert.deepEqual(stored.body, body)
    assert.equal(stored.etag, metadata.etag)

    await storage.deleteObject(key)
    assert.equal(await storage.headObject(key), null)
  } finally {
    await storage.close()
  }

  console.log(
    'Object storage verification passed: health, upload, metadata, download, and cleanup.',
  )
}

void verify().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
