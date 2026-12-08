import assert from 'node:assert/strict'
import { XLS_MIME_TYPE, XLSX_MIME_TYPE } from '@weaveoffice/shared'
import { importSpreadsheetDocument, importXlsDocument, importXlsxDocument } from '../src/features/documents/document-client.js'
import { ApiError } from '../src/lib/api-client.js'

const original = globalThis.fetch
let calls = 0
let status = 201
let path = '', options: RequestInit | undefined
globalThis.fetch = async (input, init) => {
  calls++; path = String(input); options = init
  return Response.json(status === 201 ? { document: { title: 'test' }, import: { warnings: ['兼容性提醒'] } } : { error: { code: 'XLS_FILE_INVALID', message: '无效的 XLS' } }, { status })
}
try {
  for (const [name, kind, importer] of [
    ['中文 文件.XLS', 'xls', importSpreadsheetDocument],
    ['中文 文件.XLSX', 'xlsx', importSpreadsheetDocument],
    ['旧版.xls', 'xls', importXlsDocument],
    ['新版.xlsx', 'xlsx', importXlsxDocument],
  ] as const) {
    const file = new File(['binary'], name, { type: 'application/octet-stream' })
    const before = calls
    const result = await importer(file)
    assert.equal(calls, before + 1)
    assert.equal(path, `/api/v1/imports/${kind}?fileName=${encodeURIComponent(name)}`)
    assert.equal(options?.method, 'POST')
    assert.equal(options?.credentials, 'include')
    assert.equal(options?.body, file)
    assert.equal((options?.headers as Record<string, string>)['content-type'], kind === 'xls' ? XLS_MIME_TYPE : XLSX_MIME_TYPE)
    assert.deepEqual(result.import.warnings, ['兼容性提醒'])
  }
  const before = calls
  await assert.rejects(importSpreadsheetDocument(new File(['bad'], 'wrong.csv')))
  assert.equal(calls, before)
  status = 400
  await assert.rejects(importSpreadsheetDocument(new File(['bad'], 'bad.xls')), error => error instanceof ApiError && error.code === 'XLS_FILE_INVALID')
  assert.equal(calls, before + 1, 'No automatic retry of a non-idempotent import')
  console.log('Spreadsheet import client passed: XLS/XLSX routing, MIME, raw body, cookie, encoding, warnings, invalid format and no retry.')
} finally { globalThis.fetch = original }
