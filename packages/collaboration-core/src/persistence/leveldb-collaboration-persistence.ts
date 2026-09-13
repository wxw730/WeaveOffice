import { LeveldbPersistence } from 'y-leveldb'
import * as Y from 'yjs'

import type { CollaborationPersistence } from './collaboration-persistence.js'

type LeveldbOperation = 'load' | 'save' | 'compact' | 'replace' | 'close'

class LeveldbCollaborationPersistenceError extends Error {
  constructor(operation: LeveldbOperation, documentId?: string) {
    super(
      `LevelDB collaboration persistence ${operation} failed${
        documentId ? ` for document ${documentId}` : ''
      }.`,
    )
    this.name = 'LeveldbCollaborationPersistenceError'
  }
}

export function createLeveldbCollaborationPersistence(
  directory: string,
): CollaborationPersistence {
  const provider = new LeveldbPersistence(directory)
  let closed = false

  const assertOpen = (): void => {
    if (closed) {
      throw new Error('LevelDB collaboration persistence is already closed.')
    }
  }

  return {
    async load(documentId) {
      assertOpen()
      const documentNames = await provider.getAllDocNames()

      if (!Array.isArray(documentNames)) {
        throw new LeveldbCollaborationPersistenceError('load', documentId)
      }

      if (!documentNames.includes(documentId)) {
        return null
      }

      const document = await provider.getYDoc(documentId)

      if (!(document instanceof Y.Doc)) {
        throw new LeveldbCollaborationPersistenceError('load', documentId)
      }

      try {
        return Y.encodeStateAsUpdate(document)
      } finally {
        document.destroy()
      }
    },

    async save(documentId, update) {
      assertOpen()
      const storedClock = await provider.storeUpdate(documentId, update)

      if (
        typeof storedClock !== 'number' ||
        !Number.isSafeInteger(storedClock) ||
        storedClock < 0
      ) {
        throw new LeveldbCollaborationPersistenceError('save', documentId)
      }
    },

    async compact(documentId) {
      assertOpen()
      const result = await provider.flushDocument(documentId)

      if (result !== undefined) {
        throw new LeveldbCollaborationPersistenceError('compact', documentId)
      }
    },

    async replace(documentId, snapshot) {
      assertOpen()
      const cleared = await provider.clearDocument(documentId)
      if (cleared !== undefined) {
        throw new LeveldbCollaborationPersistenceError('replace', documentId)
      }
      const clock = await provider.storeUpdate(documentId, snapshot)
      if (typeof clock !== 'number' || !Number.isSafeInteger(clock)) {
        throw new LeveldbCollaborationPersistenceError('replace', documentId)
      }
      return 1
    },

    async close() {
      if (closed) {
        return
      }

      closed = true
      const result = await provider.destroy()

      if (result !== undefined) {
        throw new LeveldbCollaborationPersistenceError('close')
      }
    },
  }
}
