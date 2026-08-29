import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

import {
  readSessionToken,
  type AuthenticatedUser,
  type AuthenticationService,
} from '@weaveoffice/auth'
import type { DocumentService } from '@weaveoffice/documents'
import {
  encodeInitialWorkbookUpdate,
  MAX_XLSX_FILE_SIZE_BYTES,
  SpreadsheetImportError,
  XLSX_MIME_TYPE,
  type SpreadsheetImporter,
} from '@weaveoffice/spreadsheet-import'

interface ImportXlsxQuery {
  fileName: string
}

const errorResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      additionalProperties: false,
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
      },
    },
  },
} as const

const documentSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id', 'collaborationKey', 'title', 'type', 'status', 'role',
    'createdAt', 'updatedAt', 'trashedAt',
  ],
  properties: {
    id: { type: 'string', format: 'uuid' },
    collaborationKey: { type: 'string', minLength: 1, maxLength: 255 },
    title: { type: 'string', minLength: 1, maxLength: 255 },
    type: { type: 'string', enum: ['spreadsheet'] },
    status: { type: 'string', enum: ['active'] },
    role: { type: 'string', enum: ['owner'] },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
    trashedAt: { type: 'null' },
  },
} as const

const importResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['document', 'import'],
  properties: {
    document: documentSchema,
    import: {
      type: 'object',
      additionalProperties: false,
      required: [
        'sheetCount', 'populatedCellCount', 'warningCount', 'warnings',
      ],
      properties: {
        sheetCount: { type: 'integer', minimum: 1 },
        populatedCellCount: { type: 'integer', minimum: 0 },
        warningCount: { type: 'integer', minimum: 0 },
        warnings: { type: 'array', items: { type: 'string' } },
      },
    },
  },
} as const

async function authenticateRequest(
  request: FastifyRequest,
  authentication: AuthenticationService,
): Promise<AuthenticatedUser | null> {
  const token = readSessionToken(request.headers.cookie)
  return token ? authentication.authenticate(token) : null
}

function sendAuthenticationRequired(reply: FastifyReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再导入表格。',
    },
  })
}

function sendImportError(reply: FastifyReply, error: SpreadsheetImportError) {
  const status =
    error.code === 'XLSX_FILE_TOO_LARGE' ||
    error.code === 'XLSX_WORKBOOK_TOO_LARGE'
      ? 413
      : 400

  return reply.code(status).send({
    error: { code: error.code, message: error.message },
  })
}

export interface RegisterImportRoutesOptions {
  authentication: AuthenticationService
  documents: DocumentService
  importer: SpreadsheetImporter
}

export function registerImportRoutes(
  server: FastifyInstance,
  options: RegisterImportRoutesOptions,
): void {
  const { authentication, documents, importer } = options

  server.addContentTypeParser(
    XLSX_MIME_TYPE,
    { parseAs: 'buffer', bodyLimit: MAX_XLSX_FILE_SIZE_BYTES },
    (_request, body, done) => done(null, body),
  )

  server.post<{ Body: Buffer; Querystring: ImportXlsxQuery }>(
    '/api/v1/imports/xlsx',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          required: ['fileName'],
          properties: {
            fileName: {
              type: 'string',
              minLength: 6,
              maxLength: 255,
              pattern: '\\.[xX][lL][sS][xX]$',
            },
          },
        },
        response: {
          201: importResponseSchema,
          400: errorResponseSchema,
          401: errorResponseSchema,
          413: errorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const user = await authenticateRequest(request, authentication)
      if (!user) {
        return sendAuthenticationRequired(reply)
      }

      try {
        const imported = await importer.importXlsx(request.body, {
          fileName: request.query.fileName,
        })
        const initialUpdate = encodeInitialWorkbookUpdate(imported.workbook)
        const document = await documents.create(
          user.id,
          { title: imported.workbook.name, type: 'spreadsheet' },
          initialUpdate,
        )

        return reply.code(201).send({
          document,
          import: { ...imported.stats, warnings: imported.warnings },
        })
      } catch (error) {
        if (error instanceof SpreadsheetImportError) {
          return sendImportError(reply, error)
        }
        throw error
      }
    },
  )
}
