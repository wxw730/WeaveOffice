export interface CollaborationPersistence {
  load(documentId: string): Promise<Uint8Array | null>
  save(documentId: string, update: Uint8Array): Promise<void>
  compact(documentId: string): Promise<void>
  close(): Promise<void>
}

