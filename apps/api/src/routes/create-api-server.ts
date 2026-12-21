import { startSessionCleanup, type AuthenticationService, type AuthenticationMode, type HostLoginService } from '@weaveoffice/auth'
import type { DocumentService } from '@weaveoffice/documents'
import type { DocumentExporter } from '@weaveoffice/document-export'
import type { DocumentImporter } from '@weaveoffice/document-import'
import type { DocumentVersionService } from '@weaveoffice/document-versions'
import type { FileService } from '@weaveoffice/files'
import type { ObjectStorage } from '@weaveoffice/object-storage'
import type { DocumentShareService } from '@weaveoffice/sharing'
import type { SpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import type { SpreadsheetImporter } from '@weaveoffice/spreadsheet-import'
import { packFrame, CONVERSION_CONTENT_TYPE, type OfficeConversionClient } from '@weaveoffice/office-conversion'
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
  authenticationMode?: AuthenticationMode
  hostLogin?: HostLoginService
  decryptGdtUserId?: (token: string) => string
  sessionCleanup?: { intervalMs: number; runBatch(): Promise<number> }
  conversion?: OfficeConversionClient
  maximumImportBytes?: number
  maximumConversionRequests?: number
  exportSnapshot?: (documentId: string, ticket: string, userId: string, generation: number) => Promise<Uint8Array>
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
  const authenticationMode = options.authenticationMode ?? 'local'
  if (!['local', 'host', 'hybrid'].includes(authenticationMode)) throw new TypeError('Invalid authenticationMode.')
  if (authenticationMode !== 'local' && (!options.authentication || !options.hostLogin)) {
    throw new TypeError('Host authentication requires authentication and hostLogin services.')
  }
  const maxRequests = options.maximumConversionRequests ?? 2
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 100) throw new TypeError('maximumConversionRequests must be between 1 and 100.')
  let conversionRequests = 0
  const conversionAdmission = options.conversion ? () => {
    if (conversionRequests >= maxRequests) return undefined
    conversionRequests++
    return () => { conversionRequests-- }
  } : undefined

  if (options.sessionCleanup) {
    const cleanup = startSessionCleanup({
      ...options.sessionCleanup,
      onError(error) { server.log.error(error, 'Expired session cleanup failed; next interval will retry.') },
    })
    // Stop and drain the task BEFORE closing its database dependency.
    server.addHook('onClose', () => cleanup.stop())
  }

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
      authenticationMode,
      hostLogin: options.hostLogin,
      decryptGdtUserId: options.decryptGdtUserId,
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

      if (options.spreadsheetImporter || options.documentImporter || options.conversion) {
        registerImportRoutes(server, {
          authentication: options.authentication,
          documents: options.documents,
          files: options.files,
          spreadsheetImporter: options.spreadsheetImporter,
          documentImporter: options.documentImporter,
          conversion: options.conversion,
          maximumInputBytes: options.maximumImportBytes,
          admission: conversionAdmission,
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

    if (options.spreadsheetExporter || options.documentExporter || options.conversion) {
      registerExportRoutes(server, {
        authentication: options.authentication,
        documentExporter: options.documentExporter,
        files: options.files,
        spreadsheetExporter: options.spreadsheetExporter,
        conversion: options.conversion,
        exportSnapshot: options.exportSnapshot,
        admission: conversionAdmission,
      })
    }
  }

  if (options.conversion) server.get<{ Params: { jobId: string; fileId: string } }>(
    '/internal/conversion/images/:jobId/:fileId', {}, async (request, reply) => {
      const image = await options.conversion!.resolveImage(request.headers.authorization, request.params.jobId, request.params.fileId)
      if (!image) return reply.code(403).send({ error: { code: 'CONVERSION_IMAGE_ACCESS_DENIED', message: '图片访问被拒绝或任务已结束。' } })
      return reply.type(CONVERSION_CONTENT_TYPE).header('cache-control', 'no-store').send(packFrame({ contentType: image.contentType }, [image.bytes]))
    },
  )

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
