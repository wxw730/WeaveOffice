export interface DatabaseConfig {
  connectionString: string
  maxConnections: number
}

const DEFAULT_DATABASE_POOL_MAX = 10

function parseDatabaseConnectionString(value: string | undefined): string {
  const connectionString = value?.trim()

  if (!connectionString) {
    throw new TypeError('DATABASE_URL must be configured.')
  }

  let url: URL

  try {
    url = new URL(connectionString)
  } catch (error) {
    throw new TypeError('DATABASE_URL must be a valid PostgreSQL URL.', {
      cause: error,
    })
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new TypeError('DATABASE_URL must use postgres:// or postgresql://.')
  }

  if (!url.hostname || !url.pathname.slice(1)) {
    throw new TypeError('DATABASE_URL must include a host and database name.')
  }

  return connectionString
}

function parseDatabasePoolMax(value: string | undefined): number {
  const maxConnections = Number(value ?? DEFAULT_DATABASE_POOL_MAX)

  if (
    !Number.isSafeInteger(maxConnections) ||
    maxConnections < 1 ||
    maxConnections > 100
  ) {
    throw new TypeError('DATABASE_POOL_MAX must be an integer between 1 and 100.')
  }

  return maxConnections
}

export function readDatabaseConfig(
  environment: NodeJS.ProcessEnv = process.env,
): DatabaseConfig {
  return {
    connectionString: parseDatabaseConnectionString(environment.DATABASE_URL),
    maxConnections: parseDatabasePoolMax(environment.DATABASE_POOL_MAX),
  }
}
