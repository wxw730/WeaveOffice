import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'

import type {
  BooleanNumber,
  BaselineOffset,
  BorderStyleTypes,
  CellValueType,
  DateSystem,
  HorizontalAlign,
  LocaleType,
  TextDecoration,
  VerticalAlign,
  WrapStrategy,
  IBorderData,
  IBorderStyleData,
  ICellData,
  IColumnData,
  IDocDrawingBase,
  IDocumentData,
  IRange,
  IRowData,
  IStyleData,
  ITextStyle,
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
  type Image,
  type IAnchor,
  type RichText,
  type Style,
  type Workbook,
  type Worksheet,
} from 'exceljs'
import JSZip from 'jszip'
import {
  createDocumentFileSource,
  DOCUMENT_CUSTOM_BLOCK_TOKEN,
  OfficeConversionError,
  MAX_XLSX_FILE_SIZE_BYTES,
  DEFAULT_OFFICE_CONVERSION_LIMITS,
  type OfficeConversionLimits,
  type CollaborativeSpreadsheetFilterColumn,
  type SpreadsheetInterchangeFeatures,
  type SpreadsheetInterchangeImage,
  type SpreadsheetInterchangeDataValidationRule,
  type SpreadsheetInterchangeSheetFeatures,
  type SpreadsheetInterchangeSharedFilter,
} from '@weaveoffice/shared'
import { parseWpsImageFormula, readWpsCellImages, type WpsCellImageReference } from './wps-cell-images.js'

export { MAX_XLSX_FILE_SIZE_BYTES, XLSX_MIME_TYPE } from '@weaveoffice/shared'

const EXCEL_MAX_COLUMNS = 16_384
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
const BASELINE_SUBSCRIPT = 2 as BaselineOffset
const BASELINE_SUPERSCRIPT = 3 as BaselineOffset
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
const DATE_SYSTEM_1900 = 'date1900' as DateSystem
const DATE_SYSTEM_1904 = 'date1904' as DateSystem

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
  imageFiles: SpreadsheetImportedImageFile[]
  stats: SpreadsheetImportStats
  warnings: string[]
}

export interface SpreadsheetImportedImageFile {
  body: Uint8Array
  contentType: 'image/gif' | 'image/jpeg' | 'image/png'
  extension: 'gif' | 'jpeg' | 'png'
  fileId: string
  originalName: string
}

export interface ImportXlsxOptions {
  fileName: string
  workbookId?: string
  title?: string
  limits?: OfficeConversionLimits
}

export interface SpreadsheetImporter {
  /** Optional for existing injected XLSX-only importers. */
  importXls?(
    data: Uint8Array,
    options: ImportXlsxOptions,
  ): Promise<SpreadsheetImportResult>
  importXlsx(
    data: Uint8Array,
    options: ImportXlsxOptions,
  ): Promise<SpreadsheetImportResult>
}

interface CellPosition {
  row: number
  column: number
}

interface ImportedCellImage extends WpsCellImageReference {
  file: SpreadsheetImportedImageFile
}

interface WpsImageResolver {
  resolve(formula: string): ImportedCellImage | undefined
}

interface WorksheetModelWithRows {
  rows?: Array<{ cells: Array<{ address: string }> }>
}

interface ExcelExtendedColor extends Partial<Color> {
  auto?: boolean
  indexed?: number
  tint?: number
}

interface ExcelImageRange {
  br?: IAnchor
  ext?: { height: number; width: number }
  tl: IAnchor
}

interface WorkbookModelWithThemes {
  themes?: Record<string, string> | string[]
}

interface WorksheetColumnStylePlan {
  columnStyles: Map<number, IStyleData>
  defaultStyle?: IStyleData
  lastRelevantColumn: number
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
const DEFAULT_EXCEL_FONT_SIZE_POINTS = 11
const AUTO_HEIGHT_HORIZONTAL_PADDING = 8
const AUTO_HEIGHT_VERTICAL_PADDING = 4
const AUTO_HEIGHT_LINE_HEIGHT_RATIO = 1.2
const SUPPORTED_CUSTOM_FILTER_OPERATORS = new Set([
  'equal',
  'greaterThan',
  'greaterThanOrEqual',
  'lessThan',
  'lessThanOrEqual',
  'notEqual',
])

const THEME_COLOR_NAMES = [
  'lt1',
  'dk1',
  'lt2',
  'dk2',
  'accent1',
  'accent2',
  'accent3',
  'accent4',
  'accent5',
  'accent6',
  'hlink',
  'folHlink',
] as const

// ECMA-376 default indexed palette. Indices 64 and 65 represent automatic
// foreground/background colors and deliberately have no fixed RGB value.
const INDEXED_COLORS = [
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
] as const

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

function assertImportableFile(data: Uint8Array, fileName: string, maximumBytes = MAX_XLSX_FILE_SIZE_BYTES): void {
  if (data.byteLength > maximumBytes) {
    throw new SpreadsheetImportError(
      'XLSX_FILE_TOO_LARGE',
      `XLSX 文件不能超过 ${Math.floor(maximumBytes / 1024 / 1024)} MB。`,
    )
  }

  if (!fileName.toLowerCase().endsWith('.xlsx') || !isZipFile(data)) {
    throw new SpreadsheetImportError(
      'XLSX_FILE_INVALID',
      '请选择有效的 .xlsx 文件。',
    )
  }
}

function normalizeRgb(value: string | undefined): string | undefined {
  const rgb = value?.trim()
  return rgb && /^[\da-f]{6}$/iu.test(rgb)
    ? `#${rgb.toUpperCase()}`
    : undefined
}

function parseThemeColors(workbook: Workbook): Map<number, string> {
  const themes = (workbook.model as unknown as WorkbookModelWithThemes).themes
  const themeXml = themes
    ? Object.values(themes).find((value) => typeof value === 'string')
    : undefined
  const colors = new Map<number, string>()
  if (!themeXml) return colors

  const colorScheme = /<(?:[\w-]+:)?clrScheme\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?clrScheme>/u.exec(themeXml)?.[1]
  if (!colorScheme) return colors

  THEME_COLOR_NAMES.forEach((name, index) => {
    const entry = new RegExp(
      `<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${name}>`,
      'u',
    ).exec(colorScheme)?.[1]
    const value = entry
      ? /<(?:[\w-]+:)?srgbClr\b[^>]*\bval=["']([\da-f]{6})["']/iu.exec(entry)?.[1]
        ?? /<(?:[\w-]+:)?sysClr\b[^>]*\blastClr=["']([\da-f]{6})["']/iu.exec(entry)?.[1]
      : undefined
    const rgb = normalizeRgb(value)
    if (rgb) colors.set(index, rgb)
  })
  return colors
}

function applyTint(rgb: string, tint: number | undefined): string {
  if (!Number.isFinite(tint) || tint === 0) return rgb
  const amount = Math.max(-1, Math.min(1, tint ?? 0))
  const channels = [1, 3, 5].map((offset) =>
    Number.parseInt(rgb.slice(offset, offset + 2), 16),
  )
  return `#${channels.map((channel) => {
    const adjusted = amount < 0
      ? channel * (1 + amount)
      : channel + (255 - channel) * amount
    return Math.round(adjusted).toString(16).padStart(2, '0')
  }).join('').toUpperCase()}`
}

function colorToRgb(
  color: ExcelExtendedColor | undefined,
  themeColors: ReadonlyMap<number, string>,
): string | undefined {
  const argb = color?.argb?.trim()
  let rgb = argb && /^[\da-f]{6}([\da-f]{2})?$/iu.test(argb)
    ? `#${argb.slice(-6).toUpperCase()}`
    : undefined

  if (!rgb && Number.isSafeInteger(color?.theme)) {
    rgb = themeColors.get(Number(color?.theme))
  }
  if (!rgb && Number.isSafeInteger(color?.indexed)) {
    rgb = normalizeRgb(INDEXED_COLORS[Number(color?.indexed)])
  }
  return rgb ? applyTint(rgb, color?.tint) : undefined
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

function mapBorder(
  border: Partial<Border> | undefined,
  themeColors: ReadonlyMap<number, string>,
): IBorderStyleData | undefined {
  const style = mapBorderStyle(border?.style)

  return style === undefined
    ? undefined
    : {
        s: style,
        cl: {
          rgb: colorToRgb(border?.color as ExcelExtendedColor, themeColors)
            ?? '#000000',
        },
      }
}

function mapBorders(
  source: Pick<Partial<Style>, 'border'>,
  themeColors: ReadonlyMap<number, string>,
): IBorderData | undefined {
  const top = mapBorder(source.border?.top, themeColors)
  const right = mapBorder(source.border?.right, themeColors)
  const bottom = mapBorder(source.border?.bottom, themeColors)
  const left = mapBorder(source.border?.left, themeColors)

  return top || right || bottom || left
    ? { t: top, r: right, b: bottom, l: left }
    : undefined
}

function mapFont(
  style: IStyleData,
  font: Partial<Font>,
  themeColors: ReadonlyMap<number, string>,
): void {
  const fontColor = colorToRgb(
    font.color as ExcelExtendedColor,
    themeColors,
  )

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
  if (font.vertAlign === 'subscript') style.va = BASELINE_SUBSCRIPT
  else if (font.vertAlign === 'superscript') {
    style.va = BASELINE_SUPERSCRIPT
  }
}

function mapExcelStyle(
  sourceStyle: Partial<Style> | undefined,
  themeColors: ReadonlyMap<number, string>,
): IStyleData | undefined {
  const source = sourceStyle ?? {}
  const style: IStyleData = {}
  const alignment = source.alignment ?? {}
  const horizontal = mapHorizontalAlignment(alignment)
  const vertical = mapVerticalAlignment(alignment)
  const borders = mapBorders(source, themeColors)

  mapFont(style, source.font ?? {}, themeColors)
  if (source.numFmt && source.numFmt !== 'General') {
    style.n = { pattern: source.numFmt }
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

  const fill = source.fill
  if (fill?.type === 'pattern' && fill.pattern === 'solid') {
    const background = colorToRgb(
      (fill.fgColor ?? fill.bgColor) as ExcelExtendedColor,
      themeColors,
    )
    if (background) style.bg = { rgb: background }
  }

  return Object.keys(style).length > 0 ? style : undefined
}

function mapCellStyle(
  cell: Cell,
  themeColors: ReadonlyMap<number, string>,
): IStyleData | undefined {
  return mapExcelStyle(cell, themeColors)
}

function styleKey(style: IStyleData | undefined): string {
  return style === undefined ? '' : JSON.stringify(style)
}

function createWorksheetColumnStylePlan(
  worksheet: Worksheet,
  minimumColumnCount: number,
  themeColors: ReadonlyMap<number, string>,
): WorksheetColumnStylePlan {
  // ExcelJS represents a valid worksheet without a <cols> node as null at
  // runtime, even though its public TypeScript declaration says Column[].
  // Empty worksheets commonly use this representation.
  const columns = worksheet.columns ?? []
  const declaredColumnCount = columns.length
  const consideredColumnCount = Math.max(
    minimumColumnCount,
    declaredColumnCount,
  )
  const styles = Array.from(
    { length: consideredColumnCount },
    (_, index) => {
      const column = columns[index]
      return column ? mapExcelStyle(column.style, themeColors) : undefined
    },
  )
  const styleCounts = new Map<string, { count: number; style?: IStyleData }>()

  for (const style of styles) {
    const key = styleKey(style)
    const current = styleCounts.get(key)
    if (current) {
      current.count += 1
    } else {
      styleCounts.set(key, { count: 1, style })
    }
  }

  // A non-empty worksheet default is safe only when every represented Excel
  // column has a mappable style. Otherwise an unstyled column could not clear
  // that default through Univer's column-style composition.
  const hasUnstyledColumn = styleCounts.has('')
  const defaultStyle = hasUnstyledColumn
    ? undefined
    : [...styleCounts.values()].sort((left, right) => right.count - left.count)[0]
        ?.style
  const defaultStyleKey = styleKey(defaultStyle)
  const columnStyles = new Map<number, IStyleData>()
  let lastRelevantColumn = -1
  const defaultColumnWidth = worksheet.properties.defaultColWidth

  for (let index = 0; index < consideredColumnCount; index += 1) {
    const style = styles[index]
    const column = columns[index]
    const hasDimensions = Boolean(
      column && (
        column.hidden ||
        (
          column.width !== undefined &&
          (
            defaultColumnWidth === undefined ||
            Math.abs(column.width - defaultColumnWidth) > Number.EPSILON
          )
        )
      ),
    )

    if (style && styleKey(style) !== defaultStyleKey) {
      columnStyles.set(index, style)
      lastRelevantColumn = index
    }
    if (hasDimensions) lastRelevantColumn = index
  }

  // Excel often serializes a workbook-wide column style as 1:XFD. Once that
  // style becomes Univer's worksheet default, it must not force the logical
  // worksheet to contain all 16,384 columns.
  if (
    declaredColumnCount !== EXCEL_MAX_COLUMNS &&
    declaredColumnCount > 0
  ) {
    lastRelevantColumn = Math.max(lastRelevantColumn, declaredColumnCount - 1)
  }

  return { columnStyles, defaultStyle, lastRelevantColumn }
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

function createCellTextStyle(style: IStyleData | undefined): ITextStyle {
  const textStyle: ITextStyle = {
    fs: style?.fs ?? DEFAULT_EXCEL_FONT_SIZE_POINTS,
  }

  if (style?.ff) textStyle.ff = style.ff
  if (style?.it !== undefined && style.it !== null) textStyle.it = style.it
  if (style?.bl !== undefined && style.bl !== null) textStyle.bl = style.bl
  if (style?.ul) textStyle.ul = style.ul
  if (style?.st) textStyle.st = style.st
  if (style?.ol) textStyle.ol = style.ol
  if (style?.cl) textStyle.cl = style.cl
  if (style?.va !== undefined && style.va !== null) textStyle.va = style.va

  return textStyle
}

function createRichTextRunStyle(
  cellStyle: IStyleData | undefined,
  font: Partial<Font> | undefined,
  themeColors: ReadonlyMap<number, string>,
): ITextStyle {
  const textStyle = createCellTextStyle(cellStyle)
  if (!font) return textStyle

  if (font.name) textStyle.ff = font.name
  if (typeof font.size === 'number' && font.size > 0) textStyle.fs = font.size
  if (typeof font.bold === 'boolean') {
    textStyle.bl = font.bold ? BOOLEAN_TRUE : BOOLEAN_FALSE
  }
  if (typeof font.italic === 'boolean') {
    textStyle.it = font.italic ? BOOLEAN_TRUE : BOOLEAN_FALSE
  }
  if (typeof font.strike === 'boolean') {
    textStyle.st = { s: font.strike ? BOOLEAN_TRUE : BOOLEAN_FALSE }
  }
  if (font.underline !== undefined) {
    const underlined = font.underline !== false && font.underline !== 'none'
    textStyle.ul = {
      s: underlined ? BOOLEAN_TRUE : BOOLEAN_FALSE,
      ...(underlined
        ? {
            t:
              font.underline === 'double' ||
              font.underline === 'doubleAccounting'
                ? TEXT_DOUBLE
                : TEXT_SINGLE,
          }
        : {}),
    }
  }
  if (font.vertAlign === 'subscript') textStyle.va = BASELINE_SUBSCRIPT
  else if (font.vertAlign === 'superscript') {
    textStyle.va = BASELINE_SUPERSCRIPT
  }

  const fontColor = colorToRgb(
    font.color as ExcelExtendedColor,
    themeColors,
  )
  if (fontColor) textStyle.cl = { rgb: fontColor }

  return textStyle
}

function normalizeCellDocumentText(value: string): string {
  return value.replace(/\r\n?/gu, '\n').replaceAll('\n', '\r')
}

function createCellDocument(
  content: string,
  textRuns: NonNullable<NonNullable<IDocumentData['body']>['textRuns']>,
): IDocumentData {
  const paragraphs = Array.from(content.matchAll(/\r/gu), (match) => ({
    startIndex: match.index,
    paragraphId: randomUUID(),
  }))
  paragraphs.push({
    startIndex: content.length,
    paragraphId: randomUUID(),
  })

  return {
    id: 'd',
    body: {
      dataStream: `${content}\r\n`,
      textRuns,
      paragraphs,
      sectionBreaks: [
        { startIndex: content.length + 1, sectionId: randomUUID() },
      ],
    },
    documentStyle: {},
    drawings: {},
    drawingsOrder: [],
  }
}

function createCellImageDocument(image: ImportedCellImage, width: number, height: number): IDocumentData {
  const document = createCellDocument(DOCUMENT_CUSTOM_BLOCK_TOKEN, [])
  const drawingId = randomUUID()
  const scale = Math.min(Math.max(1, width - 4) / image.width, Math.max(1, height - 4) / image.height)
  const size = { width: image.width * scale, height: image.height * scale }
  const drawing: IDocDrawingBase & { imageSourceType: 'UUID'; source: string } = {
    unitId: document.id, subUnitId: document.id, drawingId, drawingType: 0,
    imageSourceType: 'UUID', source: createDocumentFileSource(image.file.fileId, image.file.extension),
    transform: size,
    docTransform: { size, positionH: { relativeFrom: 0, posOffset: 0 }, positionV: { relativeFrom: 0, posOffset: 0 }, angle: 0 },
    layoutType: 0, behindDoc: BOOLEAN_FALSE, title: '', description: '',
  }
  document.body!.customBlocks = [{ startIndex: 0, blockId: drawingId }]
  document.drawings = { [drawingId]: drawing }
  document.drawingsOrder = [drawingId]
  // Univer's native cell-image interceptor updates pageSize in place while
  // fitting the image. Keep this object present and JSON-safe in the snapshot;
  // the renderer supplies its own unbounded page dimensions at runtime.
  document.documentStyle = {
    pageSize: { width: size.width, height: size.height },
    marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0,
  }
  return document
}

function createRichTextCellDocument(
  richText: readonly RichText[],
  style: IStyleData | undefined,
  themeColors: ReadonlyMap<number, string>,
): IDocumentData | undefined {
  let content = ''
  const textRuns: NonNullable<NonNullable<IDocumentData['body']>['textRuns']> = []

  for (const run of richText) {
    const text = normalizeCellDocumentText(run.text)
    if (text.length === 0) continue
    const start = content.length
    content += text
    const textStyle = createRichTextRunStyle(style, run.font, themeColors)
    const previous = textRuns.at(-1)
    if (
      previous &&
      previous.ed === start &&
      JSON.stringify(previous.ts) === JSON.stringify(textStyle)
    ) {
      previous.ed = content.length
    } else {
      textRuns.push({ st: start, ed: content.length, ts: textStyle })
    }
  }

  return content.length > 0 ? createCellDocument(content, textRuns) : undefined
}

/**
 * Plain string editing may normalize imported CR/LF characters. Represent hard
 * line breaks with Univer's native rich-text document model so display and edit
 * mode share the same paragraph structure.
 */
function createMultilineCellDocument(
  value: string,
  style: IStyleData | undefined,
): IDocumentData | undefined {
  if (!/[\r\n]/u.test(value)) return undefined

  const content = normalizeCellDocumentText(value)
  return createCellDocument(content, [
    {
      st: 0,
      ed: content.length,
      ts: createCellTextStyle(style),
    },
  ])
}

function getCellRichText(value: CellValue): readonly RichText[] | undefined {
  return isRecord(value) && Array.isArray(value.richText)
    ? value.richText.filter(
        (run): run is RichText =>
          isRecord(run) && typeof run.text === 'string',
      )
    : undefined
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

function dataValidationFormula(value: unknown): string | undefined {
  // ExcelJS 4.4 parses date-validation thresholds with its 1900 epoch even
  // when workbookPr.date1904 is set. Invert that library conversion, not the
  // workbook's date system, to recover the exact serial stored in the XLSX.
  // Univer will interpret this serial using workbook.dateSystem.
  if (value instanceof Date) return String(dateToSerial(value, false))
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
    let formula1 = dataValidationFormula(validation.formulae?.[0])
    const formula2 = dataValidationFormula(validation.formulae?.[1])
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
  zip: JSZip,
  worksheets: readonly Worksheet[],
): Promise<RawWorksheetFilterResult[]> {
  try {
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

function getWorksheetColumnWidth(worksheet: Worksheet, column: number): number {
  const width = worksheet.getColumn(column + 1).width
    ?? worksheet.properties.defaultColWidth
  return width ? excelColumnWidthToPixels(width) : 88
}

function getWorksheetRowHeight(worksheet: Worksheet, row: number): number {
  return pointsToPixels(
    worksheet.getRow(row + 1).height
      ?? worksheet.properties.defaultRowHeight
      ?? 15,
  )
}

function isWideTextCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x11ff) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xffef) ||
    codePoint > 0xffff
  )
}

function estimateTextGlyphWidth(
  character: string,
  fontSizePixels: number,
): number {
  const codePoint = character.codePointAt(0) ?? 0
  if (character === '\t') return fontSizePixels * 2.2
  if (/\s/u.test(character)) return fontSizePixels * 0.35
  if (isWideTextCodePoint(codePoint)) return fontSizePixels
  if (/[A-Z]/u.test(character)) return fontSizePixels * 0.65
  if (/[a-z\d_]/u.test(character)) return fontSizePixels * 0.55
  return fontSizePixels * 0.45
}

function countWrappedTextLines(
  text: string,
  availableWidth: number,
  fontSizePixels: number,
  bold: boolean,
): number {
  const widthScale = bold ? 1.05 : 1
  let lineCount = 1
  let lineWidth = 0

  for (const character of text.replace(/\r\n?/gu, '\n')) {
    if (character === '\n') {
      lineCount += 1
      lineWidth = 0
      continue
    }

    const characterWidth = estimateTextGlyphWidth(character, fontSizePixels)
      * widthScale
    if (lineWidth > 0 && lineWidth + characterWidth > availableWidth) {
      lineCount += 1
      lineWidth = characterWidth
    } else {
      lineWidth += characterWidth
    }
  }

  return lineCount
}

function getCellAutoHeight(
  cell: Cell,
  availableWidth: number,
  defaultRowHeight: number,
): number | undefined {
  const text = cell.text
  if (!text) return undefined

  const fontSizePixels = (cell.font?.size ?? DEFAULT_EXCEL_FONT_SIZE_POINTS)
    * 96 / 72
  const indentWidth = Math.max(0, cell.alignment?.indent ?? 0)
    * fontSizePixels
  const contentWidth = Math.max(
    1,
    availableWidth - AUTO_HEIGHT_HORIZONTAL_PADDING - indentWidth,
  )
  const lineCount = cell.alignment?.wrapText === true || /[\r\n]/u.test(text)
    ? countWrappedTextLines(
        text,
        contentWidth,
        fontSizePixels,
        cell.font?.bold === true,
      )
    : 1
  const height = Math.ceil(
    lineCount * fontSizePixels * AUTO_HEIGHT_LINE_HEIGHT_RATIO
      + AUTO_HEIGHT_VERTICAL_PADDING,
  )

  return Math.max(defaultRowHeight, height)
}

function getMergedCellWidth(
  worksheet: Worksheet,
  range: IRange | undefined,
  column: number,
): number {
  const startColumn = range?.startColumn ?? column
  const endColumn = range?.endColumn ?? column
  let width = 0

  for (let index = startColumn; index <= endColumn; index += 1) {
    if (!worksheet.getColumn(index + 1).hidden) {
      width += getWorksheetColumnWidth(worksheet, index)
    }
  }

  return Math.max(1, width)
}

interface MergedAutoHeightRequirement {
  endRow: number
  height: number
  startRow: number
}

function calculateWorksheetAutoRowHeights(
  worksheet: Worksheet,
  merges: readonly IRange[],
  cellImages: Map<string, ImportedCellImage>,
  wpsImages?: WpsImageResolver,
): Map<number, number> {
  const defaultRowHeight = pointsToPixels(
    worksheet.properties.defaultRowHeight ?? 15,
  )
  const autoHeights = new Map<number, number>()
  const mergedRequirements: MergedAutoHeightRequirement[] = []
  const mergeStarts = new Map<string, IRange>()
  for (const range of merges) {
    mergeStarts.set(`${range.startRow}:${range.startColumn}`, range)
  }

  const worksheetModel = worksheet.model as unknown as WorksheetModelWithRows
  for (const rowModel of worksheetModel.rows ?? []) {
    for (const cellModel of rowModel.cells) {
      const position = parseCellPosition(cellModel.address)
      if (!position) continue

      const cell = worksheet.getCell(cellModel.address)
      if (cell.type === ExcelJS.ValueType.Merge) continue
      const image = cell.type === ExcelJS.ValueType.Formula ? wpsImages?.resolve(cell.formula) : undefined
      // Reuse this existing scan; do not measure DISPIMG's cached text or
      // add another whole-worksheet traversal for image recognition.
      if (image) { cellImages.set(cellModel.address, image); continue }
      if (worksheet.getRow(position.row + 1).height !== undefined) continue

      const merge = mergeStarts.get(`${position.row}:${position.column}`)
      const requiredHeight = getCellAutoHeight(
        cell,
        getMergedCellWidth(worksheet, merge, position.column),
        defaultRowHeight,
      )
      if (requiredHeight === undefined) continue

      if (merge && merge.endRow > merge.startRow) {
        mergedRequirements.push({
          startRow: merge.startRow,
          endRow: merge.endRow,
          height: requiredHeight,
        })
        continue
      }

      if (requiredHeight > (autoHeights.get(position.row) ?? defaultRowHeight)) {
        autoHeights.set(position.row, requiredHeight)
      }
    }
  }

  // Excel cannot persist calculated auto heights in every producer's XLSX.
  // For a vertically merged wrapped cell, preserve the required total height
  // by sharing any missing height across rows that do not have a fixed height.
  for (const requirement of mergedRequirements) {
    let currentHeight = 0
    const flexibleRows: number[] = []
    for (let row = requirement.startRow; row <= requirement.endRow; row += 1) {
      const sourceRow = worksheet.getRow(row + 1)
      currentHeight += sourceRow.height === undefined
        ? (autoHeights.get(row) ?? defaultRowHeight)
        : pointsToPixels(sourceRow.height)
      if (sourceRow.height === undefined && !sourceRow.hidden) {
        flexibleRows.push(row)
      }
    }

    const missingHeight = requirement.height - currentHeight
    if (missingHeight <= 0 || flexibleRows.length === 0) continue
    const increase = missingHeight / flexibleRows.length
    for (const row of flexibleRows) {
      autoHeights.set(
        row,
        Math.ceil((autoHeights.get(row) ?? defaultRowHeight) + increase),
      )
    }
  }

  return autoHeights
}

function mapImageAnchor(
  worksheet: Worksheet,
  anchor: IAnchor,
): SpreadsheetInterchangeImage['from'] {
  const column = Math.max(0, Math.floor(anchor.col))
  const row = Math.max(0, Math.floor(anchor.row))
  return {
    row,
    column,
    rowOffset: Math.max(
      0,
      Math.round((anchor.row - row) * getWorksheetRowHeight(worksheet, row)),
    ),
    columnOffset: Math.max(
      0,
      Math.round(
        (anchor.col - column) * getWorksheetColumnWidth(worksheet, column),
      ),
    ),
  }
}

function advanceImageAnchor(
  worksheet: Worksheet,
  start: SpreadsheetInterchangeImage['from'],
  width: number,
  height: number,
  limits: Readonly<OfficeConversionLimits>,
): SpreadsheetInterchangeImage['from'] {
  let column = start.column
  let columnOffset = start.columnOffset + width
  while (
    columnOffset >= getWorksheetColumnWidth(worksheet, column) &&
    column < limits.maxColumns - 1
  ) {
    columnOffset -= getWorksheetColumnWidth(worksheet, column)
    column += 1
  }

  let row = start.row
  let rowOffset = start.rowOffset + height
  while (
    rowOffset >= getWorksheetRowHeight(worksheet, row) &&
    row < limits.maxRows - 1
  ) {
    rowOffset -= getWorksheetRowHeight(worksheet, row)
    row += 1
  }

  return {
    row,
    column,
    rowOffset: Math.max(0, Math.round(rowOffset)),
    columnOffset: Math.max(0, Math.round(columnOffset)),
  }
}

function imageAnchorAbsolutePosition(
  worksheet: Worksheet,
  anchor: SpreadsheetInterchangeImage['from'],
): { left: number; top: number } {
  let left = anchor.columnOffset
  for (let column = 0; column < anchor.column; column += 1) {
    left += getWorksheetColumnWidth(worksheet, column)
  }
  let top = anchor.rowOffset
  for (let row = 0; row < anchor.row; row += 1) {
    top += getWorksheetRowHeight(worksheet, row)
  }
  return { left, top }
}

function readEmbeddedImage(
  image: Image,
  imageId: number,
): SpreadsheetImportedImageFile | undefined {
  const sourceExtension = image.extension.toLowerCase()
  const extension = sourceExtension === 'jpg' ? 'jpeg' : sourceExtension
  if (!['gif', 'jpeg', 'png'].includes(extension)) return undefined
  const contentType = `image/${extension}` as SpreadsheetImportedImageFile['contentType']
  let body: Uint8Array | undefined
  if (image.buffer) {
    body = new Uint8Array(image.buffer)
  } else if (image.base64) {
    const encoded = image.base64.includes(',')
      ? image.base64.slice(image.base64.indexOf(',') + 1)
      : image.base64
    body = new Uint8Array(Buffer.from(encoded, 'base64'))
  }
  if (!body || body.byteLength === 0) return undefined

  const fileId = randomUUID()
  return {
    body,
    contentType,
    extension: extension as SpreadsheetImportedImageFile['extension'],
    fileId,
    originalName: `excel-image-${imageId + 1}.${extension}`,
  }
}

function mapWorksheetImages(
  workbook: Workbook,
  worksheet: Worksheet,
  imageFilesByMediaId: Map<number, SpreadsheetImportedImageFile>,
  limits: Readonly<OfficeConversionLimits>,
): { images: SpreadsheetInterchangeImage[]; warnings: string[] } {
  const images: SpreadsheetInterchangeImage[] = []
  const warnings = new Set<string>()

  for (const entry of worksheet.getImages()) {
    const imageId = Number(entry.imageId)
    const sourceImage = Number.isSafeInteger(imageId)
      ? workbook.getImage(imageId)
      : undefined
    let imageFile = imageFilesByMediaId.get(imageId)
    if (!imageFile && sourceImage) {
      imageFile = readEmbeddedImage(sourceImage, imageId)
      if (imageFile) imageFilesByMediaId.set(imageId, imageFile)
    }
    if (!imageFile) {
      warnings.add(
        `工作表“${worksheet.name}”包含无法读取的浮动图片，已跳过。`,
      )
      continue
    }

    const range = entry.range as unknown as ExcelImageRange
    for (const anchor of [range.tl, range.br]) {
      if (anchor && (!Number.isFinite(anchor.row) || !Number.isFinite(anchor.col) || anchor.row < 0 || anchor.col < 0 || anchor.row >= limits.maxRows || anchor.col >= limits.maxColumns)) {
        throw new SpreadsheetImportError('XLSX_WORKBOOK_TOO_LARGE', `工作表“${worksheet.name}”的图片锚点超过配置的行列限制。`)
      }
    }
    const from = mapImageAnchor(worksheet, range.tl)
    let to: SpreadsheetInterchangeImage['from']
    let width: number
    let height: number
    if (range.ext) {
      width = Math.max(1, Math.round(range.ext.width))
      height = Math.max(1, Math.round(range.ext.height))
      to = advanceImageAnchor(worksheet, from, width, height, limits)
    } else if (range.br) {
      to = mapImageAnchor(worksheet, range.br)
      const start = imageAnchorAbsolutePosition(worksheet, from)
      const end = imageAnchorAbsolutePosition(worksheet, to)
      width = Math.max(1, end.left - start.left)
      height = Math.max(1, end.top - start.top)
    } else {
      warnings.add(
        `工作表“${worksheet.name}”包含缺少尺寸信息的浮动图片，已跳过。`,
      )
      continue
    }

    images.push({
      drawingId: randomUUID(),
      source: createDocumentFileSource(imageFile.fileId, imageFile.extension),
      width,
      height,
      from,
      to,
    })
  }

  if (worksheet.getBackgroundImageId()) {
    warnings.add(
      `工作表“${worksheet.name}”包含工作表背景图片；Univer 原生浮动图片模型无法等价表达，当前版本已跳过背景图片。`,
    )
  }
  return { images, warnings: [...warnings] }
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
  limits = DEFAULT_OFFICE_CONVERSION_LIMITS,
): void {
  if (rowCount > limits.maxRows || columnCount > limits.maxColumns) {
    throw new SpreadsheetImportError(
      'XLSX_WORKBOOK_TOO_LARGE',
      `工作表“${worksheetName}”超过 ${limits.maxRows} 行或 ${limits.maxColumns} 列的导入限制。`,
    )
  }
}

function collectWorksheetStyleWarnings(worksheet: Worksheet): string[] {
  let hasUnsupportedFill = false
  let hasDiagonalBorder = false
  const model = worksheet.model as unknown as WorksheetModelWithRows
  for (const row of model.rows ?? []) {
    for (const cellModel of row.cells) {
      const cell = worksheet.getCell(cellModel.address)
      const fill = cell.fill
      if (
        fill?.type === 'gradient' ||
        (fill?.type === 'pattern' &&
          fill.pattern !== 'solid' &&
          fill.pattern !== 'none')
      ) {
        hasUnsupportedFill = true
      }
      if (cell.border?.diagonal?.style) hasDiagonalBorder = true
    }
  }

  return [
    ...(hasUnsupportedFill
      ? [`工作表“${worksheet.name}”包含渐变或图案填充；当前 Univer 原生单元格背景只能等价保留纯色填充，相关填充已跳过。`]
      : []),
    ...(hasDiagonalBorder
      ? [`工作表“${worksheet.name}”包含对角线边框；当前 Univer 原生导入映射仅保留上、右、下、左四边边框，对角线边框已跳过。`]
      : []),
  ]
}

function mapWorksheet(
  worksheet: Worksheet,
  sheetId: string,
  date1904: boolean,
  populatedCellCount: { value: number },
  contentCellCount: { value: number },
  themeColors: ReadonlyMap<number, string>,
  dataValidations: readonly SpreadsheetInterchangeDataValidationRule[] = [],
  images: readonly SpreadsheetInterchangeImage[] = [],
  limits = DEFAULT_OFFICE_CONVERSION_LIMITS,
  wpsImages?: WpsImageResolver,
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
  const minimumColumnCount = Math.max(
    worksheet.columnCount,
    lastMergedColumn + 1,
    ...dataValidations.flatMap((rule) => rule.ranges.map((range) => range.endColumn + 1)),
    ...images.flatMap((image) => [image.from.column + 1, (image.to?.column ?? image.from.column) + 1]),
  )
  const columnStylePlan = createWorksheetColumnStylePlan(
    worksheet,
    Math.max(DEFAULT_COLUMN_COUNT, minimumColumnCount),
    themeColors,
  )
  const importedColumnCount = Math.max(
    minimumColumnCount,
    columnStylePlan.lastRelevantColumn + 1,
  )
  const validationRowCount = Math.max(
    0,
    ...dataValidations.flatMap((rule) => rule.ranges.map((range) => range.endRow + 1)),
  )
  const imageRowCount = Math.max(
    0,
    ...images.flatMap((image) => [image.from.row + 1, (image.to?.row ?? image.from.row) + 1]),
  )
  const resolvedRowCount = Math.max(
    importedRowCount,
    validationRowCount,
    imageRowCount,
  )

  assertWorksheetSize(resolvedRowCount, importedColumnCount, worksheet.name, limits)

  const cellData: NonNullable<IWorksheetData['cellData']> = {}
  const rowData: NonNullable<IWorksheetData['rowData']> = {}
  const columnData: NonNullable<IWorksheetData['columnData']> = {}
  const worksheetModel = worksheet.model as unknown as WorksheetModelWithRows
  const cellImages = new Map<string, ImportedCellImage>()
  const autoRowHeights = calculateWorksheetAutoRowHeights(worksheet, merges, cellImages, wpsImages)
  const mergeStarts = new Map(merges.map(range => [`${range.startRow}:${range.startColumn}`, range]))

  for (const row of worksheetModel.rows ?? []) {
    for (const cellModel of row.cells) {
      const position = parseCellPosition(cellModel.address)
      if (!position) continue
      const cell = worksheet.getCell(cellModel.address)
      const value = cell.type === ExcelJS.ValueType.Merge
        ? undefined
        : mapCellValue(cell.value, date1904, cell.formula)
      const style = mapCellStyle(cell, themeColors)
      if (!value && !style) {
        continue
      }

      populatedCellCount.value += 1
      if (value) contentCellCount.value += 1
      if (contentCellCount.value > limits.maxContentCells) {
        throw new SpreadsheetImportError(
          'XLSX_WORKBOOK_TOO_LARGE',
          `工作簿中有内容的单元格不能超过 ${limits.maxContentCells} 个；纯样式空白单元格不受此限制。`,
        )
      }

      const rowCells = cellData[position.row] ?? {}
      const richText = getCellRichText(cell.value)
      const image = cellImages.get(cellModel.address)
      const merge = image ? mergeStarts.get(`${position.row}:${position.column}`) : undefined
      let imageHeight = 0
      if (image) {
        for (let row = position.row; row <= (merge?.endRow ?? position.row); row++) {
          imageHeight += getWorksheetRowHeight(worksheet, row)
        }
      }
      const cellDocument = image
        ? createCellImageDocument(image, getMergedCellWidth(worksheet, merge, position.column), imageHeight)
        : richText
        ? createRichTextCellDocument(richText, style, themeColors)
        : typeof value?.v === 'string'
          ? createMultilineCellDocument(value.v, style)
          : undefined
      rowCells[position.column] = {
        ...(cellDocument
          ? { p: cellDocument, t: CELL_STRING }
          : value),
        ...(style ? { s: style } : {}),
      }
      cellData[position.row] = rowCells
    }
  }

  for (let index = 1; index <= resolvedRowCount; index += 1) {
    const row = worksheet.getRow(index)
    const dimensions: Partial<IRowData> = {}
    if (row.height !== undefined) {
      dimensions.h = pointsToPixels(row.height)
      dimensions.ia = BOOLEAN_FALSE
    } else {
      const autoHeight = autoRowHeights.get(index - 1)
      if (autoHeight !== undefined) {
        dimensions.ah = autoHeight
        dimensions.ia = BOOLEAN_TRUE
      }
    }
    if (row.hidden) dimensions.hd = BOOLEAN_TRUE
    const rowStyle = mapExcelStyle(row, themeColors)
    if (rowStyle) dimensions.s = rowStyle
    if (Object.keys(dimensions).length > 0) rowData[index - 1] = dimensions
  }

  for (let index = 1; index <= importedColumnCount; index += 1) {
    const column = worksheet.getColumn(index)
    const dimensions: Partial<IColumnData> = {}
    if (
      column.width !== undefined &&
      (
        worksheet.properties.defaultColWidth === undefined ||
        Math.abs(column.width - worksheet.properties.defaultColWidth) >
          Number.EPSILON
      )
    ) {
      dimensions.w = excelColumnWidthToPixels(column.width)
    }
    if (column.hidden) dimensions.hd = BOOLEAN_TRUE
    const columnStyle = columnStylePlan.columnStyles.get(index - 1)
    if (columnStyle) dimensions.s = columnStyle
    if (Object.keys(dimensions).length > 0) columnData[index - 1] = dimensions
  }

  const view = worksheet.views?.[0]
  const tabColor = colorToRgb(
    worksheet.properties.tabColor as ExcelExtendedColor,
    themeColors,
  )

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
    ...(columnStylePlan.defaultStyle
      ? { defaultStyle: columnStylePlan.defaultStyle }
      : {}),
  }
}

export async function importXlsxWorkbook(
  data: Uint8Array,
  options: ImportXlsxOptions,
): Promise<SpreadsheetImportResult> {
  const limits = options.limits ?? DEFAULT_OFFICE_CONVERSION_LIMITS
  assertImportableFile(data, options.fileName, limits.maxInputBytes)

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
  if (source.worksheets.length > limits.maxWorksheets) {
    throw new SpreadsheetImportError(
      'XLSX_WORKBOOK_TOO_LARGE',
      `工作簿不能超过 ${limits.maxWorksheets} 个工作表。`,
    )
  }

  const sheetOrder: string[] = []
  const sheets: IWorkbookData['sheets'] = {}
  const featureSheets: SpreadsheetInterchangeFeatures['sheets'] = {}
  const imageFilesByMediaId = new Map<number, SpreadsheetImportedImageFile>()
  const populatedCellCount = { value: 0 }
  const contentCellCount = { value: 0 }
  const date1904 = source.properties.date1904 === true
  const themeColors = parseThemeColors(source)
  const zip = await JSZip.loadAsync(data)
  const rawFilters = await readRawWorksheetFilters(zip, source.worksheets)
  const wpsCatalog = await readWpsCellImages(zip, limits)
  const warnings: string[] = [...rawFilters.flatMap((result) => result.warnings), ...wpsCatalog.warnings]
  const mediaIdsByPath = new Map(source.model.media.map((media, index) => [`xl/media/${media.name}.${media.extension}`, index]))
  const resolvedWpsImages = new Map<string, ImportedCellImage | undefined>()

  for (let index = 0; index < source.worksheets.length; index += 1) {
    const worksheet = source.worksheets[index]
    if (!worksheet) continue
    const sheetId = `sheet-${randomUUID()}`
    const dataValidationResult = mapWorksheetDataValidations(worksheet)
    const imageResult = mapWorksheetImages(
      source,
      worksheet,
      imageFilesByMediaId,
      limits,
    )
    warnings.push(...dataValidationResult.warnings)
    warnings.push(...imageResult.warnings)
    warnings.push(...collectWorksheetStyleWarnings(worksheet))
    const wpsWarnings = new Set<string>()
    const wpsResolver: WpsImageResolver = {
      resolve(formula) {
        if (!/\bDISPIMG\s*\(/iu.test(formula)) return undefined
        const id = parseWpsImageFormula(formula)
        if (id === undefined) {
          wpsWarnings.add(`工作表“${worksheet.name}”包含非独立字面量或不支持模式的 DISPIMG，已保留原公式。`)
          return undefined
        }
        if (!resolvedWpsImages.has(id)) {
          const reference = wpsCatalog.images.get(id)
          const mediaId = reference ? mediaIdsByPath.get(reference.path) : undefined
          let file = mediaId !== undefined ? imageFilesByMediaId.get(mediaId) : undefined
          if (!file && mediaId !== undefined) {
            const sourceImage = source.getImage(mediaId)
            if (sourceImage) file = readEmbeddedImage(sourceImage, mediaId)
            if (file) imageFilesByMediaId.set(mediaId, file)
          }
          resolvedWpsImages.set(id, reference && file ? { ...reference, file } : undefined)
        }
        const image = resolvedWpsImages.get(id)
        if (!image) wpsWarnings.add(`工作表“${worksheet.name}”的部分 WPS 单元格图片资源、尺寸或格式无法读取，相关 DISPIMG 已保留原公式。`)
        return image
      },
    }
    sheetOrder.push(sheetId)
    sheets[sheetId] = mapWorksheet(
      worksheet,
      sheetId,
      date1904,
      populatedCellCount,
      contentCellCount,
      themeColors,
      dataValidationResult.rules,
      imageResult.images,
      limits,
      wpsResolver,
    )
    warnings.push(...wpsWarnings)
    const rawNotes = rawFilters[index]?.notes
    const notes = rawNotes ?? mapWorksheetNotes(worksheet)
    if (!rawNotes && notes.length > 0) {
      warnings.push(
        `工作表“${worksheet.name}”的 Excel 批注正文已导入；原作者、时间、富文本样式和批注框尺寸暂不能无损保留。`,
      )
    }
    const filter = rawFilters[index]?.filter
    if (
      filter ||
      notes.length > 0 ||
      dataValidationResult.rules.length > 0 ||
      imageResult.images.length > 0
    ) {
      featureSheets[sheetId] = {
        ...(dataValidationResult.rules.length > 0
          ? { dataValidations: dataValidationResult.rules }
          : {}),
        ...(filter ? { sharedFilter: filter } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        ...(imageResult.images.length > 0
          ? { images: imageResult.images }
          : {}),
      }
    }
  }
  const imageFiles = [...imageFilesByMediaId.values()]
  if (
    imageFiles.length > limits.maxImages ||
    imageFiles.some(image => image.body.byteLength > limits.maxImageBytes) ||
    imageFiles.reduce((size, image) => size + image.body.byteLength, 0) > limits.maxImageTotalBytes
  ) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', '导入图片超过数量或字节限制。', 413)
  return {
    workbook: {
      id: options.workbookId ?? randomUUID(),
      name: normalizeWorkbookTitle(options),
      appVersion: '0.1.0',
      locale: LOCALE_ZH_CN,
      dateSystem: date1904 ? DATE_SYSTEM_1904 : DATE_SYSTEM_1900,
      styles: {},
      sheetOrder,
      sheets,
    },
    features: { sheets: featureSheets },
    imageFiles,
    stats: {
      sheetCount: sheetOrder.length,
      populatedCellCount: populatedCellCount.value,
      warningCount: warnings.length,
    },
    warnings,
  }
}

export function createSpreadsheetImporter(): SpreadsheetImporter {
  return {
    importXlsx: importXlsxWorkbook,
    // Keep the legacy parser out of the unchanged XLSX execution path.
    importXls: async (data, options) => (await import('./xls-importer.js')).importXlsWorkbook(data, options),
  }
}
