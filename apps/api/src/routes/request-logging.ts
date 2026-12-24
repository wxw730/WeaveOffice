import { randomUUID } from 'node:crypto'
import type { RequestHandler, Response } from 'express'
import { readSessionToken, SESSION_COOKIE_NAME } from '@weaveoffice/auth'

const REDACTED = '[redacted]'
const MAX_FIELD_BYTES = 3072
const sensitive = /password|passwd|pwd|secret|token|cookie|authorization|credential|ticket|signature|session|apikey|privatekey|accesskey|signingkey|^key$|cipher|snapshot|base64|workbook|celldata|^content$|originalname|filename|username|title|密码|密钥|令牌/i
const employeeId = /^(?:userids?|memberuserid|owneruserid|ownerid|createdby|updatedby)$/i

function maskEmployeeId(value: string): string {
  return value.length > 4 ? '***' + value.slice(-4) : REDACTED
}

// Bound traversal before serialization. Never stringify a Buffer or the original request.
function preview(input: unknown, authInput = false): unknown {
  let remaining = 80
  function visit(value: unknown, key: string, depth: number): unknown {
    if (value == null) return null
    if (sensitive.test(key)) return REDACTED
    // Failed authentication requests may put a credential in a misspelled field.
    if (authInput && (depth === 0 ? typeof value !== 'object' || Array.isArray(value)
      : key !== 'userId' || typeof value !== 'string')) {
      return REDACTED
    }
    if (employeeId.test(key) && !Array.isArray(value)) {
      return typeof value === 'string' ? maskEmployeeId(value) : REDACTED
    }
    if (ArrayBuffer.isView(value)) return { binary: true, bytes: value.byteLength }
    if (typeof value === 'string') {
      // Batch member errors also embed user IDs in their Chinese message.
      const text = key === 'message' ? value.replace(/工号包括：([^。]+)/g, (_match, ids: string) =>
        '工号包括：' + ids.split('、').map(maskEmployeeId).join('、')) : value
      if (/^(?:Bearer|Basic)\s/i.test(value)) return REDACTED
      return text.length <= 512 ? text : text.slice(0, 512) + '…[truncated]'
    }
    if (typeof value !== 'object') return typeof value === 'bigint' ? String(value) : value
    if (value instanceof Date) return value.toISOString()
    if (depth >= 5) return '[truncated]'
    if (Array.isArray(value)) {
      const result: unknown[] = []
      for (const item of value) {
        if (remaining-- <= 0 || result.length >= 12) {
          result.push(`[truncated: ${value.length} items]`)
          break
        }
        result.push(visit(item, key, depth + 1))
      }
      return result
    }
    const result: Record<string, unknown> = Object.create(null)
    for (const name in value) {
      if (!Object.hasOwn(value, name)) continue
      if (remaining-- <= 0) { result._truncated = true; break }
      if (name.length > 64) { result._omittedKey = true; continue }
      result[name] = visit((value as Record<string, unknown>)[name], name.replace(/[^a-z0-9\u4e00-\u9fff]/gi, ''), depth + 1)
    }
    return result
  }
  const copy = visit(input, '', 0)
  const json = JSON.stringify(copy)
  if (json === undefined) return null
  if (Buffer.byteLength(json) <= MAX_FIELD_BYTES) return copy
  return { truncated: true, preview: Buffer.from(json).subarray(0, MAX_FIELD_BYTES / 2).toString('utf8') }
}

// All API replies, including parser errors and route misses, pass through here.
// Keep the original object until finish so Express still owns serialization and status handling.
export function sendApiPayload(response: Response, payload?: unknown): void {
  if (response.statusCode !== 200) response.locals.logPayload = payload
  response.send(payload)
}

export const logApiRequest: RequestHandler = (request, response, next) => {
  const started = performance.now()
  const requestId = randomUUID()
  response.setHeader('X-Request-Id', requestId)
  response.once('finish', () => {
    const statusCode = response.statusCode
    try {
      // A share credential can be part of the path itself, even on a 200.
      const route: unknown = request.route?.path
      const path = typeof route === 'string' ? route
        : request.path.replace(/(\/shares\/).*/i, '$1[redacted]').slice(0, 200)
      const summary = {
        event: 'api_request', timestamp: new Date().toISOString(), requestId,
        method: request.method, path, statusCode, durationMs: Math.round((performance.now() - started) * 10) / 10,
      }
      if (statusCode === 200) {
        console.log(JSON.stringify(summary))
        return
      }
      const authInput = /^\/api\/v1\/auth\//i.test(path)
      const cookie = request.headers.cookie
      const sessionCookiePresent = cookie?.split(';').some(part =>
        part.includes('=') && part.split('=', 1)[0].trim() === SESSION_COOKIE_NAME) ?? false
      const mediaType = request.headers['content-type']?.split(';')[0].trim().toLowerCase()
      const noBody = request.method === 'HEAD' || statusCode === 204 || statusCode === 304
      console.log(JSON.stringify({
        ...summary, sessionCookiePresent, sessionTokenReadable: Boolean(readSessionToken(cookie)),
        requestContentType: mediaType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mediaType) ? mediaType.slice(0, 100) : null,
        requestContentLength: request.headers['content-length'] === undefined ? null : Number(request.headers['content-length']),
        params: preview(request.params), query: preview(request.query, authInput),
        requestBody: preview(request.body, authInput), bodyParseError: response.locals.bodyParseError,
        validationTarget: response.locals.validationTarget,
        responseBody: noBody ? null : preview(response.locals.logPayload),
      }))
    } catch {
      // A diagnostic failure must never surface as an unhandled request error.
      console.warn(JSON.stringify({ event: 'api_request_log_failed', requestId, statusCode }))
    }
  })
  next()
}
