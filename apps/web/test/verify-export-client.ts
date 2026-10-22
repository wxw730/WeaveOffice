import assert from 'node:assert/strict'

import { DOCX_MIME_TYPE, XLSX_MIME_TYPE } from '@weaveoffice/shared'

import {
  exportDocxDocument,
  exportXlsxDocument,
} from '../src/features/documents/document-client.js'
import { ApiError } from '../src/lib/api-client.js'

interface CapturedRequest {
  path: string
  options: RequestInit | undefined
}

const originalFetch = globalThis.fetch
const sizeDescriptor = Object.getOwnPropertyDescriptor(URLSearchParams.prototype, 'size')
assert.ok(sizeDescriptor?.configurable, 'The test runtime must allow restoring URLSearchParams.size')

const ticket = '00000000-0000-4000-8000-000000000001'
const requests: CapturedRequest[] = []
let responseFactory: () => Response = () => new Response()
let cases = 0

globalThis.fetch = async (input, options) => {
  assert.equal(typeof input, 'string', 'Export must use a same-origin relative path')
  requests.push({ path: String(input), options })
  return responseFactory()
}

try {
  for (const runtime of ['native', 'missing-size', 'unreadable-size'] as const) {
    Object.defineProperty(URLSearchParams.prototype, 'size', sizeDescriptor)
    if (runtime === 'missing-size') {
      assert.equal(Reflect.deleteProperty(URLSearchParams.prototype, 'size'), true)
      assert.equal(new URLSearchParams('a=1').size, undefined)
    } else if (runtime === 'unreadable-size') {
      Object.defineProperty(URLSearchParams.prototype, 'size', {
        configurable: true,
        get() { throw new Error('Export must not read URLSearchParams.size') },
      })
    }

    for (const [kind, exporter, mime] of [
      ['xlsx', exportXlsxDocument, XLSX_MIME_TYPE],
      ['docx', exportDocxDocument, DOCX_MIME_TYPE],
    ] as const) {
      for (const parameters of [
        { name: 'ticket', share: undefined, ticket },
        { name: 'share-and-ticket', share: 'diagnostic-share_123-ABC', ticket },
        { name: 'encoded-share', share: 'diagnostic +/&=中文', ticket },
        // Optional parameters retain their existing client API behavior; the server
        // still decides whether an export without a confirmation is permitted.
        { name: 'share-only', share: 'diagnostic-share', ticket: undefined },
        { name: 'no-parameters', share: undefined, ticket: undefined },
        { name: 'empty-parameters', share: '', ticket: '' },
      ]) {
        const bytes = new Uint8Array([80, 75, 3, 4, 17, 23])
        const fileName = `导出 校验.${kind}`
        const warnings = ['诊断：原有导出警告仍应保留。']
        responseFactory = () => new Response(bytes, {
          headers: {
            'content-type': mime,
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
            'x-weaveoffice-export-warnings': encodeURIComponent(JSON.stringify(warnings)),
          },
        })
        const controller = new AbortController()
        const before = requests.length
        const result = await exporter('diagnostic-room', 'fallback', parameters.share, parameters.ticket, controller.signal)
        assert.equal(requests.length, before + 1, 'A single export must issue exactly one HTTP request')
        const request = requests[before]!
        assert.ok(request.path.startsWith(`/api/v1/documents/diagnostic-room/export/${kind}`))
        const parsed = new URL(request.path, 'https://diagnostic.invalid')
        assert.equal(parsed.pathname, `/api/v1/documents/diagnostic-room/export/${kind}`)
        assert.equal(parsed.searchParams.get('exportTicket'), parameters.ticket || null)
        assert.equal(parsed.searchParams.get('shareToken'), parameters.share || null)
        assert.deepEqual(Array.from(parsed.searchParams.keys()), [
          ...(parameters.share ? ['shareToken'] : []),
          ...(parameters.ticket ? ['exportTicket'] : []),
        ])
        assert.equal(request.path.includes('?'), Boolean(parameters.share || parameters.ticket))
        assert.equal(request.path.endsWith('?'), false)
        assert.equal(request.options?.credentials, 'include')
        assert.equal(request.options?.signal, controller.signal)
        assert.equal(result.fileName, fileName)
        assert.equal(result.blob.type, mime)
        assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()), bytes)
        if ('warnings' in result) assert.deepEqual(result.warnings, warnings)
        cases++
        console.log(`PASS ${runtime} / ${kind} / ${parameters.name}`)
      }

      for (const [status, code] of [
        [401, 'AUTHENTICATION_REQUIRED'],
        [403, 'DOCUMENT_ACCESS_DENIED'],
        [409, 'EXPORT_CONFIRMATION_INVALID'],
      ] as const) {
        responseFactory = () => Response.json({ error: { code, message: 'Diagnostic failure' } }, { status })
        const before = requests.length
        await assert.rejects(exporter('diagnostic-room', 'fallback', undefined, ticket), (error: unknown) => {
          assert.ok(error instanceof ApiError)
          assert.equal(error.status, status)
          assert.equal(error.code, code)
          return true
        })
        assert.equal(requests.length, before + 1, 'Errors must not trigger an automatic retry')
        cases++
        console.log(`PASS ${runtime} / ${kind} / HTTP ${status}`)
      }
    }
  }
  console.log(`Export client: ${cases} cases passed; no network requests, database or storage changes.`)
} finally {
  Object.defineProperty(URLSearchParams.prototype, 'size', sizeDescriptor)
  globalThis.fetch = originalFetch
}
