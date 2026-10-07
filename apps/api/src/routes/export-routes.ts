import type { ApiReply, ApiServer } from './api-server.js'

import {
  readSessionToken,
  type AuthenticationService,
} from '@weaveoffice/auth'
import {
  CollaborativeDocumentDecodeError,
  DocumentExportError,
  type DocumentExporter,
} from '@weaveoffice/document-export'
import {
  CollaborativeWorkbookDecodeError,
  SpreadsheetExportError,
  type SpreadsheetExporter,
} from '@weaveoffice/spreadsheet-export'
import type { FileService } from '@weaveoffice/files'
import type { OfficeConversionClient } from '@weaveoffice/office-conversion'
import { OfficeConversionError } from '@weaveoffice/shared'
import {
  DOCX_MIME_TYPE,
  DocumentListsMetadataError,
  parseDocumentFileSource,
  XLSX_MIME_TYPE,
} from '@weaveoffice/shared'

interface ExportParams {
  collaborationKey: string
}

interface ExportQuery {
  shareToken?: string
  exportTicket?: string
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

function sendAuthenticationRequired(reply: ApiReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再导出文档。',
    },
  })
}

function sendAccessDenied(reply: ApiReply) {
  return reply.code(403).send({
    error: {
      code: 'DOCUMENT_ACCESS_DENIED',
      message: '文档已被删除、移入回收站，或你没有访问权限。',
    },
  })
}

function sendExportError(
  reply: ApiReply,
  error: SpreadsheetExportError | CollaborativeWorkbookDecodeError,
) {
  if (
    error instanceof CollaborativeWorkbookDecodeError &&
    error.code === 'COLLABORATIVE_WORKBOOK_VIEW_ACCESS_DENIED'
  ) {
    return reply.code(403).send({
      error: {
        code: 'XLSX_EXPORT_VIEW_ACCESS_DENIED',
        message: error.message,
      },
    })
  }
  if (
    error instanceof SpreadsheetExportError &&
    (error.code === 'XLSX_EXPORT_CONTENT_EMPTY' ||
      error.code === 'XLSX_EXPORT_IMAGE_UNSUPPORTED')
  ) {
    return reply.code(409).send({
      error: { code: error.code, message: error.message },
    })
  }

  if (
    error instanceof CollaborativeWorkbookDecodeError &&
    error.code === 'COLLABORATIVE_WORKBOOK_SCHEMA_UNSUPPORTED'
  ) {
    return reply.code(409).send({
      error: {
        code: 'XLSX_EXPORT_SCHEMA_UNSUPPORTED',
        message: '当前文档数据版本暂不支持导出，请先重新打开文档完成升级。',
      },
    })
  }

  return reply.code(500).send({
    error: {
      code: 'XLSX_EXPORT_FAILED',
      message: '生成 XLSX 文件失败，请稍后重试。',
    },
  })
}

function sendDocumentExportError(
  reply: ApiReply,
  error: DocumentExportError | CollaborativeDocumentDecodeError | DocumentListsMetadataError,
) {
  if (error instanceof DocumentListsMetadataError) {
    return reply.code(error.code === 'DOCUMENT_LISTS_TOO_LARGE' ? 413 : 409).send({
      error: { code: error.code, message: error.message },
    })
  }
  if (
    error instanceof DocumentExportError &&
    (error.code === 'DOCX_EXPORT_CONTENT_EMPTY' ||
      error.code === 'DOCX_EXPORT_IMAGE_UNSUPPORTED')
  ) {
    return reply.code(409).send({
      error: { code: error.code, message: error.message },
    })
  }

  if (
    error instanceof CollaborativeDocumentDecodeError &&
    error.code === 'COLLABORATIVE_DOCUMENT_SCHEMA_UNSUPPORTED'
  ) {
    return reply.code(409).send({
      error: {
        code: 'DOCX_EXPORT_SCHEMA_UNSUPPORTED',
        message: '当前文档数据版本暂不支持导出，请先重新打开文档完成升级。',
      },
    })
  }

  return reply.code(500).send({
    error: {
      code: 'DOCX_EXPORT_FAILED',
      message: '生成 DOCX 文件失败，请稍后重试。',
    },
  })
}

function createContentDisposition(
  title: string,
  extension: 'docx' | 'xlsx',
): string {
  const encoded = encodeURIComponent(`${title}.${extension}`).replaceAll("'", '%27')
  return `attachment; filename="CebOffice.${extension}"; filename*=UTF-8''${encoded}`
}

export interface RegisterExportRoutesOptions {
  admission?: () => (() => void) | undefined
  conversion?: OfficeConversionClient
  exportSnapshot?: (documentId: string, ticket: string, userId: string, generation: number) => Promise<Uint8Array>
  authentication: AuthenticationService
  documentExporter?: DocumentExporter
  files?: FileService
  spreadsheetExporter?: SpreadsheetExporter
}

export function registerExportRoutes(
  server: ApiServer,
  options: RegisterExportRoutesOptions,
): void {
  const { authentication, documentExporter, files, spreadsheetExporter, conversion } = options

  const routeOptions = {
    admission: options.admission,
    schema: {
      params: {
        type: 'object',
        additionalProperties: false,
        required: ['collaborationKey'],
        properties: {
          collaborationKey: {
            type: 'string',
            minLength: 1,
            maxLength: 128,
          },
        },
      },
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: {
          exportTicket: { type: 'string', minLength: 36, maxLength: 36 },
          shareToken: {
            type: 'string',
            minLength: 32,
            maxLength: 128,
          },
        },
      },
      response: {
        401: errorResponseSchema,
        403: errorResponseSchema,
        409: errorResponseSchema,
        500: errorResponseSchema,
      },
    },
  } as const

  if (spreadsheetExporter || conversion) server.get<{
    Params: ExportParams
    Querystring: ExportQuery
  }>(
    '/api/v1/documents/:collaborationKey/export/xlsx',
    routeOptions,
    async (request, reply) => {
      const token = readSessionToken(request.headers.cookie)
      if (!token || !(await authentication.authenticate(token))) {
        return sendAuthenticationRequired(reply)
      }

      const access = await authentication.authorizeDocument(
        token,
        request.params.collaborationKey,
        request.query.shareToken,
      )
      if (!access) return sendAccessDenied(reply)
      if (access.document.type !== 'spreadsheet') {
        return reply.code(409).send({
          error: {
            code: 'DOCUMENT_EXPORT_TYPE_MISMATCH',
            message: '在线文档不能导出为 XLSX，请使用 DOCX 导出。',
          },
        })
      }

      try {
        const exportOptions = {
            documentId: access.document.id,
            signal: request.signal,
            readAccess: {
              currentUserId: access.user.userId,
              isOwner: access.role === 'owner',
            },
            ...(files
              ? {
                  async resolveImage(source: string) {
                    const reference = parseDocumentFileSource(source)
                    if (!reference) return undefined
                    const image = await files.download(
                      reference.fileId,
                      access.document.id,
                    )
                    return {
                      bytes: image.body,
                      contentType: image.file.contentType,
                    }
                  }
                }
              : {}),
          }
        const result = conversion
          ? await conversion.exportOffice('xlsx', await requireExportSnapshot(options, access, request.params.collaborationKey, request.query.exportTicket), exportOptions)
          : await spreadsheetExporter!.exportXlsx(request.params.collaborationKey, exportOptions)
        const response = reply
          .header('cache-control', 'no-store')
          .header(
            'content-disposition',
            createContentDisposition(access.document.title, 'xlsx'),
          )
          .type(XLSX_MIME_TYPE)
        if (result.warnings.length > 0) {
          response.header(
            'x-weaveoffice-export-warnings',
            encodeURIComponent(JSON.stringify(result.warnings)),
          )
        }
        return response.send(Buffer.from(result.data))
      } catch (error) {
        if (error instanceof OfficeConversionError) return sendConversionError(reply, error)
        if (
          error instanceof SpreadsheetExportError ||
          error instanceof CollaborativeWorkbookDecodeError
        ) {
          return sendExportError(reply, error)
        }
        throw error
      }
    },
  )

  if (documentExporter || conversion) server.get<{
    Params: ExportParams
    Querystring: ExportQuery
  }>(
    '/api/v1/documents/:collaborationKey/export/docx',
    routeOptions,
    async (request, reply) => {
      const token = readSessionToken(request.headers.cookie)
      if (!token || !(await authentication.authenticate(token))) {
        return sendAuthenticationRequired(reply)
      }

      const access = await authentication.authorizeDocument(
        token,
        request.params.collaborationKey,
        request.query.shareToken,
      )
      if (!access) return sendAccessDenied(reply)
      if (access.document.type !== 'document') {
        return reply.code(409).send({
          error: {
            code: 'DOCUMENT_EXPORT_TYPE_MISMATCH',
            message: '在线表格不能导出为 DOCX，请使用 XLSX 导出。',
          },
        })
      }

      try {
        const exportOptions = files
            ? {
                documentId: access.document.id,
                signal: request.signal,
                async resolveImage(source: string) {
                  const reference = parseDocumentFileSource(source)
                  if (!reference) return undefined
                  const image = await files.download(
                    reference.fileId,
                    access.document.id,
                  )
                  return {
                    bytes: image.body,
                    contentType: image.file.contentType,
                  }
                },
              }
            : undefined
        const data = conversion
          ? (await conversion.exportOffice('docx', await requireExportSnapshot(options, access, request.params.collaborationKey, request.query.exportTicket), exportOptions)).data
          : await documentExporter!.exportDocx(request.params.collaborationKey, exportOptions)
        return reply
          .header('cache-control', 'no-store')
          .header(
            'content-disposition',
            createContentDisposition(access.document.title, 'docx'),
          )
          .type(DOCX_MIME_TYPE)
          .send(Buffer.from(data))
      } catch (error) {
        if (error instanceof OfficeConversionError) return sendConversionError(reply, error)
        if (
          error instanceof DocumentExportError ||
          error instanceof CollaborativeDocumentDecodeError ||
          error instanceof DocumentListsMetadataError
        ) {
          return sendDocumentExportError(reply, error)
        }
        throw error
      }
    },
  )
}

function sendConversionError(reply: ApiReply, error: OfficeConversionError) {
  const code = error.code === 'COLLABORATIVE_WORKBOOK_VIEW_ACCESS_DENIED' ? 'XLSX_EXPORT_VIEW_ACCESS_DENIED' : error.code
  return reply.code(error.statusCode).send({ error: { code, message: error.message } })
}
async function requireExportSnapshot(options: RegisterExportRoutesOptions, access: { user: { userId: string }; document: { collaborationGeneration: number } }, documentId: string, ticket?: string) {
  if (!ticket || !options.exportSnapshot) throw new OfficeConversionError('EXPORT_CONFIRMATION_REQUIRED', '请打开文档，确认当前内容保存后再导出。', 409)
  return options.exportSnapshot(documentId, ticket, access.user.userId, access.document.collaborationGeneration)
}
