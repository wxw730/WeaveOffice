import assert from 'node:assert/strict'

import JSZip from 'jszip'
import * as Y from 'yjs'

import {
  createDocxImporter,
  encodeInitialDocumentUpdate,
} from '@weaveoffice/document-import'
import {
  CollaborativeDocumentDecodeError,
  createDocumentExporter,
  DocumentExportError,
} from '../src/index.js'
import { createDocxFixture } from '../../document-import/test/docx-fixture.js'

const importer = createDocxImporter()
const imported = await importer.importDocx(await createDocxFixture(), {
  documentId: 'document-export-source',
  fileName: '项目说明.docx',
})
const update = encodeInitialDocumentUpdate(imported.document)
const exporter = createDocumentExporter({
  async load(collaborationKey) {
    return collaborationKey === 'available' ? update : null
  },
})
const data = await exporter.exportDocx('available')
const zip = await JSZip.loadAsync(data, { checkCRC32: true })

assert(zip.file('[Content_Types].xml'))
assert(zip.file('word/document.xml'))
assert(zip.file('word/styles.xml'))
assert(zip.file('word/numbering.xml'))
assert(zip.file('word/media/image1.png'))

const documentXml = await zip.file('word/document.xml')!.async('string')
assert.match(documentXml, /导入标题/u)
assert.match(documentXml, /w:pStyle w:val="Heading1"/u)
assert.match(documentXml, /w:numPr/u)
assert.match(documentXml, /<w:tbl>/u)
assert.match(documentXml, /r:embed="rIdImage1"/u)

const roundTrip = await importer.importDocx(data, {
  documentId: 'document-export-round-trip',
  fileName: '重新导入.docx',
})
assert.match(roundTrip.document.body?.dataStream ?? '', /导入标题/u)
assert.match(roundTrip.document.body?.dataStream ?? '', /列表项目 \t一/u)
assert.match(roundTrip.document.body?.dataStream ?? '', /姓名/u)
assert.equal(roundTrip.stats.tableCount, 1)
assert.equal(roundTrip.stats.imageCount, 1)
assert.equal(
  roundTrip.document.body?.paragraphs?.find(
    (paragraph) => paragraph.paragraphStyle?.namedStyleType === 4,
  )?.paragraphStyle?.horizontalAlign,
  2,
)
assert.equal(
  roundTrip.document.body?.textRuns?.find((run) => run.ts?.bl === 1)?.ts?.fs,
  16,
)
assert.equal(
  Object.values(roundTrip.document.tableSource ?? {})[0]
    ?.tableRows[0]?.tableCells[0]?.backgroundColor?.rgb,
  '#FFF2CC',
)
assert.equal(
  Object.values(roundTrip.document.drawings ?? {})[0]?.docTransform.size.width,
  120,
)
assert.equal(roundTrip.document.documentStyle.pageSize?.width, 595.3)

await assert.rejects(
  exporter.exportDocx('missing'),
  (error: unknown) =>
    error instanceof DocumentExportError &&
    error.code === 'DOCX_EXPORT_CONTENT_EMPTY',
)

const unsupportedDocument = new Y.Doc()
unsupportedDocument.getMap('documentMeta').set('schemaVersion', 999)
unsupportedDocument.getMap('documentMeta').set('kind', 'document')
const unsupportedExporter = createDocumentExporter({
  async load() {
    return Y.encodeStateAsUpdate(unsupportedDocument)
  },
})
await assert.rejects(
  unsupportedExporter.exportDocx('unsupported'),
  (error: unknown) => error instanceof CollaborativeDocumentDecodeError,
)
unsupportedDocument.destroy()

console.log(
  'DOCX export verification passed: Yjs decoding, text, rich styles, lists, tables, images, page settings, OOXML generation, and import round trip.',
)
