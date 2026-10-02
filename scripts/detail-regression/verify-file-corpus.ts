import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ICellData, IDocumentData, IStyleData, IWorkbookData, IWorksheetData } from '@univerjs/core'
import JSZip from 'jszip'
import { importXlsxWorkbook, encodeInitialWorkbookUpdate } from '@weaveoffice/spreadsheet-import'
import { decodeCollaborativeWorkbookUpdateWithFeatures, exportWorkbookToXlsxWithFeatures } from '@weaveoffice/spreadsheet-export'
import { createDocxImporter, encodeInitialDocumentUpdate } from '@weaveoffice/document-import'
import { decodeCollaborativeDocumentUpdate, exportDocumentToDocx } from '@weaveoffice/document-export'
import { parseDocumentFileSource } from '@weaveoffice/shared'

// Corpus acceptance diagnostics, not an implementation change. Keep collecting
// after a mismatch so a single file does not hide the remainder of the results.
const output = process.env.DETAIL_REGRESSION_OUTPUT_DIR ?? 'test-results/detail-regression-2026-10-02'
await mkdir(output, { recursive: true })
const results: Array<Record<string, unknown>> = []
const importer = createDocxImporter()

function plain(cell: ICellData | undefined): unknown {
  if (!cell) return undefined
  if (cell.f) return { formula: cell.f }
  if (cell.p?.body) return cell.p.body.dataStream.replace(/\r\n$/u, '').replace(/\r/gu, '\n')
  if (typeof cell.v === 'string') return cell.v.replace(/\r\n?/gu, '\n')
  return cell.v
}

function style(workbook: IWorkbookData, cell: ICellData | undefined): IStyleData | undefined {
  return typeof cell?.s === 'string' ? workbook.styles[cell.s] ?? undefined : cell?.s ?? undefined
}

function merges(sheet: Partial<IWorksheetData>): string[] {
  return (sheet.mergeData ?? []).map(r => `${r.startRow}:${r.startColumn}:${r.endRow}:${r.endColumn}`).sort()
}

function tableStructure(document: IDocumentData): unknown[] {
  return Object.values(document.tableSource ?? {}).map(table => table.tableRows.map(row => row.tableCells.map(cell =>
    [cell.rowSpan ?? 1, cell.columnSpan ?? 1])))
}

for (const directory of ['excel-demo', 'word-demo']) {
  const extension = directory === 'excel-demo' ? '.xlsx' : '.docx'
  for (const fileName of (await readdir(directory)).filter(name => name.endsWith(extension)).sort()) {
    const mismatches: string[] = []
    const started = Date.now()
    const check = (label: string, actual: unknown, expected: unknown): void => {
      try { assert.deepEqual(actual, expected) }
      catch { mismatches.push(label) }
    }
    try {
      const bytes = new Uint8Array(await readFile(path.join(directory, fileName)))
      if (extension === '.xlsx') {
        const original = await importXlsxWorkbook(bytes, { fileName })
        const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(encodeInitialWorkbookUpdate(original.workbook, original.features))
        const imageFiles = new Map(original.imageFiles.map(image => [image.fileId, image]))
        const exported = await exportWorkbookToXlsxWithFeatures(decoded.workbook, decoded.features, {
          async resolveImage(source) {
            const reference = parseDocumentFileSource(source)
            const image = reference ? imageFiles.get(reference.fileId) : undefined
            return image ? { bytes: image.body, contentType: image.contentType } : undefined
          },
        })
        await JSZip.loadAsync(exported.data, { checkCRC32: true })
        const reopened = await importXlsxWorkbook(exported.data, { fileName: `roundtrip-${fileName}` })
        check('sheet-count', reopened.workbook.sheetOrder.length, original.workbook.sheetOrder.length)
        let checkedCells = 0
        original.workbook.sheetOrder.forEach((id, index) => {
          const before = original.workbook.sheets[id]!
          const after = reopened.workbook.sheets[reopened.workbook.sheetOrder[index]!]!
          check(`${before.name}:merges`, merges(after), merges(before))
          check(`${before.name}:hidden`, after.hidden, before.hidden)
          for (const [row, cells] of Object.entries(before.cellData ?? {})) {
            for (const [column, cell] of Object.entries(cells)) {
              if (!cell) continue
              const rowIndex = Number(row), columnIndex = Number(column)
              const covered = (before.mergeData ?? []).some(r => rowIndex >= r.startRow && rowIndex <= r.endRow && columnIndex >= r.startColumn && columnIndex <= r.endColumn && (rowIndex !== r.startRow || columnIndex !== r.startColumn))
              if (covered) continue
              const next = after.cellData?.[rowIndex]?.[columnIndex]
              const position = `${before.name}:${rowIndex + 1}:${columnIndex + 1}`
              check(`${position}:text/formula`, plain(next), plain(cell))
              const beforeStyle = style(original.workbook, cell), afterStyle = style(reopened.workbook, next)
              for (const key of ['ff', 'fs', 'bl', 'it', 'cl', 'bg', 'ht', 'vt', 'tb', 'bd', 'n', 'ul', 'st', 'tr'] as const) {
                if (beforeStyle?.[key] !== undefined) check(`${position}:style:${key}`, afterStyle?.[key], beforeStyle[key])
              }
              checkedCells++
            }
          }
          for (const [row, data] of Object.entries(before.rowData ?? {})) {
            if (data?.h !== undefined && Math.abs((after.rowData?.[Number(row)]?.h ?? after.defaultRowHeight ?? 0) - data.h) > 1) mismatches.push(`${before.name}:row:${row}:height`)
          }
          for (const [column, data] of Object.entries(before.columnData ?? {})) {
            if (data?.w !== undefined && Math.abs((after.columnData?.[Number(column)]?.w ?? after.defaultColumnWidth ?? 0) - data.w) > 2) mismatches.push(`${before.name}:column:${column}:width`)
          }
        })
        results.push({ fileName, bytes: bytes.length, sheets: original.stats.sheetCount, checkedCells,
          importWarnings: original.warnings, exportWarnings: exported.warnings,
          mismatches: mismatches.slice(0, 30), mismatchCount: mismatches.length, elapsedMs: Date.now() - started })
      } else {
        const original = await importer.importDocx(bytes, { fileName })
        const decoded = decodeCollaborativeDocumentUpdate(encodeInitialDocumentUpdate(original.document))
        check('yjs-body', decoded.body?.dataStream, original.document.body?.dataStream)
        const imageFiles = new Map(original.imageFiles.map(image => [image.fileId, image]))
        const exported = await exportDocumentToDocx(decoded, {
          async resolveImage(source) {
            const reference = parseDocumentFileSource(source)
            const image = reference ? imageFiles.get(reference.fileId) : undefined
            return image ? { bytes: image.body, contentType: image.contentType } : undefined
          },
        })
        await JSZip.loadAsync(exported, { checkCRC32: true })
        const reopened = await importer.importDocx(exported, { fileName: `roundtrip-${fileName}` })
        check('body-text-and-linebreaks', reopened.document.body?.dataStream, decoded.body?.dataStream)
        check('table-merge-structure', tableStructure(reopened.document), tableStructure(decoded))
        check('image-count', Object.keys(reopened.document.drawings ?? {}).length, Object.keys(decoded.drawings ?? {}).length)
        check('header-text', Object.values(reopened.document.headers ?? {}).map(v => v.body.dataStream), Object.values(decoded.headers ?? {}).map(v => v.body.dataStream))
        check('footer-text', Object.values(reopened.document.footers ?? {}).map(v => v.body.dataStream), Object.values(decoded.footers ?? {}).map(v => v.body.dataStream))
        // Extra table paragraphs are a separate defect. Compare formatting by
        // logical character identity, not the shifted raw document offsets.
        const sourceStream = decoded.body?.dataStream ?? ''
        const targetStream = reopened.document.body?.dataStream ?? ''
        const visible = (value: string) => [...value.matchAll(/[^\x00-\x1f]/gu)].map(match => match.index!)
        const sourcePositions = visible(sourceStream), targetPositions = visible(targetStream)
        check('visible-text', targetPositions.map(i => targetStream[i]).join(''), sourcePositions.map(i => sourceStream[i]).join(''))
        for (const run of decoded.body?.textRuns ?? []) {
          const logicalIndex = sourcePositions.findIndex(i => i >= run.st && i < run.ed)
          if (logicalIndex < 0) continue
          const targetIndex = targetPositions[logicalIndex]!
          const covering = reopened.document.body?.textRuns?.find(next => next.st <= targetIndex && next.ed > targetIndex)
          for (const key of ['ff', 'fs', 'bl', 'it', 'cl', 'bg', 'va'] as const) {
            if (run.ts?.[key] !== undefined) check(`run:${run.st}-${run.ed}:${key}`, covering?.ts?.[key], run.ts[key])
          }
        }
        results.push({ fileName, bytes: bytes.length, paragraphs: original.stats.paragraphCount,
          tables: original.stats.tableCount, images: original.stats.imageCount,
          importWarnings: original.warnings, reimportWarnings: reopened.warnings,
          mismatches: mismatches.slice(0, 30), mismatchCount: mismatches.length, elapsedMs: Date.now() - started })
      }
    } catch (error) {
      results.push({ fileName, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error), elapsedMs: Date.now() - started })
    }
    const result = results.at(-1)!
    console.log(`${fileName}: ${result.error ? 'ERROR' : result.mismatchCount ? `REVIEW ${result.mismatchCount}` : 'PASS'}`)
  }
}
await writeFile(path.join(output, 'file-corpus.json'), JSON.stringify(results, null, 2))
console.log(`Checked ${results.length} files. Diagnostic mismatches require individual classification; not all are unsupported-boundary defects.`)
