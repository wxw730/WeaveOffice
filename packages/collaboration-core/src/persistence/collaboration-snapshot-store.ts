import { createHash, randomUUID } from 'node:crypto'

import type { ObjectStorage } from '@weaveoffice/object-storage'

const SNAPSHOT_CONTENT_TYPE = 'application/vnd.weaveoffice.yjs-update'
export const DEFAULT_COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS = 30_000

export interface CollaborationSnapshotStoreOptions { requestTimeoutMs?: number }
export interface SnapshotRequestOptions { signal?: AbortSignal }

export interface CollaborationSnapshotDescriptor {
  byteSize: number
  etag: string | null
  objectKey: string
  sha256: string
}

export interface SaveCollaborationSnapshotInput {
  documentId: string
  sequence: number
  snapshot: Uint8Array
}

export interface CollaborationSnapshotStore {
  close?(): Promise<void>
  delete(descriptor: Pick<CollaborationSnapshotDescriptor, 'objectKey'>, options?: SnapshotRequestOptions): Promise<void>
  load(descriptor: CollaborationSnapshotDescriptor, options?: SnapshotRequestOptions): Promise<Uint8Array>
  save(input: SaveCollaborationSnapshotInput, options?: SnapshotRequestOptions): Promise<CollaborationSnapshotDescriptor>
}

function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

function assertValidDescriptor(
  descriptor: CollaborationSnapshotDescriptor,
): void {
  if (!Number.isSafeInteger(descriptor.byteSize) || descriptor.byteSize < 1) {
    throw new Error(
      `Invalid collaboration snapshot size for ${descriptor.objectKey}.`,
    )
  }
  if (!/^[a-f0-9]{64}$/u.test(descriptor.sha256)) {
    throw new Error(
      `Invalid collaboration snapshot checksum for ${descriptor.objectKey}.`,
    )
  }
}

export function createObjectStorageCollaborationSnapshotStore(
  storage: ObjectStorage,
  options: CollaborationSnapshotStoreOptions = {},
): CollaborationSnapshotStore {
  const timeoutMs = options.requestTimeoutMs ?? DEFAULT_COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new TypeError('Snapshot requestTimeoutMs must be between 1 and 2147483647.')
  const request = async <T>(operation: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal): Promise<T> => {
    parent?.throwIfAborted()
    const controller = new AbortController()
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
    const timeoutError = new Error('Collaboration snapshot request timed out.')
    timeoutError.name = 'SnapshotRequestTimeoutError'
    const timer = setTimeout(() => controller.abort(timeoutError), timeoutMs)
    try {
      const result = await operation(signal)
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw error
    } finally { clearTimeout(timer) }
  }
  return {
    async close() {
      await storage.close()
    },

    async delete(descriptor, options) {
      await request(signal => storage.deleteObject(descriptor.objectKey, { signal }), options?.signal)
    },

    async load(descriptor, options) {
      assertValidDescriptor(descriptor)
      const stored = await request(signal => storage.getObject(descriptor.objectKey, { signal }), options?.signal)

      if (stored.body.byteLength !== descriptor.byteSize) {
        throw new Error(
          `Collaboration snapshot ${descriptor.objectKey} has an unexpected size.`,
        )
      }
      if (sha256(stored.body) !== descriptor.sha256) {
        throw new Error(
          `Collaboration snapshot ${descriptor.objectKey} failed checksum verification.`,
        )
      }

      return stored.body
    },

    async save(input, options) {
      options?.signal?.throwIfAborted()
      if (!Number.isSafeInteger(input.sequence) || input.sequence < 0) {
        throw new TypeError('Collaboration snapshot sequence must be non-negative.')
      }
      if (input.snapshot.byteLength < 1) {
        throw new TypeError('Collaboration snapshot must not be empty.')
      }

      const digest = sha256(input.snapshot)
      const objectKey = [
        'documents',
        input.documentId,
        'collaboration-snapshots',
        `${input.sequence}-${randomUUID()}.yjs`,
      ].join('/')
      const result = await request(signal => storage.putObject({
        body: input.snapshot,
        contentType: SNAPSHOT_CONTENT_TYPE,
        key: objectKey,
        metadata: {
          documentid: input.documentId,
          sequence: String(input.sequence),
          sha256: digest,
        },
      }, { signal }), options?.signal)

      return {
        byteSize: input.snapshot.byteLength,
        etag: result.etag,
        objectKey,
        sha256: digest,
      }
    },
  }
}
