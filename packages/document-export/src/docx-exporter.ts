import type {
  IDocDrawingBase,
  IDocumentBody,
  IDocumentData,
  IDocumentStyle,
  IListData,
  IParagraph,
  IParagraphBorder,
  ITable,
  ITableCell,
  ITableCellBorder,
  ITextStyle,
} from '@univerjs/core'
import type { CollaborationPersistence } from '@weaveoffice/collaboration-core'
import {
  DOCUMENT_CUSTOM_BLOCK_TOKEN,
  validateDocumentLists,
} from '@weaveoffice/shared'
import JSZip from 'jszip'

import { decodeCollaborativeDocumentUpdate } from './collaborative-document-decoder.js'

const TABLE_CELL_START_TOKEN = '\x1C'
const TABLE_CELL_END_TOKEN = '\x1D'
const PIXELS_TO_EMU = 9_525
const POINTS_TO_TWIPS = 20

export type DocumentExportErrorCode =
  | 'DOCX_EXPORT_CONTENT_EMPTY'
  | 'DOCX_EXPORT_FAILED'
  | 'DOCX_EXPORT_IMAGE_UNSUPPORTED'

export class DocumentExportError extends Error {
  readonly code: DocumentExportErrorCode

  constructor(code: DocumentExportErrorCode, message: string) {
    super(message)
    this.name = 'DocumentExportError'
    this.code = code
  }
}

export interface DocumentExporter {
  exportDocx(
    collaborationKey: string,
    options?: DocumentExportOptions,
  ): Promise<Uint8Array>
}

export interface ResolvedDocumentImage {
  bytes: Uint8Array
  contentType: string
}

export interface DocumentExportOptions {
  resolveImage?(
    source: string,
  ): Promise<ResolvedDocumentImage | undefined>
}

interface ExportedImage {
  bytes: Uint8Array
  contentType: string
  extension: string
  fileName: string
  relationshipId: string
}

interface CellRange {
  start: number
  end: number
}

type VerticalMergeExport = 'continue' | 'restart'

interface CoveredTablePosition {
  anchorCell: ITableCell
  kind: 'skip' | 'vertical-continuation'
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function pointsToTwips(value: unknown, fallback = 0): number {
  return Math.max(0, Math.round(finiteNumber(value, fallback) * POINTS_TO_TWIPS))
}

function colorHex(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const rgb = (value as { rgb?: unknown }).rgb
  if (typeof rgb !== 'string') return undefined
  const normalized = rgb.replace(/^#/u, '').trim()
  return /^[\da-f]{6}$/iu.test(normalized)
    ? normalized.toUpperCase()
    : undefined
}

function createRunProperties(style: ITextStyle | undefined): string {
  if (!style) return ''
  const fontProperties: string[] = []
  const emphasisProperties: string[] = []
  const colorProperties: string[] = []
  const sizeProperties: string[] = []
  const decorationProperties: string[] = []
  if (style.ff) {
    const font = escapeXml(style.ff)
    fontProperties.push(
      `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}"/>`,
    )
  }
  if (style.fs && style.fs > 0) {
    const halfPoints = Math.max(1, Math.round(style.fs * 2))
    sizeProperties.push(`<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/>`)
  }
  if (style.bl === 1) emphasisProperties.push('<w:b/><w:bCs/>')
  if (style.it === 1) emphasisProperties.push('<w:i/><w:iCs/>')
  if (style.st?.s === 1) emphasisProperties.push('<w:strike/>')
  if (style.ul?.s === 1) {
    decorationProperties.push(`<w:u w:val="${style.ul.t === 10 ? 'double' : 'single'}"/>`)
  }
  // Word highlight has a limited palette; run shading preserves arbitrary RGB
  // text backgrounds and is already understood by the DOCX importer.
  const background = colorHex(style.bg)
  if (background) {
    decorationProperties.push(`<w:shd w:val="clear" w:color="auto" w:fill="${background}"/>`)
  }
  const color = colorHex(style.cl)
  if (color) colorProperties.push(`<w:color w:val="${color}"/>`)
  if (style.va === 3) decorationProperties.push('<w:vertAlign w:val="superscript"/>')
  if (style.va === 2) decorationProperties.push('<w:vertAlign w:val="subscript"/>')
  const properties = [
    ...fontProperties,
    ...emphasisProperties,
    ...colorProperties,
    ...sizeProperties,
    ...decorationProperties,
  ]
  return properties.length > 0 ? `<w:rPr>${properties.join('')}</w:rPr>` : ''
}

function createTextRun(text: string, style: ITextStyle | undefined): string {
  if (!text) return ''
  const content: string[] = []
  let plainText = ''
  const flushText = (): void => {
    if (!plainText) return
    content.push(`<w:t xml:space="preserve">${escapeXml(plainText)}</w:t>`)
    plainText = ''
  }

  for (const character of text) {
    if (character === '\t') {
      flushText()
      content.push('<w:tab/>')
    } else if (character === '\v') {
      flushText()
      content.push('<w:br/>')
    } else if (character === '\f') {
      flushText()
      content.push('<w:br w:type="page"/>')
    } else if (character >= ' ' || character === '\u00a0') {
      plainText += character
    }
  }
  flushText()
  return content.length > 0
    ? `<w:r>${createRunProperties(style)}${content.join('')}</w:r>`
    : ''
}

function namedParagraphStyle(value: number | undefined): string | undefined {
  if (value === 2) return 'Title'
  if (value === 3) return 'Subtitle'
  if (value && value >= 4 && value <= 8) return `Heading${value - 3}`
  return undefined
}

function createParagraphProperties(
  paragraph: IParagraph | undefined,
  numbering: NumberingRegistry,
): string {
  if (!paragraph) return ''
  const style = paragraph.paragraphStyle
  const styleProperties: string[] = []
  const numberingProperties: string[] = []
  const spacingProperties: string[] = []
  const indentationProperties: string[] = []
  const alignmentProperties: string[] = []
  const borderProperties: string[] = []
  const namedStyle = namedParagraphStyle(style?.namedStyleType)
  if (namedStyle) styleProperties.push(`<w:pStyle w:val="${namedStyle}"/>`)

  const alignment: Partial<Record<number, string>> = {
    1: 'left',
    2: 'center',
    3: 'right',
    4: 'both',
    5: 'both',
    6: 'distribute',
  }
  if (style?.horizontalAlign && alignment[style.horizontalAlign]) {
    alignmentProperties.push(`<w:jc w:val="${alignment[style.horizontalAlign]}"/>`)
  }

  const spacing: string[] = []
  if (style?.spaceAbove?.v !== undefined) {
    spacing.push(`w:before="${pointsToTwips(style.spaceAbove.v)}"`)
  }
  if (style?.spaceBelow?.v !== undefined) {
    spacing.push(`w:after="${pointsToTwips(style.spaceBelow.v)}"`)
  }
  if (style?.lineSpacing !== undefined) {
    spacing.push(`w:line="${Math.max(1, Math.round(style.lineSpacing * 240))}"`)
    spacing.push('w:lineRule="auto"')
  }
  if (spacing.length > 0) spacingProperties.push(`<w:spacing ${spacing.join(' ')}/>`)

  const indentation: string[] = []
  if (style?.indentStart?.v !== undefined) {
    indentation.push(`w:left="${pointsToTwips(style.indentStart.v)}"`)
  }
  if (style?.indentEnd?.v !== undefined) {
    indentation.push(`w:right="${pointsToTwips(style.indentEnd.v)}"`)
  }
  if (style?.indentFirstLine?.v !== undefined) {
    indentation.push(`w:firstLine="${pointsToTwips(style.indentFirstLine.v)}"`)
  }
  if (style?.hanging?.v !== undefined) {
    indentation.push(`w:hanging="${pointsToTwips(style.hanging.v)}"`)
  }
  if (indentation.length > 0) indentationProperties.push(`<w:ind ${indentation.join(' ')}/>`)

  if (paragraph.bullet) {
    numberingProperties.push(
      `<w:numPr><w:ilvl w:val="${Math.max(0, Math.min(8, paragraph.bullet.nestingLevel))}"/><w:numId w:val="${numbering.numberFor(paragraph.bullet.listId, paragraph.bullet.listType)}"/></w:numPr>`,
    )
  }
  const paragraphBorders = [
    ['top', style?.borderTop],
    ['end', style?.borderRight],
    ['bottom', style?.borderBottom],
    ['start', style?.borderLeft],
    ['between', style?.borderBetween],
  ] as const
  const paragraphBorderXml = paragraphBorders
    .map(([side, border]) => createParagraphBorder(side, border))
    .filter(Boolean)
    .join('')
  if (paragraphBorderXml) {
    borderProperties.push(`<w:pBdr>${paragraphBorderXml}</w:pBdr>`)
  }
  const properties = [
    ...styleProperties,
    ...numberingProperties,
    ...spacingProperties,
    ...indentationProperties,
    ...alignmentProperties,
    ...borderProperties,
  ]
  return properties.length > 0 ? `<w:pPr>${properties.join('')}</w:pPr>` : ''
}

function createParagraphBorder(
  side: string,
  border: IParagraphBorder | undefined,
): string {
  if (!border) return ''
  const dash =
    border.dashStyle === 2
      ? 'dotted'
      : border.dashStyle === 3
        ? 'dashed'
        : 'single'
  const width = Math.max(2, Math.round(finiteNumber(border.width, 0.5) * 8))
  const space = Math.max(0, Math.round(finiteNumber(border.padding) / 0.75))
  return `<w:${side} w:val="${dash}" w:sz="${width}" w:space="${space}" w:color="${colorHex(border.color) ?? '000000'}"/>`
}

class NumberingRegistry {
  private readonly ids = new Map<string, number>()

  constructor(private readonly lists: Record<string, IListData>) {}

  numberFor(listId: string, listType: string): number {
    const existing = this.ids.get(listId)
    if (existing) return existing
    const id = this.ids.size + 1
    this.ids.set(listId, id)
    if (!this.lists[listId]) {
      this.lists[listId] = {
        listType,
        nestingLevel: [],
      }
    }
    return id
  }

  createXml(): string {
    const definitions = Array.from(this.ids, ([listId, id]) => {
      const list = this.lists[listId]
      const isBullet = list?.listType === 'BULLET_LIST'
      const levels = Array.from({ length: 9 }, (_, levelIndex) => {
        const level = list?.nestingLevel[levelIndex]
        const format = isBullet || level?.glyphType === 0 ? 'bullet' : 'decimal'
        const levelText =
          level?.glyphFormat || level?.glyphSymbol || (format === 'bullet' ? '•' : `%${levelIndex + 1}.`)
        const start = Math.max(1, Math.round(level?.startNumber ?? 1))
        const left = 720 + levelIndex * 360
        return `<w:lvl w:ilvl="${levelIndex}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${escapeXml(levelText)}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${left}"/></w:tabs><w:ind w:left="${left}" w:hanging="360"/></w:pPr></w:lvl>`
      }).join('')
      return `<w:abstractNum w:abstractNumId="${id}">${levels}</w:abstractNum><w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`
    }).join('')

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${definitions}</w:numbering>`
  }
}

class ImageRegistry {
  private readonly images = new Map<string, ExportedImage>()

  constructor(
    private readonly resolvedImages: ReadonlyMap<
      string,
      ResolvedDocumentImage
    > = new Map(),
  ) {}

  register(drawingId: string, drawing: IDocDrawingBase): ExportedImage {
    const existing = this.images.get(drawingId)
    if (existing) return existing
    const source = (drawing as unknown as { source?: unknown }).source
    if (typeof source !== 'string') {
      throw new DocumentExportError(
        'DOCX_EXPORT_IMAGE_UNSUPPORTED',
        '文档中存在无法读取的图片，请删除后重试。',
      )
    }
    const match = /^data:(image\/(?:png|jpeg|jpg|gif|bmp|webp|svg\+xml));base64,([a-z\d+/=\s]+)$/iu.exec(source)
    const resolved = this.resolvedImages.get(drawingId)
    if ((!match?.[1] || !match[2]) && !resolved) {
      throw new DocumentExportError(
        'DOCX_EXPORT_IMAGE_UNSUPPORTED',
        '文档中存在无法读取的图片资源。',
      )
    }
    const normalizedType = (match?.[1] ?? resolved?.contentType ?? '').toLowerCase()
    const contentType = normalizedType === 'image/jpg' ? 'image/jpeg' : normalizedType
    const extensions: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpeg',
      'image/gif': 'gif',
      'image/bmp': 'bmp',
    }
    const extension = extensions[contentType]
    if (!extension) {
      throw new DocumentExportError(
        'DOCX_EXPORT_IMAGE_UNSUPPORTED',
        '文档中包含暂不支持导出的图片格式。',
      )
    }
    const bytes = resolved
      ? new Uint8Array(resolved.bytes)
      : new Uint8Array(
          Buffer.from(match?.[2]?.replaceAll(/\s/gu, '') ?? '', 'base64'),
        )
    if (bytes.byteLength === 0) {
      throw new DocumentExportError(
        'DOCX_EXPORT_IMAGE_UNSUPPORTED',
        '文档中存在空图片数据，请删除后重试。',
      )
    }
    const index = this.images.size + 1
    const image: ExportedImage = {
      bytes,
      contentType,
      extension,
      fileName: `image${index}.${extension}`,
      relationshipId: `rIdImage${index}`,
    }
    this.images.set(drawingId, image)
    return image
  }

  values(): ExportedImage[] {
    return [...this.images.values()]
  }
}

async function resolveDocumentImages(
  document: IDocumentData,
  resolver: DocumentExportOptions['resolveImage'],
): Promise<Map<string, ResolvedDocumentImage>> {
  const resolved = new Map<string, ResolvedDocumentImage>()
  if (!resolver) return resolved

  const drawings = [
    ...Object.entries(document.drawings ?? {}),
    ...Object.values(document.headers ?? {}).flatMap((header) =>
      Object.entries(header.drawings ?? {}),
    ),
    ...Object.values(document.footers ?? {}).flatMap((footer) =>
      Object.entries(footer.drawings ?? {}),
    ),
  ]
  await Promise.all(
    drawings.map(async ([drawingId, drawing]) => {
      const source = (drawing as unknown as { source?: unknown }).source
      if (typeof source !== 'string' || source.startsWith('data:')) return
      const image = await resolver(source)
      if (image) resolved.set(drawingId, image)
    }),
  )
  return resolved
}

type HeaderFooterKind = 'header' | 'footer'

interface HeaderFooterPart {
  data: NonNullable<IDocumentData['headers']>[string] | NonNullable<IDocumentData['footers']>[string]
  fileName: string
  kind: HeaderFooterKind
  relationshipId: string
  segmentId: string
}

class HeaderFooterRegistry {
  private readonly parts: HeaderFooterPart[] = []
  private readonly relationshipIds = new Map<string, string>()

  constructor(document: IDocumentData) {
    Object.entries(document.headers ?? {}).forEach(([segmentId, data], index) => {
      this.add('header', segmentId, data, index + 1)
    })
    Object.entries(document.footers ?? {}).forEach(([segmentId, data], index) => {
      this.add('footer', segmentId, data, index + 1)
    })
  }

  private add(
    kind: HeaderFooterKind,
    segmentId: string,
    data: HeaderFooterPart['data'],
    index: number,
  ): void {
    const relationshipId = `rId${kind === 'header' ? 'Header' : 'Footer'}${index}`
    this.parts.push({
      data,
      fileName: `${kind}${index}.xml`,
      kind,
      relationshipId,
      segmentId,
    })
    this.relationshipIds.set(`${kind}:${segmentId}`, relationshipId)
  }

  relationshipId(kind: HeaderFooterKind, segmentId: string | undefined): string | undefined {
    return segmentId
      ? this.relationshipIds.get(`${kind}:${segmentId}`)
      : undefined
  }

  values(): HeaderFooterPart[] {
    return this.parts
  }
}

class DocumentXmlComposer {
  private readonly body: IDocumentBody
  private readonly paragraphs = new Map<number, IParagraph>()
  private readonly customBlocks = new Map<number, string>()
  private readonly customBlockPositions: number[] = []
  private readonly tables = new Map<number, NonNullable<IDocumentBody['tables']>[number]>()
  private readonly tablePositions: number[] = []
  private readonly textRuns
  private drawingSequence = 0

  constructor(
    private readonly document: IDocumentData,
    private readonly numbering: NumberingRegistry,
    private readonly images: ImageRegistry,
  ) {
    this.body = document.body ?? { dataStream: '\r\n' }
    this.textRuns = [...(this.body.textRuns ?? [])].sort(
      (left, right) => left.st - right.st || left.ed - right.ed,
    )
    for (const paragraph of this.body.paragraphs ?? []) {
      this.paragraphs.set(paragraph.startIndex, paragraph)
    }
    for (const block of this.body.customBlocks ?? []) {
      this.customBlocks.set(block.startIndex, block.blockId)
      this.customBlockPositions.push(block.startIndex)
    }
    this.customBlockPositions.sort((left, right) => left - right)
    for (const table of this.body.tables ?? []) {
      this.tables.set(table.startIndex, table)
      this.tablePositions.push(table.startIndex)
    }
    this.tablePositions.sort((left, right) => left - right)
  }

  private textSegmentAt(
    index: number,
    maximumEnd: number,
  ): { end: number; style: ITextStyle | undefined } {
    let low = 0
    let high = this.textRuns.length - 1
    let candidateIndex = this.textRuns.length

    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const run = this.textRuns[middle]!
      if (run.ed > index) {
        candidateIndex = middle
        high = middle - 1
      } else {
        low = middle + 1
      }
    }

    const run = this.textRuns[candidateIndex]
    if (run && run.st <= index && run.ed > index) {
      return { end: Math.min(maximumEnd, run.ed), style: run.ts }
    }
    return {
      end: Math.min(maximumEnd, run?.st ?? maximumEnd),
      style: undefined,
    }
  }

  private createDrawingRun(index: number): string {
    const drawingId = this.customBlocks.get(index)
    const drawing = drawingId ? this.document.drawings?.[drawingId] : undefined
    if (!drawingId || !drawing) return ''
    const image = this.images.register(drawingId, drawing)
    const width = Math.max(1, finiteNumber(drawing.docTransform?.size?.width, finiteNumber(drawing.transform?.width, 120)))
    const height = Math.max(1, finiteNumber(drawing.docTransform?.size?.height, finiteNumber(drawing.transform?.height, 80)))
    const cx = Math.round(width * PIXELS_TO_EMU)
    const cy = Math.round(height * PIXELS_TO_EMU)
    const documentPropertyId = ++this.drawingSequence
    const title = escapeXml(drawing.title || '图片')
    const description = escapeXml(drawing.description || '')
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${documentPropertyId}" name="${title}" descr="${description}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${documentPropertyId}" name="${title}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${image.relationshipId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
  }

  private createRuns(start: number, end: number): string {
    const runs: string[] = []
    let index = start
    while (index < end) {
      if (
        this.body.dataStream[index] === DOCUMENT_CUSTOM_BLOCK_TOKEN &&
        this.customBlocks.has(index)
      ) {
        runs.push(this.createDrawingRun(index))
        index += 1
        continue
      }
      const segment = this.textSegmentAt(index, end)
      let next = Math.max(index + 1, segment.end)
      const customBlockIndex = this.customBlockPositions.find(
        (position) => position >= index && position < next,
      )
      if (customBlockIndex !== undefined) {
        next = customBlockIndex
      }
      runs.push(
        createTextRun(
          this.body.dataStream.slice(index, next),
          segment.style,
        ),
      )
      index = next
    }
    return runs.join('')
  }

  private createParagraph(start: number, end: number, markerIndex: number): string {
    const paragraph = this.paragraphs.get(markerIndex)
    return `<w:p>${createParagraphProperties(paragraph, this.numbering)}${this.createRuns(start, end)}</w:p>`
  }

  private createParagraphsInRange(start: number, end: number): string {
    const result: string[] = []
    let paragraphStart = start
    for (let index = start; index < end; index += 1) {
      const character = this.body.dataStream[index]
      if (character === '\r') {
        result.push(this.createParagraph(paragraphStart, index, index))
        paragraphStart = index + 1
      } else if (character === '\n') {
        if (paragraphStart < index) {
          result.push(this.createParagraph(paragraphStart, index, index))
        }
        paragraphStart = index + 1
      }
    }
    if (paragraphStart < end) {
      result.push(this.createParagraph(paragraphStart, end, end))
    }
    return result.join('') || '<w:p/>'
  }

  private extractCellRanges(anchorStart: number, anchorEnd: number): CellRange[] {
    const ranges: CellRange[] = []
    let cellStart: number | undefined
    for (let index = anchorStart + 1; index < anchorEnd - 1; index += 1) {
      const character = this.body.dataStream[index]
      if (character === TABLE_CELL_START_TOKEN) {
        cellStart = index + 1
      } else if (character === TABLE_CELL_END_TOKEN && cellStart !== undefined) {
        ranges.push({ start: cellStart, end: index })
        cellStart = undefined
      }
    }
    return ranges
  }

  private createCellProperties(
    cell: ITableCell,
    verticalMerge?: VerticalMergeExport,
  ): string {
    const widthProperties: string[] = []
    const spanProperties: string[] = []
    const borderProperties: string[] = []
    const shadingProperties: string[] = []
    const marginProperties: string[] = []
    const alignmentProperties: string[] = []
    if (cell.size?.width?.v !== undefined) {
      widthProperties.push(`<w:tcW w:w="${pointsToTwips(cell.size.width.v)}" w:type="dxa"/>`)
    }
    if (cell.columnSpan && cell.columnSpan > 1) {
      spanProperties.push(`<w:gridSpan w:val="${Math.round(cell.columnSpan)}"/>`)
    }
    if (verticalMerge === 'restart') {
      spanProperties.push('<w:vMerge w:val="restart"/>')
    } else if (verticalMerge === 'continue') {
      spanProperties.push('<w:vMerge/>')
    }
    const background = colorHex(cell.backgroundColor)
    if (background) shadingProperties.push(`<w:shd w:val="clear" w:fill="${background}"/>`)
    const vertical: Partial<Record<number, string>> = {
      2: 'top',
      3: 'center',
      4: 'bottom',
    }
    if (cell.vAlign && vertical[cell.vAlign]) {
      alignmentProperties.push(`<w:vAlign w:val="${vertical[cell.vAlign]}"/>`)
    }
    const margin = cell.margin
    if (margin) {
      marginProperties.push(`<w:tcMar><w:top w:w="${pointsToTwips(margin.top?.v)}" w:type="dxa"/><w:left w:w="${pointsToTwips(margin.start?.v)}" w:type="dxa"/><w:bottom w:w="${pointsToTwips(margin.bottom?.v)}" w:type="dxa"/><w:right w:w="${pointsToTwips(margin.end?.v)}" w:type="dxa"/></w:tcMar>`)
    }
    const borders = [
      ['top', cell.borderTop],
      ['left', cell.borderLeft],
      ['bottom', cell.borderBottom],
      ['right', cell.borderRight],
    ] as const
    const borderXml = borders
      .map(([side, border]) => this.createBorder(side, border))
      .filter(Boolean)
      .join('')
    if (borderXml) borderProperties.push(`<w:tcBorders>${borderXml}</w:tcBorders>`)
    const properties = [
      ...widthProperties,
      ...spanProperties,
      ...borderProperties,
      ...shadingProperties,
      ...marginProperties,
      ...alignmentProperties,
    ]
    return properties.length > 0 ? `<w:tcPr>${properties.join('')}</w:tcPr>` : ''
  }

  private createBorder(side: string, border: ITableCellBorder | undefined): string {
    if (!border) return ''
    const dash = border.dashStyle === 2 ? 'dotted' : border.dashStyle === 3 ? 'dashed' : 'single'
    const width = Math.max(2, Math.round(finiteNumber(border.width?.v, 0.5) * 8))
    return `<w:${side} w:val="${dash}" w:sz="${width}" w:color="${colorHex(border.color) ?? '000000'}"/>`
  }

  private createTable(anchorStart: number, anchorEnd: number, table: ITable): string {
    const cellRanges = this.extractCellRanges(anchorStart, anchorEnd)
    let rangeIndex = 0
    const rangeRows = table.tableRows.map((row) =>
      row.tableCells.map(() => {
        const range = cellRanges[rangeIndex]
        rangeIndex += 1
        return range
      }),
    )
    const alignment = table.align === 1 ? 'center' : table.align === 2 ? 'right' : 'left'
    const tableWidth = table.size?.width?.v
    const tableProperties = `<w:tblPr><w:tblW w:w="${tableWidth ? pointsToTwips(tableWidth) : 0}" w:type="${tableWidth ? 'dxa' : 'auto'}"/><w:jc w:val="${alignment}"/><w:tblLayout w:type="${table.layout === 1 ? 'fixed' : 'autofit'}"/></w:tblPr>`
    const grid = `<w:tblGrid>${table.tableColumns.map((column) => `<w:gridCol w:w="${pointsToTwips(column.size.width.v, 90)}"/>`).join('')}</w:tblGrid>`
    const hasCoveredCells = table.tableRows.some((row) =>
      row.tableCells.some(
        (cell) => cell.rowSpan === 0 || cell.columnSpan === 0,
      ),
    )
    const coveredPositions = new Map<string, CoveredTablePosition>()
    if (hasCoveredCells) {
      for (const [rowIndex, row] of table.tableRows.entries()) {
        for (const [columnIndex, cell] of row.tableCells.entries()) {
          if (cell.rowSpan === 0 || cell.columnSpan === 0) continue
          const rowSpan = Math.max(1, Math.floor(cell.rowSpan ?? 1))
          const columnSpan = Math.max(1, Math.floor(cell.columnSpan ?? 1))
          for (let rowOffset = 0; rowOffset < rowSpan; rowOffset += 1) {
            for (
              let columnOffset = 0;
              columnOffset < columnSpan;
              columnOffset += 1
            ) {
              if (rowOffset === 0 && columnOffset === 0) continue
              const coveredRow = rowIndex + rowOffset
              const coveredColumn = columnIndex + columnOffset
              if (
                coveredRow >= table.tableRows.length ||
                coveredColumn >=
                  (table.tableRows[coveredRow]?.tableCells.length ?? 0)
              ) {
                continue
              }
              coveredPositions.set(`${coveredRow}:${coveredColumn}`, {
                anchorCell: cell,
                kind:
                  rowOffset > 0 && columnOffset === 0
                    ? 'vertical-continuation'
                    : 'skip',
              })
            }
          }
        }
      }
    }
    const rows = table.tableRows.map((row, rowIndex) => {
      const rowProperties: string[] = []
      if (row.cantSplit === 1) rowProperties.push('<w:cantSplit/>')
      if (row.trHeight?.val?.v) {
        rowProperties.push(`<w:trHeight w:val="${pointsToTwips(row.trHeight.val.v)}" w:hRule="${row.trHeight.hRule === 2 ? 'exact' : row.trHeight.hRule === 1 ? 'atLeast' : 'auto'}"/>`)
      }
      if (row.repeatHeaderRow === 1) rowProperties.push('<w:tblHeader/>')
      const cells = row.tableCells.map((cell, columnIndex) => {
        const covered = coveredPositions.get(`${rowIndex}:${columnIndex}`)
        if (covered?.kind === 'skip') return ''
        if (covered?.kind === 'vertical-continuation') {
          return `<w:tc>${this.createCellProperties(covered.anchorCell, 'continue')}<w:p/></w:tc>`
        }
        if (hasCoveredCells && (cell.rowSpan === 0 || cell.columnSpan === 0)) {
          return ''
        }
        const range = rangeRows[rowIndex]?.[columnIndex]
        const content = range
          ? this.createParagraphsInRange(range.start, range.end)
          : '<w:p/>'
        return `<w:tc>${this.createCellProperties(
          cell,
          hasCoveredCells && (cell.rowSpan ?? 1) > 1
            ? 'restart'
            : undefined,
        )}${content}</w:tc>`
      }).join('')
      return `<w:tr>${rowProperties.length > 0 ? `<w:trPr>${rowProperties.join('')}</w:trPr>` : ''}${cells}</w:tr>`
    }).join('')
    return `<w:tbl>${tableProperties}${grid}${rows}</w:tbl>`
  }

  private nextTableStart(index: number): number | undefined {
    let low = 0
    let high = this.tablePositions.length - 1
    let result: number | undefined
    while (low <= high) {
      const middle = Math.floor((low + high) / 2)
      const position = this.tablePositions[middle]!
      if (position >= index) {
        result = position
        high = middle - 1
      } else {
        low = middle + 1
      }
    }
    return result
  }

  createBodyXml(): string {
    const blocks: string[] = []
    let index = 0
    while (index < this.body.dataStream.length) {
      const anchor = this.tables.get(index)
      const table = anchor ? this.document.tableSource?.[anchor.tableId] : undefined
      if (anchor && table) {
        blocks.push(this.createTable(anchor.startIndex, anchor.endIndex, table))
        index = anchor.endIndex
        continue
      }
      if (anchor) {
        throw new DocumentExportError(
          'DOCX_EXPORT_FAILED',
          '文档中的表格数据不完整，无法导出。',
        )
      }
      const character = this.body.dataStream[index]
      if (character === '\n') {
        index += 1
        continue
      }
      const paragraphEnd = this.body.dataStream.indexOf('\r', index)
      const nextTableStart = this.nextTableStart(index)
      const endCandidates = [
        paragraphEnd >= 0 ? paragraphEnd : this.body.dataStream.length,
        nextTableStart ?? this.body.dataStream.length,
      ]
      const end = Math.min(...endCandidates)
      blocks.push(this.createParagraph(index, end, end))
      index = end < this.body.dataStream.length && this.body.dataStream[end] === '\r'
        ? end + 1
        : end
    }
    return blocks.join('') || '<w:p/>'
  }
}

function createStylesXml(): string {
  const headings = Array.from({ length: 5 }, (_, index) => {
    const level = index + 1
    const size = Math.max(22, 34 - index * 2)
    return `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`
  }).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:rPr><w:sz w:val="28"/></w:rPr></w:style>${headings}</w:styles>`
}

function resolveFinalSectionStyle(document: IDocumentData): IDocumentStyle {
  const sections = [...(document.body?.sectionBreaks ?? [])].sort(
    (left, right) => left.startIndex - right.startIndex,
  )
  const finalSection = sections.at(-1)
  if (!finalSection) return document.documentStyle

  const references: Partial<IDocumentStyle> = {}
  const referenceKeys = [
    'defaultHeaderId',
    'defaultFooterId',
    'firstPageHeaderId',
    'firstPageFooterId',
    'evenPageHeaderId',
    'evenPageFooterId',
  ] as const
  for (const key of referenceKeys) {
    let segmentId = document.documentStyle[key]
    for (const section of sections) {
      if (typeof section[key] === 'string' && section[key]) {
        segmentId = section[key]
      }
    }
    if (segmentId) references[key] = segmentId
  }

  return {
    ...document.documentStyle,
    ...finalSection,
    ...references,
  }
}

function createSectionProperties(
  document: IDocumentData,
  headerFooters: HeaderFooterRegistry,
): string {
  const style = resolveFinalSectionStyle(document)
  const width = pointsToTwips(style.pageSize?.width, 595)
  const height = pointsToTwips(style.pageSize?.height, 842)
  const references = [
    ['header', 'default', style.defaultHeaderId],
    ['header', 'first', style.firstPageHeaderId],
    ['header', 'even', style.evenPageHeaderId],
    ['footer', 'default', style.defaultFooterId],
    ['footer', 'first', style.firstPageFooterId],
    ['footer', 'even', style.evenPageFooterId],
  ] as const
  const referenceXml = references
    .map(([kind, variant, segmentId]) => {
      const relationshipId = headerFooters.relationshipId(kind, segmentId)
      return relationshipId
        ? `<w:${kind}Reference w:type="${variant}" r:id="${relationshipId}"/>`
        : ''
    })
    .join('')
  const titlePage = style.useFirstPageHeaderFooter === 1 ? '<w:titlePg/>' : ''
  const orientation = style.pageOrient === 1 ? ' w:orient="landscape"' : ''
  return `<w:sectPr>${referenceXml}<w:pgSz w:w="${width}" w:h="${height}"${orientation}/><w:pgMar w:top="${pointsToTwips(style.marginTop, 72)}" w:right="${pointsToTwips(style.marginRight, 72)}" w:bottom="${pointsToTwips(style.marginBottom, 72)}" w:left="${pointsToTwips(style.marginLeft, 72)}" w:header="${pointsToTwips(style.marginHeader, 36)}" w:footer="${pointsToTwips(style.marginFooter, 36)}" w:gutter="0"/>${titlePage}</w:sectPr>`
}

function createDocumentXml(
  bodyXml: string,
  document: IDocumentData,
  headerFooters: HeaderFooterRegistry,
): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${bodyXml}${createSectionProperties(document, headerFooters)}</w:body></w:document>`
}

function createContentTypes(
  images: ExportedImage[],
  headerFooters: HeaderFooterPart[],
): string {
  const imageDefaults = new Map(images.map((image) => [image.extension, image.contentType]))
  const headerFooterOverrides = headerFooters
    .map((part) => `<Override PartName="/word/${part.fileName}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part.kind}+xml"/>`)
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${Array.from(imageDefaults, ([extension, contentType]) => `<Default Extension="${extension}" ContentType="${contentType}"/>`).join('')}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>${headerFooterOverrides}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`
}

function imageRelationships(images: ExportedImage[]): string {
  return images.map((image) => `<Relationship Id="${image.relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${image.fileName}"/>`).join('')
}

function createDocumentRelationships(
  images: ExportedImage[],
  headerFooters: HeaderFooterPart[],
): string {
  const headerFooterRelationships = headerFooters
    .map((part) => `<Relationship Id="${part.relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${part.kind}" Target="${part.fileName}"/>`)
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${headerFooterRelationships}${imageRelationships(images)}</Relationships>`
}

function createHeaderFooterXml(kind: HeaderFooterKind, bodyXml: string): string {
  const tag = kind === 'header' ? 'hdr' : 'ftr'
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">${bodyXml}</w:${tag}>`
}

function createRelationships(images: ExportedImage[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${imageRelationships(images)}</Relationships>`
}

function createSettingsXml(document: IDocumentData): string {
  const style = resolveFinalSectionStyle(document)
  const evenAndOdd =
    style.evenAndOddHeaders === 1
      ? '<w:evenAndOddHeaders/>'
      : ''
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${evenAndOdd}</w:settings>`
}

export async function exportDocumentToDocx(
  document: IDocumentData,
  options: DocumentExportOptions = {},
): Promise<Uint8Array> {
  validateDocumentLists(document.lists)
  for (const segment of [
    ...Object.values(document.headers ?? {}),
    ...Object.values(document.footers ?? {}),
  ]) validateDocumentLists(segment.lists)
  if (!document.body?.dataStream) {
    throw new DocumentExportError(
      'DOCX_EXPORT_CONTENT_EMPTY',
      '文档尚未初始化，暂时无法导出。',
    )
  }

  try {
    const zip = new JSZip()
    const allLists = {
      ...(document.lists ?? {}),
      ...Object.assign({}, ...Object.values(document.headers ?? {}).map((header) => header.lists ?? {})),
      ...Object.assign({}, ...Object.values(document.footers ?? {}).map((footer) => footer.lists ?? {})),
    }
    const numbering = new NumberingRegistry(structuredClone(allLists))
    const images = new ImageRegistry(
      await resolveDocumentImages(document, options.resolveImage),
    )
    const composer = new DocumentXmlComposer(document, numbering, images)
    const bodyXml = composer.createBodyXml()
    const headerFooters = new HeaderFooterRegistry(document)
    const headerFooterBodies = headerFooters.values().map((part) => {
      const segmentDocument: IDocumentData = {
        ...document,
        body: part.data.body,
        lists: part.data.lists ?? {},
        tableSource: part.data.tableSource ?? {},
        drawings: part.data.drawings ?? {},
        drawingsOrder: part.data.drawingsOrder ?? [],
        headers: {},
        footers: {},
      }
      return {
        bodyXml: new DocumentXmlComposer(
          segmentDocument,
          numbering,
          images,
        ).createBodyXml(),
        part,
      }
    })
    const exportedImages = images.values()
    const now = new Date().toISOString()
    zip.file('[Content_Types].xml', createContentTypes(exportedImages, headerFooters.values()))
    zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`)
    zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(document.title || 'CebOffice 文档')}</dc:title><dc:creator>CebOffice</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`)
    zip.file('docProps/app.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>CebOffice</Application></Properties>')
    zip.file('word/document.xml', createDocumentXml(bodyXml, document, headerFooters))
    zip.file('word/styles.xml', createStylesXml())
    zip.file('word/numbering.xml', numbering.createXml())
    zip.file('word/settings.xml', createSettingsXml(document))
    zip.file('word/_rels/document.xml.rels', createDocumentRelationships(exportedImages, headerFooters.values()))
    for (const { bodyXml: headerFooterBody, part } of headerFooterBodies) {
      zip.file(
        `word/${part.fileName}`,
        createHeaderFooterXml(part.kind, headerFooterBody),
      )
      zip.file(
        `word/_rels/${part.fileName}.rels`,
        createRelationships(exportedImages),
      )
    }
    for (const image of exportedImages) {
      zip.file(`word/media/${image.fileName}`, image.bytes)
    }
    return await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    })
  } catch (error) {
    if (error instanceof DocumentExportError) throw error
    throw new DocumentExportError(
      'DOCX_EXPORT_FAILED',
      '生成 DOCX 文件失败。',
    )
  }
}

export function createDocumentExporter(
  persistence: Pick<CollaborationPersistence, 'load'>,
): DocumentExporter {
  return {
    async exportDocx(collaborationKey, options) {
      const update = await persistence.load(collaborationKey)
      if (!update) {
        throw new DocumentExportError(
          'DOCX_EXPORT_CONTENT_EMPTY',
          '文档尚未初始化，暂时无法导出。',
        )
      }
      return exportDocumentToDocx(
        decodeCollaborativeDocumentUpdate(update),
        options,
      )
    },
  }
}
