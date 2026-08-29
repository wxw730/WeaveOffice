import type { FastifyInstance, FastifyReply } from 'fastify'

import {
  readSessionToken,
  type AuthenticationService,
} from '@weaveoffice/auth'
import {
  CollaborativeWorkbookDecodeError,
  SpreadsheetExportError,
  type SpreadsheetExporter,
} from '@weaveoffice/spreadsheet-export'
import { XLSX_MIME_TYPE } from '@weaveoffice/shared'

interface ExportXlsxParams {
  collaborationKey: string
}

interface ExportXlsxQuery {
  shareToken?: string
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

function sendAuthenticationRequired(reply: FastifyReply) {
  return reply.code(401).send({
    error: {
      code: 'AUTHENTICATION_REQUIRED',
      message: '请先登录后再导出表格。',
    },
  })
}

function sendAccessDenied(reply: FastifyReply) {
  return reply.code(403).send({
    error: {
      code: 'DOCUMENT_ACCESS_DENIED',
      message: '文档已被删除、移入回收站，或你没有访问权限。',
    },
  })
}

function sendExportError(
  reply: FastifyReply,
  error: SpreadsheetExportError | CollaborativeWorkbookDecodeError,
) {
  if (
    error instanceof SpreadsheetExportError &&
    error.code === 'XLSX_EXPORT_CONTENT_EMPTY'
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

function createContentDisposition(title: string): string {
  const encoded = encodeURIComponent(`${title}.xlsx`).replaceAll("'", '%27')
  return `attachment; filename="WeaveOffice.xlsx"; filename*=UTF-8''${encoded}`
}

export interface RegisterExportRoutesOptions {
  authentication: AuthenticationService
  exporter: SpreadsheetExporter
}

export function registerExportRoutes(
  server: FastifyInstance,
  options: RegisterExportRoutesOptions,
): void {
  const { authentication, exporter } = options

  server.get<{
    Params: ExportXlsxParams
    Querystring: ExportXlsxQuery
  }>(
    '/api/v1/documents/:collaborationKey/export/xlsx',
    {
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
    },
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

      try {
        const data = await exporter.exportXlsx(
          request.params.collaborationKey,
        )
        return reply
          .header('cache-control', 'no-store')
          .header(
            'content-disposition',
            createContentDisposition(access.document.title),
          )
          .type(XLSX_MIME_TYPE)
          .send(Buffer.from(data))
      } catch (error) {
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
}
