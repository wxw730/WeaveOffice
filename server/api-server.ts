import { pathToFileURL } from 'node:url'

import { createApiServer } from './api/index.js'
import { createPostgresAuthenticationService } from './auth/index.js'
import { readApiServerRuntimeConfig } from './config/api-server-config.js'
import { readDatabaseConfig } from './config/database-config.js'
import { createPostgresDatabase } from './database/index.js'
import { createPostgresDocumentService } from './documents/index.js'

async function startFromCommandLine(): Promise<void> {
  const config = readApiServerRuntimeConfig()
  const database = createPostgresDatabase(readDatabaseConfig())
  const authentication = createPostgresAuthenticationService(database)
  const documents = createPostgresDocumentService(database)
  const server = createApiServer({
    authentication,
    database,
    documents,
    logger: true,
    secureCookies: process.env.NODE_ENV === 'production',
  })

  try {
    await server.listen({ host: config.host, port: config.port })
  } catch (error) {
    await server.close()
    throw error
  }

  let shuttingDown = false
  const shutdown = (): void => {
    if (shuttingDown) {
      return
    }

    shuttingDown = true
    void server.close().then(
      () => {
        process.exitCode = 0
      },
      (error: unknown) => {
        server.log.error(error, 'Failed to close the API server.')
        process.exitCode = 1
      },
    )
  }

  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

const entryPath = process.argv[1]

if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  void startFromCommandLine().catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
}
