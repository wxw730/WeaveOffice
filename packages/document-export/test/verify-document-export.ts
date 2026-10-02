import assert from 'node:assert/strict'

import JSZip from 'jszip'
import * as Y from 'yjs'

import {
  createDocxImporter,
  encodeInitialDocumentUpdate,
} from '@weaveoffice/document-import'
import {
  createDocumentFileSource,
  parseDocumentFileSource,
} from '@weaveoffice/shared'
import {
  CollaborativeDocumentDecodeError,
  createDocumentExporter,
  DocumentExportError,
} from '../src/index.js'
import {
  createDocxFixture,
  createVerticallyMergedDocxFixture,
} from '../../document-import/test/docx-fixture.js'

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
const importedImage = imported.imageFiles[0]
assert(importedImage)
const data = await exporter.exportDocx('available', {
  async resolveImage(source) {
    return parseDocumentFileSource(source)?.fileId === importedImage.fileId
      ? { bytes: importedImage.body, contentType: importedImage.contentType }
      : undefined
  },
})
const zip = await JSZip.loadAsync(data, { checkCRC32: true })

assert(zip.file('[Content_Types].xml'))
assert(zip.file('word/document.xml'))
assert(zip.file('word/styles.xml'))
assert(zip.file('word/numbering.xml'))
assert(zip.file('word/header1.xml'))
assert(zip.file('word/footer1.xml'))
assert(zip.file('word/settings.xml'))
assert(zip.file('word/media/image1.png'))

const documentXml = await zip.file('word/document.xml')!.async('string')
assert.match(documentXml, /导入标题/u)
assert.match(documentXml, /w:pStyle w:val="Heading2"/u)
assert.match(documentXml, /w:numPr/u)
assert.match(documentXml, /<w:tbl>/u)
assert.match(documentXml, /r:embed="rIdImage1"/u)
assert.match(documentXml, /<w:headerReference w:type="default" r:id="rIdHeader1"\/>/u)
assert.match(documentXml, /<w:footerReference w:type="default" r:id="rIdFooter1"\/>/u)
assert.match(documentXml, /<w:pBdr><w:bottom/u)
const headerXml = await zip.file('word/header1.xml')!.async('string')
const footerXml = await zip.file('word/footer1.xml')!.async('string')
assert.match(headerXml, /项目页眉/u)
assert.match(footerXml, /项目页脚/u)

const sectionReferencedDocument = structuredClone(imported.document)
const sectionHeaderId = sectionReferencedDocument.documentStyle.defaultHeaderId
const sectionFooterId = sectionReferencedDocument.documentStyle.defaultFooterId
const finalSection = sectionReferencedDocument.body?.sectionBreaks?.at(-1)
assert(sectionHeaderId)
assert(sectionFooterId)
assert(finalSection)
delete sectionReferencedDocument.documentStyle.defaultHeaderId
delete sectionReferencedDocument.documentStyle.defaultFooterId
finalSection.defaultHeaderId = sectionHeaderId
finalSection.defaultFooterId = sectionFooterId
const sectionReferencedExporter = createDocumentExporter({
  async load() {
    return encodeInitialDocumentUpdate(sectionReferencedDocument)
  },
})
const sectionReferencedData = await sectionReferencedExporter.exportDocx(
  'section-referenced',
  {
    async resolveImage(source) {
      return parseDocumentFileSource(source)?.fileId === importedImage.fileId
        ? { bytes: importedImage.body, contentType: importedImage.contentType }
        : undefined
    },
  },
)
const sectionReferencedZip = await JSZip.loadAsync(sectionReferencedData, {
  checkCRC32: true,
})
const sectionReferencedDocumentXml = await sectionReferencedZip
  .file('word/document.xml')!
  .async('string')
assert.match(
  sectionReferencedDocumentXml,
  /<w:headerReference w:type="default" r:id="rIdHeader1"\/>/u,
)
assert.match(
  sectionReferencedDocumentXml,
  /<w:footerReference w:type="default" r:id="rIdFooter1"\/>/u,
)
assert.match(
  await sectionReferencedZip.file('word/header1.xml')!.async('string'),
  /项目页眉/u,
)
assert.match(
  await sectionReferencedZip.file('word/footer1.xml')!.async('string'),
  /项目页脚/u,
)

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
    (paragraph) => paragraph.paragraphStyle?.namedStyleType === 5,
  )?.paragraphStyle?.horizontalAlign,
  2,
)
assert.equal(
  roundTrip.document.body?.textRuns?.find((run) => run.ts?.bl === 1)?.ts?.fs,
  16,
)
const highlightedRun = roundTrip.document.body?.textRuns?.find(
  (run) => run.ts?.it === 1 && run.ts?.ul?.s === 1,
)
assert.deepEqual(highlightedRun?.ts?.bg, { rgb: '#FFFF00' }, 'REG-03: imported text highlight survives DOCX export')
assert.match(documentXml, /<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"\/>/u)

// Run shading preserves arbitrary Univer colors, not only Word's highlight palette.
// The same run writer must work inside table cells and header/footer segments.
const shadedDocument = structuredClone(imported.document)
assert(shadedDocument.body)
const cellOffset = shadedDocument.body.dataStream.indexOf('姓名')
const plainOffset = shadedDocument.body.dataStream.indexOf('张三')
assert(cellOffset >= 0 && plainOffset >= 0)
shadedDocument.body.textRuns = [
  ...(shadedDocument.body.textRuns ?? []),
  { st: cellOffset, ed: cellOffset + 2, ts: { bg: { rgb: '#12ab9f' }, cl: { rgb: '#C00000' }, fs: 14 } },
  { st: plainOffset, ed: plainOffset + 2, ts: { bg: { rgb: 'transparent' } } },
].sort((left, right) => left.st - right.st)
const shadedHeaderId = shadedDocument.documentStyle.defaultHeaderId!
const shadedFooterId = shadedDocument.documentStyle.defaultFooterId!
for (const [body, color] of [
  [shadedDocument.headers![shadedHeaderId]!.body, '#ABCDEF'],
  [shadedDocument.footers![shadedFooterId]!.body, '#000000'],
] as const) {
  body.textRuns = [{ st: 0, ed: 4, ts: { bg: { rgb: color } } }]
}
const shadedExporter = createDocumentExporter({
  async load() { return encodeInitialDocumentUpdate(shadedDocument) },
})
const shadedData = await shadedExporter.exportDocx('shaded', {
  async resolveImage(source) {
    return parseDocumentFileSource(source)?.fileId === importedImage.fileId
      ? { bytes: importedImage.body, contentType: importedImage.contentType }
      : undefined
  },
})
const shadedZip = await JSZip.loadAsync(shadedData, { checkCRC32: true })
const shadedXml = await shadedZip.file('word/document.xml')!.async('string')
assert.match(shadedXml, /<w:shd w:val="clear" w:color="auto" w:fill="12AB9F"\/>/u)
assert.doesNotMatch(shadedXml, /w:fill="transparent"/u)
const shadedRoundTrip = await importer.importDocx(shadedData, {
  documentId: 'document-export-shading-round-trip', fileName: '文字底色往返.docx',
})
const shadedCellOffset = shadedRoundTrip.document.body!.dataStream.indexOf('姓名')
const shadedCellRun = shadedRoundTrip.document.body!.textRuns!.find(run => run.st <= shadedCellOffset && run.ed > shadedCellOffset)
assert.deepEqual(shadedCellRun?.ts?.bg, { rgb: '#12AB9F' })
assert.deepEqual(shadedCellRun?.ts?.cl, { rgb: '#C00000' })
assert.equal(shadedCellRun?.ts?.fs, 14)
assert.deepEqual(shadedRoundTrip.document.headers![shadedRoundTrip.document.documentStyle.defaultHeaderId!]!.body.textRuns![0]!.ts?.bg, { rgb: '#ABCDEF' })
assert.deepEqual(shadedRoundTrip.document.footers![shadedRoundTrip.document.documentStyle.defaultFooterId!]!.body.textRuns![0]!.ts?.bg, { rgb: '#000000' })
assert.equal(
  Object.values(roundTrip.document.tableSource ?? {})[0]
    ?.tableRows[0]?.tableCells[0]?.backgroundColor?.rgb,
  '#FFF2CC',
)
assert.equal(
  Object.values(roundTrip.document.drawings ?? {})[0]?.docTransform.size.width,
  120,
)
assert.equal(roundTrip.document.documentStyle.pageSize?.width, 841.9)
assert.match(
  roundTrip.document.headers?.[
    roundTrip.document.documentStyle.defaultHeaderId ?? ''
  ]?.body.dataStream ?? '',
  /项目页眉/u,
)
assert.match(
  roundTrip.document.footers?.[
    roundTrip.document.documentStyle.defaultFooterId ?? ''
  ]?.body.dataStream ?? '',
  /项目页脚/u,
)
assert(
  roundTrip.document.body?.paragraphs?.some(
    (paragraph) => paragraph.paragraphStyle?.borderBottom?.width === 2,
  ),
)

const mergedImport = await importer.importDocx(
  await createVerticallyMergedDocxFixture(),
  {
    documentId: 'document-export-merged-source',
    fileName: '纵向合并.docx',
  },
)
const mergedExporter = createDocumentExporter({
  async load() {
    return encodeInitialDocumentUpdate(mergedImport.document)
  },
})
const mergedExportData = await mergedExporter.exportDocx('merged')
const mergedExportZip = await JSZip.loadAsync(mergedExportData, {
  checkCRC32: true,
})
const mergedDocumentXml = await mergedExportZip
  .file('word/document.xml')!
  .async('string')
assert.equal(
  mergedDocumentXml.match(/<w:vMerge w:val="restart"\/>/gu)?.length,
  2,
)
assert.equal(mergedDocumentXml.match(/<w:vMerge\/>/gu)?.length, 3)
assert.match(mergedDocumentXml, /<w:gridSpan w:val="2"\/>/u)
const mergedRoundTrip = await importer.importDocx(mergedExportData, {
  documentId: 'document-export-merged-round-trip',
  fileName: '纵向合并往返.docx',
})
const mergedRoundTripTable = Object.values(
  mergedRoundTrip.document.tableSource ?? {},
)[0]
assert.equal(mergedRoundTripTable?.tableRows[0]?.tableCells[0]?.rowSpan, 3)
assert.equal(mergedRoundTripTable?.tableRows[0]?.tableCells[1]?.rowSpan, 2)
assert.equal(mergedRoundTripTable?.tableRows[0]?.tableCells[1]?.columnSpan, 2)
assert.deepEqual(mergedRoundTripTable?.tableRows[1]?.tableCells[2], {
  rowSpan: 0,
  columnSpan: 0,
})

const objectStoredDocument = structuredClone(imported.document)
const objectStoredDrawing = Object.values(
  objectStoredDocument.drawings ?? {},
)[0] as unknown as { source: string }
const storedImageBytes = importedImage.body
const storedFileId = '12345678-1234-4123-8123-123456789abc'
const storedSource = createDocumentFileSource(storedFileId, 'png')
objectStoredDrawing.source = storedSource
assert.deepEqual(parseDocumentFileSource(storedSource), {
  fileId: storedFileId,
  extension: 'png',
})
assert.equal(parseDocumentFileSource(`${storedSource}?shareToken=secret`), undefined)

const objectStoredUpdate = encodeInitialDocumentUpdate(objectStoredDocument)
const objectStoredExporter = createDocumentExporter({
  async load() {
    return objectStoredUpdate
  },
})
let resolvedSource = ''
const objectStoredData = await objectStoredExporter.exportDocx('object-stored', {
  async resolveImage(source) {
    resolvedSource = source
    return {
      bytes: storedImageBytes,
      contentType: 'image/png',
    }
  },
})
assert.equal(resolvedSource, storedSource)
const objectStoredZip = await JSZip.loadAsync(objectStoredData, {
  checkCRC32: true,
})
assert.deepEqual(
  await objectStoredZip.file('word/media/image1.png')!.async('uint8array'),
  storedImageBytes,
)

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
  'DOCX export verification passed: Yjs decoding, text, rich styles, lists, merged tables, embedded and object-stored images, headers, footers, horizontal lines, page settings, OOXML generation, and import round trip.',
)
