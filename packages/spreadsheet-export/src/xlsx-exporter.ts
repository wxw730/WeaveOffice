import type {
  IBorderStyleData,
  ICellData,
  IColorStyle,
  IDocDrawingBase,
  IStyleData,
  ITextStyle,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import ExcelJS, {
  type Alignment,
  type Border,
  type BorderStyle,
  type Cell,
  type Color,
  type DataValidation,
  type FillPattern,
  type Font,
  type RichText,
  type Worksheet,
  type WorksheetView,
} from 'exceljs'
import JSZip from 'jszip'

import type { CollaborationPersistence } from '@weaveoffice/collaboration-core'
import { DOCUMENT_CUSTOM_BLOCK_TOKEN } from '@weaveoffice/shared'
import type {
  CollaborativeSpreadsheetFilterColumn,
  SpreadsheetInterchangeFeatures,
  SpreadsheetInterchangeDataValidationRule,
  SpreadsheetInterchangeRange,
  SpreadsheetInterchangeImage,
  SpreadsheetInterchangeSheetFeatures,
  SpreadsheetInterchangeSharedFilter,
} from '@weaveoffice/shared'
import {
  decodeCollaborativeWorkbookUpdateWithFeatures,
  type CollaborativeWorkbookReadAccess,
} from './collaborative-workbook-decoder.js'

const INVALID_SHEET_NAME_CHARACTERS = /[\\/*?:[\]]/gu
const MAX_SHEET_NAME_LENGTH = 31
const EXCEL_EPOCH_1900 = Date.UTC(1899, 11, 30)
const MILLISECONDS_PER_DAY = 86_400_000
const EMUS_PER_PIXEL = 9525
// Match Univer's default snapshot when a newly created sheet omits dimensions.
const DEFAULT_CELL_IMAGE_COLUMN_WIDTH = 88
const DEFAULT_CELL_IMAGE_ROW_HEIGHT = 24
const DOCUMENT_STRUCTURE_TOKENS = [
  DOCUMENT_CUSTOM_BLOCK_TOKEN,
  '\x1A',
  '\x1B',
  '\x1C',
  '\x1D',
  '\x0E',
  '\x0F',
  '\x10',
  '\x11',
] as const

export type SpreadsheetExportErrorCode =
  | 'XLSX_EXPORT_CONTENT_EMPTY'
  | 'XLSX_EXPORT_FAILED'
  | 'XLSX_EXPORT_IMAGE_UNSUPPORTED'

export class SpreadsheetExportError extends Error {
  readonly code: SpreadsheetExportErrorCode

  constructor(code: SpreadsheetExportErrorCode, message: string) {
    super(message)
    this.name = 'SpreadsheetExportError'
    this.code = code
  }
}

export interface SpreadsheetExporter {
  exportXlsx(
    collaborationKey: string,
    options?: SpreadsheetExportOptions,
  ): Promise<SpreadsheetExportResult>
}

export interface SpreadsheetExportResult {
  data: Uint8Array
  warnings: string[]
}

export interface ResolvedSpreadsheetImage {
  bytes: Uint8Array
  contentType: string
}

export interface SpreadsheetExportOptions {
  /** Required for user-facing exports; omitted only by trusted conversions. */
  readAccess?: CollaborativeWorkbookReadAccess
  resolveImage?(
    source: string,
  ): Promise<ResolvedSpreadsheetImage | undefined>
}

function toExcelColor(
  color: IColorStyle | null | undefined | void,
): Partial<Color> | undefined {
  const rgb = color?.rgb?.replace(/^#/u, '').trim()
  return rgb && /^[\da-f]{6}$/iu.test(rgb)
    ? { argb: `FF${rgb.toUpperCase()}` }
    : undefined
}

function toExcelBorderStyle(style: number): BorderStyle | undefined {
  const values: Partial<Record<number, BorderStyle>> = {
    1: 'thin',
    2: 'hair',
    3: 'dotted',
    4: 'dashed',
    5: 'dashDot',
    6: 'dashDotDot',
    7: 'double',
    8: 'medium',
    9: 'mediumDashed',
    10: 'mediumDashDot',
    11: 'mediumDashDotDot',
    12: 'slantDashDot',
    13: 'thick',
  }
  return values[style]
}

function toExcelBorder(
  border: IBorderStyleData | null | undefined | void,
): Partial<Border> | undefined {
  const style = border ? toExcelBorderStyle(border.s) : undefined
  return style
    ? { style, color: toExcelColor(border?.cl) ?? { argb: 'FF000000' } }
    : undefined
}

function toExcelFont(style: ITextStyle | IStyleData): Partial<Font> {
  const font: Partial<Font> = {}
  if (style.ff) font.name = style.ff
  if (style.fs) font.size = style.fs
  if (style.bl !== undefined && style.bl !== null) font.bold = style.bl === 1
  if (style.it !== undefined && style.it !== null) font.italic = style.it === 1
  if (style.st?.s !== undefined) font.strike = style.st.s === 1
  if (style.ul?.s !== undefined) {
    font.underline = style.ul.s === 1
      ? style.ul.t === 10
        ? 'double'
        : true
      : false
  }
  if (style.va === 2) font.vertAlign = 'subscript'
  else if (style.va === 3) font.vertAlign = 'superscript'
  const fontColor = toExcelColor(style.cl)
  if (fontColor) font.color = fontColor

  return font
}

function applyCellStyle(cell: Cell, style: IStyleData): void {
  const font = toExcelFont(style)
  if (Object.keys(font).length > 0) cell.font = font

  const background = toExcelColor(style.bg)
  if (background) {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: background,
    } satisfies FillPattern
  }

  const alignment: Partial<Alignment> = {}
  const horizontal: Partial<Record<number, Alignment['horizontal']>> = {
    1: 'left',
    2: 'center',
    3: 'right',
    4: 'justify',
    5: 'justify',
    6: 'distributed',
  }
  const vertical: Partial<Record<number, Alignment['vertical']>> = {
    1: 'top',
    2: 'middle',
    3: 'bottom',
  }
  if (style.ht) alignment.horizontal = horizontal[style.ht]
  if (style.vt) alignment.vertical = vertical[style.vt]
  if (style.tb === 3) alignment.wrapText = true
  if (style.tr?.v) alignment.textRotation = 'vertical'
  else if (typeof style.tr?.a === 'number') alignment.textRotation = style.tr.a
  if (Object.keys(alignment).length > 0) cell.alignment = alignment

  const top = toExcelBorder(style.bd?.t)
  const right = toExcelBorder(style.bd?.r)
  const bottom = toExcelBorder(style.bd?.b)
  const left = toExcelBorder(style.bd?.l)
  if (top || right || bottom || left) {
    cell.border = { top, right, bottom, left }
  }
  if (style.n?.pattern) cell.numFmt = style.n.pattern
}

function resolveCellStyle(
  cell: ICellData,
  workbook: IWorkbookData,
): IStyleData | undefined {
  if (typeof cell.s === 'string') {
    return workbook.styles[cell.s] ?? undefined
  }
  return cell.s ?? undefined
}

function extractRichTextCellValue(cell: ICellData): string | undefined {
  const dataStream = cell.p?.body?.dataStream
  if (typeof dataStream !== 'string') return undefined

  const content = dataStream.endsWith('\r\n')
    ? dataStream.slice(0, -2)
    : dataStream
  return DOCUMENT_STRUCTURE_TOKENS.reduce(
    (text, token) => text.replaceAll(token, ''),
    content,
  ).replaceAll('\r', '\n')
}

function cellTextStyle(style: IStyleData | undefined): ITextStyle {
  if (!style) return {}
  return {
    ...(style.ff ? { ff: style.ff } : {}),
    ...(style.fs ? { fs: style.fs } : {}),
    ...(style.it !== undefined && style.it !== null ? { it: style.it } : {}),
    ...(style.bl !== undefined && style.bl !== null ? { bl: style.bl } : {}),
    ...(style.ul ? { ul: style.ul } : {}),
    ...(style.st ? { st: style.st } : {}),
    ...(style.ol ? { ol: style.ol } : {}),
    ...(style.cl ? { cl: style.cl } : {}),
    ...(style.va !== undefined && style.va !== null ? { va: style.va } : {}),
  }
}

function normalizeDocumentTextFragment(value: string): string {
  return DOCUMENT_STRUCTURE_TOKENS.reduce(
    (text, token) => text.replaceAll(token, ''),
    value,
  ).replaceAll('\r', '\n')
}

function createExcelRichTextCellValue(
  cell: ICellData,
  style: IStyleData | undefined,
): string | { richText: RichText[] } | undefined {
  const body = cell.p?.body
  const dataStream = body?.dataStream
  if (typeof dataStream !== 'string') return undefined

  const content = dataStream.endsWith('\r\n')
    ? dataStream.slice(0, -2)
    : dataStream
  const plainText = normalizeDocumentTextFragment(content)
  const sourceRuns = [...(body?.textRuns ?? [])]
    .filter((run) => run.ed > 0 && run.st < content.length)
    .map((run) => ({
      ...run,
      st: Math.max(0, run.st),
      ed: Math.min(content.length, run.ed),
    }))
    .filter((run) => run.ed > run.st)
    .sort((left, right) => left.st - right.st || left.ed - right.ed)

  if (sourceRuns.length === 0) return plainText

  const boundaries = [...new Set([
    0,
    content.length,
    ...sourceRuns.flatMap((run) => [run.st, run.ed]),
  ])].sort((left, right) => left - right)
  const baseStyle = cellTextStyle(style)
  const baseFont = toExcelFont(baseStyle)
  const richText: RichText[] = []

  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index]
    const end = boundaries[index + 1]
    if (start === undefined || end === undefined || end <= start) continue
    const text = normalizeDocumentTextFragment(content.slice(start, end))
    if (text.length === 0) continue
    const run = sourceRuns.find(
      (candidate) => candidate.st <= start && candidate.ed >= end,
    )
    const effectiveStyle: ITextStyle = {
      ...baseStyle,
      ...(run?.ts ?? {}),
    }
    const font = toExcelFont(effectiveStyle)
    const previous = richText.at(-1)
    if (
      previous &&
      JSON.stringify(previous.font ?? {}) === JSON.stringify(font)
    ) {
      previous.text += text
    } else {
      richText.push({
        text,
        ...(Object.keys(font).length > 0 ? { font } : {}),
      })
    }
  }

  if (richText.length === 0) return plainText
  const baseFontKey = JSON.stringify(baseFont)
  const hasRunLevelFormatting =
    richText.length > 1 ||
    JSON.stringify(richText[0]?.font ?? {}) !== baseFontKey
  return hasRunLevelFormatting ? { richText } : plainText
}

function applyCellData(
  target: Cell,
  cell: ICellData,
  workbook: IWorkbookData,
): void {
  if (typeof cell.f === 'string' && cell.f.length > 0) {
    target.value = {
      formula: cell.f.startsWith('=') ? cell.f.slice(1) : cell.f,
    }
  } else if (cell.p?.body?.dataStream !== undefined) {
    const value =
      createExcelRichTextCellValue(cell, resolveCellStyle(cell, workbook)) ??
      extractRichTextCellValue(cell) ??
      ''
    // Native image-only documents contain paragraph/block markers, not a cell
    // text value. Do not leave a blank-line shared string for WPS to flag.
    target.value = cellImageDrawings(cell).length > 0 &&
      typeof value === 'string' && /^[\r\n]*$/u.test(value)
      ? null
      : value
  } else if (
    typeof cell.v === 'string' ||
    typeof cell.v === 'number' ||
    typeof cell.v === 'boolean'
  ) {
    target.value = cell.v
  }

  const style = resolveCellStyle(cell, workbook)
  if (style) applyCellStyle(target, style)
}

function pixelsToPoints(pixels: number): number {
  return Math.max(0.75, Math.round(((pixels * 72) / 96) * 100) / 100)
}

function pixelsToExcelColumnWidth(pixels: number): number {
  return Math.max(0.14, Math.round(((pixels - 5) / 7) * 100) / 100)
}

function uniqueWorksheetName(
  requestedName: string | undefined,
  fallbackIndex: number,
  usedNames: Set<string>,
): string {
  const base =
    requestedName
      ?.replace(INVALID_SHEET_NAME_CHARACTERS, ' ')
      .trim()
      .slice(0, MAX_SHEET_NAME_LENGTH) || `工作表${fallbackIndex}`
  let candidate = base
  let suffix = 2

  while (usedNames.has(candidate.toLocaleLowerCase())) {
    const addition = ` (${suffix})`
    candidate = `${base.slice(0, MAX_SHEET_NAME_LENGTH - addition.length)}${addition}`
    suffix += 1
  }

  usedNames.add(candidate.toLocaleLowerCase())
  return candidate
}

function createWorksheetViews(
  worksheet: Partial<IWorksheetData>,
): Array<Partial<WorksheetView>> {
  const common = {
    showGridLines: worksheet.showGridlines !== 0,
    rightToLeft: worksheet.rightToLeft === 1,
  }
  const freeze = worksheet.freeze

  return freeze && (freeze.xSplit > 0 || freeze.ySplit > 0)
    ? [
        {
          state: 'frozen',
          xSplit: freeze.xSplit,
          ySplit: freeze.ySplit,
          ...common,
        },
      ]
    : [{ state: 'normal', ...common }]
}

function populateWorksheet(
  target: Worksheet,
  source: Partial<IWorksheetData>,
  workbook: IWorkbookData,
): void {
  if (source.defaultRowHeight) {
    target.properties.defaultRowHeight = pixelsToPoints(
      source.defaultRowHeight,
    )
  }
  if (source.defaultColumnWidth) {
    target.properties.defaultColWidth = pixelsToExcelColumnWidth(
      source.defaultColumnWidth,
    )
  }
  if (source.tabColor) {
    const color = toExcelColor({ rgb: source.tabColor })
    if (color) target.properties.tabColor = color
  }
  target.views = createWorksheetViews(source)

  for (const [rowKey, cells] of Object.entries(source.cellData ?? {})) {
    const row = Number(rowKey)
    if (!Number.isSafeInteger(row) || row < 0 || !cells) continue

    for (const [columnKey, cell] of Object.entries(cells)) {
      const column = Number(columnKey)
      if (!Number.isSafeInteger(column) || column < 0 || !cell) continue
      applyCellData(target.getCell(row + 1, column + 1), cell, workbook)
    }
  }

  for (const [rowKey, data] of Object.entries(source.rowData ?? {})) {
    const row = Number(rowKey)
    if (!Number.isSafeInteger(row) || row < 0 || !data) continue
    const targetRow = target.getRow(row + 1)
    if (typeof data.h === 'number' || (data.ia !== 0 && typeof data.ah === 'number')) {
      targetRow.height = pixelsToPoints(worksheetRowHeight(source, row))
    }
    if (data.hd === 1) targetRow.hidden = true
  }

  for (const [columnKey, data] of Object.entries(source.columnData ?? {})) {
    const column = Number(columnKey)
    if (!Number.isSafeInteger(column) || column < 0 || !data) continue
    const targetColumn = target.getColumn(column + 1)
    if (typeof data.w === 'number') {
      targetColumn.width = pixelsToExcelColumnWidth(data.w)
    }
    if (data.hd === 1) targetColumn.hidden = true
  }

  for (const range of source.mergeData ?? []) {
    target.mergeCells(
      range.startRow + 1,
      range.startColumn + 1,
      range.endRow + 1,
      range.endColumn + 1,
    )
  }
}

function columnIndexToLetters(column: number): string {
  let value = column + 1
  let result = ''
  while (value > 0) {
    value -= 1
    result = String.fromCharCode(65 + (value % 26)) + result
    value = Math.floor(value / 26)
  }
  return result
}

function rangeToReference(range: SpreadsheetInterchangeRange): string {
  return `${columnIndexToLetters(range.startColumn)}${range.startRow + 1}:${columnIndexToLetters(range.endColumn)}${range.endRow + 1}`
}

interface WorksheetDataValidationCollection {
  add(address: string, validation: DataValidation): void
}

function listFormulaForExcel(formula: string | undefined): string | undefined {
  if (!formula) return undefined
  if (formula.startsWith('=')) return formula
  try {
    const values = JSON.parse(formula) as unknown
    if (!Array.isArray(values) || !values.every((value) => typeof value === 'string')) {
      return undefined
    }
    return `"${values.join(',').replaceAll('"', '""')}"`
  } catch {
    return `"${formula.replaceAll('"', '""')}"`
  }
}

function excelDateFormula(formula: string | undefined): Date | undefined {
  if (!formula) return undefined
  const serial = Number(formula)
  // ExcelJS 4.4 writes date-validation formulas using its 1900 epoch,
  // regardless of workbookPr.date1904. This Date is a library transport value,
  // not the displayed date: its inverse conversion must emit the original
  // workbook-relative serial unchanged for either date system.
  return Number.isFinite(serial)
    ? new Date(EXCEL_EPOCH_1900 + serial * MILLISECONDS_PER_DAY)
    : undefined
}

function toExcelDataValidation(
  rule: SpreadsheetInterchangeDataValidationRule,
  sheetName: string,
  warnings: Set<string>,
): DataValidation | undefined {
  if (rule.type === 'checkbox') {
    warnings.add(`工作表“${sheetName}”的复选框已按当前布尔值导出；XLSX 中不保留可点击复选框交互。`)
    return undefined
  }
  const type = rule.type === 'listMultiple' ? 'list' : rule.type
  if (rule.type === 'listMultiple') {
    warnings.add(`工作表“${sheetName}”的多选下拉已降级为 Excel 单选下拉；当前已选文本保持不变。`)
  }
  const first =
    type === 'list'
      ? listFormulaForExcel(rule.formula1)
      : type === 'date'
        ? excelDateFormula(rule.formula1)
        : rule.formula1
  const second =
    type === 'list'
      ? undefined
      : type === 'date'
        ? excelDateFormula(rule.formula2)
        : rule.formula2
  if (type === 'list' && typeof first === 'string' && first.length > 255) {
    warnings.add(`工作表“${sheetName}”存在超过 Excel 255 字符限制的固定下拉选项，已保留当前值但未导出下拉规则。`)
    return undefined
  }
  if (type === 'list' && first === undefined) {
    warnings.add(`工作表“${sheetName}”存在无法转换的下拉规则，已保留当前值但未导出下拉交互。`)
    return undefined
  }
  const errorStyles: Record<0 | 1 | 2, string> = {
    0: 'information',
    1: 'stop',
    2: 'warning',
  }
  return {
    type,
    formulae: [first, second].filter((value) => value !== undefined),
    ...(typeof rule.allowBlank === 'boolean' ? { allowBlank: rule.allowBlank } : {}),
    ...(rule.operator ? { operator: rule.operator } : {}),
    ...(typeof rule.showErrorMessage === 'boolean'
      ? { showErrorMessage: rule.showErrorMessage }
      : {}),
    ...(rule.error ? { error: rule.error } : {}),
    ...(rule.errorStyle === undefined
      ? {}
      : { errorStyle: errorStyles[rule.errorStyle] }),
    ...(rule.errorTitle ? { errorTitle: rule.errorTitle } : {}),
    ...(typeof rule.showInputMessage === 'boolean'
      ? { showInputMessage: rule.showInputMessage }
      : {}),
    ...(rule.prompt ? { prompt: rule.prompt } : {}),
    ...(rule.promptTitle ? { promptTitle: rule.promptTitle } : {}),
  }
}

function applyDataValidations(
  target: Worksheet,
  rules: readonly SpreadsheetInterchangeDataValidationRule[] | undefined,
  sheetName: string,
  warnings: Set<string>,
): void {
  const collection = (target as unknown as {
    dataValidations: WorksheetDataValidationCollection
  }).dataValidations
  for (const rule of rules ?? []) {
    const validation = toExcelDataValidation(rule, sheetName, warnings)
    if (!validation) continue
    for (const range of rule.ranges) {
      collection.add(rangeToReference(range), validation)
    }
  }
}

function escapeXmlAttribute(value: string | number): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function serializeFilterCriteria(
  criteria: CollaborativeSpreadsheetFilterColumn,
): { xml?: string; warning?: string } {
  const kinds = [criteria.filters, criteria.customFilters, criteria.colorFilters]
    .filter((value) => value !== undefined).length
  const multipleWarning = kinds > 1
    ? '同一列同时存在多种筛选条件，XLSX 仅保留其中一种。'
    : undefined

  if (criteria.filters) {
    const blank = criteria.filters.blank ? ' blank="1"' : ''
    const values = (criteria.filters.filters ?? [])
      .map((value) => `<filter val="${escapeXmlAttribute(value)}"/>`)
      .join('')
    return { xml: `<filters${blank}>${values}</filters>`, warning: multipleWarning }
  }
  if (criteria.customFilters) {
    const and = criteria.customFilters.and === 1 ? ' and="1"' : ''
    const values = criteria.customFilters.customFilters
      .slice(0, 2)
      .map((item) => {
        const operator = item.operator
          ? ` operator="${escapeXmlAttribute(item.operator)}"`
          : ''
        return `<customFilter${operator} val="${escapeXmlAttribute(item.val)}"/>`
      })
      .join('')
    return {
      xml: values ? `<customFilters${and}>${values}</customFilters>` : undefined,
      warning: multipleWarning,
    }
  }
  if (criteria.colorFilters) {
    return { warning: '颜色筛选依赖 Excel 样式索引，当前版本未导出该筛选条件。' }
  }
  return {}
}

function createAutoFilterXml(
  filter: SpreadsheetInterchangeSharedFilter,
  sheetName: string,
  warnings: Set<string>,
): string {
  const reference = rangeToReference(filter.range)
  const columns = filter.columns.flatMap((entry) => {
    if (
      entry.column < filter.range.startColumn ||
      entry.column > filter.range.endColumn
    ) {
      warnings.add(`工作表“${sheetName}”存在超出筛选范围的条件，已跳过。`)
      return []
    }
    const serialized = serializeFilterCriteria(entry.criteria)
    if (serialized.warning) {
      warnings.add(`工作表“${sheetName}”：${serialized.warning}`)
    }
    return serialized.xml
      ? [`<filterColumn colId="${entry.column - filter.range.startColumn}">${serialized.xml}</filterColumn>`]
      : []
  }).join('')
  return columns
    ? `<autoFilter ref="${reference}">${columns}</autoFilter>`
    : `<autoFilter ref="${reference}"/>`
}

async function patchAutoFilters(
  data: Uint8Array,
  patches: Array<{ worksheetId: number; xml: string }>,
): Promise<Uint8Array> {
  if (patches.length === 0) return data
  const zip = await JSZip.loadAsync(data)
  for (const patch of patches) {
    const path = `xl/worksheets/sheet${patch.worksheetId}.xml`
    const file = zip.file(path)
    const source = await file?.async('string')
    if (!source) continue
    const current = /<autoFilter\b[^>]*?(?:\/>|>[\s\S]*?<\/autoFilter>)/u
    const next = current.test(source)
      ? source.replace(current, patch.xml)
      : source.replace('</worksheet>', `${patch.xml}</worksheet>`)
    zip.file(path, next)
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

function applyInterchangeFeatures(
  target: Worksheet,
  features: SpreadsheetInterchangeSheetFeatures | undefined,
): void {
  for (const entry of features?.notes ?? []) {
    target.getCell(entry.row + 1, entry.column + 1).note = entry.note.content
  }
  if (features?.sharedFilter) {
    target.autoFilter = rangeToReference(features.sharedFilter.range)
  }
}

type ExcelImageExtension = 'gif' | 'jpeg' | 'png'

interface PreparedSpreadsheetImage {
  bytes: Uint8Array
  extension: ExcelImageExtension
}

function imageExtension(contentType: string): ExcelImageExtension | undefined {
  const normalized = contentType.trim().toLowerCase()
  if (normalized === 'image/png') return 'png'
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return 'jpeg'
  if (normalized === 'image/gif') return 'gif'
  return undefined
}

function readEmbeddedImage(source: string): PreparedSpreadsheetImage | undefined {
  const match = /^data:(image\/(?:png|jpeg|jpg|gif));base64,([a-z\d+/=\s]+)$/iu.exec(
    source,
  )
  const extension = match?.[1] ? imageExtension(match[1]) : undefined
  if (!extension || !match?.[2]) return undefined
  const bytes = new Uint8Array(
    Buffer.from(match[2].replaceAll(/\s/gu, ''), 'base64'),
  )
  return bytes.byteLength > 0 ? { bytes, extension } : undefined
}

async function prepareSpreadsheetImage(
  source: string,
  options: SpreadsheetExportOptions,
): Promise<PreparedSpreadsheetImage> {
  const embedded = readEmbeddedImage(source)
  if (embedded) return embedded

  const resolved = await options.resolveImage?.(source)
  const extension = resolved
    ? imageExtension(resolved.contentType)
    : undefined
  if (!resolved || !extension || resolved.bytes.byteLength === 0) {
    throw new SpreadsheetExportError(
      'XLSX_EXPORT_IMAGE_UNSUPPORTED',
      '表格中存在无法读取或暂不支持导出的图片。',
    )
  }

  return {
    bytes: new Uint8Array(resolved.bytes),
    extension,
  }
}

function positiveDimension(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback
}

function worksheetRowHeight(
  source: Partial<IWorksheetData>,
  row: number,
): number {
  const data = source.rowData?.[row]
  return positiveDimension(
    data?.ia !== 0 ? data?.ah : undefined,
    positiveDimension(data?.h, positiveDimension(
      source.defaultRowHeight,
      DEFAULT_CELL_IMAGE_ROW_HEIGHT,
    )),
  )
}

function worksheetColumnWidth(
  source: Partial<IWorksheetData>,
  column: number,
): number {
  return positiveDimension(
    source.columnData?.[column]?.w,
    positiveDimension(source.defaultColumnWidth, DEFAULT_CELL_IMAGE_COLUMN_WIDTH),
  )
}

function cellImageDrawings(cell: ICellData): IDocDrawingBase[] {
  return [...new Set(cell.p?.drawingsOrder ?? [])].flatMap((id) => {
    const drawing = cell.p?.drawings?.[id]
    return drawing?.drawingType === 0 ? [drawing] : []
  })
}

type AddSpreadsheetImage = (source: string) => Promise<number>

function createSpreadsheetImageWriter(
  workbook: ExcelJS.Workbook,
  options: SpreadsheetExportOptions,
): AddSpreadsheetImage {
  const imageIds = new Map<string, number>()
  return async (source) => {
    const existing = imageIds.get(source)
    if (existing !== undefined) return existing
    const prepared = await prepareSpreadsheetImage(source, options)
    const imageBuffer = new Uint8Array(prepared.bytes.byteLength)
    imageBuffer.set(prepared.bytes)
    const imageId = workbook.addImage({
      buffer: imageBuffer.buffer,
      extension: prepared.extension,
    })
    imageIds.set(source, imageId)
    return imageId
  }
}

function cellImageAnchor(
  source: Partial<IWorksheetData>,
  range: SpreadsheetInterchangeRange,
  left: number,
  top: number,
): ExcelJS.IAnchor {
  let row = range.startRow
  let column = range.startColumn
  while (
    column < range.endColumn && left >= worksheetColumnWidth(source, column)
  ) {
    left -= worksheetColumnWidth(source, column)
    column += 1
  }
  while (row < range.endRow && top >= worksheetRowHeight(source, row)) {
    top -= worksheetRowHeight(source, row)
    row += 1
  }
  // ExcelJS's fractional-cell anchors do not use pixel-to-EMU offsets for
  // custom row/column sizes. Specify DrawingML offsets explicitly instead.
  return {
    col: column,
    row,
    nativeCol: column,
    nativeRow: row,
    nativeColOff: Math.round(left * EMUS_PER_PIXEL),
    nativeRowOff: Math.round(top * EMUS_PER_PIXEL),
  }
}

async function applyCellImages(
  target: Worksheet,
  source: Partial<IWorksheetData>,
  workbook: IWorkbookData,
  addImage: AddSpreadsheetImage,
  warnings: Set<string>,
): Promise<void> {
  for (const [rowKey, cells] of Object.entries(source.cellData ?? {})) {
    const row = Number(rowKey)
    if (!Number.isSafeInteger(row) || row < 0 || !cells) continue
    for (const [columnKey, cell] of Object.entries<ICellData | null>(cells)) {
      const column = Number(columnKey)
      if (!Number.isSafeInteger(column) || column < 0 || !cell || cell.f) continue
      const drawings = cellImageDrawings(cell)
      if (drawings.length === 0) continue
      const range = source.mergeData?.find((merge) =>
        row >= merge.startRow && row <= merge.endRow &&
        column >= merge.startColumn && column <= merge.endColumn,
      ) ?? { startRow: row, endRow: row, startColumn: column, endColumn: column }
      // Covered merge cells retain data in the model but are not displayed.
      if (row !== range.startRow || column !== range.startColumn) continue
      if (!source.defaultRowHeight) {
        target.properties.defaultRowHeight = pixelsToPoints(DEFAULT_CELL_IMAGE_ROW_HEIGHT)
      }
      if (!source.defaultColumnWidth) {
        target.properties.defaultColWidth = pixelsToExcelColumnWidth(DEFAULT_CELL_IMAGE_COLUMN_WIDTH)
      }
      let cellWidth = 0
      let cellHeight = 0
      for (let index = range.startColumn; index <= range.endColumn; index++) {
        cellWidth += worksheetColumnWidth(source, index)
      }
      for (let index = range.startRow; index <= range.endRow; index++) {
        cellHeight += worksheetRowHeight(source, index)
      }
      const style = resolveCellStyle(cell, workbook)
      const padding = (value: number | undefined, dimension: number): number =>
        Math.min(
          typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 2,
          Math.max(0, (dimension - 1) / 2),
        )
      const leftPadding = padding(style?.pd?.l, cellWidth)
      const rightPadding = padding(style?.pd?.r, cellWidth)
      const topPadding = padding(style?.pd?.t, cellHeight)
      const bottomPadding = padding(style?.pd?.b, cellHeight)
      const availableWidth = cellWidth - leftPadding - rightPadding
      const availableHeight = cellHeight - topPadding - bottomPadding
      for (const drawing of drawings) {
        const imageSource = (drawing as IDocDrawingBase & { source?: unknown }).source
        if (typeof imageSource !== 'string' || !imageSource) {
          throw new SpreadsheetExportError(
            'XLSX_EXPORT_IMAGE_UNSUPPORTED',
            '表格中存在无法读取或暂不支持导出的图片。',
          )
        }
        const originalWidth = positiveDimension(
          drawing.docTransform?.size?.width,
          positiveDimension(drawing.transform?.width, availableWidth),
        )
        const originalHeight = positiveDimension(
          drawing.docTransform?.size?.height,
          positiveDimension(drawing.transform?.height, availableHeight),
        )
        const scale = Math.min(
          availableWidth / originalWidth,
          availableHeight / originalHeight,
        )
        const width = originalWidth * scale
        const height = originalHeight * scale
        const remainingWidth = availableWidth - width
        const remainingHeight = availableHeight - height
        // Match native image alignment: unspecified is left/bottom.
        const left = leftPadding + (
          style?.ht === 3 ? remainingWidth : style?.ht === 2 ? remainingWidth / 2 : 0
        )
        const top = topPadding + (
          style?.vt === 1 ? 0 : style?.vt === 2 ? remainingHeight / 2 : remainingHeight
        )
        target.addImage(await addImage(imageSource), {
          editAs: 'oneCell',
          tl: cellImageAnchor(source, range, left, top),
          ext: { width, height },
        })
        warnings.add('单元格图片已导出为定位在原单元格内的浮动图片；导出文件中不再保留单元格图片类型。')
        const angle = drawing.docTransform?.angle ?? drawing.transform?.angle
        if (angle && angle % 360 !== 0) {
          warnings.add('浮动图片已导出；当前 XLSX 导出暂不保留图片旋转角度。')
        }
      }
    }
  }
}

async function applyInterchangeImages(
  target: Worksheet,
  source: Partial<IWorksheetData>,
  images: readonly SpreadsheetInterchangeImage[] | undefined,
  addImage: AddSpreadsheetImage,
  warnings: Set<string>,
): Promise<void> {
  for (const image of images ?? []) {
    const imageId = await addImage(image.source)
    const columnWidth = positiveDimension(
      source.columnData?.[image.from.column]?.w,
      positiveDimension(source.defaultColumnWidth, 73),
    )
    const rowHeight = positiveDimension(
      source.rowData?.[image.from.row]?.h,
      positiveDimension(source.defaultRowHeight, 20),
    )
    target.addImage(imageId, {
      editAs: 'oneCell',
      tl: {
        col:
          image.from.column +
          Math.max(0, image.from.columnOffset) / columnWidth,
        row:
          image.from.row + Math.max(0, image.from.rowOffset) / rowHeight,
      },
      ext: { width: image.width, height: image.height },
    })
    if (image.angle && image.angle % 360 !== 0) {
      warnings.add('浮动图片已导出；当前 XLSX 导出暂不保留图片旋转角度。')
    }
  }
}

export async function exportWorkbookToXlsxWithFeatures(
  workbook: IWorkbookData,
  features: SpreadsheetInterchangeFeatures = { sheets: {} },
  options: SpreadsheetExportOptions = {},
): Promise<SpreadsheetExportResult> {
  const target = new ExcelJS.Workbook()
  target.properties.date1904 = workbook.dateSystem === 'date1904'
  target.creator = 'CebOffice'
  target.created = new Date()
  target.calcProperties.fullCalcOnLoad = true
  const usedNames = new Set<string>()
  const visibleSheetIds = workbook.sheetOrder.filter(
    (sheetId) => workbook.sheets[sheetId]?.hidden !== 1,
  )
  const warnings = new Set<string>()
  const addImage = createSpreadsheetImageWriter(target, options)
  const filterPatches: Array<{ worksheetId: number; xml: string }> = []

  for (let index = 0; index < workbook.sheetOrder.length; index += 1) {
    const sheetId = workbook.sheetOrder[index]
    if (!sheetId) continue
    const source = workbook.sheets[sheetId]
    if (!source) continue
    const name = uniqueWorksheetName(source.name, index + 1, usedNames)
    const worksheet = target.addWorksheet(name, {
      state:
        source.hidden === 1 && visibleSheetIds.length > 0
          ? 'hidden'
          : 'visible',
    })
    populateWorksheet(worksheet, source, workbook)
    const sheetFeatures = features.sheets[sheetId]
    applyInterchangeFeatures(worksheet, sheetFeatures)
    applyDataValidations(
      worksheet,
      sheetFeatures?.dataValidations,
      source.name ?? name,
      warnings,
    )
    await applyInterchangeImages(
      worksheet,
      source,
      sheetFeatures?.images,
      addImage,
      warnings,
    )
    await applyCellImages(worksheet, source, workbook, addImage, warnings)
    if (sheetFeatures?.sharedFilter) {
      filterPatches.push({
        worksheetId: worksheet.id,
        xml: createAutoFilterXml(sheetFeatures.sharedFilter, source.name ?? name, warnings),
      })
    }
    if (sheetFeatures?.notes?.length) {
      warnings.add('批注正文已导出；协同作者、时间和批注框尺寸无法无损写入 XLSX。')
    }
  }

  if (target.worksheets.length === 0) {
    throw new SpreadsheetExportError(
      'XLSX_EXPORT_CONTENT_EMPTY',
      '文档中没有可导出的工作表。',
    )
  }

  try {
    const data = await target.xlsx.writeBuffer()
    const bytes = new Uint8Array(data as unknown as ArrayBuffer)
    return {
      data: await patchAutoFilters(bytes, filterPatches),
      warnings: [...warnings],
    }
  } catch {
    throw new SpreadsheetExportError(
      'XLSX_EXPORT_FAILED',
      '生成 XLSX 文件失败。',
    )
  }
}

export async function exportWorkbookToXlsx(
  workbook: IWorkbookData,
  options: SpreadsheetExportOptions = {},
): Promise<Uint8Array> {
  return (
    await exportWorkbookToXlsxWithFeatures(workbook, { sheets: {} }, options)
  ).data
}

export function createSpreadsheetExporter(
  persistence: Pick<CollaborationPersistence, 'load'>,
): SpreadsheetExporter {
  return {
    async exportXlsx(collaborationKey, options) {
      const update = await persistence.load(collaborationKey)
      if (!update) {
        throw new SpreadsheetExportError(
          'XLSX_EXPORT_CONTENT_EMPTY',
          '文档尚未初始化，暂时无法导出。',
        )
      }

      const decoded = decodeCollaborativeWorkbookUpdateWithFeatures(
        update,
        options?.readAccess,
      )
      return exportWorkbookToXlsxWithFeatures(
        decoded.workbook,
        decoded.features,
        options,
      )
    },
  }
}
