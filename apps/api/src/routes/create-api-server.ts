import type { AuthenticationService } from '@weaveoffice/auth'
import type { DocumentService } from '@weaveoffice/documents'
import type { DocumentExporter } from '@weaveoffice/document-export'
import type { DocumentImporter } from '@weaveoffice/document-import'
import type { DocumentShareService } from '@weaveoffice/sharing'
import type { SpreadsheetExporter } from '@weaveoffice/spreadsheet-export'
import type { SpreadsheetImporter } from '@weaveoffice/spreadsheet-import'
import { createExpressApiServer, type ApiServer } from './api-server.js'
import { registerAuthRoutes } from './auth-routes.js'
import { registerDocumentRoutes } from './document-routes.js'
import { registerExportRoutes } from './export-routes.js'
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
      required: ['database'],
      properties: {
        database: {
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
  authentication?: AuthenticationService
  database?: ApiDatabaseDependency
  documents?: DocumentService
  documentImporter?: DocumentImporter
  documentExporter?: DocumentExporter
  shares?: DocumentShareService
  spreadsheetImporter?: SpreadsheetImporter
  spreadsheetExporter?: SpreadsheetExporter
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
  const server = createExpressApiServer(options.logger ?? false)

  if (database) {
    server.addHook('onClose', async () => {
      await database.close()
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
      if (!database) {
        return reply.code(503).send({
          status: 'not_ready',
          service: SERVICE_NAME,
          dependencies: { database: 'not_configured' },
        })
      }

      try {
        await database.check()
        return {
          status: 'ready',
          service: SERVICE_NAME,
          dependencies: { database: 'connected' },
        }
      } catch {
        return reply.code(503).send({
          status: 'not_ready',
          service: SERVICE_NAME,
          dependencies: { database: 'unavailable' },
        })
      }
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
    })

    if (options.documents) {
      registerDocumentRoutes(server, {
        authentication: options.authentication,
        documents: options.documents,
      })

      if (options.spreadsheetImporter || options.documentImporter) {
        registerImportRoutes(server, {
          authentication: options.authentication,
          documents: options.documents,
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

    if (options.spreadsheetExporter || options.documentExporter) {
      registerExportRoutes(server, {
        authentication: options.authentication,
        documentExporter: options.documentExporter,
        spreadsheetExporter: options.spreadsheetExporter,
      })
    }
  }

  server.finalize()

  return server
}
