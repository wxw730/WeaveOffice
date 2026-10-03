import { pathToFileURL } from 'node:url'

import { createMySqlAuthenticationService } from '@weaveoffice/auth'
import {
  createMySqlCollaborationPersistence,
  createObjectStorageCollaborationSnapshotStore,
} from '@weaveoffice/collaboration-core'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createDocumentExporter } from '@weaveoffice/document-export'
import { createDocxImporter } from '@weaveoffice/document-import'
import { createMySqlDocumentVersionService } from '@weaveoffice/document-versions'
import {
  createFileService,
  createMySqlUploadedFileMetadataService,
} from '@weaveoffice/files'
import {
  createS3ObjectStorage,
  readOptionalObjectStorageConfig,
} from '@weaveoffice/object-storage'
import { createMySqlDocumentShareService } from '@weaveoffice/sharing'
import { createSpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import { createSpreadsheetImporter } from '@weaveoffice/spreadsheet-import'

import { readApiServerRuntimeConfig } from './config.js'
import { createCollaborationAccessRefresher, createCollaborationDocumentRestorer } from './collaboration-admin-client.js'
import { createApiServer } from './routes/index.js'

async function startFromCommandLine(): Promise<void> {
  const config = readApiServerRuntimeConfig()
  const database = createMySqlDatabase(readDatabaseConfig())
  const objectStorageConfig = readOptionalObjectStorageConfig()
  if (!objectStorageConfig) {
    await database.close()
    throw new Error(
      'OBJECT_STORAGE_ENABLED=true is required for MySQL collaboration snapshots.',
    )
  }
  const objectStorage = createS3ObjectStorage(objectStorageConfig)
  const files = createFileService({
    bucket: objectStorageConfig.bucket,
    metadata: createMySqlUploadedFileMetadataService(database),
    storage: objectStorage,
  })
  const authentication = createMySqlAuthenticationService(database)
  const documents = createMySqlDocumentService(database)
  const documentImporter = createDocxImporter()
  const shares = createMySqlDocumentShareService(database)
  const spreadsheetImporter = createSpreadsheetImporter()
  const exportPersistence = createMySqlCollaborationPersistence(database, {
    closeDatabaseOnClose: false,
    snapshots: createObjectStorageCollaborationSnapshotStore(objectStorage),
  })
  const documentExporter = createDocumentExporter(exportPersistence)
  const spreadsheetExporter = createSpreadsheetExporter(exportPersistence)
  const versions = createMySqlDocumentVersionService(database, files)
  const versionRestorer = createCollaborationDocumentRestorer({
    baseUrl: config.collaborationInternalUrl,
    token: config.collaborationInternalToken,
  })
  const server = createApiServer({
    accessRefresher: createCollaborationAccessRefresher({
      baseUrl: config.collaborationInternalUrl,
      token: config.collaborationInternalToken,
    }),
    authentication,
    database,
    documents,
    documentImporter,
    documentExporter,
    files,
    objectStorage,
    shares,
    spreadsheetImporter,
    spreadsheetExporter,
    versionRestorer,
    versions,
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
