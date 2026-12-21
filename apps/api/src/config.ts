import { readCollaborationShards, type CollaborationShard } from '@weaveoffice/collaboration-core'
import { createGdtUserIdDecryptor, type AuthenticationMode } from '@weaveoffice/auth'

export const DEFAULT_API_HOST = '0.0.0.0'
export const DEFAULT_API_PORT = 3000

export interface ApiServerRuntimeConfig {
  authenticationMode: AuthenticationMode
  decryptGdtUserId?: (token: string) => string
  hostSessionTtlMs: number
  sessionCleanupIntervalMs: number
  sessionCleanupBatchSize: number
  collaborationInternalToken: string
  collaborationInternalUrl: string
  collaborationShards: CollaborationShard[]
  host: string
  port: number
  secureCookies: boolean
}

function readInteger(value: string | undefined, fallback: number, name: string, maximum: number): number {
  const parsed = value === undefined ? fallback : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new TypeError(`${name} must be an integer between 1 and ${maximum}.`)
  }
  return parsed
}

export function readAuthenticationMode(value: string | undefined): AuthenticationMode {
  const mode = value?.trim().toLowerCase() ?? 'local'
  if (mode !== 'local' && mode !== 'host' && mode !== 'hybrid') {
    throw new TypeError('AUTH_MODE must be local, host or hybrid.')
  }
  return mode
}

export function parseSecureCookies(
  configuredValue: string | undefined,
  nodeEnvironment: string | undefined,
): boolean {
  if (configuredValue === undefined || configuredValue.trim() === '') {
    return nodeEnvironment === 'production'
  }

  const normalizedValue = configuredValue.trim().toLowerCase()

  if (normalizedValue === 'true') {
    return true
  }

  if (normalizedValue === 'false') {
    return false
  }

  throw new TypeError('SESSION_COOKIE_SECURE must be either true or false.')
}

export function parseApiServerPort(configuredPort: string | undefined): number {
  const port = Number(configuredPort ?? DEFAULT_API_PORT)

  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new TypeError('API_PORT must be an integer between 0 and 65535.')
  }

  return port
}

export function readApiServerRuntimeConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ApiServerRuntimeConfig {
  const host = environment.API_HOST?.trim() || DEFAULT_API_HOST
  const collaborationInternalToken =
    environment.COLLABORATION_INTERNAL_TOKEN?.trim() ||
    (environment.NODE_ENV === 'production'
      ? ''
      : 'weaveoffice-local-internal-token')

  if (!collaborationInternalToken) {
    throw new TypeError(
      'COLLABORATION_INTERNAL_TOKEN is required in production.',
    )
  }

  const authenticationMode = readAuthenticationMode(environment.AUTH_MODE)
  return {
    authenticationMode,
    decryptGdtUserId: authenticationMode === 'local' ? undefined : createGdtUserIdDecryptor(environment.GDT_SECRET_KEY_BASE64),
    hostSessionTtlMs: readInteger(environment.HOST_SESSION_TTL_MS, 2_592_000_000, 'HOST_SESSION_TTL_MS', 2_592_000_000),
    sessionCleanupIntervalMs: readInteger(environment.SESSION_CLEANUP_INTERVAL_MS, 600_000, 'SESSION_CLEANUP_INTERVAL_MS', 2_147_483_647),
    sessionCleanupBatchSize: readInteger(environment.SESSION_CLEANUP_BATCH_SIZE, 500, 'SESSION_CLEANUP_BATCH_SIZE', 5000),
    collaborationInternalToken,
    collaborationShards: readCollaborationShards(environment),
    collaborationInternalUrl:
      environment.COLLABORATION_INTERNAL_URL?.trim().replace(/\/$/u, '') ||
      'http://127.0.0.1:1234',
    host,
    port: parseApiServerPort(environment.API_PORT),
    secureCookies: parseSecureCookies(
      environment.SESSION_COOKIE_SECURE,
      environment.NODE_ENV,
    ),
  }
}
