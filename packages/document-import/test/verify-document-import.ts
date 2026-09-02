import assert from 'node:assert/strict'

import * as Y from 'yjs'

import {
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
  DOCUMENT_CONTENT_KEY,
  DOCUMENT_META_KEY,
  DOCUMENT_SCHEMA_VERSION_KEY,
} from '@weaveoffice/shared'
import {
  createDocxImporter,
  DocumentImportError,
  encodeInitialDocumentUpdate,
} from '../src/index.js'
import { createLocalCollaborativeDocument } from '../../../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document.js'
import { createDocxFixture } from './docx-fixture.js'

const data = await createDocxFixture()
const importer = createDocxImporter()
const imported = await importer.importDocx(data, {
  fileName: '项目说明.docx',
  documentId: 'docx-import-test',
})

assert.equal(imported.document.title, '项目说明')
assert.equal(imported.document.id, 'docx-import-test')
assert.match(imported.document.body?.dataStream ?? '', /导入标题/u)
assert.match(imported.document.body?.dataStream ?? '', /列表项目 \t一/u)
assert.match(imported.document.body?.dataStream ?? '', /姓名/u)
assert.match(imported.document.body?.dataStream ?? '', /张三/u)
assert.equal(imported.stats.tableCount, 1)
assert.equal(imported.stats.imageCount, 1)
assert.equal(imported.warnings.length, 0)

const heading = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.paragraphStyle?.namedStyleType === 4,
)
assert.equal(heading?.paragraphStyle?.horizontalAlign, 2)
const boldRun = imported.document.body?.textRuns?.find((run) => run.ts?.bl === 1)
assert.equal(boldRun?.ts?.fs, 16)
assert.deepEqual(boldRun?.ts?.cl, { rgb: '#3366FF' })
const listParagraph = imported.document.body?.paragraphs?.find(
  (paragraph) => paragraph.bullet?.listId === 'docx-list:7',
)
assert.equal(listParagraph?.bullet?.listType, 'BULLET_LIST')
assert.equal(imported.document.lists?.['docx-list:7']?.listType, 'BULLET_LIST')

const table = Object.values(imported.document.tableSource ?? {})[0]
assert(table)
assert.equal(table.tableRows.length, 1)
assert.equal(table.tableColumns.length, 2)
assert.deepEqual(table.tableRows[0]?.tableCells[0]?.backgroundColor, {
  rgb: '#FFF2CC',
})

const drawing = Object.values(imported.document.drawings ?? {})[0]
assert(drawing)
assert.equal(drawing.docTransform.size.width, 120)
assert.equal(drawing.docTransform.size.height, 80)
assert.match((drawing as unknown as { source: string }).source, /^data:image\/png;base64,/u)

const update = encodeInitialDocumentUpdate(imported.document)
const yDocument = new Y.Doc()
Y.applyUpdate(yDocument, update)
assert.equal(
  yDocument.getMap(DOCUMENT_META_KEY).get(DOCUMENT_SCHEMA_VERSION_KEY),
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
)
assert.match(yDocument.getText(DOCUMENT_CONTENT_KEY).toString(), /导入标题/u)
assert.equal(yDocument.getMap('documentTables').size, 1)
assert.equal(yDocument.getMap('documentDrawings').size, 1)
const collaborativeDocument = createLocalCollaborativeDocument(yDocument)
const decoded = collaborativeDocument.toDocumentData({
  id: imported.document.id,
  title: imported.document.title,
  documentStyle: imported.document.documentStyle,
})
assert.match(decoded.body?.dataStream ?? '', /导入标题/u)
assert.equal(decoded.body?.tables?.length, 1)
assert.equal(Object.keys(decoded.tableSource ?? {}).length, 1)
assert.equal(Object.keys(decoded.drawings ?? {}).length, 1)
assert.equal(decoded.drawingsOrder?.length, 1)
collaborativeDocument.destroy()

await assert.rejects(
  importer.importDocx(new Uint8Array([1, 2, 3]), { fileName: 'bad.docx' }),
  (error: unknown) =>
    error instanceof DocumentImportError && error.code === 'DOCX_FILE_INVALID',
)

console.log(
  'DOCX import verification passed: text, rich styles, lists, tables, images, validation, and collaborative Yjs encoding.',
)
