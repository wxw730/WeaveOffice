import { randomUUID } from 'node:crypto'
import path from 'node:path'

import type {
  BaselineOffset,
  BooleanNumber,
  DashStyleType,
  DocumentFlavor,
  HorizontalAlign,
  IDocDrawingBase,
  IDocumentData,
  IDocumentStyle,
  IFooterData,
  IHeaderData,
  IListData,
  IParagraph,
  ISectionBreak,
  IParagraphBorder,
  IParagraphStyle,
  ITable,
  ITableCell,
  ITableCellBorder,
  ITableCellMargin,
  ITableColumn,
  ITableRow,
  ITextRun,
  ITextStyle,
  NamedStyleType,
  SpacingRule,
  TabStopAlignment,
  VerticalAlignmentType,
} from '@univerjs/core'
import {
  createDocumentFileSource,
  MAX_DOCX_FILE_SIZE_BYTES,
  DEFAULT_OFFICE_CONVERSION_LIMITS,
  type OfficeConversionLimits,
  validateDocumentLists,
  type DocumentImportStats,
} from '@weaveoffice/shared'
import { XMLParser } from 'fast-xml-parser'
import JSZip from 'jszip'

export { DOCX_MIME_TYPE, MAX_DOCX_FILE_SIZE_BYTES } from '@weaveoffice/shared'


const FALSE = 0 as BooleanNumber
const TRUE = 1 as BooleanNumber
const DOCUMENT_FLAVOR_TRADITIONAL = 1 as DocumentFlavor
const HORIZONTAL_LEFT = 1 as HorizontalAlign
const HORIZONTAL_CENTER = 2 as HorizontalAlign
const HORIZONTAL_RIGHT = 3 as HorizontalAlign
const HORIZONTAL_JUSTIFIED = 4 as HorizontalAlign
const SPACING_AUTO = 0 as SpacingRule
const SPACING_AT_LEAST = 1 as SpacingRule
const SPACING_EXACT = 2 as SpacingRule
const DASH_SOLID = 1 as DashStyleType
const DASH_DOT = 2 as DashStyleType
const DASH_DASH = 3 as DashStyleType
const BASELINE_NORMAL = 1 as BaselineOffset
const BASELINE_SUBSCRIPT = 2 as BaselineOffset
const BASELINE_SUPERSCRIPT = 3 as BaselineOffset
const TAB_START = 1 as TabStopAlignment
const TAB_CENTER = 2 as TabStopAlignment
const TAB_END = 3 as TabStopAlignment
const NAMED_STYLE_NORMAL = 1 as NamedStyleType
const NAMED_STYLE_TITLE = 2 as NamedStyleType
const NAMED_STYLE_SUBTITLE = 3 as NamedStyleType
const NAMED_STYLE_HEADING_1 = 4 as NamedStyleType
const NAMED_STYLE_HEADING_5 = 8 as NamedStyleType

const TABLE_ROW_START_TOKEN = '\x1B'
const TABLE_CELL_START_TOKEN = '\x1C'
const TABLE_CELL_END_TOKEN = '\x1D'
// The current WeaveOffice/Univer 0.25 document model emits these two tokens.
const TABLE_ROW_END_TOKEN = '\x0E'
const TABLE_END_TOKEN = '\x0F'
const TABLE_START_TOKEN = '\x1A'
const CUSTOM_BLOCK_TOKEN = '\b'

type XmlAttributes = Record<string, string>

interface XmlElement {
  name: string
  attributes: XmlAttributes
  children: XmlElement[]
  text?: string
}

interface NumberingLevel {
  format: string
  levelText: string
  startNumber: number
}

interface NumberingDefinition {
  levels: Map<number, NumberingLevel>
}

interface ImageRelationship {
  target: string
  type: string
}

interface ParsedRun {
  text: string
  style?: ITextStyle
}

interface DrawingReference {
  relationshipId: string
  width: number
  height: number
  title: string
  description: string
}

interface ComposerOptions {
  limits: Readonly<OfficeConversionLimits>
  documentId: string
  zip: JSZip
  relationships: Map<string, ImageRelationship>
  numbering: Map<string, NumberingDefinition>
  settings: DocumentSettings
  styles: DocumentStyleResolver
  warnings: Set<string>
}

interface DocumentSettings {
  defaultTabStop?: number
  evenAndOddHeaders?: BooleanNumber
}

interface DocumentTheme {
  colors: Map<string, string>
  fonts: Map<string, string>
}

interface ParsedTableBorders {
  bottom?: ITableCellBorder
  insideHorizontal?: ITableCellBorder
  insideVertical?: ITableCellBorder
  left?: ITableCellBorder
  right?: ITableCellBorder
  top?: ITableCellBorder
}

interface ParsedTableStyle {
  borders?: ParsedTableBorders
  cellMargin?: ITableCellMargin
}

interface DocumentStyleDefinition {
  basedOn?: string
  id: string
  name?: string
  paragraphStyle?: IParagraphStyle
  runStyle?: ITextStyle
  tableStyle?: ParsedTableStyle
  type?: string
}

interface ResolvedParagraphStyle {
  paragraphStyle?: IParagraphStyle
  runStyle?: ITextStyle
}

type VerticalMergeKind = 'continue' | 'restart'

interface PlannedWordTableCell {
  columnSpan: number
  element: XmlElement
  startColumn: number
  verticalMerge?: VerticalMergeKind
}

interface PlannedWordTableRow {
  columnCount: number
  cells: PlannedWordTableCell[]
}

interface ActiveVerticalMerge {
  anchorCell: ITableCell
  columnSpan: number
}

export type DocumentImportErrorCode =
  | 'DOCX_FILE_INVALID'
  | 'DOCX_FILE_TOO_LARGE'
  | 'DOCX_DOCUMENT_EMPTY'
  | 'DOCX_DOCUMENT_TOO_LARGE'

export class DocumentImportError extends Error {
  readonly code: DocumentImportErrorCode

  constructor(code: DocumentImportErrorCode, message: string) {
    super(message)
    this.name = 'DocumentImportError'
    this.code = code
  }
}

export interface ImportDocxOptions {
  fileName: string
  documentId?: string
  title?: string
}

export interface ImportedDocumentResult {
  document: IDocumentData
  imageFiles: DocumentImportedImageFile[]
  stats: DocumentImportStats
  warnings: string[]
}

export interface DocumentImportedImageFile {
  body: Uint8Array
  contentType:
    | 'image/bmp'
    | 'image/gif'
    | 'image/jpeg'
    | 'image/png'
    | 'image/webp'
  fileId: string
  originalName: string
}

export interface DocumentImporter {
  importDocx(
    data: Uint8Array,
    options: ImportDocxOptions,
  ): Promise<ImportedDocumentResult>
}

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: true,
  trimValues: false,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeXmlNodes(value: unknown): XmlElement[] {
  if (!Array.isArray(value)) return []
  const result: XmlElement[] = []

  for (const entry of value) {
    if (!isRecord(entry)) continue
    const attributesValue = entry[':@']
    const attributes: XmlAttributes = {}
    if (isRecord(attributesValue)) {
      for (const [key, attribute] of Object.entries(attributesValue)) {
        if (typeof attribute === 'string' || typeof attribute === 'number') {
          attributes[key] = String(attribute)
        }
      }
    }

    for (const [name, childValue] of Object.entries(entry)) {
      if (name === ':@') continue
      if (name === '#text') {
        result.push({
          name,
          attributes: {},
          children: [],
          text: typeof childValue === 'string' ? childValue : String(childValue ?? ''),
        })
        continue
      }
      if (name.startsWith('?')) continue
      result.push({
        name,
        attributes,
        children: normalizeXmlNodes(childValue),
      })
    }
  }

  return result
}

function parseXml(xml: string): XmlElement[] {
  try {
    return normalizeXmlNodes(xmlParser.parse(xml) as unknown)
  } catch {
    throw new DocumentImportError(
      'DOCX_FILE_INVALID',
      'DOCX 文件结构损坏，无法读取。',
    )
  }
}

function child(element: XmlElement | undefined, name: string): XmlElement | undefined {
  return element?.children.find((item) => item.name === name)
}

function children(element: XmlElement | undefined, name: string): XmlElement[] {
  return element?.children.filter((item) => item.name === name) ?? []
}

function descendants(element: XmlElement | undefined, name: string): XmlElement[] {
  if (!element) return []
  const result: XmlElement[] = []
  for (const current of element.children) {
    if (current.name === name) result.push(current)
    result.push(...descendants(current, name))
  }
  return result
}

function findFirst(elements: XmlElement[], name: string): XmlElement | undefined {
  for (const element of elements) {
    if (element.name === name) return element
    const nested = findFirst(element.children, name)
    if (nested) return nested
  }
  return undefined
}

function attribute(element: XmlElement | undefined, name: string): string | undefined {
  return element?.attributes[`@_${name}`] ?? element?.attributes[name]
}

function textContent(element: XmlElement | undefined): string {
  if (!element) return ''
  if (element.name === '#text') return element.text ?? ''
  return element.children.map(textContent).join('')
}

function numberAttribute(
  element: XmlElement | undefined,
  name: string,
): number | undefined {
  const value = Number(attribute(element, name))
  return Number.isFinite(value) ? value : undefined
}

function toggleIsEnabled(element: XmlElement | undefined): boolean {
  if (!element) return false
  const value = attribute(element, 'w:val')?.toLowerCase()
  return value !== '0' && value !== 'false' && value !== 'off' && value !== 'none'
}

function isZipFile(data: Uint8Array): boolean {
  return (
    data.length >= 4 &&
    data[0] === 0x50 &&
    data[1] === 0x4b &&
    (data[2] === 0x03 || data[2] === 0x05 || data[2] === 0x07) &&
    (data[3] === 0x04 || data[3] === 0x06 || data[3] === 0x08)
  )
}

function assertImportableFile(data: Uint8Array, fileName: string, maximum = MAX_DOCX_FILE_SIZE_BYTES): void {
  if (data.byteLength > maximum) {
    throw new DocumentImportError(
      'DOCX_FILE_TOO_LARGE',
      `DOCX 文件不能超过 ${Math.floor(maximum / 1024 / 1024)} MB。`,
    )
  }
  if (!fileName.toLowerCase().endsWith('.docx') || !isZipFile(data)) {
    throw new DocumentImportError(
      'DOCX_FILE_INVALID',
      '请选择有效的 .docx 文件。',
    )
  }
}

async function readZipText(
  zip: JSZip,
  filePath: string,
  required = false,
  maximumBytes = DEFAULT_OFFICE_CONVERSION_LIMITS.maxXmlBytes,
): Promise<string | undefined> {
  const file = zip.file(filePath)
  if (!file) {
    if (required) {
      throw new DocumentImportError(
        'DOCX_FILE_INVALID',
        'DOCX 文件缺少正文数据。',
      )
    }
    return undefined
  }
  const value = await file.async('string')
  if (Buffer.byteLength(value, 'utf8') > maximumBytes) {
    throw new DocumentImportError(
      'DOCX_DOCUMENT_TOO_LARGE',
      'DOCX 文档内容过大，暂时无法导入。',
    )
  }
  return value
}

function normalizeTitle(options: ImportDocxOptions, coreTitle?: string): string {
  const requestedTitle = options.title?.trim()
  if (requestedTitle) return requestedTitle.slice(0, 255)
  const fileTitle = options.fileName.trim().replace(/\.docx$/iu, '')
  if (fileTitle) return fileTitle.slice(0, 255)
  const metadataTitle = coreTitle?.trim()
  return (metadataTitle || '导入的文档').slice(0, 255)
}

function parseCoreTitle(xml: string | undefined): string | undefined {
  if (!xml) return undefined
  return textContent(findFirst(parseXml(xml), 'dc:title')) || undefined
}

function parseRelationships(xml: string | undefined): Map<string, ImageRelationship> {
  const result = new Map<string, ImageRelationship>()
  if (!xml) return result
  for (const relationship of descendants(
    { name: 'root', attributes: {}, children: parseXml(xml) },
    'Relationship',
  )) {
    const id = attribute(relationship, 'Id')
    const target = attribute(relationship, 'Target')
    const type = attribute(relationship, 'Type')
    if (id && target && type) result.set(id, { target, type })
  }
  return result
}

function resolveRelationshipTarget(sourcePart: string, target: string): string {
  if (target.startsWith('/')) return path.posix.normalize(target.slice(1))
  return path.posix.normalize(
    path.posix.join(path.posix.dirname(sourcePart), target),
  )
}

function relationshipsPartPath(sourcePart: string): string {
  return path.posix.join(
    path.posix.dirname(sourcePart),
    '_rels',
    `${path.posix.basename(sourcePart)}.rels`,
  )
}

function parseNumbering(xml: string | undefined): Map<string, NumberingDefinition> {
  const result = new Map<string, NumberingDefinition>()
  if (!xml) return result
  const root = findFirst(parseXml(xml), 'w:numbering')
  if (!root) return result
  const abstracts = new Map<string, NumberingDefinition>()

  for (const abstract of children(root, 'w:abstractNum')) {
    const id = attribute(abstract, 'w:abstractNumId')
    if (!id) continue
    const levels = new Map<number, NumberingLevel>()
    for (const level of children(abstract, 'w:lvl')) {
      const index = numberAttribute(level, 'w:ilvl') ?? 0
      levels.set(index, {
        format: attribute(child(level, 'w:numFmt'), 'w:val') ?? 'bullet',
        levelText: attribute(child(level, 'w:lvlText'), 'w:val') ?? '•',
        startNumber: numberAttribute(child(level, 'w:start'), 'w:val') ?? 1,
      })
    }
    abstracts.set(id, { levels })
  }

  for (const numbering of children(root, 'w:num')) {
    const id = attribute(numbering, 'w:numId')
    const abstractId = attribute(child(numbering, 'w:abstractNumId'), 'w:val')
    const definition = abstractId ? abstracts.get(abstractId) : undefined
    if (id && definition) result.set(id, definition)
  }
  return result
}

function normalizeHexColor(value: string | undefined): string | undefined {
  if (!value || value.toLowerCase() === 'auto') return undefined
  return /^[\da-f]{6}$/iu.test(value) ? `#${value.toUpperCase()}` : undefined
}

function mergeTextStyles(
  ...values: Array<ITextStyle | undefined>
): ITextStyle | undefined {
  const result = Object.assign({}, ...values.filter(Boolean)) as ITextStyle
  return Object.keys(result).length > 0 ? result : undefined
}

function mergeParagraphStyles(
  ...values: Array<IParagraphStyle | undefined>
): IParagraphStyle | undefined {
  const result = Object.assign({}, ...values.filter(Boolean)) as IParagraphStyle
  return Object.keys(result).length > 0 ? result : undefined
}

function mergeTableStyles(
  ...values: Array<ParsedTableStyle | undefined>
): ParsedTableStyle | undefined {
  const result: ParsedTableStyle = {}
  for (const value of values) {
    if (!value) continue
    if (value.borders) {
      result.borders = { ...result.borders, ...value.borders }
    }
    if (value.cellMargin) result.cellMargin = value.cellMargin
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function parseDocumentTheme(xml: string | undefined): DocumentTheme {
  const theme: DocumentTheme = { colors: new Map(), fonts: new Map() }
  if (!xml) return theme
  const root = findFirst(parseXml(xml), 'a:theme')
  const themeElements = child(root, 'a:themeElements')
  const fontScheme = child(themeElements, 'a:fontScheme')

  for (const [groupName, elementName] of [
    ['major', 'a:majorFont'],
    ['minor', 'a:minorFont'],
  ] as const) {
    const group = child(fontScheme, elementName)
    if (!group) continue
    const latin = attribute(child(group, 'a:latin'), 'typeface')
    const eastAsia =
      attribute(child(group, 'a:ea'), 'typeface') ||
      children(group, 'a:font')
        .find((font) =>
          ['Hans', 'Hant', 'Jpan', 'Hang'].includes(
            attribute(font, 'script') ?? '',
          ),
        )
        ?.attributes['@_typeface']
    const complex = attribute(child(group, 'a:cs'), 'typeface')
    if (latin) {
      theme.fonts.set(`${groupName}ascii`, latin)
      theme.fonts.set(`${groupName}hansi`, latin)
    }
    if (eastAsia) theme.fonts.set(`${groupName}eastasia`, eastAsia)
    if (complex) theme.fonts.set(`${groupName}bidi`, complex)
  }

  const colorScheme = child(themeElements, 'a:clrScheme')
  for (const colorElement of colorScheme?.children ?? []) {
    const colorName = colorElement.name.replace(/^a:/u, '').toLowerCase()
    const colorValue = colorElement.children
      .map(
        (value) =>
          normalizeHexColor(attribute(value, 'val')) ??
          normalizeHexColor(attribute(value, 'lastClr')),
      )
      .find(Boolean)
    if (colorValue) theme.colors.set(colorName, colorValue)
  }
  return theme
}

function applyColorComponent(value: number, modifier: number, tint: boolean): number {
  return Math.max(
    0,
    Math.min(
      255,
      Math.round(tint ? value + (255 - value) * modifier : value * modifier),
    ),
  )
}

function applyThemeColorTransform(
  color: string,
  tintValue: string | undefined,
  shadeValue: string | undefined,
): string {
  const components = color.slice(1).match(/.{2}/gu)?.map((value) => parseInt(value, 16))
  if (!components || components.length !== 3) return color
  const tint = tintValue ? parseInt(tintValue, 16) / 255 : undefined
  const shade = shadeValue ? parseInt(shadeValue, 16) / 255 : undefined
  const transformed = components.map((component) => {
    let value = component
    if (shade !== undefined && Number.isFinite(shade)) {
      value = applyColorComponent(value, shade, false)
    }
    if (tint !== undefined && Number.isFinite(tint)) {
      value = applyColorComponent(value, tint, true)
    }
    return value.toString(16).padStart(2, '0')
  })
  return `#${transformed.join('').toUpperCase()}`
}

function resolveWordColor(
  element: XmlElement | undefined,
  theme: DocumentTheme,
  valueAttribute = 'w:val',
  themeAttribute = 'w:themeColor',
  tintAttribute = 'w:themeTint',
  shadeAttribute = 'w:themeShade',
): string | undefined {
  if (!element) return undefined
  const themeNames: Record<string, string> = {
    dark1: 'dk1',
    dark2: 'dk2',
    followedhyperlink: 'folhlink',
    hyperlink: 'hlink',
    light1: 'lt1',
    light2: 'lt2',
  }
  const requestedTheme = attribute(element, themeAttribute)?.toLowerCase()
  const themeColor = requestedTheme
    ? theme.colors.get(themeNames[requestedTheme] ?? requestedTheme)
    : undefined
  const color = themeColor ?? normalizeHexColor(attribute(element, valueAttribute))
  return color
    ? applyThemeColorTransform(
        color,
        attribute(element, tintAttribute),
        attribute(element, shadeAttribute),
      )
    : undefined
}

function resolveFontName(
  font: XmlElement | undefined,
  theme: DocumentTheme,
): string | undefined {
  if (!font) return undefined
  const explicit =
    attribute(font, 'w:eastAsia') ??
    attribute(font, 'w:ascii') ??
    attribute(font, 'w:hAnsi') ??
    attribute(font, 'w:cs')
  if (explicit) return explicit
  for (const themeAttribute of [
    'w:eastAsiaTheme',
    'w:asciiTheme',
    'w:hAnsiTheme',
    'w:cstheme',
  ]) {
    const themeKey = attribute(font, themeAttribute)?.toLowerCase()
    const themedFont = themeKey ? theme.fonts.get(themeKey) : undefined
    if (themedFont) return themedFont
  }
  return undefined
}

function parseOptionalToggle(
  parent: XmlElement | undefined,
  name: string,
): BooleanNumber | undefined {
  const element = child(parent, name)
  if (!element) return undefined
  return toggleIsEnabled(element) ? TRUE : FALSE
}

const HIGHLIGHT_COLORS: Readonly<Record<string, string>> = {
  black: '#000000',
  blue: '#0000FF',
  cyan: '#00FFFF',
  darkblue: '#000080',
  darkcyan: '#008080',
  darkgray: '#808080',
  darkgreen: '#008000',
  darkmagenta: '#800080',
  darkred: '#800000',
  darkyellow: '#808000',
  green: '#00FF00',
  lightgray: '#C0C0C0',
  magenta: '#FF00FF',
  red: '#FF0000',
  white: '#FFFFFF',
  yellow: '#FFFF00',
}

function parseRunStyle(
  runProperties: XmlElement | undefined,
  theme: DocumentTheme,
): ITextStyle | undefined {
  if (!runProperties) return undefined
  const style: ITextStyle = {}
  const font = child(runProperties, 'w:rFonts')
  const fontName = resolveFontName(font, theme)
  const fontSize = numberAttribute(child(runProperties, 'w:sz'), 'w:val')
  const color = resolveWordColor(child(runProperties, 'w:color'), theme)

  if (fontName) style.ff = fontName
  if (fontSize && fontSize > 0) style.fs = fontSize / 2
  const bold = parseOptionalToggle(runProperties, 'w:b')
  const italic = parseOptionalToggle(runProperties, 'w:i')
  const strike = parseOptionalToggle(runProperties, 'w:strike')
  if (bold !== undefined) style.bl = bold
  if (italic !== undefined) style.it = italic
  if (strike !== undefined) style.st = { s: strike }
  const underline = child(runProperties, 'w:u')
  if (underline) {
    style.ul = { s: toggleIsEnabled(underline) ? TRUE : FALSE }
  }
  if (color) style.cl = { rgb: color }
  const verticalAlign = attribute(child(runProperties, 'w:vertAlign'), 'w:val')
  if (verticalAlign === 'superscript') style.va = BASELINE_SUPERSCRIPT
  if (verticalAlign === 'subscript') style.va = BASELINE_SUBSCRIPT
  if (verticalAlign === 'baseline') style.va = BASELINE_NORMAL
  const highlightName = attribute(child(runProperties, 'w:highlight'), 'w:val')
    ?.toLowerCase()
  const shading = child(runProperties, 'w:shd')
  const background =
    (highlightName ? HIGHLIGHT_COLORS[highlightName] : undefined) ??
    resolveWordColor(
      shading,
      theme,
      'w:fill',
      'w:themeFill',
      'w:themeFillTint',
      'w:themeFillShade',
    )
  if (background) style.bg = { rgb: background }
  return Object.keys(style).length > 0 ? style : undefined
}

function parseBorderDash(value: string | undefined): DashStyleType {
  if (value === 'dotted') return DASH_DOT
  if (value === 'dashed' || value === 'dashSmallGap' || value === 'dotDash') {
    return DASH_DASH
  }
  return DASH_SOLID
}

function parseTableCellBorder(
  element: XmlElement | undefined,
  theme: DocumentTheme,
): ITableCellBorder | undefined {
  if (!element) return undefined
  const value = attribute(element, 'w:val')
  if (value === 'nil' || value === 'none') return undefined
  return {
    color: {
      rgb: resolveWordColor(element, theme, 'w:color') ?? '#000000',
    },
    width: { v: Math.max(0.25, (numberAttribute(element, 'w:sz') ?? 4) / 8) },
    dashStyle: parseBorderDash(value),
  }
}

function parseParagraphBorder(
  element: XmlElement | undefined,
  theme: DocumentTheme,
): IParagraphBorder | undefined {
  const border = parseTableCellBorder(element, theme)
  if (!border) return undefined
  return {
    color: border.color,
    width: border.width?.v ?? 0.5,
    dashStyle: border.dashStyle ?? DASH_SOLID,
    padding: (numberAttribute(element, 'w:space') ?? 0) * 0.75,
  }
}

function parseTableBorders(
  element: XmlElement | undefined,
  theme: DocumentTheme,
): ParsedTableBorders | undefined {
  if (!element) return undefined
  const borders: ParsedTableBorders = {
    top: parseTableCellBorder(child(element, 'w:top'), theme),
    right: parseTableCellBorder(
      child(element, 'w:end') ?? child(element, 'w:right'),
      theme,
    ),
    bottom: parseTableCellBorder(child(element, 'w:bottom'), theme),
    left: parseTableCellBorder(
      child(element, 'w:start') ?? child(element, 'w:left'),
      theme,
    ),
    insideHorizontal: parseTableCellBorder(child(element, 'w:insideH'), theme),
    insideVertical: parseTableCellBorder(child(element, 'w:insideV'), theme),
  }
  return Object.values(borders).some(Boolean) ? borders : undefined
}

function parseTableCellMargin(
  element: XmlElement | undefined,
  fallback?: ITableCellMargin,
): ITableCellMargin | undefined {
  if (!element && !fallback) return undefined
  const read = (preferred: string, legacy: string, defaultValue: number): number =>
    (numberAttribute(child(element, preferred) ?? child(element, legacy), 'w:w') ??
      defaultValue * 20) / 20
  return {
    start: { v: read('w:start', 'w:left', fallback?.start.v ?? 10) },
    end: { v: read('w:end', 'w:right', fallback?.end.v ?? 10) },
    top: { v: read('w:top', 'w:top', fallback?.top.v ?? 5) },
    bottom: { v: read('w:bottom', 'w:bottom', fallback?.bottom.v ?? 5) },
  }
}

function parseParagraphStyle(
  properties: XmlElement | undefined,
  theme: DocumentTheme,
): IParagraphStyle | undefined {
  if (!properties) return undefined
  const style: IParagraphStyle = {}
  const alignment = attribute(child(properties, 'w:jc'), 'w:val')
  const alignments: Record<string, HorizontalAlign> = {
    left: HORIZONTAL_LEFT,
    start: HORIZONTAL_LEFT,
    center: HORIZONTAL_CENTER,
    right: HORIZONTAL_RIGHT,
    end: HORIZONTAL_RIGHT,
    both: HORIZONTAL_JUSTIFIED,
    distribute: HORIZONTAL_JUSTIFIED,
  }
  if (alignment && alignments[alignment] !== undefined) {
    style.horizontalAlign = alignments[alignment]
  }

  const outlineLevel = numberAttribute(child(properties, 'w:outlineLvl'), 'w:val')
  if (outlineLevel !== undefined && outlineLevel >= 0 && outlineLevel <= 9) {
    style.outlineLevel = outlineLevel
  }

  const spacing = child(properties, 'w:spacing')
  const above = numberAttribute(spacing, 'w:before')
  const below = numberAttribute(spacing, 'w:after')
  const line = numberAttribute(spacing, 'w:line')
  if (above !== undefined) style.spaceAbove = { v: above / 20 }
  if (below !== undefined) style.spaceBelow = { v: below / 20 }
  if (line !== undefined) {
    const lineRule = attribute(spacing, 'w:lineRule')
    style.spacingRule =
      lineRule === 'exact'
        ? SPACING_EXACT
        : lineRule === 'atLeast'
          ? SPACING_AT_LEAST
          : SPACING_AUTO
    style.lineSpacing = style.spacingRule === SPACING_AUTO ? line / 240 : line / 20
  }

  const indentation = child(properties, 'w:ind')
  const start = numberAttribute(indentation, 'w:start') ?? numberAttribute(indentation, 'w:left')
  const end = numberAttribute(indentation, 'w:end') ?? numberAttribute(indentation, 'w:right')
  const firstLine = numberAttribute(indentation, 'w:firstLine')
  const hanging = numberAttribute(indentation, 'w:hanging')
  if (start !== undefined) style.indentStart = { v: start / 20 }
  if (end !== undefined) style.indentEnd = { v: end / 20 }
  if (firstLine !== undefined) style.indentFirstLine = { v: firstLine / 20 }
  if (hanging !== undefined) style.hanging = { v: hanging / 20 }

  const tabStops = children(child(properties, 'w:tabs'), 'w:tab').flatMap(
    (tab) => {
      const offset = numberAttribute(tab, 'w:pos')
      const alignment = attribute(tab, 'w:val')?.toLowerCase()
      const alignments: Readonly<Record<string, TabStopAlignment>> = {
        left: TAB_START,
        start: TAB_START,
        center: TAB_CENTER,
        right: TAB_END,
        end: TAB_END,
      }
      return offset !== undefined && alignment && alignments[alignment]
        ? [{ offset: offset / 20, alignment: alignments[alignment] }]
        : []
    },
  )
  if (tabStops.length > 0) style.tabStops = tabStops

  const keepLines = parseOptionalToggle(properties, 'w:keepLines')
  const keepNext = parseOptionalToggle(properties, 'w:keepNext')
  const widowControl = parseOptionalToggle(properties, 'w:widowControl')
  if (keepLines !== undefined) style.keepLines = keepLines
  if (keepNext !== undefined) style.keepNext = keepNext
  if (widowControl !== undefined) style.widowControl = widowControl

  const shading = resolveWordColor(
    child(properties, 'w:shd'),
    theme,
    'w:fill',
    'w:themeFill',
    'w:themeFillTint',
    'w:themeFillShade',
  )
  if (shading) style.shading = { backgroundColor: { rgb: shading } }

  const paragraphBorders = child(properties, 'w:pBdr')
  if (paragraphBorders) {
    style.borderTop = parseParagraphBorder(child(paragraphBorders, 'w:top'), theme)
    style.borderRight = parseParagraphBorder(
      child(paragraphBorders, 'w:end') ?? child(paragraphBorders, 'w:right'),
      theme,
    )
    style.borderBottom = parseParagraphBorder(
      child(paragraphBorders, 'w:bottom'),
      theme,
    )
    style.borderLeft = parseParagraphBorder(
      child(paragraphBorders, 'w:start') ?? child(paragraphBorders, 'w:left'),
      theme,
    )
    style.borderBetween = parseParagraphBorder(
      child(paragraphBorders, 'w:between'),
      theme,
    )
  }

  return Object.keys(style).length > 0 ? style : undefined
}

function namedStyleType(
  styleId: string | undefined,
  styleName: string | undefined,
  outlineLevel: number | undefined,
): NamedStyleType | undefined {
  const value = `${styleId ?? ''} ${styleName ?? ''}`.trim().toLowerCase()
  const heading = value.match(/(?:heading|标题)\s*([1-5])/u)
  if (heading) {
    return (NAMED_STYLE_HEADING_1 + Number(heading[1]) - 1) as NamedStyleType
  }
  if (/(?:^|\s)(?:subtitle|副标题)(?:\s|$)/u.test(value)) {
    return NAMED_STYLE_SUBTITLE
  }
  if (/(?:^|\s)(?:title|标题)(?:\s|$)/u.test(value)) {
    return NAMED_STYLE_TITLE
  }
  if (/(?:^|\s)(?:normal|正文)(?:\s|$)/u.test(value)) {
    return NAMED_STYLE_NORMAL
  }
  if (outlineLevel !== undefined && outlineLevel >= 0 && outlineLevel <= 4) {
    return (NAMED_STYLE_HEADING_1 + outlineLevel) as NamedStyleType
  }
  return undefined
}

function createOutlineNavigationParagraphStyle(
  style: IParagraphStyle | undefined,
  paragraphId: string,
): IParagraphStyle | undefined {
  const namedType = style?.namedStyleType
  const isHeading =
    namedType !== undefined &&
    namedType >= NAMED_STYLE_HEADING_1 &&
    namedType <= NAMED_STYLE_HEADING_5
  if (!style || (namedType !== NAMED_STYLE_TITLE && !isHeading)) return style

  return {
    ...style,
    headingId: paragraphId,
    ...(isHeading
      ? { outlineLevel: namedType - NAMED_STYLE_HEADING_1 }
      : {}),
  }
}

class DocumentStyleResolver {
  private readonly resolved = new Map<string, DocumentStyleDefinition>()

  constructor(
    readonly theme: DocumentTheme,
    readonly defaultParagraphStyle: IParagraphStyle | undefined,
    readonly defaultRunStyle: ITextStyle | undefined,
    private readonly definitions: ReadonlyMap<string, DocumentStyleDefinition>,
  ) {}

  private resolveDefinition(
    styleId: string | undefined,
    stack = new Set<string>(),
  ): DocumentStyleDefinition | undefined {
    if (!styleId) return undefined
    const cached = this.resolved.get(styleId)
    if (cached) return cached
    const definition = this.definitions.get(styleId)
    if (!definition || stack.has(styleId)) return definition
    stack.add(styleId)
    const base = this.resolveDefinition(definition.basedOn, stack)
    stack.delete(styleId)
    const result: DocumentStyleDefinition = {
      ...definition,
      paragraphStyle: mergeParagraphStyles(
        base?.paragraphStyle,
        definition.paragraphStyle,
      ),
      runStyle: mergeTextStyles(base?.runStyle, definition.runStyle),
      tableStyle: mergeTableStyles(base?.tableStyle, definition.tableStyle),
    }
    this.resolved.set(styleId, result)
    return result
  }

  resolveParagraph(properties: XmlElement | undefined): ResolvedParagraphStyle {
    const styleId = attribute(child(properties, 'w:pStyle'), 'w:val')
    const definition = this.resolveDefinition(styleId)
    const direct = parseParagraphStyle(properties, this.theme)
    const inheritedParagraphStyle = mergeParagraphStyles(
      this.defaultParagraphStyle,
      definition?.paragraphStyle,
      direct,
    )
    const namedType = namedStyleType(
      styleId,
      definition?.name,
      inheritedParagraphStyle?.outlineLevel,
    )
    const paragraphStyle = mergeParagraphStyles(
      inheritedParagraphStyle,
      namedType === undefined ? undefined : { namedStyleType: namedType },
    )
    const paragraphMarkRun = parseRunStyle(child(properties, 'w:rPr'), this.theme)
    return {
      paragraphStyle,
      runStyle: mergeTextStyles(
        this.defaultRunStyle,
        definition?.runStyle,
        paragraphMarkRun,
      ),
    }
  }

  resolveRun(
    runProperties: XmlElement | undefined,
    paragraphRunStyle: ITextStyle | undefined,
  ): ITextStyle | undefined {
    const styleId = attribute(child(runProperties, 'w:rStyle'), 'w:val')
    const definition = this.resolveDefinition(styleId)
    return mergeTextStyles(
      paragraphRunStyle,
      definition?.runStyle,
      parseRunStyle(runProperties, this.theme),
    )
  }

  resolveTable(properties: XmlElement | undefined): ParsedTableStyle | undefined {
    const styleId = attribute(child(properties, 'w:tblStyle'), 'w:val')
    const definition = this.resolveDefinition(styleId)
    return mergeTableStyles(definition?.tableStyle, {
      borders: parseTableBorders(child(properties, 'w:tblBorders'), this.theme),
      cellMargin: parseTableCellMargin(child(properties, 'w:tblCellMar')),
    })
  }
}

function parseDocumentStyles(
  xml: string | undefined,
  theme: DocumentTheme,
): DocumentStyleResolver {
  if (!xml) return new DocumentStyleResolver(theme, undefined, undefined, new Map())
  const root = findFirst(parseXml(xml), 'w:styles')
  const defaults = child(root, 'w:docDefaults')
  const defaultRunStyle = parseRunStyle(
    child(child(defaults, 'w:rPrDefault'), 'w:rPr'),
    theme,
  )
  const defaultParagraphStyle = parseParagraphStyle(
    child(child(defaults, 'w:pPrDefault'), 'w:pPr'),
    theme,
  )
  const definitions = new Map<string, DocumentStyleDefinition>()
  for (const style of children(root, 'w:style')) {
    const id = attribute(style, 'w:styleId')
    if (!id) continue
    const tableProperties = child(style, 'w:tblPr')
    definitions.set(id, {
      id,
      type: attribute(style, 'w:type'),
      name: attribute(child(style, 'w:name'), 'w:val'),
      basedOn: attribute(child(style, 'w:basedOn'), 'w:val'),
      paragraphStyle: parseParagraphStyle(child(style, 'w:pPr'), theme),
      runStyle: parseRunStyle(child(style, 'w:rPr'), theme),
      tableStyle: tableProperties
        ? {
            borders: parseTableBorders(
              child(tableProperties, 'w:tblBorders'),
              theme,
            ),
            cellMargin: parseTableCellMargin(
              child(tableProperties, 'w:tblCellMar'),
            ),
          }
        : undefined,
    })
  }
  return new DocumentStyleResolver(
    theme,
    defaultParagraphStyle,
    defaultRunStyle,
    definitions,
  )
}

function parseDocumentSettings(xml: string | undefined): DocumentSettings {
  if (!xml) return {}
  const root = findFirst(parseXml(xml), 'w:settings')
  const defaultTabStop = numberAttribute(child(root, 'w:defaultTabStop'), 'w:val')
  return {
    ...(defaultTabStop !== undefined ? { defaultTabStop: defaultTabStop / 20 } : {}),
    ...(toggleIsEnabled(child(root, 'w:evenAndOddHeaders'))
      ? { evenAndOddHeaders: TRUE }
      : {}),
  }
}

function parseDrawingReference(element: XmlElement): DrawingReference | undefined {
  const blip = descendants(element, 'a:blip')[0]
  const relationshipId = attribute(blip, 'r:embed')
  if (!relationshipId) return undefined
  const extent = descendants(element, 'wp:extent')[0]
  const widthEmu = numberAttribute(extent, 'cx') ?? 3_048_000
  const heightEmu = numberAttribute(extent, 'cy') ?? 1_714_500
  const properties = descendants(element, 'wp:docPr')[0]
  return {
    relationshipId,
    width: Math.max(1, Math.round(widthEmu / 9_525)),
    height: Math.max(1, Math.round(heightEmu / 9_525)),
    title: attribute(properties, 'name') ?? '导入的图片',
    description: attribute(properties, 'descr') ?? '',
  }
}

function imageMimeType(
  fileName: string,
): DocumentImportedImageFile['contentType'] | undefined {
  const extension = path.posix.extname(fileName).toLowerCase()
  const types: Record<string, DocumentImportedImageFile['contentType']> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
  }
  return types[extension]
}

function collectBlockElements(container: XmlElement): XmlElement[] {
  const result: XmlElement[] = []
  const transparentContainers = new Set([
    'w:customXml',
    'w:ins',
    'w:moveTo',
    'w:sdt',
    'w:sdtContent',
  ])

  for (const element of container.children) {
    if (element.name === 'w:p' || element.name === 'w:tbl') {
      result.push(element)
    } else if (transparentContainers.has(element.name)) {
      result.push(...collectBlockElements(element))
    }
  }
  return result
}

/**
 * Word writes the same text box twice when it includes both DrawingML and
 * legacy VML fallbacks. Prefer the modern mc:Choice branch so the visible
 * text is imported once, while still accepting older VML-only documents.
 */
function collectTextBoxContents(container: XmlElement): XmlElement[] {
  const result: XmlElement[] = []
  const visit = (element: XmlElement): void => {
    if (element.name === 'w:txbxContent') {
      result.push(element)
      return
    }
    if (element.name === 'mc:AlternateContent') {
      const preferred = child(element, 'mc:Choice') ?? child(element, 'mc:Fallback')
      if (preferred) visit(preferred)
      return
    }
    for (const nested of element.children) visit(nested)
  }
  for (const element of container.children) visit(element)
  return result
}

function tableCellColumnSpan(element: XmlElement): number {
  return Math.max(
    1,
    Math.floor(
      numberAttribute(child(child(element, 'w:tcPr'), 'w:gridSpan'), 'w:val') ??
        1,
    ),
  )
}

function tableCellVerticalMerge(
  element: XmlElement,
): VerticalMergeKind | undefined {
  const merge = child(child(element, 'w:tcPr'), 'w:vMerge')
  if (!merge) return undefined
  return attribute(merge, 'w:val')?.toLowerCase() === 'restart'
    ? 'restart'
    : 'continue'
}

function planWordTableRow(element: XmlElement): PlannedWordTableRow {
  const rowProperties = child(element, 'w:trPr')
  let columnIndex = Math.max(
    0,
    Math.floor(numberAttribute(child(rowProperties, 'w:gridBefore'), 'w:val') ?? 0),
  )
  const cells = children(element, 'w:tc').map((cell): PlannedWordTableCell => {
    const columnSpan = tableCellColumnSpan(cell)
    const verticalMerge = tableCellVerticalMerge(cell)
    const planned = {
      columnSpan,
      element: cell,
      startColumn: columnIndex,
      ...(verticalMerge ? { verticalMerge } : {}),
    }
    columnIndex += columnSpan
    return planned
  })
  const trailingColumns = Math.max(
    0,
    Math.floor(numberAttribute(child(rowProperties, 'w:gridAfter'), 'w:val') ?? 0),
  )
  return { cells, columnCount: columnIndex + trailingColumns }
}

function rangesOverlap(
  firstStart: number,
  firstSpan: number,
  secondStart: number,
  secondSpan: number,
): boolean {
  return (
    firstStart < secondStart + secondSpan &&
    secondStart < firstStart + firstSpan
  )
}

function coveredTableCell(): ITableCell {
  return { rowSpan: 0, columnSpan: 0 }
}

function emptyParagraphElement(): XmlElement {
  return { name: 'w:p', attributes: {}, children: [] }
}

class DocumentComposer {
  private dataStream = ''
  private readonly textRuns: ITextRun[] = []
  private readonly paragraphs: IParagraph[] = []
  private readonly sectionBreaks: ISectionBreak[] = []
  private readonly tableAnchors: Array<{
    startIndex: number
    endIndex: number
    tableId: string
  }> = []
  private readonly customBlocks: Array<{
    startIndex: number
    blockId: string
    blockType: 0
  }> = []
  private readonly tableSource: Record<string, ITable> = {}
  private readonly drawings: Record<string, IDocDrawingBase> = {}
  private readonly drawingOrder: string[] = []
  private readonly lists: Record<string, IListData> = {}
  private readonly imageFilesByTarget = new Map<
    string,
    DocumentImportedImageFile
  >()
  private extractedImageBytes = 0

  constructor(private readonly options: ComposerOptions) {
    this.createLists()
  }

  private createLists(): void {
    for (const [numberingId, definition] of this.options.numbering) {
      const levels = [...definition.levels.entries()]
      const isBullet = levels.every(([, level]) => level.format === 'bullet')
      this.lists[`docx-list:${numberingId}`] = {
        listType: isBullet ? 'BULLET_LIST' : 'ORDER_LIST',
        nestingLevel: Array.from({ length: 9 }, (_, index) => {
          const level = definition.levels.get(index) ?? definition.levels.get(0)
          const bullet = level?.format === 'bullet'
          return {
            bulletAlignment: 1,
            glyphFormat: level?.levelText ?? (bullet ? '•' : `%${index + 1}.`),
            startNumber: level?.startNumber ?? 1,
            glyphType: bullet ? 0 : 2,
            ...(bullet ? { glyphSymbol: level?.levelText || '•' } : {}),
          }
        }),
      }
    }
  }

  private appendText(text: string, style?: ITextStyle): void {
    if (!text) return
    const remaining = this.options.limits.maxDocCharacters - this.dataStream.length
    if (remaining <= 0 || text.length > remaining) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        'DOCX 文档文字内容过多，暂时无法导入。',
      )
    }
    const start = this.dataStream.length
    this.dataStream += text
    if (!style || Object.keys(style).length === 0) return
    const previous = this.textRuns[this.textRuns.length - 1]
    if (previous?.ed === start && JSON.stringify(previous.ts) === JSON.stringify(style)) {
      previous.ed = this.dataStream.length
    } else {
      this.textRuns.push({ st: start, ed: this.dataStream.length, ts: style })
    }
  }

  private parseRuns(
    container: XmlElement,
    paragraphRunStyle: ITextStyle | undefined,
  ): Array<ParsedRun | DrawingReference> {
    const result: Array<ParsedRun | DrawingReference> = []
    const visit = (element: XmlElement): void => {
      if (element.name === 'w:del') return
      if (element.name === 'w:r') {
        const style = this.options.styles.resolveRun(
          child(element, 'w:rPr'),
          paragraphRunStyle,
        )
        const visitRunContent = (item: XmlElement): void => {
          if (item.name === 'w:rPr') return
          if (item.name === 'w:txbxContent') return
          if (item.name === 'mc:AlternateContent') {
            const preferred =
              child(item, 'mc:Choice') ?? child(item, 'mc:Fallback')
            if (preferred) visitRunContent(preferred)
            return
          }
          if (item.name === 'w:t' || item.name === 'w:instrText') {
            result.push({ text: textContent(item), style })
          } else if (item.name === 'w:tab') {
            result.push({ text: '\t', style })
          } else if (item.name === 'w:br' || item.name === 'w:cr') {
            const breakType = attribute(item, 'w:type')
            result.push({ text: breakType === 'page' ? '\f' : '\v', style })
          } else if (item.name === 'w:drawing') {
            const drawing = parseDrawingReference(item)
            if (drawing) result.push(drawing)
          } else {
            for (const nested of item.children) visitRunContent(nested)
          }
        }
        for (const item of element.children) visitRunContent(item)
        return
      }
      if (element.name === 'w:hyperlink') {
        this.options.warnings.add('超链接文字已导入，但链接地址暂未保留。')
      }
      for (const nested of element.children) visit(nested)
    }
    for (const element of container.children) visit(element)
    return result
  }

  private async appendDrawing(reference: DrawingReference): Promise<void> {
    if (this.drawingOrder.length >= this.options.limits.maxImages) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        `单个 DOCX 最多导入 ${this.options.limits.maxImages} 张图片。`,
      )
    }
    const relationship = this.options.relationships.get(reference.relationshipId)
    if (!relationship || !relationship.type.endsWith('/image')) {
      this.options.warnings.add('部分图片引用无效，已跳过。')
      return
    }
    const normalizedTarget = path.posix.normalize(
      path.posix.join('word', relationship.target),
    )
    if (!normalizedTarget.startsWith('word/')) {
      this.options.warnings.add('部分图片路径无效，已跳过。')
      return
    }
    let importedImage = this.imageFilesByTarget.get(normalizedTarget)
    if (!importedImage) {
      const imageFile = this.options.zip.file(normalizedTarget)
      const mimeType = imageMimeType(normalizedTarget)
      if (!imageFile || !mimeType) {
        this.options.warnings.add(
          '部分图片格式暂不支持；当前仅导入 PNG、JPEG、GIF、BMP 和 WebP。',
        )
        return
      }
      const bytes = await imageFile.async('uint8array')
      if (bytes.byteLength > this.options.limits.maxImageBytes) {
        throw new DocumentImportError(
          'DOCX_DOCUMENT_TOO_LARGE',
          `DOCX 中单张图片不能超过 ${this.options.limits.maxImageBytes} 字节。`,
        )
      }
      this.extractedImageBytes += bytes.byteLength
      if (this.extractedImageBytes > this.options.limits.maxImageTotalBytes) {
        throw new DocumentImportError(
          'DOCX_DOCUMENT_TOO_LARGE',
          `DOCX 内图片总大小不能超过 ${this.options.limits.maxImageTotalBytes} 字节。`,
        )
      }
      importedImage = {
        body: bytes,
        contentType: mimeType,
        fileId: randomUUID(),
        originalName: path.posix.basename(normalizedTarget),
      }
      this.imageFilesByTarget.set(normalizedTarget, importedImage)
    }
    const drawingId = `image:${randomUUID()}`
    const source = createDocumentFileSource(
      importedImage.fileId,
      path.posix.extname(importedImage.originalName).slice(1),
    )
    const drawing = {
      drawingId,
      title: reference.title,
      description: reference.description,
      imageSourceType: 'UUID',
      source,
      drawingType: 0,
      unitId: this.options.documentId,
      subUnitId: this.options.documentId,
      transform: { width: reference.width, height: reference.height, angle: 0 },
      docTransform: {
        size: { width: reference.width, height: reference.height },
        angle: 0,
        positionH: { relativeFrom: 2, posOffset: 0 },
        positionV: { relativeFrom: 2, posOffset: 0 },
      },
      layoutType: 0,
    } as IDocDrawingBase
    this.drawings[drawingId] = drawing
    this.drawingOrder.push(drawingId)
    const startIndex = this.dataStream.length
    this.dataStream += CUSTOM_BLOCK_TOKEN
    this.customBlocks.push({ startIndex, blockId: drawingId, blockType: 0 })
  }

  private paragraphBullet(properties: XmlElement | undefined): IParagraph['bullet'] {
    const numberingProperties = child(properties, 'w:numPr')
    const numberingId = attribute(child(numberingProperties, 'w:numId'), 'w:val')
    if (!numberingId) return undefined
    const definition = this.options.numbering.get(numberingId)
    const level = Math.max(
      0,
      Math.min(8, numberAttribute(child(numberingProperties, 'w:ilvl'), 'w:val') ?? 0),
    )
    const levelDefinition = definition?.levels.get(level) ?? definition?.levels.get(0)
    return {
      listId: `docx-list:${numberingId}`,
      listType: levelDefinition?.format === 'bullet' ? 'BULLET_LIST' : 'ORDER_LIST',
      nestingLevel: level,
    }
  }

  async appendParagraph(element: XmlElement): Promise<void> {
    if (this.paragraphs.length >= this.options.limits.maxDocParagraphs) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        `单个 DOCX 最多导入 ${this.options.limits.maxDocParagraphs} 个段落。`,
      )
    }
    const properties = child(element, 'w:pPr')
    const resolvedStyle = this.options.styles.resolveParagraph(properties)
    const parsedRuns = this.parseRuns(element, resolvedStyle.runStyle)
    const textBoxContents = collectTextBoxContents(element)
    for (const item of parsedRuns) {
      if ('relationshipId' in item) await this.appendDrawing(item)
      else this.appendText(item.text, item.style)
    }
    if (parsedRuns.length > 0 || textBoxContents.length === 0) {
      const startIndex = this.dataStream.length
      this.dataStream += '\r'
      const paragraphId = randomUUID()
      const paragraphStyle = createOutlineNavigationParagraphStyle(
        resolvedStyle.paragraphStyle,
        paragraphId,
      )
      const paragraph: IParagraph = {
        startIndex,
        paragraphId,
        ...(paragraphStyle
          ? { paragraphStyle }
          : {}),
        ...(this.paragraphBullet(properties)
          ? { bullet: this.paragraphBullet(properties) }
          : {}),
      }
      this.paragraphs.push(paragraph)
    }

    for (const textBox of textBoxContents) {
      for (const block of collectBlockElements(textBox)) {
        if (block.name === 'w:p') await this.appendParagraph(block)
        else {
          await this.appendTable(block)
        }
      }
    }
  }

  private parseCell(
    element: XmlElement,
    tableStyle: ParsedTableStyle | undefined,
    rowIndex: number,
    rowCount: number,
    columnIndex: number,
    columnSpan: number,
    columnCount: number,
  ): ITableCell {
    const properties = child(element, 'w:tcPr')
    const width = numberAttribute(child(properties, 'w:tcW'), 'w:w')
    const span = numberAttribute(child(properties, 'w:gridSpan'), 'w:val')
    const shading = resolveWordColor(
      child(properties, 'w:shd'),
      this.options.styles.theme,
      'w:fill',
      'w:themeFill',
      'w:themeFillTint',
      'w:themeFillShade',
    )
    const vertical = attribute(child(properties, 'w:vAlign'), 'w:val')
    const verticalMap: Record<string, VerticalAlignmentType> = {
      top: 2 as VerticalAlignmentType,
      center: 3 as VerticalAlignmentType,
      bottom: 4 as VerticalAlignmentType,
    }
    const tableBorders = tableStyle?.borders
    const inheritedBorders: ParsedTableBorders = {
      top:
        rowIndex === 0
          ? tableBorders?.top
          : tableBorders?.insideHorizontal,
      bottom:
        rowIndex === rowCount - 1
          ? tableBorders?.bottom
          : tableBorders?.insideHorizontal,
      left:
        columnIndex === 0 ? tableBorders?.left : tableBorders?.insideVertical,
      right:
        columnIndex + columnSpan >= columnCount
          ? tableBorders?.right
          : tableBorders?.insideVertical,
    }
    const directBorders = parseTableBorders(
      child(properties, 'w:tcBorders'),
      this.options.styles.theme,
    )
    const borders = { ...inheritedBorders, ...directBorders }
    const margin = parseTableCellMargin(
      child(properties, 'w:tcMar'),
      tableStyle?.cellMargin ?? {
        start: { v: 10 },
        end: { v: 10 },
        top: { v: 5 },
        bottom: { v: 5 },
      },
    )
    return {
      ...(margin ? { margin } : {}),
      ...(width !== undefined
        ? { size: { type: 1, width: { v: width / 20 } } }
        : {}),
      ...(span && span > 1 ? { columnSpan: span } : {}),
      ...(shading ? { backgroundColor: { rgb: shading } } : {}),
      ...(vertical && verticalMap[vertical] !== undefined
        ? { vAlign: verticalMap[vertical] }
        : {}),
      ...(borders.top ? { borderTop: borders.top } : {}),
      ...(borders.right ? { borderRight: borders.right } : {}),
      ...(borders.bottom ? { borderBottom: borders.bottom } : {}),
      ...(borders.left ? { borderLeft: borders.left } : {}),
    }
  }

  async appendTable(element: XmlElement): Promise<void> {
    if (Object.keys(this.tableSource).length >= this.options.limits.maxDocTables) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        `单个 DOCX 最多导入 ${this.options.limits.maxDocTables} 个表格。`,
      )
    }
    const tableId = `table:${randomUUID()}`
    const startIndex = this.dataStream.length
    this.dataStream += TABLE_START_TOKEN
    const rowElements = children(element, 'w:tr')
    const gridWidths = children(child(element, 'w:tblGrid'), 'w:gridCol').map(
      (grid) => numberAttribute(grid, 'w:w'),
    )
    const plannedRows = rowElements.map(planWordTableRow)
    const maximumColumns = Math.max(
      1,
      gridWidths.length,
      ...plannedRows.map((row) => row.columnCount),
    )
    if (rowElements.length > this.options.limits.maxDocTableRows || maximumColumns > this.options.limits.maxDocTableColumns || rowElements.length * maximumColumns > this.options.limits.maxDocTableCells) {
      throw new DocumentImportError('DOCX_DOCUMENT_TOO_LARGE', 'Word 表格行列或逻辑单元格超过资源限制。')
    }
    const tableRows: ITableRow[] = []
    const tableProperties = child(element, 'w:tblPr')
    const tableStyle = this.options.styles.resolveTable(tableProperties)
    const activeVerticalMerges = new Map<number, ActiveVerticalMerge>()

    for (const [rowIndex, rowElement] of rowElements.entries()) {
      this.dataStream += TABLE_ROW_START_TOKEN
      const previousVerticalMerges = new Map(activeVerticalMerges)
      const continuedVerticalMerges = new Set<number>()
      const plannedCells = plannedRows[rowIndex]?.cells ?? []
      const logicalCells = new Array<
        { cell: ITableCell; source?: XmlElement } | undefined
      >(maximumColumns)

      for (const plannedCell of plannedCells) {
        const { columnSpan, element: cellElement, startColumn, verticalMerge } =
          plannedCell
        if (verticalMerge === 'continue') {
          const activeMerge = activeVerticalMerges.get(startColumn)
          if (activeMerge?.columnSpan === columnSpan) {
            activeMerge.anchorCell.rowSpan =
              (activeMerge.anchorCell.rowSpan ?? 1) + 1
            continuedVerticalMerges.add(startColumn)
            for (let offset = 0; offset < columnSpan; offset += 1) {
              logicalCells[startColumn + offset] = { cell: coveredTableCell() }
            }
            continue
          }
          this.options.warnings.add(
            '部分纵向合并结构不完整，已按普通单元格导入。',
          )
        }

        for (const [activeStart, activeMerge] of activeVerticalMerges) {
          if (
            rangesOverlap(
              startColumn,
              columnSpan,
              activeStart,
              activeMerge.columnSpan,
            )
          ) {
            activeVerticalMerges.delete(activeStart)
          }
        }

        const cell = this.parseCell(
          cellElement,
          tableStyle,
          rowIndex,
          rowElements.length,
          startColumn,
          columnSpan,
          maximumColumns,
        )
        logicalCells[startColumn] = { cell, source: cellElement }
        for (let offset = 1; offset < columnSpan; offset += 1) {
          logicalCells[startColumn + offset] = { cell: coveredTableCell() }
        }
        if (verticalMerge === 'restart') {
          activeVerticalMerges.set(startColumn, { anchorCell: cell, columnSpan })
        }
      }

      for (const [startColumn, previousMerge] of previousVerticalMerges) {
        if (
          !continuedVerticalMerges.has(startColumn) &&
          activeVerticalMerges.get(startColumn) === previousMerge
        ) {
          activeVerticalMerges.delete(startColumn)
        }
      }

      for (let columnIndex = 0; columnIndex < maximumColumns; columnIndex += 1) {
        if (!logicalCells[columnIndex]) {
          logicalCells[columnIndex] = {
            cell: this.parseCell(
              { name: 'w:tc', attributes: {}, children: [] },
              tableStyle,
              rowIndex,
              rowElements.length,
              columnIndex,
              1,
              maximumColumns,
            ),
          }
        }
      }

      const tableCells: ITableCell[] = []
      for (const logicalCell of logicalCells) {
        if (!logicalCell) continue
        this.dataStream += TABLE_CELL_START_TOKEN
        tableCells.push(logicalCell.cell)
        const blocks = logicalCell.source
          ? collectBlockElements(logicalCell.source)
          : []
        for (const block of blocks) {
          if (block.name === 'w:p') await this.appendParagraph(block)
          else {
            this.options.warnings.add('嵌套表格已按普通段落简化导入。')
            for (const paragraph of descendants(block, 'w:p')) {
              await this.appendParagraph(paragraph)
            }
          }
        }
        if (blocks.length === 0) {
          await this.appendParagraph(emptyParagraphElement())
        }
        const sectionStart = this.dataStream.length
        this.dataStream += '\n'
        this.sectionBreaks.push({
          startIndex: sectionStart,
          sectionId: randomUUID(),
        })
        this.dataStream += TABLE_CELL_END_TOKEN
      }
      this.dataStream += TABLE_ROW_END_TOKEN
      const rowProperties = child(rowElement, 'w:trPr')
      const rowHeight = numberAttribute(child(rowProperties, 'w:trHeight'), 'w:val')
      const rowHeightRule = attribute(child(rowProperties, 'w:trHeight'), 'w:hRule')
      tableRows.push({
        tableCells,
        trHeight: {
          val: { v: rowHeight ? rowHeight / 20 : 30 },
          hRule: rowHeightRule === 'exact' ? 2 : rowHeightRule === 'atLeast' ? 1 : 0,
        },
        ...(rowIndex === 0 ? { isFirstRow: TRUE } : {}),
        ...(toggleIsEnabled(child(rowProperties, 'w:tblHeader'))
          ? { repeatHeaderRow: TRUE }
          : {}),
        ...(toggleIsEnabled(child(rowProperties, 'w:cantSplit'))
          ? { cantSplit: TRUE }
          : {}),
      })
    }
    this.dataStream += TABLE_END_TOKEN
    const endIndex = this.dataStream.length
    this.tableAnchors.push({ startIndex, endIndex, tableId })

    const tableColumns: ITableColumn[] = Array.from(
      { length: Math.max(maximumColumns, gridWidths.length) },
      (_, index) => ({
        size: {
          type: 1,
          width: { v: (gridWidths[index] ?? 1_800) / 20 },
        },
      }),
    )
    const totalWidth = tableColumns.reduce(
      (sum, column) => sum + column.size.width.v,
      0,
    )
    const alignment = attribute(child(tableProperties, 'w:jc'), 'w:val')
    this.tableSource[tableId] = {
      tableId,
      tableRows,
      tableColumns,
      align: alignment === 'center' ? 1 : alignment === 'right' || alignment === 'end' ? 2 : 0,
      indent: { v: 0 },
      textWrap: 0,
      position: {
        positionH: { relativeFrom: 5, posOffset: 0 },
        positionV: { relativeFrom: 4, posOffset: 0 },
      },
      dist: { distT: 0, distB: 0, distL: 0, distR: 0 },
      size: { type: 0, width: { v: totalWidth } },
      cellMargin: tableStyle?.cellMargin ?? {
        start: { v: 10 },
        end: { v: 10 },
        top: { v: 5 },
        bottom: { v: 5 },
      },
      layout: attribute(child(tableProperties, 'w:tblLayout'), 'w:type') === 'fixed' ? 1 : 0,
    }

    const trailingParagraph = this.dataStream.length
    this.dataStream += '\r'
    this.paragraphs.push({
      startIndex: trailingParagraph,
      paragraphId: randomUUID(),
    })
  }

  async appendBody(body: XmlElement): Promise<void> {
    for (const element of collectBlockElements(body)) {
      if (element.name === 'w:p') await this.appendParagraph(element)
      if (element.name === 'w:tbl') await this.appendTable(element)
    }
    if (this.dataStream.length === 0) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_EMPTY',
        'DOCX 文档中没有可导入的正文内容。',
      )
    }
    const sectionStart = this.dataStream.length
    this.dataStream += '\n'
    this.sectionBreaks.push({
      startIndex: sectionStart,
      sectionId: randomUUID(),
    })
  }

  createDocument(
    title: string,
    sectionProperties: XmlElement | undefined,
  ): IDocumentData {
    const pageSize = child(sectionProperties, 'w:pgSz')
    const pageMargins = child(sectionProperties, 'w:pgMar')
    const pageWidth = numberAttribute(pageSize, 'w:w')
    const pageHeight = numberAttribute(pageSize, 'w:h')
    const marginTop = numberAttribute(pageMargins, 'w:top')
    const marginBottom = numberAttribute(pageMargins, 'w:bottom')
    const marginLeft = numberAttribute(pageMargins, 'w:left')
    const marginRight = numberAttribute(pageMargins, 'w:right')

    const documentStyle: IDocumentStyle = {
      documentFlavor: DOCUMENT_FLAVOR_TRADITIONAL,
      pageSize: {
        width: pageWidth ? pageWidth / 20 : 595,
        height: pageHeight ? pageHeight / 20 : 842,
      },
      pageOrient: attribute(pageSize, 'w:orient') === 'landscape' ? 1 : 0,
      marginTop: marginTop !== undefined ? marginTop / 20 : 72,
      marginBottom: marginBottom !== undefined ? marginBottom / 20 : 72,
      marginLeft: marginLeft !== undefined ? marginLeft / 20 : 72,
      marginRight: marginRight !== undefined ? marginRight / 20 : 72,
      marginHeader:
        numberAttribute(pageMargins, 'w:header') !== undefined
          ? numberAttribute(pageMargins, 'w:header')! / 20
          : 36,
      marginFooter:
        numberAttribute(pageMargins, 'w:footer') !== undefined
          ? numberAttribute(pageMargins, 'w:footer')! / 20
          : 36,
      ...(this.options.settings.defaultTabStop !== undefined
        ? { defaultTabStop: this.options.settings.defaultTabStop }
        : {}),
      ...(this.options.styles.defaultRunStyle
        ? { textStyle: this.options.styles.defaultRunStyle }
        : {}),
    }

    return {
      id: this.options.documentId,
      title,
      locale: 'zhCN' as IDocumentData['locale'],
      body: {
        dataStream: this.dataStream,
        textRuns: this.textRuns,
        paragraphs: this.paragraphs,
        sectionBreaks: this.sectionBreaks,
        tables: this.tableAnchors,
        customBlocks: this.customBlocks,
      },
      documentStyle,
      lists: this.lists,
      tableSource: this.tableSource,
      drawings: this.drawings,
      drawingsOrder: this.drawingOrder,
    }
  }

  getStats(): DocumentImportStats {
    return {
      paragraphCount: this.paragraphs.length,
      tableCount: Object.keys(this.tableSource).length,
      imageCount: this.drawingOrder.length,
      characterCount: this.dataStream.length,
    }
  }

  getImageFiles(): DocumentImportedImageFile[] {
    return [...this.imageFilesByTarget.values()]
  }
}

type HeaderFooterKind = 'header' | 'footer'
type HeaderFooterData = IHeaderData | IFooterData

async function importHeaderFooterPart(
  kind: HeaderFooterKind,
  relationship: ImageRelationship,
  options: Omit<ComposerOptions, 'relationships'>,
): Promise<{ data: HeaderFooterData; imageFiles: DocumentImportedImageFile[]; stats: DocumentImportStats } | undefined> {
  const partPath = resolveRelationshipTarget('word/document.xml', relationship.target)
  if (!partPath.startsWith('word/')) {
    options.warnings.add(`部分${kind === 'header' ? '页眉' : '页脚'}路径无效，已跳过。`)
    return undefined
  }
  const xml = await readZipText(options.zip, partPath, false, options.limits.maxXmlBytes)
  if (!xml) {
    options.warnings.add(`部分${kind === 'header' ? '页眉' : '页脚'}内容缺失，已跳过。`)
    return undefined
  }
  const root = findFirst(parseXml(xml), kind === 'header' ? 'w:hdr' : 'w:ftr')
  if (!root) {
    options.warnings.add(`部分${kind === 'header' ? '页眉' : '页脚'}结构无效，已跳过。`)
    return undefined
  }

  const relationships = parseRelationships(
    await readZipText(options.zip, relationshipsPartPath(partPath), false, options.limits.maxXmlBytes),
  )
  const composer = new DocumentComposer({ ...options, relationships })
  await composer.appendBody(root)
  const snapshot = composer.createDocument('', undefined)
  const segmentId = `${kind}:${randomUUID()}`
  const common = {
    body: snapshot.body!,
    lists: snapshot.lists,
    tableSource: snapshot.tableSource,
    drawings: snapshot.drawings,
    drawingsOrder: snapshot.drawingsOrder,
  }
  return {
    data:
      kind === 'header'
        ? { ...common, headerId: segmentId }
        : { ...common, footerId: segmentId },
    imageFiles: composer.getImageFiles(),
    stats: composer.getStats(),
  }
}

function headerFooterReferenceKey(
  kind: HeaderFooterKind,
  variant: string,
): keyof IDocumentStyle | undefined {
  if (kind === 'header') {
    if (variant === 'first') return 'firstPageHeaderId'
    if (variant === 'even') return 'evenPageHeaderId'
    if (variant === 'default') return 'defaultHeaderId'
  } else {
    if (variant === 'first') return 'firstPageFooterId'
    if (variant === 'even') return 'evenPageFooterId'
    if (variant === 'default') return 'defaultFooterId'
  }
  return undefined
}

export function createDocxImporter(limits: Readonly<OfficeConversionLimits> = { ...DEFAULT_OFFICE_CONVERSION_LIMITS, maxImages: 200, maxImageTotalBytes: 20 * 1024 * 1024 }): DocumentImporter {
  return {
    async importDocx(data, options) {
      assertImportableFile(data, options.fileName, limits.maxInputBytes)
      let zip: JSZip
      try {
        zip = await JSZip.loadAsync(data, { checkCRC32: true })
      } catch {
        throw new DocumentImportError(
          'DOCX_FILE_INVALID',
          'DOCX 文件结构损坏，无法读取。',
        )
      }
      if (!zip.file('[Content_Types].xml')) {
        throw new DocumentImportError(
          'DOCX_FILE_INVALID',
          '请选择有效的 Office Open XML（.docx）文件。',
        )
      }

      const [
        documentXml,
        relationshipsXml,
        numberingXml,
        stylesXml,
        settingsXml,
        themeXml,
        coreXml,
      ] =
        await Promise.all([
          readZipText(zip, 'word/document.xml', true, limits.maxXmlBytes),
          readZipText(zip, 'word/_rels/document.xml.rels', false, limits.maxXmlBytes),
          readZipText(zip, 'word/numbering.xml', false, limits.maxXmlBytes),
          readZipText(zip, 'word/styles.xml', false, limits.maxXmlBytes),
          readZipText(zip, 'word/settings.xml', false, limits.maxXmlBytes),
          readZipText(zip, 'word/theme/theme1.xml', false, limits.maxXmlBytes),
          readZipText(zip, 'docProps/core.xml', false, limits.maxXmlBytes),
        ])
      const roots = parseXml(documentXml ?? '')
      const body = findFirst(roots, 'w:body')
      if (!body) {
        throw new DocumentImportError(
          'DOCX_FILE_INVALID',
          'DOCX 文件缺少正文数据。',
        )
      }
      const warnings = new Set<string>()
      const relationships = parseRelationships(relationshipsXml)
      if ([...relationships.values()].some((item) => item.type.endsWith('/footnotes'))) {
        warnings.add('脚注内容暂未导入。')
      }
      if ([...relationships.values()].some((item) => item.type.endsWith('/comments'))) {
        warnings.add('批注内容暂未导入。')
      }
      if (findFirst(roots, 'w:altChunk')) {
        warnings.add('文档中的嵌入式 HTML 内容暂未导入。')
      }
      if (findFirst(roots, 'w:del') || findFirst(roots, 'w:moveFrom')) {
        warnings.add('修订记录未保留，已按当前可见正文导入。')
      }
      if (findFirst(roots, 'w:txbxContent')) {
        warnings.add('文本框文字已按普通段落导入，浮动位置和外框暂未保留。')
      }

      const documentId = options.documentId ?? randomUUID()
      const title = normalizeTitle(options, parseCoreTitle(coreXml))
      const theme = parseDocumentTheme(themeXml)
      const numbering = parseNumbering(numberingXml)
      const settings = parseDocumentSettings(settingsXml)
      const styles = parseDocumentStyles(stylesXml, theme)
      const composerOptions = {
        limits,
        documentId,
        zip,
        numbering,
        settings,
        styles,
        warnings,
      }
      const composer = new DocumentComposer({
        ...composerOptions,
        relationships,
      })
      await composer.appendBody(body)
      const sectionProperties = child(body, 'w:sectPr')
      const document = composer.createDocument(title, sectionProperties)
      const headers: Record<string, IHeaderData> = {}
      const footers: Record<string, IFooterData> = {}
      const imageFiles = [...composer.getImageFiles()]
      const headerFooterDrawingOrder: string[] = []
      const stats = composer.getStats()
      const importedParts = new Map<string, HeaderFooterData>()

      for (const kind of ['header', 'footer'] as const) {
        for (const reference of children(
          sectionProperties,
          kind === 'header' ? 'w:headerReference' : 'w:footerReference',
        )) {
          const relationshipId = attribute(reference, 'r:id')
          const variant = attribute(reference, 'w:type') ?? 'default'
          const relationship = relationshipId
            ? relationships.get(relationshipId)
            : undefined
          if (!relationship || !relationship.type.endsWith(`/${kind}`)) {
            warnings.add(`部分${kind === 'header' ? '页眉' : '页脚'}引用无效，已跳过。`)
            continue
          }
          const partKey = `${kind}:${relationship.target}`
          let segment = importedParts.get(partKey)
          if (!segment) {
            const imported = await importHeaderFooterPart(
              kind,
              relationship,
              composerOptions,
            )
            if (!imported) continue
            segment = imported.data
            importedParts.set(partKey, segment)
            imageFiles.push(...imported.imageFiles)
            stats.paragraphCount += imported.stats.paragraphCount
            stats.tableCount += imported.stats.tableCount
            stats.imageCount += imported.stats.imageCount
            stats.characterCount += imported.stats.characterCount
            headerFooterDrawingOrder.push(...(segment.drawingsOrder ?? []))
            if (kind === 'header') {
              headers[(segment as IHeaderData).headerId] = segment as IHeaderData
            } else {
              footers[(segment as IFooterData).footerId] = segment as IFooterData
            }
          }
          const key = headerFooterReferenceKey(kind, variant)
          const segmentId =
            kind === 'header'
              ? (segment as IHeaderData).headerId
              : (segment as IFooterData).footerId
          if (key) {
            ;(document.documentStyle as unknown as Record<string, unknown>)[key] =
              segmentId
          }
        }
      }
      document.documentStyle.useFirstPageHeaderFooter = toggleIsEnabled(
        child(sectionProperties, 'w:titlePg'),
      )
        ? TRUE
        : FALSE
      document.documentStyle.evenAndOddHeaders =
        settings.evenAndOddHeaders ?? FALSE
      document.headers = headers
      document.footers = footers
      document.headerFooterDrawingsOrder = headerFooterDrawingOrder
      validateDocumentLists(document.lists)
      for (const segment of [
        ...Object.values(headers), ...Object.values(footers),
      ]) validateDocumentLists(segment.lists)
      if (stats.characterCount > limits.maxDocCharacters || stats.paragraphCount > limits.maxDocParagraphs || stats.tableCount > limits.maxDocTables) throw new DocumentImportError('DOCX_DOCUMENT_TOO_LARGE', '正文、页眉页脚累计内容超过资源限制。')
      if (stats.imageCount > limits.maxImages) {
        throw new DocumentImportError(
          'DOCX_DOCUMENT_TOO_LARGE',
          `单个 DOCX 最多导入 ${limits.maxImages} 张图片。`,
        )
      }
      if (
        imageFiles.reduce((total, image) => total + image.body.byteLength, 0) >
        limits.maxImageTotalBytes
      ) {
        throw new DocumentImportError(
          'DOCX_DOCUMENT_TOO_LARGE',
          `DOCX 内图片总大小不能超过 ${limits.maxImageTotalBytes} 字节。`,
        )
      }
      return {
        document,
        imageFiles,
        stats,
        warnings: [...warnings],
      }
    },
  }
}
