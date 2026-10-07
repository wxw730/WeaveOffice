import type { ICellData, IDocumentData, IWorkbookData } from '@univerjs/core'
import { OfficeConversionError, type OfficeConversionLimits } from '@weaveoffice/shared'

function check(ok: boolean, label: string): void {
  if (!ok) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', `导出内容超过资源限制：${label}；请调整内容或联系管理员。`, 413)
}
export function checkWorkbookBudget(workbook: IWorkbookData, limits: OfficeConversionLimits): void {
  check(workbook.sheetOrder.length <= limits.maxWorksheets, '工作表数量')
  check(Object.keys(workbook.styles ?? {}).length <= limits.maxStyleDefinitions, '样式定义数量')
  let cells = 0, content = 0
  let mergedCells = 0
  for (const id of workbook.sheetOrder) {
    const sheet = workbook.sheets[id]
    if (!sheet) continue
    check((sheet.rowCount ?? 0) <= limits.maxRows && (sheet.columnCount ?? 0) <= limits.maxColumns, '工作表行列数')
    for (const merge of sheet.mergeData ?? []) {
      const rows = merge.endRow - merge.startRow + 1, columns = merge.endColumn - merge.startColumn + 1
      check(Number.isSafeInteger(rows) && rows > 0 && Number.isSafeInteger(columns) && columns > 0, '合并区域坐标')
      mergedCells += rows * columns
      check(mergedCells <= limits.maxStyledCells, '合并区域覆盖的逻辑单元格数量')
    }
    for (const row of Object.values(sheet.cellData ?? {})) {
      for (const cell of Object.values((row ?? {}) as Record<string, ICellData>)) {
        if (!cell) continue
        check(++cells <= limits.maxStyledCells, '实际单元格记录（含空白样式）数量')
        if (cell.p || cell.f || cell.v !== null && cell.v !== undefined) check(++content <= limits.maxContentCells, '内容单元格数量')
      }
    }
  }
}
export function checkDocumentBudget(document: IDocumentData, limits: OfficeConversionLimits): void {
  let characters = 0, paragraphs = 0, tables = 0, cells = 0, spanWork = 0
  for (const part of [document, ...Object.values(document.headers ?? {}), ...Object.values(document.footers ?? {})]) {
    characters += part.body?.dataStream.length ?? 0
    paragraphs += part.body?.paragraphs?.length ?? 0
    check(characters <= limits.maxDocCharacters && paragraphs <= limits.maxDocParagraphs, '正文/页眉页脚字数或段落数')
    for (const table of Object.values(part.tableSource ?? {})) {
      check(++tables <= limits.maxDocTables, '表格数量')
      check(table.tableRows.length <= limits.maxDocTableRows && table.tableColumns.length <= limits.maxDocTableColumns, '表格行列数')
      for (const row of table.tableRows) {
        check(row.tableCells.length <= limits.maxDocTableColumns, '表格逻辑列数')
        cells += row.tableCells.length
        check(cells <= limits.maxDocTableCells, '表格逻辑单元格数量')
        for (const cell of row.tableCells) {
          const rowSpan = cell.rowSpan ?? 1, columnSpan = cell.columnSpan ?? 1
          check(Number.isSafeInteger(rowSpan) && rowSpan >= 0 && rowSpan <= table.tableRows.length && Number.isSafeInteger(columnSpan) && columnSpan >= 0 && columnSpan <= limits.maxDocTableColumns, '表格合并跨度')
          spanWork += rowSpan * columnSpan
          check(spanWork <= limits.maxDocTableCells, '表格合并覆盖数量')
        }
      }
    }
  }
}
