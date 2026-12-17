import type { CompactionDiagnostics } from './compaction-maintenance.js'
import type { PersistenceOperationContext, PersistenceOperationDiagnostic } from './persistence-diagnostics.js'

export class CollaborationDocumentNotFoundError extends Error {
  constructor(documentId: string) {
    super(`Collaboration document does not exist: ${documentId}`)
    this.name = 'CollaborationDocumentNotFoundError'
  }
}

export interface CollaborationPersistence {
  load(documentId: string): Promise<Uint8Array | null>
  save(documentId: string, update: Uint8Array, context?: PersistenceOperationContext): Promise<void>
  compact(documentId: string, context?: PersistenceOperationContext): Promise<void>
  /** In-memory observation only; optional for non-MySQL implementations. */
  getOperationDiagnostic?(operationId: string): PersistenceOperationDiagnostic | null
  getCompactionDiagnostics?(): CompactionDiagnostics
  replace(documentId: string, snapshot: Uint8Array): Promise<number>
  close(): Promise<void>
}
