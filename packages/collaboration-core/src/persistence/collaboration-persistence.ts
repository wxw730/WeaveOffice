import type { CompactionDiagnostics } from './compaction-maintenance.js'

export class CollaborationDocumentNotFoundError extends Error {
  constructor(documentId: string) {
    super(`Collaboration document does not exist: ${documentId}`)
    this.name = 'CollaborationDocumentNotFoundError'
  }
}

export interface CollaborationPersistence {
  load(documentId: string): Promise<Uint8Array | null>
  save(documentId: string, update: Uint8Array): Promise<void>
  compact(documentId: string): Promise<void>
  getCompactionDiagnostics?(): CompactionDiagnostics
  replace(documentId: string, snapshot: Uint8Array): Promise<number>
  close(): Promise<void>
}
