import type { AuthenticationService } from '@weaveoffice/auth'
import type { DocumentService } from '@weaveoffice/documents'
import type { DocumentExporter } from '@weaveoffice/document-export'
import type { DocumentImporter } from '@weaveoffice/document-import'
import type { DocumentVersionService } from '@weaveoffice/document-versions'
import type { FileService } from '@weaveoffice/files'
import type { ObjectStorage } from '@weaveoffice/object-storage'
import type { DocumentShareService } from '@weaveoffice/sharing'
import type { SpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import type { SpreadsheetImporter } from '@weaveoffice/spreadsheet-import'
import type { CollaborationAccessRefresher, CollaborationDocumentRestorer } from '../collaboration-admin-client.js'
import { createExpressApiServer, type ApiServer } from './api-server.js'
import { registerAuthRoutes } from './auth-routes.js'
import { registerDocumentRoutes } from './document-routes.js'
import { registerDocumentVersionRoutes } from './document-version-routes.js'
import { registerExportRoutes } from './export-routes.js'
import { registerFileRoutes } from './file-routes.js'
import { registerImportRoutes } from './import-routes.js'
import { registerShareRoutes } from './share-routes.js'

const API_VERSION = 'v1'
const SERVICE_NAME = 'weave-office-api'

const healthResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'service'],
  properties: {
    status: { type: 'string', const: 'ok' },
    service: { type: 'string', const: SERVICE_NAME },
  },
} as const

const readinessResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'service', 'dependencies'],
  properties: {
    status: { type: 'string', enum: ['ready', 'not_ready'] },
    service: { type: 'string', const: SERVICE_NAME },
    dependencies: {
      type: 'object',
      additionalProperties: false,
      required: ['database', 'objectStorage'],
      properties: {
        database: {
          type: 'string',
          enum: ['connected', 'not_configured', 'unavailable'],
        },
        objectStorage: {
          type: 'string',
          enum: ['connected', 'not_configured', 'unavailable'],
        },
      },
    },
  },
} as const

const apiStatusResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'service', 'apiVersion'],
  properties: {
    status: { type: 'string', const: 'ok' },
    service: { type: 'string', const: SERVICE_NAME },
    apiVersion: { type: 'string', const: API_VERSION },
  },
} as const

export interface CreateApiServerOptions {
  accessRefresher?: CollaborationAccessRefresher
  authentication?: AuthenticationService
  database?: ApiDatabaseDependency
  documents?: DocumentService
  documentImporter?: DocumentImporter
  documentExporter?: DocumentExporter
  files?: FileService
  objectStorage?: Pick<ObjectStorage, 'check' | 'close'>
  shares?: DocumentShareService
  spreadsheetImporter?: SpreadsheetImporter
  spreadsheetExporter?: SpreadsheetExporter
  versionRestorer?: CollaborationDocumentRestorer
  versions?: DocumentVersionService
  logger?: boolean
  secureCookies?: boolean
}

export interface ApiDatabaseDependency {
  check(): Promise<void>
  close(): Promise<void>
}

export function createApiServer(
  options: CreateApiServerOptions = {},
): ApiServer {
  const database = options.database
  const objectStorage = options.objectStorage
  const server = createExpressApiServer(options.logger ?? false)

  if (database) {
    server.addHook('onClose', async () => {
      await database.close()
    })
  }

  if (objectStorage) {
    server.addHook('onClose', async () => {
      await objectStorage.close()
    })
  }

  server.get(
    '/health',
    { schema: { response: { 200: healthResponseSchema } } },
    async () => ({ status: 'ok', service: SERVICE_NAME }),
  )

  server.get(
    '/ready',
    {
      schema: {
        response: {
          200: readinessResponseSchema,
          503: readinessResponseSchema,
        },
      },
    },
    async (_request, reply) => {
      const [databaseStatus, objectStorageStatus] = await Promise.all([
        checkDependency(database),
        checkDependency(objectStorage),
      ])
      const isReady =
        databaseStatus === 'connected' &&
        objectStorageStatus !== 'unavailable'
      const payload = {
        status: isReady ? ('ready' as const) : ('not_ready' as const),
        service: SERVICE_NAME,
        dependencies: {
          database: databaseStatus,
          objectStorage: objectStorageStatus,
        },
      }

      return isReady ? payload : reply.code(503).send(payload)
    },
  )

  server.get(
    '/api/v1/status',
    { schema: { response: { 200: apiStatusResponseSchema } } },
    async () => ({
      status: 'ok',
      service: SERVICE_NAME,
      apiVersion: API_VERSION,
    }),
  )

  if (options.authentication) {
    registerAuthRoutes(server, {
      authentication: options.authentication,
      secureCookies: options.secureCookies ?? false,
      accessRefresher: options.accessRefresher,
    })

    if (options.documents) {
      registerDocumentRoutes(server, {
        authentication: options.authentication,
        documents: options.documents,
        accessRefresher: options.accessRefresher,
      })

      if (options.spreadsheetImporter || options.documentImporter) {
        registerImportRoutes(server, {
          authentication: options.authentication,
          documents: options.documents,
          files: options.files,
          spreadsheetImporter: options.spreadsheetImporter,
          documentImporter: options.documentImporter,
        })
      }
    }

    if (options.shares) {
      registerShareRoutes(server, {
        authentication: options.authentication,
        shares: options.shares,
      })
    }

    if (options.versions && options.versionRestorer) {
      registerDocumentVersionRoutes(server, {
        authentication: options.authentication,
        restorer: options.versionRestorer,
        versions: options.versions,
      })
    }

    if (options.files) {
      registerFileRoutes(server, {
        authentication: options.authentication,
        files: options.files,
      })
    }

    if (options.spreadsheetExporter || options.documentExporter) {
      registerExportRoutes(server, {
        authentication: options.authentication,
        documentExporter: options.documentExporter,
        files: options.files,
        spreadsheetExporter: options.spreadsheetExporter,
      })
    }
  }

  server.finalize()

  return server
}

type DependencyStatus = 'connected' | 'not_configured' | 'unavailable'

async function checkDependency(
  dependency: { check(): Promise<void> } | undefined,
): Promise<DependencyStatus> {
  if (!dependency) return 'not_configured'

  try {
    await dependency.check()
    return 'connected'
  } catch {
    return 'unavailable'
  }
}
