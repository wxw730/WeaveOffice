import { randomUUID } from 'node:crypto'
import path from 'node:path'

import type {
  BooleanNumber,
  HorizontalAlign,
  IDocDrawingBase,
  IDocumentData,
  IListData,
  IParagraph,
  IParagraphStyle,
  ITable,
  ITableCell,
  ITableColumn,
  ITableRow,
  ITextRun,
  ITextStyle,
  VerticalAlignmentType,
} from '@univerjs/core'
import {
  MAX_DOCX_FILE_SIZE_BYTES,
  type DocumentImportStats,
} from '@weaveoffice/shared'
import { XMLParser } from 'fast-xml-parser'
import JSZip from 'jszip'

export { DOCX_MIME_TYPE, MAX_DOCX_FILE_SIZE_BYTES } from '@weaveoffice/shared'

const MAX_DOCUMENT_XML_BYTES = 12 * 1024 * 1024
const MAX_DOCUMENT_CHARACTERS = 2_000_000
const MAX_PARAGRAPHS = 100_000
const MAX_TABLES = 1_000
const MAX_IMAGES = 200
const MAX_EXTRACTED_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_SINGLE_IMAGE_BYTES = 14 * 1024 * 1024

const TRUE = 1 as BooleanNumber
const HORIZONTAL_LEFT = 1 as HorizontalAlign
const HORIZONTAL_CENTER = 2 as HorizontalAlign
const HORIZONTAL_RIGHT = 3 as HorizontalAlign
const HORIZONTAL_JUSTIFIED = 4 as HorizontalAlign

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
  documentId: string
  zip: JSZip
  relationships: Map<string, ImageRelationship>
  numbering: Map<string, NumberingDefinition>
  warnings: Set<string>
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
  stats: DocumentImportStats
  warnings: string[]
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

function assertImportableFile(data: Uint8Array, fileName: string): void {
  if (data.byteLength > MAX_DOCX_FILE_SIZE_BYTES) {
    throw new DocumentImportError(
      'DOCX_FILE_TOO_LARGE',
      'DOCX 文件不能超过 20 MB。',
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
  if (value.length > MAX_DOCUMENT_XML_BYTES) {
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

function parseRunStyle(runProperties: XmlElement | undefined): ITextStyle | undefined {
  if (!runProperties) return undefined
  const style: ITextStyle = {}
  const font = child(runProperties, 'w:rFonts')
  const fontName =
    attribute(font, 'w:eastAsia') ??
    attribute(font, 'w:ascii') ??
    attribute(font, 'w:hAnsi')
  const fontSize = numberAttribute(child(runProperties, 'w:sz'), 'w:val')
  const color = normalizeHexColor(attribute(child(runProperties, 'w:color'), 'w:val'))

  if (fontName) style.ff = fontName
  if (fontSize && fontSize > 0) style.fs = fontSize / 2
  if (toggleIsEnabled(child(runProperties, 'w:b'))) style.bl = TRUE
  if (toggleIsEnabled(child(runProperties, 'w:i'))) style.it = TRUE
  if (toggleIsEnabled(child(runProperties, 'w:strike'))) {
    style.st = { s: TRUE }
  }
  const underline = child(runProperties, 'w:u')
  if (toggleIsEnabled(underline)) {
    style.ul = { s: TRUE }
  }
  if (color) style.cl = { rgb: color }
  const verticalAlign = attribute(child(runProperties, 'w:vertAlign'), 'w:val')
  if (verticalAlign === 'superscript') style.va = 1
  if (verticalAlign === 'subscript') style.va = 2
  return Object.keys(style).length > 0 ? style : undefined
}

function parseParagraphStyle(properties: XmlElement | undefined): IParagraphStyle | undefined {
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

  const styleId = attribute(child(properties, 'w:pStyle'), 'w:val')?.toLowerCase()
  const headingMatch = styleId?.match(/^heading([1-5])$/u)
  if (headingMatch) style.namedStyleType = 3 + Number(headingMatch[1])
  if (styleId === 'title') style.namedStyleType = 2
  if (styleId === 'subtitle') style.namedStyleType = 3

  const spacing = child(properties, 'w:spacing')
  const above = numberAttribute(spacing, 'w:before')
  const below = numberAttribute(spacing, 'w:after')
  const line = numberAttribute(spacing, 'w:line')
  if (above !== undefined) style.spaceAbove = { v: above / 20 }
  if (below !== undefined) style.spaceBelow = { v: below / 20 }
  if (line !== undefined) style.lineSpacing = line / 240

  const indentation = child(properties, 'w:ind')
  const start = numberAttribute(indentation, 'w:start') ?? numberAttribute(indentation, 'w:left')
  const end = numberAttribute(indentation, 'w:end') ?? numberAttribute(indentation, 'w:right')
  const firstLine = numberAttribute(indentation, 'w:firstLine')
  const hanging = numberAttribute(indentation, 'w:hanging')
  if (start !== undefined) style.indentStart = { v: start / 20 }
  if (end !== undefined) style.indentEnd = { v: end / 20 }
  if (firstLine !== undefined) style.indentFirstLine = { v: firstLine / 20 }
  if (hanging !== undefined) style.hanging = { v: hanging / 20 }

  return Object.keys(style).length > 0 ? style : undefined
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

function imageMimeType(fileName: string): string | undefined {
  const extension = path.posix.extname(fileName).toLowerCase()
  const types: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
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

class DocumentComposer {
  private dataStream = ''
  private readonly textRuns: ITextRun[] = []
  private readonly paragraphs: IParagraph[] = []
  private readonly sectionBreaks: Array<{ startIndex: number }> = []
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
    const remaining = MAX_DOCUMENT_CHARACTERS - this.dataStream.length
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

  private parseRuns(container: XmlElement): Array<ParsedRun | DrawingReference> {
    const result: Array<ParsedRun | DrawingReference> = []
    const visit = (element: XmlElement): void => {
      if (element.name === 'w:del') return
      if (element.name === 'w:r') {
        const style = parseRunStyle(child(element, 'w:rPr'))
        const visitRunContent = (item: XmlElement): void => {
          if (item.name === 'w:rPr') return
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
    if (this.drawingOrder.length >= MAX_IMAGES) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        `单个 DOCX 最多导入 ${MAX_IMAGES} 张图片。`,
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
    const imageFile = this.options.zip.file(normalizedTarget)
    const mimeType = imageMimeType(normalizedTarget)
    if (!imageFile || !mimeType) {
      this.options.warnings.add('部分图片格式暂不支持，已跳过。')
      return
    }
    const bytes = await imageFile.async('uint8array')
    if (bytes.byteLength > MAX_SINGLE_IMAGE_BYTES) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        'DOCX 中单张图片不能超过 14 MB。',
      )
    }
    this.extractedImageBytes += bytes.byteLength
    if (this.extractedImageBytes > MAX_EXTRACTED_IMAGE_BYTES) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        'DOCX 内图片总大小不能超过 20 MB。',
      )
    }
    const drawingId = `image:${randomUUID()}`
    const source = `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`
    const drawing = {
      drawingId,
      title: reference.title,
      description: reference.description,
      imageSourceType: 'BASE64',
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
    if (this.paragraphs.length >= MAX_PARAGRAPHS) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        `单个 DOCX 最多导入 ${MAX_PARAGRAPHS} 个段落。`,
      )
    }
    for (const item of this.parseRuns(element)) {
      if ('relationshipId' in item) await this.appendDrawing(item)
      else this.appendText(item.text, item.style)
    }
    const properties = child(element, 'w:pPr')
    const startIndex = this.dataStream.length
    this.dataStream += '\r'
    const paragraph: IParagraph = {
      startIndex,
      ...(parseParagraphStyle(properties)
        ? { paragraphStyle: parseParagraphStyle(properties) }
        : {}),
      ...(this.paragraphBullet(properties)
        ? { bullet: this.paragraphBullet(properties) }
        : {}),
    }
    this.paragraphs.push(paragraph)
  }

  private parseCell(element: XmlElement): ITableCell {
    const properties = child(element, 'w:tcPr')
    const width = numberAttribute(child(properties, 'w:tcW'), 'w:w')
    const span = numberAttribute(child(properties, 'w:gridSpan'), 'w:val')
    const shading = normalizeHexColor(attribute(child(properties, 'w:shd'), 'w:fill'))
    const vertical = attribute(child(properties, 'w:vAlign'), 'w:val')
    const verticalMap: Record<string, VerticalAlignmentType> = {
      top: 2 as VerticalAlignmentType,
      center: 3 as VerticalAlignmentType,
      bottom: 4 as VerticalAlignmentType,
    }
    return {
      margin: {
        start: { v: 10 },
        end: { v: 10 },
        top: { v: 5 },
        bottom: { v: 5 },
      },
      ...(width !== undefined
        ? { size: { type: 1, width: { v: width / 20 } } }
        : {}),
      ...(span && span > 1 ? { columnSpan: span } : {}),
      ...(shading ? { backgroundColor: { rgb: shading } } : {}),
      ...(vertical && verticalMap[vertical] !== undefined
        ? { vAlign: verticalMap[vertical] }
        : {}),
    }
  }

  async appendTable(element: XmlElement): Promise<void> {
    if (Object.keys(this.tableSource).length >= MAX_TABLES) {
      throw new DocumentImportError(
        'DOCX_DOCUMENT_TOO_LARGE',
        `单个 DOCX 最多导入 ${MAX_TABLES} 个表格。`,
      )
    }
    const tableId = `table:${randomUUID()}`
    const startIndex = this.dataStream.length
    this.dataStream += TABLE_START_TOKEN
    const rowElements = children(element, 'w:tr')
    const tableRows: ITableRow[] = []
    let maximumColumns = 1

    for (const [rowIndex, rowElement] of rowElements.entries()) {
      this.dataStream += TABLE_ROW_START_TOKEN
      const cellElements = children(rowElement, 'w:tc')
      const tableCells: ITableCell[] = []
      maximumColumns = Math.max(maximumColumns, cellElements.length)
      for (const cellElement of cellElements) {
        this.dataStream += TABLE_CELL_START_TOKEN
        tableCells.push(this.parseCell(cellElement))
        const blocks = collectBlockElements(cellElement)
        for (const block of blocks) {
          if (block.name === 'w:p') await this.appendParagraph(block)
          else {
            this.options.warnings.add('嵌套表格已按普通段落简化导入。')
            for (const paragraph of descendants(block, 'w:p')) {
              await this.appendParagraph(paragraph)
            }
          }
        }
        if (blocks.length === 0) await this.appendParagraph({
          name: 'w:p',
          attributes: {},
          children: [],
        })
        const sectionStart = this.dataStream.length
        this.dataStream += '\n'
        this.sectionBreaks.push({ startIndex: sectionStart })
        this.dataStream += TABLE_CELL_END_TOKEN
      }
      this.dataStream += TABLE_ROW_END_TOKEN
      const rowProperties = child(rowElement, 'w:trPr')
      const rowHeight = numberAttribute(child(rowProperties, 'w:trHeight'), 'w:val')
      tableRows.push({
        tableCells,
        trHeight: { val: { v: rowHeight ? rowHeight / 20 : 30 }, hRule: 0 },
        ...(rowIndex === 0 ? { isFirstRow: TRUE } : {}),
        ...(toggleIsEnabled(child(rowProperties, 'w:cantSplit'))
          ? { cantSplit: TRUE }
          : {}),
      })
    }
    this.dataStream += TABLE_END_TOKEN
    const endIndex = this.dataStream.length
    this.tableAnchors.push({ startIndex, endIndex, tableId })

    const gridWidths = children(child(element, 'w:tblGrid'), 'w:gridCol').map(
      (grid) => numberAttribute(grid, 'w:w'),
    )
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
    const tableProperties = child(element, 'w:tblPr')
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
      cellMargin: {
        start: { v: 10 },
        end: { v: 10 },
        top: { v: 5 },
        bottom: { v: 5 },
      },
      layout: attribute(child(tableProperties, 'w:tblLayout'), 'w:type') === 'fixed' ? 1 : 0,
    }

    const trailingParagraph = this.dataStream.length
    this.dataStream += '\r'
    this.paragraphs.push({ startIndex: trailingParagraph })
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
    this.sectionBreaks.push({ startIndex: sectionStart })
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
      documentStyle: {
        pageSize: {
          width: pageWidth ? pageWidth / 20 : 595,
          height: pageHeight ? pageHeight / 20 : 842,
        },
        marginTop: marginTop !== undefined ? marginTop / 20 : 72,
        marginBottom: marginBottom !== undefined ? marginBottom / 20 : 72,
        marginLeft: marginLeft !== undefined ? marginLeft / 20 : 72,
        marginRight: marginRight !== undefined ? marginRight / 20 : 72,
      },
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
}

export function createDocxImporter(): DocumentImporter {
  return {
    async importDocx(data, options) {
      assertImportableFile(data, options.fileName)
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

      const [documentXml, relationshipsXml, numberingXml, coreXml] =
        await Promise.all([
          readZipText(zip, 'word/document.xml', true),
          readZipText(zip, 'word/_rels/document.xml.rels'),
          readZipText(zip, 'word/numbering.xml'),
          readZipText(zip, 'docProps/core.xml'),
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
      if ([...relationships.values()].some((item) => item.type.endsWith('/header'))) {
        warnings.add('页眉内容暂未导入。')
      }
      if ([...relationships.values()].some((item) => item.type.endsWith('/footer'))) {
        warnings.add('页脚内容暂未导入。')
      }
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
        warnings.add('文本框内容暂未导入。')
      }
      if (findFirst(roots, 'w:vMerge')) {
        warnings.add('表格的纵向合并单元格已简化导入。')
      }

      const documentId = options.documentId ?? randomUUID()
      const title = normalizeTitle(options, parseCoreTitle(coreXml))
      const composer = new DocumentComposer({
        documentId,
        zip,
        relationships,
        numbering: parseNumbering(numberingXml),
        warnings,
      })
      await composer.appendBody(body)
      const document = composer.createDocument(title, child(body, 'w:sectPr'))
      return {
        document,
        stats: composer.getStats(),
        warnings: [...warnings],
      }
    },
  }
}
