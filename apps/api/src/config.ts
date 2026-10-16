import { readCollaborationShards, type CollaborationShard } from '@weaveoffice/collaboration-core'

export const DEFAULT_API_HOST = '0.0.0.0'
export const DEFAULT_API_PORT = 3000

export interface ApiServerRuntimeConfig {
  collaborationInternalToken: string
  collaborationInternalUrl: string
  collaborationShards: CollaborationShard[]
  host: string
  port: number
  secureCookies: boolean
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

  return {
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
