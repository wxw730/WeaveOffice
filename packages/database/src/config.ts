export interface DatabaseConfig {
  database: string
  host: string
  maxConnections: number
  password: string
  port: number
  user: string
}

const DEFAULT_DATABASE_POOL_MAX = 10
const DEFAULT_MYSQL_PORT = 3306

function parseDatabaseUrl(
  value: string | undefined,
): Omit<DatabaseConfig, 'maxConnections'> {
  const connectionString = value?.trim()

  if (!connectionString) {
    throw new TypeError('DATABASE_URL must be configured.')
  }

  let url: URL

  try {
    url = new URL(connectionString)
  } catch (error) {
    throw new TypeError('DATABASE_URL must be a valid MySQL URL.', {
      cause: error,
    })
  }

  if (url.protocol !== 'mysql:') {
    throw new TypeError('DATABASE_URL must use mysql://.')
  }

  const database = decodeURIComponent(url.pathname.slice(1))
  const port = url.port ? Number(url.port) : DEFAULT_MYSQL_PORT

  if (!url.hostname || !database || !url.username) {
    throw new TypeError(
      'DATABASE_URL must include a host, user, and database name.',
    )
  }

  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError('DATABASE_URL must include a valid MySQL port.')
  }

  return {
    database,
    host: url.hostname,
    password: decodeURIComponent(url.password),
    port,
    user: decodeURIComponent(url.username),
  }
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
    ...parseDatabaseUrl(environment.DATABASE_URL),
    maxConnections: parseDatabasePoolMax(environment.DATABASE_POOL_MAX),
  }
}
