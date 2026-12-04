import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { DEFAULT_OFFICE_CONVERSION_LIMITS, OfficeConversionError } from '@weaveoffice/shared'
import { checkOfficeArchiveBudget } from '../src/archive-budget.js'
import { createXmlStreamDecoder } from '../src/xml-stream-decoder.js'

type XmlEncoding = 'utf-8' | 'utf-16le' | 'utf-16be'
const limits = { ...DEFAULT_OFFICE_CONVERSION_LIMITS }
const encodings: XmlEncoding[] = ['utf-8', 'utf-16le', 'utf-16be']

function encode(xml: string, encoding: XmlEncoding, bom = true): Buffer {
  if (encoding === 'utf-8') return Buffer.from(`${bom ? '\ufeff' : ''}${xml}`, 'utf8')
  const bytes = Buffer.from(`${bom ? '\ufeff' : ''}${xml}`, 'utf16le')
  return encoding === 'utf-16be' ? bytes.swap16() : bytes
}

function decode(bytes: Uint8Array, chunkSize: number): string {
  const decoder = createXmlStreamDecoder()
  let value = ''
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    value += decoder.decode(bytes.subarray(offset, offset + chunkSize))
  }
  return value + decoder.finish()
}

async function archive(xml: string | Uint8Array, path = 'customXml/item1.xml'): Promise<Buffer> {
  return new JSZip().file(path, xml).generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

const hasCode = (code: string) => (error: unknown): boolean =>
  error instanceof OfficeConversionError && error.code === code
let decodingCases = 0
let archiveCases = 0
for (const encoding of encodings) {
  const xml = `<?xml version="1.0" encoding="${encoding === 'utf-8' ? 'UTF-8' : 'UTF-16'}"?><root>中文、Emoji😀 &amp; 空白样式</root>`
  for (const bom of [false, true]) {
    for (const chunkSize of [1, 2, 3, 7, 64 * 1024]) {
      assert.equal(decode(encode(xml, encoding, bom), chunkSize), xml, `${encoding}, BOM=${bom}, chunk=${chunkSize}`)
      decodingCases++
    }
    await checkOfficeArchiveBudget(await archive(encode(xml, encoding, bom)), limits)
    archiveCases++
  }

  const long = `<root>${'中😀'.repeat(20_000)}</root>`
  assert.equal(decode(encode(long, encoding), 64 * 1024), long)
  await checkOfficeArchiveBudget(await archive(encode(long, encoding)), limits)
  decodingCases++
  archiveCases++

  // Valid encoding must not bypass XML parsing, DTD rejection or byte budgets.
  for (const xml of [
    '<root><child></root>',
    '<w:root/>',
    '<!DOCTYPE root [<!ENTITY test "text">]><root>&test;</root>',
  ]) {
    await assert.rejects(checkOfficeArchiveBudget(await archive(encode(xml, encoding)), limits), hasCode('CONVERSION_ARCHIVE_INVALID'))
    archiveCases++
  }
  const payload = encode('<root>中文😀</root>', encoding)
  const bytes = await archive(payload)
  await checkOfficeArchiveBudget(bytes, { ...limits, maxXmlBytes: payload.length, maxXmlTotalBytes: payload.length })
  await assert.rejects(checkOfficeArchiveBudget(bytes, { ...limits, maxXmlBytes: payload.length - 1 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  await assert.rejects(checkOfficeArchiveBudget(bytes, { ...limits, maxXmlTotalBytes: payload.length - 1 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  await assert.rejects(checkOfficeArchiveBudget(bytes, { ...limits, maxEntryBytes: payload.length - 1 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  await assert.rejects(checkOfficeArchiveBudget(bytes, { ...limits, maxInflatedBytes: payload.length - 1 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  archiveCases += 5

  const deep = await archive(encode('<a><b><c/></b></a>', encoding))
  await assert.rejects(checkOfficeArchiveBudget(deep, { ...limits, maxXmlDepth: 2 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  await assert.rejects(checkOfficeArchiveBudget(deep, { ...limits, maxXmlElements: 2 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  archiveCases += 2

  const sheet = await archive(encode('<worksheet><sheetData><row r="1"><c r="A1" s="1"/><c r="B1" s="1"/></row></sheetData></worksheet>', encoding), 'xl/worksheets/sheet1.xml')
  await assert.rejects(checkOfficeArchiveBudget(sheet, { ...limits, maxStyledCells: 1 }), hasCode('CONVERSION_RESOURCE_LIMIT'))
  await checkOfficeArchiveBudget(sheet, { ...limits, maxStyledCells: 2 })
  archiveCases += 2
}

// Short final chunks and malformed bytes must not be replaced or ignored.
for (const xml of ['', '<a/>']) {
  assert.equal(decode(Buffer.from(xml), 1), xml)
  decodingCases++
}
const invalidBytes = [
  Buffer.from([0xef, 0xbb]), // truncated UTF-8 BOM
  Buffer.from([0xff]), // truncated UTF-16 BOM
  Buffer.from([0x3c, 0x72, 0x3e, 0xf0, 0x9f, 0x98]), // incomplete UTF-8 character
  Buffer.from([0xff, 0xfe, 0x3c]), // odd UTF-16LE byte count
  Buffer.from([0xfe, 0xff, 0, 0x3c, 0xd8, 0]), // unpaired UTF-16BE surrogate
  Buffer.from([0xff, 0xfe, 0, 0, 0x3c, 0, 0, 0]), // UTF-32LE
  Buffer.from([0, 0, 0xfe, 0xff, 0, 0, 0, 0x3c]), // UTF-32BE
]
for (const bytes of invalidBytes) {
  assert.throws(() => decode(bytes, 1), TypeError)
  await assert.rejects(checkOfficeArchiveBudget(await archive(bytes), limits), hasCode('CONVERSION_ARCHIVE_INVALID'))
  decodingCases++
  archiveCases++
}
await assert.rejects(checkOfficeArchiveBudget(Buffer.from('not a ZIP file'), limits), hasCode('CONVERSION_ARCHIVE_INVALID'))
archiveCases++
console.log('Office XML encoding regression passed.', { decodingCases, archiveCases })
