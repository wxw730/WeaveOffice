import type { ApiReply, ApiRequest, ApiServer } from './api-server.js'

import {
  readSessionToken,
  type AuthenticatedUser,
  type AuthenticationService,
} from '@weaveoffice/auth'
import { DocumentSnapshotStorageError, type DocumentService } from '@weaveoffice/documents'
import {
  FileServiceError,
  type FileService,
} from '@weaveoffice/files'
import {
  DOCX_MIME_TYPE,
  DocumentImportError,
  encodeInitialDocumentUpdate,
  MAX_DOCX_FILE_SIZE_BYTES,
  type DocumentImportedImageFile,
  type DocumentImporter,
} from '@weaveoffice/document-import'
import {
  encodeInitialWorkbookUpdate,
  MAX_XLSX_FILE_SIZE_BYTES,
  SpreadsheetImportError,
  XLSX_MIME_TYPE,
  type SpreadsheetImporter,
  type SpreadsheetImportedImageFile,
} from '@weaveoffice/spreadsheet-import'
import { DocumentListsMetadataError, XLS_MIME_TYPE } from '@weaveoffice/shared'
import { OfficeConversionError } from '@weaveoffice/shared'
import type { OfficeConversionClient, ConvertedImport, ConversionImage } from '@weaveoffice/office-conversion'

interface ImportXlsxQuery {
  fileName: string
}

interface ImportDocxQuery {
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

function createDocumentSchema(type: 'spreadsheet' | 'document') {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'id',
      'collaborationKey',
      'title',
      'type',
      'status',
      'role',
      'createdAt',
      'updatedAt',
      'trashedAt',
    ],
    properties: {
      id: { type: 'string', format: 'uuid' },
      collaborationKey: { type: 'string', minLength: 1, maxLength: 255 },
      title: { type: 'string', minLength: 1, maxLength: 255 },
      type: { type: 'string', enum: [type] },
      status: { type: 'string', enum: ['active'] },
      role: { type: 'string', enum: ['owner'] },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
      trashedAt: { type: 'null' },
    },
  } as const
}

const spreadsheetImportResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['document', 'import'],
  properties: {
    document: createDocumentSchema('spreadsheet'),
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

const documentImportResponseSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['document', 'import'],
  properties: {
    document: createDocumentSchema('document'),
    import: {
      type: 'object',
      additionalProperties: false,
      required: [
        'paragraphCount',
        'tableCount',
        'imageCount',
        'characterCount',
        'warningCount',
        'warnings',
      ],
      properties: {
        paragraphCount: { type: 'integer', minimum: 0 },
        tableCount: { type: 'integer', minimum: 0 },
        imageCount: { type: 'integer', minimum: 0 },
        characterCount: { type: 'integer', minimum: 1 },
        warningCount: { type: 'integer', minimum: 0 },
        warnings: { type: 'array', items: { type: 'string' } },
      },
    },
  },
} as const

async function authenticateRequest(
  request: ApiRequest,
  authentication: AuthenticationService,
): Promise<AuthenticatedUser | null> {
  const token = readSessionToken(request.headers.cookie)
  return token ? authentication.authenticate(token) : null
}

function sendAuthenticationRequired(reply: ApiReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再导入文档。',
    },
  })
}

function sendDocumentImportError(
  reply: ApiReply,
  error: DocumentImportError | DocumentListsMetadataError,
) {
  const status =
    error.code === 'DOCX_FILE_TOO_LARGE' ||
    error.code === 'DOCX_DOCUMENT_TOO_LARGE' ||
    error.code === 'DOCUMENT_LISTS_TOO_LARGE'
      ? 413
      : 400

  return reply.code(status).send({
    error: { code: error.code, message: error.message },
  })
}

function sendImportError(reply: ApiReply, error: SpreadsheetImportError) {
  const status =
    error.code === 'XLSX_FILE_TOO_LARGE' ||
    error.code === 'XLSX_WORKBOOK_TOO_LARGE'
      ? 413
      : 400

  return reply.code(status).send({
    error: { code: error.code, message: error.message },
  })
}

async function compensateCreatedDocument(
  documents: DocumentService,
  ownerId: string,
  documentId: string,
): Promise<boolean> {
  const trashed = await documents.trash(ownerId, documentId)
  return trashed
    ? documents.permanentlyDelete(ownerId, documentId)
    : false
}

async function storeOfficeImport(
  server: ApiServer,
  files: FileService,
  documents: DocumentService,
  input: {
    body: Buffer
    contentType: string
    documentId: string
    fileName: string
    imageFiles: readonly (ConversionImage
      | DocumentImportedImageFile
      | SpreadsheetImportedImageFile
    )[]
    ownerId: string
  },
): Promise<void> {
  const uploadedImageIds: string[] = []

  try {
    for (const image of input.imageFiles) {
      const uploaded = await files.upload({
        body: image.body,
        contentType: image.contentType,
        documentId: input.documentId,
        fileId: image.fileId,
        originalName: image.originalName,
        ownerId: input.ownerId,
        purpose: 'image',
      })
      if (uploaded.id !== image.fileId) {
        throw new Error('File service did not honor the preallocated image id.')
      }
      uploadedImageIds.push(uploaded.id)
    }

    await files.upload({
      body: input.body,
      contentType: input.contentType,
      documentId: input.documentId,
      originalName: input.fileName,
      ownerId: input.ownerId,
      purpose: 'import',
    })
  } catch (error) {
    const cleanupResults = await Promise.allSettled(
      uploadedImageIds.map((fileId) =>
        files.remove(fileId, input.documentId),
      ),
    )
    for (const result of cleanupResults) {
      if (result.status === 'rejected') {
        server.log.error(
          result.reason,
          `Failed to clean up an imported image for document ${input.documentId}.`,
        )
      }
    }
    try {
      const removed = await compensateCreatedDocument(
        documents,
        input.ownerId,
        input.documentId,
      )
      if (!removed) {
        server.log.error(
          error,
          `Failed to compensate imported document ${input.documentId}.`,
        )
      }
    } catch (compensationError) {
      server.log.error(
        compensationError,
        `Failed to compensate imported document ${input.documentId}.`,
      )
    }
    throw error
  }
}

function sendImportStorageError(reply: ApiReply, error: FileServiceError | DocumentSnapshotStorageError) {
  return reply.code(503).send({
    error: {
      code: error instanceof DocumentSnapshotStorageError ? 'FILE_CONTENT_UNAVAILABLE' : error.code,
      message: '导入文件保存到对象存储失败，请稍后重试。',
    },
  })
}

export interface RegisterImportRoutesOptions {
  admission?: () => (() => void) | undefined
  conversion?: OfficeConversionClient
  maximumInputBytes?: number
  authentication: AuthenticationService
  documents: DocumentService
  spreadsheetImporter?: SpreadsheetImporter
  documentImporter?: DocumentImporter
  files?: FileService
}

export function registerImportRoutes(
  server: ApiServer,
  options: RegisterImportRoutesOptions,
): void {
  const {
    authentication,
    documents,
    spreadsheetImporter,
    documentImporter,
    files,
    conversion,
  } = options

  if (spreadsheetImporter || conversion) {
    for (const kind of ['xlsx', 'xls'] as const) {
      if (kind === 'xls' && !conversion && !spreadsheetImporter?.importXls) continue
      const contentType = kind === 'xls' ? XLS_MIME_TYPE : XLSX_MIME_TYPE
      server.addContentTypeParser(
        contentType,
        { parseAs: 'buffer', bodyLimit: options.maximumInputBytes ?? MAX_XLSX_FILE_SIZE_BYTES },
        (_request, body, done) => done(null, body),
      )

      server.post<{ Body: Buffer; Querystring: ImportXlsxQuery }>(
        `/api/v1/imports/${kind}`,
        {
          admission: options.admission,
          schema: {
            querystring: {
              type: 'object',
              additionalProperties: false,
              required: ['fileName'],
              properties: {
                fileName: {
                  type: 'string',
                  minLength: kind === 'xls' ? 5 : 6,
                  maxLength: 255,
                  pattern: kind === 'xls' ? '\\.[xX][lL][sS]$' : '\\.[xX][lL][sS][xX]$',
                },
              },
            },
            response: {
              201: spreadsheetImportResponseSchema,
              400: errorResponseSchema,
              401: errorResponseSchema,
              413: errorResponseSchema,
              503: errorResponseSchema,
            },
          },
        },
        async (request, reply) => {
          const user = await authenticateRequest(request, authentication)
          if (!user) {
            return sendAuthenticationRequired(reply)
          }

          try {
            const imported: ConvertedImport = conversion
              ? await conversion.importOffice(kind, request.body, request.query.fileName, request.signal)
              : await (async () => {
                const importer = kind === 'xls' ? spreadsheetImporter!.importXls! : spreadsheetImporter!.importXlsx
                const result = await importer(request.body, { fileName: request.query.fileName })
                return { title: result.workbook.name, initialUpdate: encodeInitialWorkbookUpdate(result.workbook, result.features), imageFiles: result.imageFiles, stats: { ...result.stats }, warnings: result.warnings }
              })()
            if (imported.imageFiles.length > 0 && !files) {
              throw new FileServiceError(
                'FILE_CONTENT_UNAVAILABLE',
                `该 ${kind.toUpperCase()} 包含图片，但对象存储尚未配置。`,
              )
            }
            const document = await documents.create(
              user.userId,
              { title: imported.title, type: 'spreadsheet' },
              imported.initialUpdate,
            )
            if (files) {
              await storeOfficeImport(server, files, documents, {
                body: request.body,
                contentType,
                documentId: document.id,
                fileName: request.query.fileName,
                imageFiles: imported.imageFiles,
                ownerId: user.userId,
              })
            }

            return reply.code(201).send({
              document,
              import: { ...imported.stats, warnings: imported.warnings },
            })
          } catch (error) {
            if (error instanceof OfficeConversionError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } })
            if (error instanceof SpreadsheetImportError) {
              return sendImportError(reply, error)
            }
            if (error instanceof FileServiceError || error instanceof DocumentSnapshotStorageError) {
              return sendImportStorageError(reply, error)
            }
            throw error
          }
        },
      )
    }
  }

  if (documentImporter || conversion) {
    server.addContentTypeParser(
      DOCX_MIME_TYPE,
      { parseAs: 'buffer', bodyLimit: options.maximumInputBytes ?? MAX_DOCX_FILE_SIZE_BYTES },
      (_request, body, done) => done(null, body),
    )

    server.post<{ Body: Buffer; Querystring: ImportDocxQuery }>(
      '/api/v1/imports/docx',
      {
        admission: options.admission,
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
                pattern: '\\.[dD][oO][cC][xX]$',
              },
            },
          },
          response: {
            201: documentImportResponseSchema,
            400: errorResponseSchema,
            401: errorResponseSchema,
            413: errorResponseSchema,
            503: errorResponseSchema,
          },
        },
      },
      async (request, reply) => {
        const user = await authenticateRequest(request, authentication)
        if (!user) return sendAuthenticationRequired(reply)

        try {
          const imported: ConvertedImport = conversion
            ? await conversion.importOffice('docx', request.body, request.query.fileName, request.signal)
            : await (async () => {
              const result = await documentImporter!.importDocx(request.body, { fileName: request.query.fileName })
              return { title: result.document.title ?? '导入的文档', initialUpdate: encodeInitialDocumentUpdate(result.document), imageFiles: result.imageFiles, stats: { ...result.stats }, warnings: result.warnings }
            })()
          if (imported.imageFiles.length > 0 && !files) {
            throw new FileServiceError(
              'FILE_CONTENT_UNAVAILABLE',
              '该 DOCX 包含图片，但对象存储尚未配置。',
            )
          }
          const document = await documents.create(
            user.userId,
            { title: imported.title, type: 'document' },
            imported.initialUpdate,
          )
          if (files) {
            await storeOfficeImport(server, files, documents, {
              body: request.body,
              contentType: DOCX_MIME_TYPE,
              documentId: document.id,
              fileName: request.query.fileName,
              imageFiles: imported.imageFiles,
              ownerId: user.userId,
            })
          }
          return reply.code(201).send({
            document,
            import: {
              ...imported.stats,
              warningCount: imported.warnings.length,
              warnings: imported.warnings,
            },
          })
        } catch (error) {
          if (error instanceof OfficeConversionError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } })
          if (error instanceof DocumentImportError || error instanceof DocumentListsMetadataError) {
            return sendDocumentImportError(reply, error)
          }
          if (error instanceof FileServiceError || error instanceof DocumentSnapshotStorageError) {
            return sendImportStorageError(reply, error)
          }
          throw error
        }
      },
    )
  }
}
