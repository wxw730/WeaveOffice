import { randomUUID } from 'node:crypto'

import type {
  BooleanNumber,
  BorderStyleTypes,
  CellValueType,
  HorizontalAlign,
  LocaleType,
  TextDecoration,
  VerticalAlign,
  WrapStrategy,
  IBorderData,
  IBorderStyleData,
  ICellData,
  IColumnData,
  IRange,
  IRowData,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import ExcelJS, {
  type Alignment,
  type Border,
  type Cell,
  type CellValue,
  type Color,
  type Font,
  type Worksheet,
} from 'exceljs'
import { MAX_XLSX_FILE_SIZE_BYTES } from '@weaveoffice/shared'

export { MAX_XLSX_FILE_SIZE_BYTES, XLSX_MIME_TYPE } from '@weaveoffice/shared'

const MAX_WORKSHEETS = 100
const MAX_ROWS_PER_SHEET = 100_000
const MAX_COLUMNS_PER_SHEET = 2_000
const MAX_POPULATED_CELLS = 500_000
const DEFAULT_ROW_COUNT = 100
const DEFAULT_COLUMN_COUNT = 26
const EXCEL_EPOCH_1900 = Date.UTC(1899, 11, 30)
const EXCEL_EPOCH_1904 = Date.UTC(1904, 0, 1)
const MILLISECONDS_PER_DAY = 86_400_000

// Keep the Node-side importer type-only coupled to Univer. Univer's runtime is
// loaded by Vite in the browser, while these stable model enum values are part
// of the persisted workbook JSON contract.
const BOOLEAN_FALSE = 0 as BooleanNumber
const BOOLEAN_TRUE = 1 as BooleanNumber
const CELL_STRING = 1 as CellValueType
const CELL_NUMBER = 2 as CellValueType
const CELL_BOOLEAN = 3 as CellValueType
const HORIZONTAL_LEFT = 1 as HorizontalAlign
const HORIZONTAL_CENTER = 2 as HorizontalAlign
const HORIZONTAL_RIGHT = 3 as HorizontalAlign
const HORIZONTAL_JUSTIFIED = 4 as HorizontalAlign
const HORIZONTAL_DISTRIBUTED = 6 as HorizontalAlign
const VERTICAL_TOP = 1 as VerticalAlign
const VERTICAL_MIDDLE = 2 as VerticalAlign
const VERTICAL_BOTTOM = 3 as VerticalAlign
const WRAP = 3 as WrapStrategy
const TEXT_DOUBLE = 10 as TextDecoration
const TEXT_SINGLE = 12 as TextDecoration
const LOCALE_ZH_CN = 'zhCN' as LocaleType

export type SpreadsheetImportErrorCode =
  | 'XLSX_FILE_INVALID'
  | 'XLSX_FILE_TOO_LARGE'
  | 'XLSX_WORKBOOK_EMPTY'
  | 'XLSX_WORKBOOK_TOO_LARGE'

export class SpreadsheetImportError extends Error {
  readonly code: SpreadsheetImportErrorCode

  constructor(code: SpreadsheetImportErrorCode, message: string) {
    super(message)
    this.name = 'SpreadsheetImportError'
    this.code = code
  }
}

export interface SpreadsheetImportStats {
  sheetCount: number
  populatedCellCount: number
  warningCount: number
}

export interface SpreadsheetImportResult {
  workbook: IWorkbookData
  stats: SpreadsheetImportStats
  warnings: string[]
}

export interface ImportXlsxOptions {
  fileName: string
  workbookId?: string
  title?: string
}

export interface SpreadsheetImporter {
  importXlsx(
    data: Uint8Array,
    options: ImportXlsxOptions,
  ): Promise<SpreadsheetImportResult>
}

interface CellPosition {
  row: number
  column: number
}

function normalizeWorkbookTitle(options: ImportXlsxOptions): string {
  const requestedTitle = options.title?.trim()
  if (requestedTitle) {
    return requestedTitle.slice(0, 255)
  }

  const fileName = options.fileName.trim().replace(/\.xlsx$/iu, '')
  return (fileName || '导入的表格').slice(0, 255)
}

function isZipFile(data: Uint8Array): boolean {
  return (
    data.length >= 4 &&
    data[0] === 0x50 &&
    data[1] === 0x4b &&
    data[2] === 0x03 &&
    data[3] === 0x04
  )
}

function assertImportableFile(data: Uint8Array, fileName: string): void {
  if (data.byteLength > MAX_XLSX_FILE_SIZE_BYTES) {
    throw new SpreadsheetImportError(
      'XLSX_FILE_TOO_LARGE',
      'XLSX 文件不能超过 20 MB。',
    )
  }

  if (!fileName.toLowerCase().endsWith('.xlsx') || !isZipFile(data)) {
    throw new SpreadsheetImportError(
      'XLSX_FILE_INVALID',
      '请选择有效的 .xlsx 文件。',
    )
  }
}

function colorToRgb(color: Partial<Color> | undefined): string | undefined {
  const argb = color?.argb?.trim()

  if (!argb || !/^[\da-f]{6}([\da-f]{2})?$/iu.test(argb)) {
    return undefined
  }

  return `#${argb.slice(-6).toUpperCase()}`
}

function mapHorizontalAlignment(
  alignment: Partial<Alignment>,
): HorizontalAlign | undefined {
  const values: Partial<Record<Alignment['horizontal'], HorizontalAlign>> = {
    left: HORIZONTAL_LEFT,
    center: HORIZONTAL_CENTER,
    right: HORIZONTAL_RIGHT,
    justify: HORIZONTAL_JUSTIFIED,
    distributed: HORIZONTAL_DISTRIBUTED,
    centerContinuous: HORIZONTAL_CENTER,
  }

  return alignment.horizontal ? values[alignment.horizontal] : undefined
}

function mapVerticalAlignment(
  alignment: Partial<Alignment>,
): VerticalAlign | undefined {
  const values: Partial<Record<Alignment['vertical'], VerticalAlign>> = {
    top: VERTICAL_TOP,
    middle: VERTICAL_MIDDLE,
    bottom: VERTICAL_BOTTOM,
    distributed: VERTICAL_MIDDLE,
    justify: VERTICAL_MIDDLE,
  }

  return alignment.vertical ? values[alignment.vertical] : undefined
}

function mapBorderStyle(
  style: Border['style'] | undefined,
): BorderStyleTypes | undefined {
  const values: Partial<Record<NonNullable<Border['style']>, BorderStyleTypes>> = {
    thin: 1 as BorderStyleTypes,
    hair: 2 as BorderStyleTypes,
    dotted: 3 as BorderStyleTypes,
    dashed: 4 as BorderStyleTypes,
    dashDot: 5 as BorderStyleTypes,
    dashDotDot: 6 as BorderStyleTypes,
    double: 7 as BorderStyleTypes,
    medium: 8 as BorderStyleTypes,
    mediumDashed: 9 as BorderStyleTypes,
    mediumDashDot: 10 as BorderStyleTypes,
    mediumDashDotDot: 11 as BorderStyleTypes,
    slantDashDot: 12 as BorderStyleTypes,
    thick: 13 as BorderStyleTypes,
  }

  return style ? values[style] : undefined
}

function mapBorder(border: Partial<Border> | undefined): IBorderStyleData | undefined {
  const style = mapBorderStyle(border?.style)

  return style === undefined
    ? undefined
    : {
        s: style,
        cl: { rgb: colorToRgb(border?.color) ?? '#000000' },
      }
}

function mapBorders(cell: Cell): IBorderData | undefined {
  const top = mapBorder(cell.border?.top)
  const right = mapBorder(cell.border?.right)
  const bottom = mapBorder(cell.border?.bottom)
  const left = mapBorder(cell.border?.left)

  return top || right || bottom || left
    ? { t: top, r: right, b: bottom, l: left }
    : undefined
}

function mapFont(style: IStyleData, font: Partial<Font>): void {
  const fontColor = colorToRgb(font.color)

  if (font.name) style.ff = font.name
  if (font.size) style.fs = font.size
  if (font.bold) style.bl = BOOLEAN_TRUE
  if (font.italic) style.it = BOOLEAN_TRUE
  if (fontColor) style.cl = { rgb: fontColor }
  if (font.strike) style.st = { s: BOOLEAN_TRUE }
  if (font.underline) {
    style.ul = {
      s: BOOLEAN_TRUE,
      t: font.underline === 'double' ? TEXT_DOUBLE : TEXT_SINGLE,
    }
  }
}

function mapCellStyle(cell: Cell): IStyleData | undefined {
  const style: IStyleData = {}
  const alignment = cell.alignment ?? {}
  const horizontal = mapHorizontalAlignment(alignment)
  const vertical = mapVerticalAlignment(alignment)
  const borders = mapBorders(cell)

  mapFont(style, cell.font ?? {})
  if (cell.numFmt && cell.numFmt !== 'General') {
    style.n = { pattern: cell.numFmt }
  }
  if (horizontal !== undefined) style.ht = horizontal
  if (vertical !== undefined) style.vt = vertical
  if (alignment.wrapText) style.tb = WRAP
  if (alignment.textRotation === 'vertical') {
    style.tr = { a: 0, v: BOOLEAN_TRUE }
  } else if (typeof alignment.textRotation === 'number') {
    style.tr = { a: alignment.textRotation }
  }
  if (borders) style.bd = borders

  const fill = cell.fill
  if (fill?.type === 'pattern' && fill.pattern === 'solid') {
    const background = colorToRgb(fill.fgColor)
    if (background) style.bg = { rgb: background }
  }

  return Object.keys(style).length > 0 ? style : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function dateToSerial(value: Date, date1904: boolean): number {
  const epoch = date1904 ? EXCEL_EPOCH_1904 : EXCEL_EPOCH_1900
  return (value.getTime() - epoch) / MILLISECONDS_PER_DAY
}

function mapCellValue(
  value: CellValue,
  date1904: boolean,
  translatedFormula?: string,
): Pick<ICellData, 'f' | 't' | 'v'> | undefined {
  if (value === null || value === undefined) {
    return undefined
  }
  if (typeof value === 'number') {
    return { v: value, t: CELL_NUMBER }
  }
  if (typeof value === 'string') {
    return { v: value, t: CELL_STRING }
  }
  if (typeof value === 'boolean') {
    return { v: value, t: CELL_BOOLEAN }
  }
  if (value instanceof Date) {
    return { v: dateToSerial(value, date1904), t: CELL_NUMBER }
  }
  if (!isRecord(value)) {
    return undefined
  }

  const formula =
    typeof value.formula === 'string' ? value.formula : translatedFormula
  if (formula) {
    return { f: formula.startsWith('=') ? formula : `=${formula}` }
  }
  if (Array.isArray(value.richText)) {
    const text = value.richText
      .map((item) =>
        isRecord(item) && typeof item.text === 'string' ? item.text : '',
      )
      .join('')
    return { v: text, t: CELL_STRING }
  }
  if (typeof value.text === 'string' && typeof value.hyperlink === 'string') {
    return { v: value.text, t: CELL_STRING }
  }
  if (typeof value.error === 'string') {
    return { v: value.error, t: CELL_STRING }
  }

  return undefined
}

function columnLettersToIndex(letters: string): number {
  let result = 0
  for (const letter of letters.toUpperCase()) {
    result = result * 26 + (letter.charCodeAt(0) - 64)
  }
  return result - 1
}

function parseCellPosition(address: string): CellPosition | undefined {
  const match = /^\$?([A-Z]+)\$?(\d+)$/iu.exec(address)
  if (!match?.[1] || !match[2]) {
    return undefined
  }

  return {
    row: Number(match[2]) - 1,
    column: columnLettersToIndex(match[1]),
  }
}

function parseMerge(range: string): IRange | undefined {
  const [startAddress, endAddress] = range.split(':')
  const start = startAddress ? parseCellPosition(startAddress) : undefined
  const end = endAddress ? parseCellPosition(endAddress) : start

  return start && end
    ? {
        startRow: Math.min(start.row, end.row),
        endRow: Math.max(start.row, end.row),
        startColumn: Math.min(start.column, end.column),
        endColumn: Math.max(start.column, end.column),
      }
    : undefined
}

function pointsToPixels(points: number): number {
  return Math.max(1, Math.round((points * 96) / 72))
}

function excelColumnWidthToPixels(width: number): number {
  return Math.max(1, Math.round(width * 7 + 5))
}

function mapFreeze(worksheet: Worksheet): IWorksheetData['freeze'] {
  const frozen = worksheet.views?.find((view) => view.state === 'frozen')
  const xSplit = frozen?.state === 'frozen' ? frozen.xSplit ?? 0 : 0
  const ySplit = frozen?.state === 'frozen' ? frozen.ySplit ?? 0 : 0

  return {
    xSplit,
    ySplit,
    startColumn: xSplit,
    startRow: ySplit,
  }
}

function assertWorksheetSize(
  rowCount: number,
  columnCount: number,
  worksheetName: string,
): void {
  if (rowCount > MAX_ROWS_PER_SHEET || columnCount > MAX_COLUMNS_PER_SHEET) {
    throw new SpreadsheetImportError(
      'XLSX_WORKBOOK_TOO_LARGE',
      `工作表“${worksheetName}”超过 ${MAX_ROWS_PER_SHEET} 行或 ${MAX_COLUMNS_PER_SHEET} 列的导入限制。`,
    )
  }
}

function mapWorksheet(
  worksheet: Worksheet,
  sheetId: string,
  date1904: boolean,
  populatedCellCount: { value: number },
): Partial<IWorksheetData> {
  const merges = worksheet.model.merges
    .map(parseMerge)
    .filter((range): range is IRange => range !== undefined)
  const lastMergedRow = Math.max(-1, ...merges.map((range) => range.endRow))
  const lastMergedColumn = Math.max(
    -1,
    ...merges.map((range) => range.endColumn),
  )
  const importedRowCount = Math.max(worksheet.rowCount, lastMergedRow + 1)
  const importedColumnCount = Math.max(
    worksheet.columnCount,
    worksheet.columns.length,
    lastMergedColumn + 1,
  )

  assertWorksheetSize(importedRowCount, importedColumnCount, worksheet.name)

  const cellData: NonNullable<IWorksheetData['cellData']> = {}
  const rowData: NonNullable<IWorksheetData['rowData']> = {}
  const columnData: NonNullable<IWorksheetData['columnData']> = {}

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const rowIndex = rowNumber - 1

    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      if (cell.type === ExcelJS.ValueType.Merge) {
        return
      }

      const value = mapCellValue(cell.value, date1904, cell.formula)
      const style = mapCellStyle(cell)
      if (!value && !style) {
        return
      }

      populatedCellCount.value += 1
      if (populatedCellCount.value > MAX_POPULATED_CELLS) {
        throw new SpreadsheetImportError(
          'XLSX_WORKBOOK_TOO_LARGE',
          `工作簿的非空单元格不能超过 ${MAX_POPULATED_CELLS} 个。`,
        )
      }

      const rowCells = cellData[rowIndex] ?? {}
      rowCells[columnNumber - 1] = { ...value, ...(style ? { s: style } : {}) }
      cellData[rowIndex] = rowCells
    })
  })

  for (let index = 1; index <= importedRowCount; index += 1) {
    const row = worksheet.getRow(index)
    const dimensions: Partial<IRowData> = {}
    if (row.height) dimensions.h = pointsToPixels(row.height)
    if (row.hidden) dimensions.hd = BOOLEAN_TRUE
    if (dimensions.h !== undefined) dimensions.ia = BOOLEAN_FALSE
    if (Object.keys(dimensions).length > 0) rowData[index - 1] = dimensions
  }

  for (let index = 1; index <= importedColumnCount; index += 1) {
    const column = worksheet.getColumn(index)
    const dimensions: Partial<IColumnData> = {}
    if (column.width) dimensions.w = excelColumnWidthToPixels(column.width)
    if (column.hidden) dimensions.hd = BOOLEAN_TRUE
    if (Object.keys(dimensions).length > 0) columnData[index - 1] = dimensions
  }

  const view = worksheet.views?.[0]
  const tabColor = colorToRgb(worksheet.properties.tabColor)

  return {
    id: sheetId,
    name: worksheet.name,
    hidden:
      worksheet.state === 'visible' ? BOOLEAN_FALSE : BOOLEAN_TRUE,
    ...(tabColor ? { tabColor } : {}),
    rowCount: Math.max(DEFAULT_ROW_COUNT, importedRowCount),
    columnCount: Math.max(DEFAULT_COLUMN_COUNT, importedColumnCount),
    defaultRowHeight: pointsToPixels(worksheet.properties.defaultRowHeight ?? 15),
    defaultColumnWidth: worksheet.properties.defaultColWidth
      ? excelColumnWidthToPixels(worksheet.properties.defaultColWidth)
      : 88,
    rowHeader: { width: 46 },
    columnHeader: { height: 24 },
    showGridlines:
      view?.showGridLines === false ? BOOLEAN_FALSE : BOOLEAN_TRUE,
    rightToLeft: view?.rightToLeft ? BOOLEAN_TRUE : BOOLEAN_FALSE,
    freeze: mapFreeze(worksheet),
    mergeData: merges,
    cellData,
    rowData,
    columnData,
  }
}

export async function importXlsxWorkbook(
  data: Uint8Array,
  options: ImportXlsxOptions,
): Promise<SpreadsheetImportResult> {
  assertImportableFile(data, options.fileName)

  const source = new ExcelJS.Workbook()
  try {
    const arrayBuffer = new ArrayBuffer(data.byteLength)
    new Uint8Array(arrayBuffer).set(data)
    await source.xlsx.load(arrayBuffer)
  } catch (error) {
    if (error instanceof SpreadsheetImportError) {
      throw error
    }
    throw new SpreadsheetImportError(
      'XLSX_FILE_INVALID',
      '无法解析该 XLSX 文件，请确认文件没有损坏或加密。',
    )
  }

  if (source.worksheets.length === 0) {
    throw new SpreadsheetImportError(
      'XLSX_WORKBOOK_EMPTY',
      'XLSX 文件中没有可导入的工作表。',
    )
  }
  if (source.worksheets.length > MAX_WORKSHEETS) {
    throw new SpreadsheetImportError(
      'XLSX_WORKBOOK_TOO_LARGE',
      `工作簿不能超过 ${MAX_WORKSHEETS} 个工作表。`,
    )
  }

  const sheetOrder: string[] = []
  const sheets: IWorkbookData['sheets'] = {}
  const populatedCellCount = { value: 0 }
  const date1904 = source.properties.date1904 === true

  for (const worksheet of source.worksheets) {
    const sheetId = `sheet-${randomUUID()}`
    sheetOrder.push(sheetId)
    sheets[sheetId] = mapWorksheet(
      worksheet,
      sheetId,
      date1904,
      populatedCellCount,
    )
  }

  const warnings: string[] = []
  if (source.worksheets.some((worksheet) => worksheet.getImages().length > 0)) {
    warnings.push('当前版本暂不导入 Excel 中的浮动图片。')
  }

  return {
    workbook: {
      id: options.workbookId ?? randomUUID(),
      name: normalizeWorkbookTitle(options),
      appVersion: '0.1.0',
      locale: LOCALE_ZH_CN,
      styles: {},
      sheetOrder,
      sheets,
    },
    stats: {
      sheetCount: sheetOrder.length,
      populatedCellCount: populatedCellCount.value,
      warningCount: warnings.length,
    },
    warnings,
  }
}

export function createSpreadsheetImporter(): SpreadsheetImporter {
  return { importXlsx: importXlsxWorkbook }
}
