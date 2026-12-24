import { createServer, type Server } from 'node:http'

import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express'
import { logApiRequest, sendApiPayload } from './request-logging.js'

interface RouteTypes {
  Body?: unknown
  Params?: object
  Querystring?: object
}

export interface ApiRequest<
  Body = unknown,
  Params extends object = object,
  Querystring extends object = object,
> {
  body: Body
  headers: Request['headers']
  params: Params
  query: Querystring
  signal?: AbortSignal
}

export interface ApiReply {
  code(statusCode: number): ApiReply
  header(name: string, value: string): ApiReply
  send(payload?: unknown): ApiReply
  type(contentType: string): ApiReply
}

interface JsonSchema {
  additionalProperties?: boolean
  anyOf?: readonly JsonSchema[]
  const?: unknown
  enum?: readonly unknown[]
  format?: 'date-time' | 'uuid'
  items?: JsonSchema
  maxItems?: number
  maxLength?: number
  minItems?: number
  minLength?: number
  minimum?: number
  pattern?: string
  properties?: Readonly<Record<string, JsonSchema>>
  required?: readonly string[]
  type?: 'array' | 'integer' | 'null' | 'object' | 'string'
}

interface RouteOptions {
  // Reserve capacity before buffering raw uploads; undefined means reject.
  admission?: () => (() => void) | undefined
  rawBody?: {
    bodyLimit: number
    contentTypes: readonly string[]
  }
  schema?: {
    body?: JsonSchema
    params?: JsonSchema
    querystring?: JsonSchema
    response?: Readonly<Record<number, JsonSchema>>
  }
}

type RouteHandler<Types extends RouteTypes> = (
  request: ApiRequest<
    Types extends { Body: infer Body } ? Body : unknown,
    Types extends { Params: infer Params extends object }
      ? Params
      : Record<string, string>,
    Types extends { Querystring: infer Querystring extends object }
      ? Querystring
      : Record<string, string | undefined>
  >,
  reply: ApiReply,
) => unknown | Promise<unknown>

interface ContentTypeParserOptions {
  bodyLimit: number
  parseAs: 'buffer'
}

interface InjectOptions {
  headers?: Record<string, string>
  method: string
  payload?: unknown
  url: string
}

export interface InjectResponse {
  body: string
  headers: Record<string, string>
  json<Result = any>(): Result
  rawPayload: Buffer
  statusCode: number
}

export interface ApiServer {
  addContentTypeParser(
    contentType: string,
    options: ContentTypeParserOptions,
    parser: (
      request: ApiRequest,
      body: Buffer,
      done: (error: Error | null, body?: Buffer) => void,
    ) => void,
  ): void
  addHook(name: 'onClose', hook: () => Promise<void>): void
  close(): Promise<void>
  delete<Types extends RouteTypes = RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void
  get<Types extends RouteTypes = RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void
  finalize(): void
  inject(options: InjectOptions): Promise<InjectResponse>
  listen(options: { host: string; port: number }): Promise<void>
  log: {
    error(error: unknown, message: string): void
  }
  patch<Types extends RouteTypes = RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void
  post<Types extends RouteTypes = RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void
}

interface RawBodyParser {
  bodyLimit: number
  contentType: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function matchesFormat(value: string, format: JsonSchema['format']): boolean {
  if (format === 'uuid') {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      value,
    )
  }

  return format !== 'date-time' || !Number.isNaN(Date.parse(value))
}

function matchesSchema(value: unknown, schema: JsonSchema): boolean {
  if (schema.anyOf) {
    return schema.anyOf.some((candidate) => matchesSchema(value, candidate))
  }

  if (schema.const !== undefined && value !== schema.const) return false
  if (schema.enum && !schema.enum.includes(value)) return false

  if (schema.type === 'null') return value === null
  if (schema.type === 'integer') {
    return (
      Number.isInteger(value) &&
      (schema.minimum === undefined || (value as number) >= schema.minimum)
    )
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return false
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      return false
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return false
    }
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) {
      return false
    }
    return !schema.format || matchesFormat(value, schema.format)
  }
  if (schema.type === 'array') {
    return (
      Array.isArray(value) &&
      (schema.minItems === undefined || value.length >= schema.minItems) &&
      (schema.maxItems === undefined || value.length <= schema.maxItems) &&
      (!schema.items || value.every((item) => matchesSchema(item, schema.items!)))
    )
  }
  if (schema.type === 'object') {
    if (!isRecord(value)) return false
    const properties = schema.properties ?? {}
    if (schema.required?.some((key) => !(key in value))) return false
    if (
      schema.additionalProperties === false &&
      Object.keys(value).some((key) => !(key in properties))
    ) {
      return false
    }
    return Object.entries(properties).every(
      ([key, propertySchema]) =>
        !(key in value) || matchesSchema(value[key], propertySchema),
    )
  }

  return true
}

function createReply(response: Response): ApiReply {
  const reply: ApiReply = {
    code(statusCode) {
      response.status(statusCode)
      return reply
    },
    header(name, value) {
      response.setHeader(name, value)
      return reply
    },
    send(payload) {
      sendApiPayload(response, payload)
      return reply
    },
    type(contentType) {
      response.type(contentType)
      return reply
    },
  }
  return reply
}

function sendValidationError(response: Response): void {
  sendApiPayload(response.status(400), {
    error: {
      code: 'REQUEST_VALIDATION_FAILED',
      message: '请求参数格式不正确。',
    },
  })
}

class ExpressApiServer implements ApiServer {
  readonly log = {
    error: (error: unknown, message: string): void => {
      console.error(message, error)
    },
  }

  private readonly app: Express
  private readonly closeHooks: Array<() => Promise<void>> = []
  private readonly rawBodyParsers: RawBodyParser[] = []
  private finalized = false
  private httpServer: Server | undefined

  constructor(logger: boolean) {
    this.app = express()
    this.app.disable('x-powered-by')
    if (logger) this.app.use(logApiRequest)
    this.app.use(express.json({ limit: '1mb' }))
  }

  addContentTypeParser(
    contentType: string,
    options: ContentTypeParserOptions,
    _parser: (
      request: ApiRequest,
      body: Buffer,
      done: (error: Error | null, body?: Buffer) => void,
    ) => void,
  ): void {
    this.rawBodyParsers.push({ bodyLimit: options.bodyLimit, contentType })
  }

  addHook(_name: 'onClose', hook: () => Promise<void>): void {
    this.closeHooks.push(hook)
  }

  async close(): Promise<void> {
    const server = this.httpServer
    this.httpServer = undefined

    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }

    for (const hook of this.closeHooks) await hook()
  }

  delete<Types extends RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void {
    this.register('delete', path, options, handler)
  }

  get<Types extends RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void {
    this.register('get', path, options, handler)
  }

  finalize(): void {
    if (this.finalized) return
    this.finalized = true

    this.app.use((_request, response) => {
      sendApiPayload(response.status(404), {
        error: { code: 'NOT_FOUND', message: '请求的接口不存在。' },
      })
    })
    this.app.use(
      (
        error: unknown,
        _request: Request,
        response: Response,
        _next: NextFunction,
      ) => {
        const status =
          isRecord(error) && typeof error.status === 'number'
            ? error.status
            : 500
        const isBodyTooLarge = status === 413
        const isInvalidJson = status === 400

        if (isBodyTooLarge || isInvalidJson) {
          response.locals.bodyParseError = isBodyTooLarge ? 'too_large' : 'invalid_body'
        }
        if (status >= 500) {
          // Raw exceptions can contain SQL, credentials or the rejected body.
          this.log.error({
            requestId: response.getHeader('X-Request-Id'),
            errorType: error instanceof Error ? error.name : 'UnknownError',
          }, 'Unhandled API request error.')
        }
        sendApiPayload(response.status(status), {
          error: {
            code: isBodyTooLarge
              ? 'REQUEST_BODY_TOO_LARGE'
              : isInvalidJson
                ? 'REQUEST_BODY_INVALID'
                : 'INTERNAL_SERVER_ERROR',
            message: isBodyTooLarge
              ? '上传内容超过允许的大小。'
              : isInvalidJson
                ? '请求内容格式不正确。'
                : '服务器处理请求时发生错误。',
          },
        })
      },
    )
  }

  async inject(options: InjectOptions): Promise<InjectResponse> {
    if (!this.httpServer?.listening) {
      await this.listen({ host: '127.0.0.1', port: 0 })
    }

    const address = this.httpServer?.address()
    if (!address || typeof address === 'string') {
      throw new Error('Express test server did not expose a TCP address.')
    }

    const headers = new Headers(options.headers)
    let body: BodyInit | undefined

    if (options.payload !== undefined) {
      if (Buffer.isBuffer(options.payload)) {
        body = new Uint8Array(options.payload)
      } else if (typeof options.payload === 'string') {
        body = options.payload
      } else {
        headers.set('content-type', 'application/json')
        body = JSON.stringify(options.payload)
      }
    }

    const response = await fetch(
      `http://127.0.0.1:${address.port}${options.url}`,
      {
        body,
        headers,
        method: options.method,
      },
    )
    const rawPayload = Buffer.from(await response.arrayBuffer())
    const responseHeaders: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value
    })

    return {
      body: rawPayload.toString('utf8'),
      headers: responseHeaders,
      json<Result = any>() {
        return JSON.parse(rawPayload.toString('utf8')) as Result
      },
      rawPayload,
      statusCode: response.status,
    }
  }

  async listen(options: { host: string; port: number }): Promise<void> {
    if (this.httpServer?.listening) return
    this.httpServer = createServer(this.app)

    await new Promise<void>((resolve, reject) => {
      const server = this.httpServer!
      server.once('error', reject)
      server.listen(options.port, options.host, () => {
        server.off('error', reject)
        resolve()
      })
    })
  }

  patch<Types extends RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void {
    this.register('patch', path, options, handler)
  }

  post<Types extends RouteTypes>(
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void {
    this.register('post', path, options, handler)
  }

  private register<Types extends RouteTypes>(
    method: 'delete' | 'get' | 'patch' | 'post',
    path: string,
    options: RouteOptions,
    handler: RouteHandler<Types>,
  ): void {
    if (this.finalized) {
      throw new Error('Cannot register an API route after the server is finalized.')
    }

    const rawParser = [
      ...this.rawBodyParsers.map(({ bodyLimit, contentType }) =>
        express.raw({ limit: bodyLimit, type: contentType }),
      ),
      ...(options.rawBody
        ? [
            express.raw({
              limit: options.rawBody.bodyLimit,
              type: [...options.rawBody.contentTypes],
            }),
          ]
        : []),
    ]

    const admission: express.RequestHandler = (_request, response, next) => {
      if (!options.admission) { next(); return }
      const release = options.admission()
      if (!release) {
        sendApiPayload(response.status(503), { error: { code: 'CONVERSION_BUSY', message: '导入导出服务繁忙，请稍后重试。' } })
        return
      }
      let released = false
      const controller = new AbortController()
      const cleanup = () => { if (!released) { released = true; release() } }
      const earlyFinish = () => { if (!response.writableEnded) controller.abort(); if (!response.locals.conversionRunning) cleanup() }
      response.locals.releaseConversion = cleanup
      response.locals.conversionAbort = controller
      response.once('finish', earlyFinish)
      response.once('close', earlyFinish)
      next()
    }
    this.app[method](path, admission, ...rawParser, async (request, response, next) => {
      const schema = options.schema

      const validationTarget = schema?.body && !matchesSchema(request.body, schema.body) ? 'body'
        : schema?.params && !matchesSchema(request.params, schema.params) ? 'params'
        : schema?.querystring && !matchesSchema(request.query, schema.querystring) ? 'query'
        : undefined
      if (validationTarget) {
        response.locals.validationTarget = validationTarget
        sendValidationError(response)
        return
      }

      const apiRequest = {
        body: request.body,
        headers: request.headers,
        params: request.params,
        query: request.query,
        signal: (response.locals.conversionAbort as AbortController | undefined)?.signal,
      } as ApiRequest<
        Types extends { Body: infer Body } ? Body : unknown,
        Types extends { Params: infer Params extends object }
          ? Params
          : Record<string, string>,
        Types extends { Querystring: infer Querystring extends object }
          ? Querystring
          : Record<string, string | undefined>
      >

      try {
        response.locals.conversionRunning = true
        const result = await handler(apiRequest, createReply(response))
        if (!response.headersSent && result !== undefined) sendApiPayload(response, result)
      } catch (error) {
        next(error)
      } finally {
        const release: unknown = response.locals.releaseConversion
        if (typeof release === 'function') release()
      }
    })
  }
}

export function createExpressApiServer(logger = false): ApiServer {
  return new ExpressApiServer(logger)
}
