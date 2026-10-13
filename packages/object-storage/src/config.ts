export interface ObjectStorageConfig {
  accessKeyId: string
  bucket: string
  endpoint: string
  forcePathStyle: boolean
  region: string
  secretAccessKey: string
  connectionTimeoutMs?: number
  requestTimeoutMs?: number
}

const DEFAULT_REGION = 'us-east-1'
export const DEFAULT_OBJECT_STORAGE_CONNECTION_TIMEOUT_MS = 10_000
export const DEFAULT_OBJECT_STORAGE_REQUEST_TIMEOUT_MS = 120_000

function parseTimeout(name: string, value: string | undefined, defaultValue: number): number {
  if (value === undefined || value.trim() === '') return defaultValue
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 2_147_483_647) {
    throw new TypeError(`${name} must be an integer between 1 and 2147483647.`)
  }
  return parsed
}

function parseBoolean(
  name: string,
  value: string | undefined,
  defaultValue: boolean,
): boolean {
  if (value === undefined || value.trim() === '') {
    return defaultValue
  }

  const normalized = value.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false

  throw new TypeError(`${name} must be true or false.`)
}

function requireValue(
  environment: NodeJS.ProcessEnv,
  name: string,
): string {
  const value = environment[name]?.trim()
  if (!value) throw new TypeError(`${name} must be configured.`)
  return value
}

function parseEndpoint(value: string): string {
  let endpoint: URL

  try {
    endpoint = new URL(value)
  } catch (error) {
    throw new TypeError('OBJECT_STORAGE_ENDPOINT must be a valid URL.', {
      cause: error,
    })
  }

  if (!['http:', 'https:'].includes(endpoint.protocol)) {
    throw new TypeError('OBJECT_STORAGE_ENDPOINT must use http:// or https://.')
  }

  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new TypeError(
      'OBJECT_STORAGE_ENDPOINT must not contain credentials, query, or fragment values.',
    )
  }

  return endpoint.href.replace(/\/$/u, '')
}

function parseBucket(value: string): string {
  if (
    value.length < 3 ||
    value.length > 63 ||
    !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/u.test(value) ||
    value.includes('..')
  ) {
    throw new TypeError(
      'OBJECT_STORAGE_BUCKET must be a valid lowercase S3 bucket name.',
    )
  }

  return value
}

export function readOptionalObjectStorageConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ObjectStorageConfig | null {
  const enabled = parseBoolean(
    'OBJECT_STORAGE_ENABLED',
    environment.OBJECT_STORAGE_ENABLED,
    false,
  )

  if (!enabled) return null

  return {
    accessKeyId: requireValue(environment, 'OBJECT_STORAGE_ACCESS_KEY'),
    bucket: parseBucket(requireValue(environment, 'OBJECT_STORAGE_BUCKET')),
    endpoint: parseEndpoint(
      requireValue(environment, 'OBJECT_STORAGE_ENDPOINT'),
    ),
    forcePathStyle: parseBoolean(
      'OBJECT_STORAGE_FORCE_PATH_STYLE',
      environment.OBJECT_STORAGE_FORCE_PATH_STYLE,
      true,
    ),
    region:
      environment.OBJECT_STORAGE_REGION?.trim() || DEFAULT_REGION,
    secretAccessKey: requireValue(
      environment,
      'OBJECT_STORAGE_SECRET_KEY',
    ),
    connectionTimeoutMs: parseTimeout('OBJECT_STORAGE_CONNECTION_TIMEOUT_MS',
      environment.OBJECT_STORAGE_CONNECTION_TIMEOUT_MS, DEFAULT_OBJECT_STORAGE_CONNECTION_TIMEOUT_MS),
    requestTimeoutMs: parseTimeout('OBJECT_STORAGE_REQUEST_TIMEOUT_MS',
      environment.OBJECT_STORAGE_REQUEST_TIMEOUT_MS, DEFAULT_OBJECT_STORAGE_REQUEST_TIMEOUT_MS),
  }
}
