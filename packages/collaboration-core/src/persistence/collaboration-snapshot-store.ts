import { createHash, randomUUID } from 'node:crypto'

import type { ObjectStorage } from '@weaveoffice/object-storage'

const SNAPSHOT_CONTENT_TYPE = 'application/vnd.weaveoffice.yjs-update'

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
  delete(descriptor: Pick<CollaborationSnapshotDescriptor, 'objectKey'>): Promise<void>
  load(descriptor: CollaborationSnapshotDescriptor): Promise<Uint8Array>
  save(input: SaveCollaborationSnapshotInput): Promise<CollaborationSnapshotDescriptor>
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
): CollaborationSnapshotStore {
  return {
    async close() {
      await storage.close()
    },

    async delete(descriptor) {
      await storage.deleteObject(descriptor.objectKey)
    },

    async load(descriptor) {
      assertValidDescriptor(descriptor)
      const stored = await storage.getObject(descriptor.objectKey)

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

    async save(input) {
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
      const result = await storage.putObject({
        body: input.snapshot,
        contentType: SNAPSHOT_CONTENT_TYPE,
        key: objectKey,
        metadata: {
          documentid: input.documentId,
          sequence: String(input.sequence),
          sha256: digest,
        },
      })

      return {
        byteSize: input.snapshot.byteLength,
        etag: result.etag,
        objectKey,
        sha256: digest,
      }
    },
  }
}
