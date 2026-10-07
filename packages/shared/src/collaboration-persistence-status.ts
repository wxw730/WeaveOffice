// Application control messages; Yjs sync/awareness occupy types 0..3.
export const COLLABORATION_PERSISTENCE_MESSAGE_TYPE = 4
export const COLLABORATION_EXPORT_MESSAGE_TYPE = 5
export type CollaborationPersistenceStatus = 'healthy' | 'paused' | 'recovering'
export function isCollaborationPersistenceStatus(value: unknown): value is CollaborationPersistenceStatus {
  return value === 'healthy' || value === 'paused' || value === 'recovering'
}
