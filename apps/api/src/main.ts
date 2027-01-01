import { pathToFileURL } from 'node:url'

import { createMySqlAuthenticationService, createMySqlHostLoginService, deleteExpiredSessions } from '@weaveoffice/auth'
import { createObjectStorageCollaborationSnapshotStore } from '@weaveoffice/collaboration-core'
import {
  createMySqlDatabase,
  readDatabaseConfig,
} from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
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
import { createOfficeConversionClient, readConversionToken, readInteger } from '@weaveoffice/office-conversion'

import { readApiServerRuntimeConfig } from './config.js'
import { createCollaborationAccessRefresher, createCollaborationDocumentRestorer, createCollaborationExportSnapshotLoader } from './collaboration-admin-client.js'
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
  const documents = createMySqlDocumentService(database, createObjectStorageCollaborationSnapshotStore(objectStorage))
  const shares = createMySqlDocumentShareService(database)
  const conversion = createOfficeConversionClient({
    baseUrl: process.env.CONVERSION_INTERNAL_URL || 'http://127.0.0.1:3001',
    token: readConversionToken(process.env),
    timeoutMs: readInteger(process.env.CONVERSION_REQUEST_TIMEOUT_MS, 70_000, 'CONVERSION_REQUEST_TIMEOUT_MS'),
    maxResponseBytes: readInteger(process.env.CONVERSION_MAX_OUTPUT_BYTES, 128 * 1024 * 1024, 'CONVERSION_MAX_OUTPUT_BYTES'),
    imageSigningToken: config.collaborationInternalToken,
    async resolveJobImage(documentId, fileId) {
      const image = await files.download(fileId, documentId)
      return { bytes: image.body, contentType: image.file.contentType }
    },
  })
  const versions = createMySqlDocumentVersionService(database, files)
  const versionRestorer = createCollaborationDocumentRestorer({
    baseUrl: config.collaborationInternalUrl,
    token: config.collaborationInternalToken,
  })
  const server = createApiServer({
    authenticationMode: config.authenticationMode,
    decryptGdtUserId: config.decryptGdtUserId,
    hostLogin: config.authenticationMode === 'local' ? undefined : createMySqlHostLoginService(database, { sessionTtlMs: config.hostSessionTtlMs }),
    sessionCleanup: config.authenticationMode === 'local' ? undefined : {
      intervalMs: config.sessionCleanupIntervalMs,
      runBatch: () => deleteExpiredSessions(database, config.sessionCleanupBatchSize),
    },
    accessRefresher: createCollaborationAccessRefresher({
      baseUrl: config.collaborationInternalUrl,
      token: config.collaborationInternalToken,
      shards: config.collaborationShards,
    }),
    authentication,
    database,
    documents,
    conversion,
    maximumImportBytes: readInteger(process.env.CONVERSION_MAX_INPUT_BYTES, 20 * 1024 * 1024, 'CONVERSION_MAX_INPUT_BYTES'),
    maximumConversionRequests: readInteger(process.env.CONVERSION_MAX_API_REQUESTS, 2, 'CONVERSION_MAX_API_REQUESTS', 1, 100),
    exportSnapshot: createCollaborationExportSnapshotLoader({ baseUrl: config.collaborationInternalUrl, token: config.collaborationInternalToken }),
    files,
    objectStorage,
    shares,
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
