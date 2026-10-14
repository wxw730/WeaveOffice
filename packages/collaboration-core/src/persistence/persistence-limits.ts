export interface CollaborationPersistenceLimits {
  batchMaxUpdates: number
  batchMaxBytes: number
  pendingMaxUpdates: number
  pendingMaxBytes: number
  pendingMaxAgeMs: number
}

export const DEFAULT_COLLABORATION_PERSISTENCE_LIMITS: Readonly<CollaborationPersistenceLimits> = Object.freeze({
  batchMaxUpdates: 100,
  batchMaxBytes: 256 * 1024,
  pendingMaxUpdates: 4096,
  pendingMaxBytes: 32 * 1024 * 1024,
  pendingMaxAgeMs: 45_000,
})

export function resolveCollaborationPersistenceLimits(input: Partial<CollaborationPersistenceLimits> = {}): CollaborationPersistenceLimits {
  const limits = { ...DEFAULT_COLLABORATION_PERSISTENCE_LIMITS, ...input }
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer.`)
  }
  if (limits.pendingMaxAgeMs > 2_147_483_647) throw new TypeError('pendingMaxAgeMs exceeds the supported timer range.')
  if (limits.batchMaxUpdates > limits.pendingMaxUpdates || limits.batchMaxBytes > limits.pendingMaxBytes) {
    throw new TypeError('Persistence batch limits must not exceed pending queue limits.')
  }
  return limits
}
