import { pathToFileURL } from 'node:url'

import { createPostgresAuthenticationService } from '@weaveoffice/auth'
import { createPostgresCollaborationPersistence } from '@weaveoffice/collaboration-core'
import {
  createPostgresDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createPostgresDocumentService } from '@weaveoffice/documents'
import { createDocxImporter } from '@weaveoffice/document-import'
import { createPostgresDocumentShareService } from '@weaveoffice/sharing'
import { createSpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import { createSpreadsheetImporter } from '@weaveoffice/spreadsheet-import'

import { readApiServerRuntimeConfig } from './config.js'
import { createApiServer } from './routes/index.js'

async function startFromCommandLine(): Promise<void> {
  const config = readApiServerRuntimeConfig()
  const database = createPostgresDatabase(readDatabaseConfig())
  const authentication = createPostgresAuthenticationService(database)
  const documents = createPostgresDocumentService(database)
  const documentImporter = createDocxImporter()
  const shares = createPostgresDocumentShareService(database)
  const spreadsheetImporter = createSpreadsheetImporter()
  const spreadsheetExporter = createSpreadsheetExporter(
    createPostgresCollaborationPersistence(database, {
      closeDatabaseOnClose: false,
    }),
  )
  const server = createApiServer({
    authentication,
    database,
    documents,
    documentImporter,
    shares,
    spreadsheetImporter,
    spreadsheetExporter,
    logger: true,
    secureCookies: config.secureCookies,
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
