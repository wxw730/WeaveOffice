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
  type DataValidation,
  type Font,
  type Worksheet,
} from 'exceljs'
import JSZip from 'jszip'
import {
  MAX_XLSX_FILE_SIZE_BYTES,
  type CollaborativeSpreadsheetFilterColumn,
  type SpreadsheetInterchangeFeatures,
  type SpreadsheetInterchangeDataValidationRule,
  type SpreadsheetInterchangeSheetFeatures,
  type SpreadsheetInterchangeSharedFilter,
} from '@weaveoffice/shared'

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
  features: SpreadsheetInterchangeFeatures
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

interface WorksheetModelWithRows {
  rows?: Array<{ cells: Array<{ address: string }> }>
}

interface WorksheetWithDataValidations {
  dataValidations?: { model?: Record<string, DataValidation> }
}

interface RawWorksheetFilterResult {
  filter?: SpreadsheetInterchangeSharedFilter
  notes?: NonNullable<SpreadsheetInterchangeSheetFeatures['notes']>
  warnings: string[]
}

const IMPORTED_NOTE_AUTHOR = {
  userId: 'xlsx-import',
  userName: 'Excel 导入',
} as const
const DEFAULT_NOTE_WIDTH = 160
const DEFAULT_NOTE_HEIGHT = 72
const SUPPORTED_CUSTOM_FILTER_OPERATORS = new Set([
  'equal',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'notEqual',
])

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

function compressCellPositions(positions: readonly CellPosition[]): IRange[] {
  const rows = new Map<number, number[]>()
  for (const position of positions) {
    const columns = rows.get(position.row) ?? []
    columns.push(position.column)
    rows.set(position.row, columns)
  }
  const open = new Map<string, IRange>()
  const completed: IRange[] = []
  for (const row of [...rows.keys()].sort((a, b) => a - b)) {
    const columns = [...new Set(rows.get(row) ?? [])].sort((a, b) => a - b)
    const segments: Array<{ start: number; end: number }> = []
    for (const column of columns) {
      const previous = segments.at(-1)
      if (previous && column === previous.end + 1) previous.end = column
      else segments.push({ start: column, end: column })
    }
    const activeKeys = new Set<string>()
    for (const segment of segments) {
      const key = `${segment.start}:${segment.end}`
      const current = open.get(key)
      if (current && current.endRow === row - 1) current.endRow = row
      else {
        if (current) completed.push(current)
        open.set(key, {
          startRow: row,
          endRow: row,
          startColumn: segment.start,
          endColumn: segment.end,
        })
      }
      activeKeys.add(key)
    }
    for (const [key, range] of [...open]) {
      if (!activeKeys.has(key) && range.endRow < row) {
        completed.push(range)
        open.delete(key)
      }
    }
  }
  return [...completed, ...open.values()]
}

function dataValidationFormula(
  value: unknown,
  date1904: boolean,
): string | undefined {
  if (value instanceof Date) return String(dateToSerial(value, date1904))
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : undefined
}

function parseFixedListFormula(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || value.startsWith('=')) return undefined
  const literal =
    value.startsWith('"') && value.endsWith('"')
      ? value.slice(1, -1).replaceAll('""', '"')
      : value
  return literal.split(',').map((entry) => entry.trim()).filter(Boolean)
}

function mapWorksheetDataValidations(
  worksheet: Worksheet,
  date1904: boolean,
): { rules: SpreadsheetInterchangeDataValidationRule[]; warnings: string[] } {
  const model = (worksheet as unknown as WorksheetWithDataValidations)
    .dataValidations?.model ?? {}
  const groups = new Map<
    string,
    { validation: DataValidation; positions: CellPosition[] }
  >()
  for (const [address, validation] of Object.entries(model)) {
    const position = parseCellPosition(address)
    if (!position || !validation) continue
    const key = JSON.stringify(validation, (_name, value) =>
      value instanceof Date ? value.toISOString() : value,
    )
    const group = groups.get(key) ?? { validation, positions: [] }
    group.positions.push(position)
    groups.set(key, group)
  }

  const rules: SpreadsheetInterchangeDataValidationRule[] = []
  const warnings = new Set<string>()
  for (const { validation, positions } of groups.values()) {
    if (validation.type === 'custom') {
      warnings.add(`工作表“${worksheet.name}”包含自定义公式数据验证，当前版本已跳过。`)
      continue
    }
    if (!['whole', 'decimal', 'date', 'textLength', 'list'].includes(validation.type)) {
      continue
    }
    let formula1 = dataValidationFormula(validation.formulae?.[0], date1904)
    const formula2 = dataValidationFormula(validation.formulae?.[1], date1904)
    if (validation.type === 'list') {
      const options = parseFixedListFormula(validation.formulae?.[0])
      if (!options) {
        warnings.add(`工作表“${worksheet.name}”包含引用单元格区域的下拉列表，当前固定选项导入模式已跳过该规则。`)
        continue
      }
      formula1 = JSON.stringify(options)
    }
    const errorStyle =
      validation.errorStyle === 'stop'
        ? 1 as const
        : validation.errorStyle === 'warning'
          ? 2 as const
          : validation.errorStyle === 'information'
            ? 0 as const
            : undefined
    rules.push({
      uid: randomUUID(),
      type: validation.type,
      ranges: compressCellPositions(positions),
      ...(typeof validation.allowBlank === 'boolean'
        ? { allowBlank: validation.allowBlank }
        : {}),
      ...(formula1 !== undefined ? { formula1 } : {}),
      ...(formula2 !== undefined ? { formula2 } : {}),
      ...(validation.operator ? { operator: validation.operator } : {}),
      ...(validation.type === 'list' ? { showDropDown: true } : {}),
      ...(typeof validation.showErrorMessage === 'boolean'
        ? { showErrorMessage: validation.showErrorMessage }
        : {}),
      ...(validation.error ? { error: validation.error } : {}),
      ...(errorStyle === undefined ? {} : { errorStyle }),
      ...(validation.errorTitle ? { errorTitle: validation.errorTitle } : {}),
      ...(typeof validation.showInputMessage === 'boolean'
        ? { showInputMessage: validation.showInputMessage }
        : {}),
      ...(validation.prompt ? { prompt: validation.prompt } : {}),
      ...(validation.promptTitle ? { promptTitle: validation.promptTitle } : {}),
    })
  }
  return { rules, warnings: [...warnings] }
}

function decodeXmlText(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function readXmlAttributes(source: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  const expression = /([\w:-]+)\s*=\s*(["'])(.*?)\2/gu
  for (const match of source.matchAll(expression)) {
    if (match[1] && match[3] !== undefined) {
      attributes[match[1]] = decodeXmlText(match[3])
    }
  }
  return attributes
}

function resolveZipPath(sourcePath: string, target: string): string {
  const normalized = target.replaceAll('\\', '/')
  if (normalized.startsWith('/')) return normalized.slice(1)
  if (normalized.startsWith('xl/')) return normalized
  const parts = [...sourcePath.split('/').slice(0, -1), ...normalized.split('/')]
  const resolved: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') resolved.pop()
    else resolved.push(part)
  }
  return resolved.join('/')
}

async function readWorksheetXmlPaths(
  zip: JSZip,
): Promise<Array<string | undefined>> {
  const workbookXml = await zip.file('xl/workbook.xml')?.async('string')
  const relationshipsXml = await zip
    .file('xl/_rels/workbook.xml.rels')
    ?.async('string')
  if (!workbookXml || !relationshipsXml) return []

  const relationships = new Map<string, string>()
  for (const match of relationshipsXml.matchAll(/<Relationship\b([^>]*)\/?\s*>/gu)) {
    const attributes = readXmlAttributes(match[1] ?? '')
    if (
      attributes.Id &&
      attributes.Target &&
      (attributes.Type?.endsWith('/worksheet') ?? false)
    ) {
      relationships.set(
        attributes.Id,
        resolveZipPath('xl/workbook.xml', attributes.Target),
      )
    }
  }

  const paths: Array<string | undefined> = []
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*)\/?\s*>/gu)) {
    const attributes = readXmlAttributes(match[1] ?? '')
    paths.push(attributes['r:id'] ? relationships.get(attributes['r:id']) : undefined)
  }
  return paths
}

function parseFilterRange(value: string): IRange | undefined {
  return parseMerge(value)
}

function parseRawFilterColumn(
  source: string,
): { criteria?: CollaborativeSpreadsheetFilterColumn; warning?: string } {
  const valueFiltersMatch = /<filters\b([^>]*)>([\s\S]*?)<\/filters>/u.exec(source)
  if (valueFiltersMatch) {
    const attributes = readXmlAttributes(valueFiltersMatch[1] ?? '')
    const filters = Array.from(
      (valueFiltersMatch[2] ?? '').matchAll(/<filter\b([^>]*)\/?\s*>/gu),
      (match) => readXmlAttributes(match[1] ?? '').val,
    ).filter((value): value is string => value !== undefined)
    return {
      criteria: {
        filters: {
          ...(attributes.blank === '1' ? { blank: true as const } : {}),
          ...(filters.length > 0 ? { filters } : {}),
        },
      },
    }
  }

  const customFiltersMatch = /<customFilters\b([^>]*)>([\s\S]*?)<\/customFilters>/u.exec(source)
  if (customFiltersMatch) {
    const attributes = readXmlAttributes(customFiltersMatch[1] ?? '')
    const customFilters = Array.from(
      (customFiltersMatch[2] ?? '').matchAll(/<customFilter\b([^>]*)\/?\s*>/gu),
      (match) => readXmlAttributes(match[1] ?? ''),
    )
    if (
      customFilters.length < 1 ||
      customFilters.length > 2 ||
      customFilters.some(
        (entry) =>
          entry.val === undefined ||
          (entry.operator !== undefined &&
            !SUPPORTED_CUSTOM_FILTER_OPERATORS.has(entry.operator)),
      )
    ) {
      return { warning: '包含当前版本无法表达的自定义筛选条件。' }
    }
    return {
      criteria: {
        customFilters: {
          ...(attributes.and === '1' ? { and: 1 as const } : {}),
          customFilters: customFilters.map((entry) => ({
            val: entry.val ?? '',
            ...(entry.operator ? { operator: entry.operator } : {}),
          })),
        },
      },
    }
  }

  return source.trim().length > 0
    ? { warning: '包含动态、颜色、图标、日期分组或前十项等暂不支持的筛选条件。' }
    : {}
}

function parseRawWorksheetFilter(
  xml: string,
  worksheetName: string,
): RawWorksheetFilterResult {
  const match = /<autoFilter\b([^>]*?)(?:\/>|>([\s\S]*?)<\/autoFilter>)/u.exec(xml)
  if (!match) return { warnings: [] }

  const reference = readXmlAttributes(match[1] ?? '').ref
  const range = reference ? parseFilterRange(reference) : undefined
  if (!range) {
    return { warnings: [`工作表“${worksheetName}”的筛选范围无效，已跳过。`] }
  }

  const columns: SpreadsheetInterchangeSharedFilter['columns'] = []
  const warnings: string[] = []
  for (const columnMatch of (match[2] ?? '').matchAll(
    /<filterColumn\b([^>]*?)(?:\/>|>([\s\S]*?)<\/filterColumn>)/gu,
  )) {
    const relativeColumn = Number(readXmlAttributes(columnMatch[1] ?? '').colId)
    if (!Number.isSafeInteger(relativeColumn) || relativeColumn < 0) {
      warnings.push(`工作表“${worksheetName}”包含无效的筛选列，已跳过。`)
      continue
    }
    const parsed = parseRawFilterColumn(columnMatch[2] ?? '')
    if (parsed.criteria) {
      columns.push({
        column: range.startColumn + relativeColumn,
        criteria: parsed.criteria,
      })
    }
    if (parsed.warning) {
      warnings.push(`工作表“${worksheetName}”${parsed.warning}`)
    }
  }

  return { filter: { range, columns }, warnings }
}

function readXmlTextNodes(source: string): string {
  return Array.from(source.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gu), (match) =>
    decodeXmlText((match[1] ?? '').replace(/<[^>]+>/gu, '')),
  ).join('')
}

async function readRawWorksheetNotes(
  zip: JSZip,
  worksheetPath: string,
  worksheetName: string,
): Promise<{
  notes: NonNullable<SpreadsheetInterchangeSheetFeatures['notes']>
  warnings: string[]
}> {
  const fileName = worksheetPath.split('/').at(-1)
  if (!fileName) return { notes: [], warnings: [] }
  const relationshipPath = `${worksheetPath.slice(0, -fileName.length)}_rels/${fileName}.rels`
  const relationshipsXml = await zip.file(relationshipPath)?.async('string')
  if (!relationshipsXml) return { notes: [], warnings: [] }

  let commentsPath: string | undefined
  for (const match of relationshipsXml.matchAll(/<Relationship\b([^>]*)\/?\s*>/gu)) {
    const attributes = readXmlAttributes(match[1] ?? '')
    if (
      attributes.Target &&
      (attributes.Type?.endsWith('/comments') ?? false)
    ) {
      commentsPath = resolveZipPath(worksheetPath, attributes.Target)
      break
    }
  }
  const commentsXml = commentsPath
    ? await zip.file(commentsPath)?.async('string')
    : undefined
  if (!commentsXml) return { notes: [], warnings: [] }

  const authorsSection = /<authors\b[^>]*>([\s\S]*?)<\/authors>/u.exec(commentsXml)?.[1] ?? ''
  const authors = Array.from(
    authorsSection.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/gu),
    (match) => decodeXmlText((match[1] ?? '').replace(/<[^>]+>/gu, '')),
  )
  const notes: NonNullable<SpreadsheetInterchangeSheetFeatures['notes']> = []
  let hasRichText = false
  for (const match of commentsXml.matchAll(/<comment\b([^>]*)>([\s\S]*?)<\/comment>/gu)) {
    const attributes = readXmlAttributes(match[1] ?? '')
    const position = attributes.ref ? parseCellPosition(attributes.ref) : undefined
    if (!position) continue
    const body = match[2] ?? ''
    const content = readXmlTextNodes(body)
    const authorIndex = Number(attributes.authorId)
    const authorName = Number.isSafeInteger(authorIndex)
      ? authors[authorIndex]?.trim()
      : undefined
    const author = authorName
      ? { userId: `xlsx-author-${authorIndex}`, userName: authorName.slice(0, 120) }
      : IMPORTED_NOTE_AUTHOR
    if (/<rPr\b/u.test(body)) hasRichText = true
    notes.push({
      row: position.row,
      column: position.column,
      note: {
        id: randomUUID(),
        content,
        width: DEFAULT_NOTE_WIDTH,
        height: DEFAULT_NOTE_HEIGHT,
        createdAt: 0,
        createdBy: author,
        updatedAt: 0,
        updatedBy: author,
      },
    })
  }
  const warnings = notes.length > 0
    ? [
        `工作表“${worksheetName}”的 Excel 批注正文和作者显示名已导入；时间与批注框尺寸暂不能无损保留${hasRichText ? '，富文本样式已转换为纯文本' : ''}。`,
      ]
    : []
  return { notes, warnings }
}

async function readRawWorksheetFilters(
  data: Uint8Array,
  worksheets: readonly Worksheet[],
): Promise<RawWorksheetFilterResult[]> {
  try {
    const zip = await JSZip.loadAsync(data)
    const paths = await readWorksheetXmlPaths(zip)
    const results = await Promise.all(
      worksheets.map(async (worksheet, index) => {
        const path = paths[index]
        const xml = path ? await zip.file(path)?.async('string') : undefined
        if (!xml || !path) return { warnings: [] }
        const filterResult = parseRawWorksheetFilter(xml, worksheet.name)
        const noteResult = await readRawWorksheetNotes(
          zip,
          path,
          worksheet.name,
        )
        return {
          ...filterResult,
          ...(noteResult.notes.length > 0 ? { notes: noteResult.notes } : {}),
          warnings: [...filterResult.warnings, ...noteResult.warnings],
        }
      }),
    )
    const featureBagFiles = zip.file(/featurepropertybag.*\.xml$/iu)
    const featureBagXml = await Promise.all(
      featureBagFiles.map((file) => file.async('string')),
    )
    if (featureBagXml.some((xml) => /\btype\s*=\s*["']Checkbox["']/u.test(xml))) {
      ;(results[0] ??= { warnings: [] }).warnings.push(
        '检测到 Microsoft 365 单元格复选框；已保留 TRUE/FALSE 值，当前版本暂不导入可点击复选框交互。',
      )
    }
    if (
      Object.keys(zip.files).some((path) =>
        /^xl\/(?:activeX|ctrlProps)\//iu.test(path),
      )
    ) {
      ;(results[0] ??= { warnings: [] }).warnings.push(
        '检测到 Excel Form Control 或 ActiveX 控件；出于安全和兼容性考虑，控件及 VBA 行为不会导入或执行。',
      )
    }
    return results
  } catch {
    return [{ warnings: ['未能读取 XLSX 的筛选元数据，筛选信息已跳过。'] }]
  }
}

function readNoteContent(cell: Cell): string | undefined {
  if (typeof cell.note === 'string') return cell.note
  return cell.note?.texts?.map((part) => part.text).join('')
}

function mapWorksheetNotes(
  worksheet: Worksheet,
): NonNullable<SpreadsheetInterchangeSheetFeatures['notes']> {
  const notes: NonNullable<SpreadsheetInterchangeSheetFeatures['notes']> = []
  const model = worksheet.model as unknown as WorksheetModelWithRows
  for (const row of model.rows ?? []) {
    for (const cellModel of row.cells) {
      const position = parseCellPosition(cellModel.address)
      if (!position) continue
      const cell = worksheet.getCell(cellModel.address)
      const content = readNoteContent(cell)
      if (content === undefined) continue
      notes.push({
        row: position.row,
        column: position.column,
        note: {
          id: randomUUID(),
          content,
          width: DEFAULT_NOTE_WIDTH,
          height: DEFAULT_NOTE_HEIGHT,
          createdAt: 0,
          createdBy: IMPORTED_NOTE_AUTHOR,
          updatedAt: 0,
          updatedBy: IMPORTED_NOTE_AUTHOR,
        },
      })
    }
  }
  return notes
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
  dataValidations: readonly SpreadsheetInterchangeDataValidationRule[] = [],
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
    ...dataValidations.flatMap((rule) => rule.ranges.map((range) => range.endColumn + 1)),
  )
  const validationRowCount = Math.max(
    0,
    ...dataValidations.flatMap((rule) => rule.ranges.map((range) => range.endRow + 1)),
  )
  const resolvedRowCount = Math.max(importedRowCount, validationRowCount)

  assertWorksheetSize(resolvedRowCount, importedColumnCount, worksheet.name)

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

  for (let index = 1; index <= resolvedRowCount; index += 1) {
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
    rowCount: Math.max(DEFAULT_ROW_COUNT, resolvedRowCount),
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
  const featureSheets: SpreadsheetInterchangeFeatures['sheets'] = {}
  const populatedCellCount = { value: 0 }
  const date1904 = source.properties.date1904 === true
  const rawFilters = await readRawWorksheetFilters(data, source.worksheets)
  const warnings: string[] = rawFilters.flatMap((result) => result.warnings)

  for (let index = 0; index < source.worksheets.length; index += 1) {
    const worksheet = source.worksheets[index]
    if (!worksheet) continue
    const sheetId = `sheet-${randomUUID()}`
    const dataValidationResult = mapWorksheetDataValidations(worksheet, date1904)
    warnings.push(...dataValidationResult.warnings)
    sheetOrder.push(sheetId)
    sheets[sheetId] = mapWorksheet(
      worksheet,
      sheetId,
      date1904,
      populatedCellCount,
      dataValidationResult.rules,
    )
    const rawNotes = rawFilters[index]?.notes
    const notes = rawNotes ?? mapWorksheetNotes(worksheet)
    if (!rawNotes && notes.length > 0) {
      warnings.push(
        `工作表“${worksheet.name}”的 Excel 批注正文已导入；原作者、时间、富文本样式和批注框尺寸暂不能无损保留。`,
      )
    }
    const filter = rawFilters[index]?.filter
    if (filter || notes.length > 0 || dataValidationResult.rules.length > 0) {
      featureSheets[sheetId] = {
        ...(dataValidationResult.rules.length > 0
          ? { dataValidations: dataValidationResult.rules }
          : {}),
        ...(filter ? { sharedFilter: filter } : {}),
        ...(notes.length > 0 ? { notes } : {}),
      }
    }
  }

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
    features: { sheets: featureSheets },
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
