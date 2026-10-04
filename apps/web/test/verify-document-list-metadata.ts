import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import type { IListData } from '@univerjs/core'
import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { decodeCollaborativeDocumentUpdate, exportDocumentToDocx } from '@weaveoffice/document-export'
import {
  DOCUMENT_LISTS_KEY, DOCUMENT_PROPERTIES_KEY, DocumentListsMetadataError,
  MAX_DOCUMENT_LISTS_JSON_LENGTH, parseDocumentLists, serializeDocumentLists,
} from '@weaveoffice/shared'
import JSZip from 'jszip'
import * as Y from 'yjs'

import { createListMetadataDocx } from '../../../packages/document-import/test/list-metadata-fixture.js'
import { createLocalCollaborativeDocument } from '../src/features/collaborative-document/collaboration/local-collaborative-document.js'
import { getApiErrorPresentation, toErrorPresentation } from '../src/lib/api-client.js'

type Lists = Record<string, IListData>
const importer = createDocxImporter()
const sample = await importer.importDocx(await readFile('word-demo/AUD-05-列表元数据超限.docx'), {
  fileName: 'AUD-05-列表元数据超限.docx', documentId: 'list-metadata-test',
})
assert.equal(Object.keys(sample.document.lists ?? {}).length, 100)
assert.equal(JSON.stringify(sample.document.lists).length, 70593)
assert.deepEqual(sample.warnings, [])

function expectMetadataError(code: DocumentListsMetadataError['code']) {
  return (error: unknown) => error instanceof DocumentListsMetadataError && error.code === code
}
function sizedLists(length: number): Lists {
  const lists = { test: { listType: 'ORDER_LIST', nestingLevel: [], padding: '' } }
  lists.test.padding = 'x'.repeat(length - JSON.stringify(lists).length)
  assert.equal(JSON.stringify(lists).length, length)
  return lists
}
for (const length of [65535, 65536, 65537, MAX_DOCUMENT_LISTS_JSON_LENGTH - 1, MAX_DOCUMENT_LISTS_JSON_LENGTH]) {
  const lists = sizedLists(length)
  assert.deepEqual(parseDocumentLists(serializeDocumentLists(lists)), lists)
  assert.doesNotThrow(() => encodeInitialDocumentUpdate({ ...sample.document, lists }))
}
const oversized = sizedLists(MAX_DOCUMENT_LISTS_JSON_LENGTH + 1)
assert.throws(() => serializeDocumentLists(oversized), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
assert.throws(() => parseDocumentLists(JSON.stringify(oversized)), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
assert.throws(() => encodeInitialDocumentUpdate({ ...sample.document, lists: oversized }), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
await assert.rejects(exportDocumentToDocx({ ...sample.document, lists: oversized }), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
for (const invalid of ['', '{', 'null', '[]', '{"bad":null}', '{"bad":{"listType":"ORDER_LIST","nestingLevel":1}}', null, 42]) {
  assert.throws(() => parseDocumentLists(invalid), expectMetadataError('DOCUMENT_LISTS_INVALID'))
}
assert.deepEqual(parseDocumentLists(undefined), {})
assert.equal(serializeDocumentLists(undefined), '{}')

const source = createLocalCollaborativeDocument()
const peer = createLocalCollaborativeDocument()
const restored = createLocalCollaborativeDocument()
try {
  Y.applyUpdate(source.document, encodeInitialDocumentUpdate(sample.document))
  const before = source.toDocumentData(sample.document)
  assert.deepEqual(before.lists, sample.document.lists)
  Y.applyUpdate(peer.document, Y.encodeStateAsUpdate(source.document))
  const peerVector = Y.encodeStateVector(peer.document)
  const edited = structuredClone(before)
  assert(edited.body)
  edited.body.dataStream = edited.body.dataStream.replace('列表正文', '列表正文（继续编辑）')
  const offsetDelta = edited.body.dataStream.length - before.body!.dataStream.length
  for (const paragraph of edited.body.paragraphs ?? []) paragraph.startIndex += offsetDelta
  for (const section of edited.body.sectionBreaks ?? []) section.startIndex += offsetDelta
  source.applyDocumentData(edited, 'list-metadata-edit')
  Y.applyUpdate(peer.document, Y.encodeStateAsUpdate(source.document, peerVector))
  const peerData = peer.toDocumentData(sample.document)
  assert.match(peerData.body?.dataStream ?? '', /继续编辑/u)
  assert.deepEqual(peerData.lists, sample.document.lists)
  Y.applyUpdate(restored.document, Y.encodeStateAsUpdate(peer.document))
  assert.deepEqual(restored.toDocumentData(sample.document).lists, sample.document.lists)
  const decoded = decodeCollaborativeDocumentUpdate(Y.encodeStateAsUpdate(restored.document))
  assert.deepEqual(decoded.lists, sample.document.lists)
  const exported = await exportDocumentToDocx(decoded)
  const reimported = await importer.importDocx(exported, { fileName: 'roundtrip.docx' })
  assert.match(reimported.document.body?.dataStream ?? '', /继续编辑/u)
  assert.equal(Object.keys(reimported.document.lists ?? {}).length, 1, 'DOCX emits only referenced numbering, not unused definitions')

  const state = Y.encodeStateAsUpdate(source.document)
  let writes = 0
  const countWrite = () => { writes += 1 }
  source.document.on('update', countWrite)
  const changedBody = { ...edited.body, dataStream: 'SHOULD_NOT_SAVE\r\n' }
  assert.throws(() => source.applyDocumentData({ ...edited, body: changedBody, lists: oversized }, 'rejected'), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
  assert.equal(writes, 0)
  assert.deepEqual(Y.encodeStateAsUpdate(source.document), state)

  const header = { headerId: 'header', body: { dataStream: '页眉\r\n' }, lists: oversized }
  assert.throws(() => source.applyDocumentData({ ...edited, body: changedBody, headers: { header } }, 'rejected-header'), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
  assert.equal(writes, 0)
  assert.throws(() => source.applyDocumentData({
    ...edited, body: changedBody,
    footers: { footer: { footerId: 'footer', body: { dataStream: '页脚\r\n' }, lists: oversized } },
  }, 'rejected-footer'), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
  assert.equal(writes, 0)
  assert.deepEqual(Y.encodeStateAsUpdate(source.document), state)
  source.document.off('update', countWrite)

  for (const invalid of [JSON.stringify(oversized), 'null', '{']) {
    const broken = new Y.Doc()
    try {
      Y.applyUpdate(broken, state)
      broken.getMap(DOCUMENT_PROPERTIES_KEY).set(DOCUMENT_LISTS_KEY, invalid)
      const model = createLocalCollaborativeDocument(broken)
      assert.throws(() => model.toDocumentData(sample.document), DocumentListsMetadataError)
      assert.throws(() => decodeCollaborativeDocumentUpdate(Y.encodeStateAsUpdate(broken)), DocumentListsMetadataError)
      assert.equal(model.properties.get(DOCUMENT_LISTS_KEY), invalid, 'reads must not overwrite corrupt stored data')
    } finally { broken.destroy() }
  }
} finally { source.destroy(); peer.destroy(); restored.destroy() }

const fresh = createLocalCollaborativeDocument()
try {
  assert.throws(() => fresh.initialize({ ...sample.document, lists: oversized }), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))
  assert.equal(fresh.isInitialized(), false)
  assert.equal(fresh.content.length, 0)
  assert.equal(fresh.properties.size, 0)
} finally { fresh.destroy() }

// The same budget covers header/footer list dictionaries while preserving
// the existing independent segment storage and larger segment envelope limit.
const segmented = structuredClone(sample.document)
segmented.headers = { header: { headerId: 'header', body: { dataStream: '页眉\r\n' }, lists: sample.document.lists } }
segmented.footers = { footer: { footerId: 'footer', body: { dataStream: '页脚\r\n' }, lists: sample.document.lists } }
const segmentedModel = createLocalCollaborativeDocument()
try {
  Y.applyUpdate(segmentedModel.document, encodeInitialDocumentUpdate(segmented))
  assert.deepEqual(segmentedModel.toDocumentData(segmented).headers?.header?.lists, sample.document.lists)
  assert.deepEqual(decodeCollaborativeDocumentUpdate(Y.encodeStateAsUpdate(segmentedModel.document)).footers?.footer?.lists, sample.document.lists)
} finally { segmentedModel.destroy() }

for (const usedNumberingCount of [1, 100]) {
  const imported = await importer.importDocx(await createListMetadataDocx({ usedNumberingCount, startNumber: 7, levelText: '第%1项' }), { fileName: 'custom-numbering.docx' })
  const decoded = decodeCollaborativeDocumentUpdate(encodeInitialDocumentUpdate(imported.document))
  assert.deepEqual(decoded.lists, imported.document.lists)
  const zip = await JSZip.loadAsync(await exportDocumentToDocx(decoded))
  const xml = await zip.file('word/numbering.xml')!.async('string')
  assert.match(xml, /<w:start w:val="7"\/>/u)
  assert.match(xml, /<w:lvlText w:val="第%1项"\/>/u)
  const reimported = await importer.importDocx(await zip.generateAsync({ type: 'uint8array' }), { fileName: 'custom-roundtrip.docx' })
  assert.equal(Object.keys(reimported.document.lists ?? {}).length, usedNumberingCount)
}
await assert.rejects(importer.importDocx(await createListMetadataDocx({ numberingCount: 1, levelText: 'x'.repeat(120000) }), { fileName: 'oversized.docx' }), expectMetadataError('DOCUMENT_LISTS_TOO_LARGE'))

for (const code of ['DOCUMENT_LISTS_TOO_LARGE', 'DOCUMENT_LISTS_INVALID'] as const) {
  assert.equal(toErrorPresentation(new DocumentListsMetadataError(code), { title: 'fallback', message: 'fallback' }).title, getApiErrorPresentation(code, 413).title)
}
console.log('AUD-05 verification passed: 100 lists preserved, old/new limits, atomic rejection, peers/reload, DOCX round trips, segment lists and corruption.')
