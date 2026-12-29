import { constants } from 'node:fs'
import { access, mkdir, stat } from 'node:fs/promises'
import { parse, resolve } from 'node:path'

import { DEFAULT_COLLABORATION_COMPACTION_THRESHOLD, DEFAULT_COLLABORATION_COMPACTION_TIMEOUT_MS, DEFAULT_COLLABORATION_COMPACTION_MAX_CONCURRENCY, DEFAULT_COLLABORATION_PERSISTENCE_LIMITS,
  DEFAULT_COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS, resolveCollaborationPersistenceLimits, type CollaborationPersistenceLimits } from '@weaveoffice/collaboration-core'

function positiveSetting(environment: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = environment[name]
  const value = raw === undefined ? fallback : Number(raw.trim())
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${name} must be a positive safe integer.`)
  return value
}

export function readCollaborationPersistenceLimits(environment: NodeJS.ProcessEnv = process.env): CollaborationPersistenceLimits {
  const defaults = DEFAULT_COLLABORATION_PERSISTENCE_LIMITS
  return resolveCollaborationPersistenceLimits({
    batchMaxUpdates: positiveSetting(environment, 'COLLABORATION_PERSISTENCE_BATCH_MAX_UPDATES', defaults.batchMaxUpdates),
    batchMaxBytes: positiveSetting(environment, 'COLLABORATION_PERSISTENCE_BATCH_MAX_BYTES', defaults.batchMaxBytes),
    pendingMaxUpdates: positiveSetting(environment, 'COLLABORATION_PERSISTENCE_PENDING_MAX_UPDATES', defaults.pendingMaxUpdates),
    pendingMaxBytes: positiveSetting(environment, 'COLLABORATION_PERSISTENCE_PENDING_MAX_BYTES', defaults.pendingMaxBytes),
    pendingMaxAgeMs: positiveSetting(environment, 'COLLABORATION_PERSISTENCE_PENDING_MAX_AGE_MS', defaults.pendingMaxAgeMs),
  })
}

export function readCollaborationSnapshotRequestTimeout(environment: NodeJS.ProcessEnv = process.env): number {
  const value = positiveSetting(environment, 'COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS', DEFAULT_COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS)
  if (value > 2_147_483_647) throw new TypeError('COLLABORATION_SNAPSHOT_REQUEST_TIMEOUT_MS exceeds the supported timer range.')
  return value
}

export function readCollaborationCompactionSettings(environment: NodeJS.ProcessEnv = process.env): { timeoutMs: number; maxConcurrency: number } {
  const timeoutMs = positiveSetting(environment, 'COLLABORATION_COMPACTION_TIMEOUT_MS', DEFAULT_COLLABORATION_COMPACTION_TIMEOUT_MS)
  if (timeoutMs > 2_147_483_647) throw new TypeError('COLLABORATION_COMPACTION_TIMEOUT_MS exceeds the supported timer range.')
  const pendingMaxAgeMs = positiveSetting(environment, 'COLLABORATION_PERSISTENCE_PENDING_MAX_AGE_MS', DEFAULT_COLLABORATION_PERSISTENCE_LIMITS.pendingMaxAgeMs)
  if (timeoutMs >= pendingMaxAgeMs) throw new TypeError('COLLABORATION_COMPACTION_TIMEOUT_MS must be less than COLLABORATION_PERSISTENCE_PENDING_MAX_AGE_MS; leave time for rollback and saving.')
  return { timeoutMs, maxConcurrency: positiveSetting(environment, 'COLLABORATION_COMPACTION_MAX_CONCURRENCY', DEFAULT_COLLABORATION_COMPACTION_MAX_CONCURRENCY) }
}

const PERSISTENCE_DIRECTORY_VARIABLE = 'COLLABORATION_DATA_DIR'
const COMPACTION_THRESHOLD_VARIABLE =
  'COLLABORATION_COMPACT_AFTER_UPDATES'
const WEBSOCKET_COMPRESSION_ENABLED_VARIABLE =
  'COLLABORATION_WEBSOCKET_COMPRESSION_ENABLED'
const WEBSOCKET_COMPRESSION_THRESHOLD_VARIABLE =
  'COLLABORATION_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES'

export const DEFAULT_WEBSOCKET_COMPRESSION_ENABLED = true
export const DEFAULT_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES = 1024

export function readCollaborationInternalToken(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const token =
    environment.COLLABORATION_INTERNAL_TOKEN?.trim() ||
    (environment.NODE_ENV === 'production'
      ? ''
      : 'weaveoffice-local-internal-token')
  if (!token) {
    throw new TypeError(
      'COLLABORATION_INTERNAL_TOKEN is required in production.',
    )
  }
  return token
}

export type CollaborationPersistenceMode =
  | 'memory'
  | 'leveldb'
  | 'mysql'

export function parseCollaborationPersistenceMode(
  configuredMode: string | undefined,
  hasConfiguredDataDirectory: boolean,
): CollaborationPersistenceMode {
  if (configuredMode === undefined) {
    return hasConfiguredDataDirectory ? 'leveldb' : 'memory'
  }

  const mode = configuredMode.trim().toLowerCase()

  if (mode !== 'memory' && mode !== 'leveldb' && mode !== 'mysql') {
    throw new TypeError(
      'COLLABORATION_PERSISTENCE must be memory, leveldb, or mysql.',
    )
  }

  return mode
}

export function parseCollaborationCompactionThreshold(
  configuredThreshold: string | undefined,
): number {
  if (configuredThreshold === undefined) {
    return DEFAULT_COLLABORATION_COMPACTION_THRESHOLD
  }

  const trimmedThreshold = configuredThreshold.trim()

  if (!trimmedThreshold) {
    throw new TypeError(
      `${COMPACTION_THRESHOLD_VARIABLE} must not be empty when it is set.`,
    )
  }

  const threshold = Number(trimmedThreshold)

  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    throw new TypeError(
      `${COMPACTION_THRESHOLD_VARIABLE} must be a non-negative integer.`,
    )
  }

  return threshold
}

export function parseWebSocketCompressionEnabled(
  configuredValue: string | undefined,
): boolean {
  if (configuredValue === undefined) {
    return DEFAULT_WEBSOCKET_COMPRESSION_ENABLED
  }

  const normalizedValue = configuredValue.trim().toLowerCase()

  if (normalizedValue === 'true') {
    return true
  }

  if (normalizedValue === 'false') {
    return false
  }

  throw new TypeError(
    `${WEBSOCKET_COMPRESSION_ENABLED_VARIABLE} must be true or false.`,
  )
}

export function parseWebSocketCompressionThreshold(
  configuredThreshold: string | undefined,
): number {
  if (configuredThreshold === undefined) {
    return DEFAULT_WEBSOCKET_COMPRESSION_THRESHOLD_BYTES
  }

  const trimmedThreshold = configuredThreshold.trim()

  if (!trimmedThreshold) {
    throw new TypeError(
      `${WEBSOCKET_COMPRESSION_THRESHOLD_VARIABLE} must not be empty when it is set.`,
    )
  }

  const threshold = Number(trimmedThreshold)

  if (!Number.isSafeInteger(threshold) || threshold < 0) {
    throw new TypeError(
      `${WEBSOCKET_COMPRESSION_THRESHOLD_VARIABLE} must be a non-negative integer.`,
    )
  }

  return threshold
}

export function parseCollaborationDataDirectory(
  configuredDirectory: string | undefined,
  workingDirectory = process.cwd(),
): string | undefined {
  if (configuredDirectory === undefined) {
    return undefined
  }

  const trimmedDirectory = configuredDirectory.trim()

  if (!trimmedDirectory) {
    throw new TypeError(
      `${PERSISTENCE_DIRECTORY_VARIABLE} must not be empty when it is set.`,
    )
  }

  const resolvedDirectory = resolve(workingDirectory, trimmedDirectory)

  if (resolvedDirectory === parse(resolvedDirectory).root) {
    throw new TypeError(
      `${PERSISTENCE_DIRECTORY_VARIABLE} must not point to the filesystem root.`,
    )
  }

  return resolvedDirectory
}

export async function prepareCollaborationDataDirectory(
  configuredDirectory: string | undefined,
  workingDirectory = process.cwd(),
): Promise<string | undefined> {
  const directory = parseCollaborationDataDirectory(
    configuredDirectory,
    workingDirectory,
  )

  if (!directory) {
    return undefined
  }

  try {
    await mkdir(directory, { recursive: true })
    const directoryStat = await stat(directory)

    if (!directoryStat.isDirectory()) {
      throw new TypeError(
        `${PERSISTENCE_DIRECTORY_VARIABLE} must point to a directory.`,
      )
    }

    await access(directory, constants.R_OK | constants.W_OK)
  } catch (error) {
    if (error instanceof TypeError) {
      throw error
    }

    throw new Error(
      `Unable to prepare ${PERSISTENCE_DIRECTORY_VARIABLE}: ${directory}`,
      { cause: error },
    )
  }

  return directory
}

export function readAwarenessSettings(environment: NodeJS.ProcessEnv = process.env) {
  const windowMs = positiveSetting(environment, 'COLLABORATION_AWARENESS_WINDOW_MS', 40)
  if (windowMs > 100) throw new TypeError('COLLABORATION_AWARENESS_WINDOW_MS must be between 1 and 100.')
  const compact = environment.COLLABORATION_AWARENESS_COMPACT?.trim().toLowerCase() ?? 'true'
  if (compact !== 'true' && compact !== 'false') throw new TypeError('COLLABORATION_AWARENESS_COMPACT must be true or false.')
  return { windowMs, compact: compact === 'true' }
}
