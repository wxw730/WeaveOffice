import type {
  DocumentFlavor,
  ICustomBlock,
  IDocDrawingBase,
  IDocumentBody,
  IDocumentData,
  IDocumentStyle,
  IFooterData,
  IHeaderData,
  IListData,
  IParagraph,
  ISectionBreak,
  ITable,
  ITableCell,
  ITableColumn,
  ITableRow,
  ITextRun,
} from '@univerjs/core'
import {
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
  DOCUMENT_CONTENT_KEY,
  DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE,
  DOCUMENT_CUSTOM_BLOCK_TOKEN,
  DOCUMENT_DOCUMENT_STYLE_KEY,
  DOCUMENT_DRAWING_FIELD_PREFIX,
  DOCUMENT_DRAWING_ORDER_KEY,
  DOCUMENT_DRAWINGS_KEY,
  DOCUMENT_FOOTERS_KEY,
  DOCUMENT_HEADERS_KEY,
  DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY,
  DOCUMENT_INLINE_RUN_ATTRIBUTE,
  DOCUMENT_KIND_KEY,
  DOCUMENT_LISTS_KEY,
  DOCUMENT_META_KEY,
  DOCUMENT_PARAGRAPH_ATTRIBUTE,
  DOCUMENT_PROPERTIES_KEY,
  DOCUMENT_SCHEMA_VERSION_KEY,
  DOCUMENT_SECTION_BREAK_ATTRIBUTE,
  DOCUMENT_SEGMENT_CONTENT_KEY,
  DOCUMENT_SEGMENT_DATA_KEY,
  DOCUMENT_TABLE_ATTRIBUTE,
  DOCUMENT_TABLE_END_TOKEN,
  DOCUMENT_TABLE_START_TOKEN,
  DOCUMENT_TABLES_KEY,
  DocumentListsMetadataError,
  parseDocumentLists,
  validateDocumentLists,
} from '@weaveoffice/shared'
import * as Y from 'yjs'

const MAX_ATTRIBUTE_JSON_LENGTH = 64 * 1024
const MAX_DRAWING_FIELD_JSON_LENGTH = 20 * 1024 * 1024
const MAX_SEGMENT_DATA_JSON_LENGTH = 20 * 1024 * 1024
const DOCUMENT_FLAVOR_TRADITIONAL = 1 as DocumentFlavor
const DEFAULT_DOCUMENT_STYLE: IDocumentStyle = {
  documentFlavor: DOCUMENT_FLAVOR_TRADITIONAL,
  pageSize: { width: 595, height: 842 },
  marginTop: 72,
  marginBottom: 72,
  marginLeft: 72,
  marginRight: 72,
}

type DocumentLists = Record<string, IListData>
type DocumentReferenceSegment = IHeaderData | IFooterData
type InlineRunAttribute = Omit<ITextRun, 'st' | 'ed'>
type ParagraphAttribute = Omit<IParagraph, 'startIndex'>
type SectionBreakAttribute = Omit<ISectionBreak, 'startIndex'>
type CustomBlockAttribute = Omit<ICustomBlock, 'startIndex'>

interface CharacterAttributes {
  inlineRun?: string
  paragraph?: string
  sectionBreak?: string
  table?: string
  customBlock?: string
}

interface TableAnchorAttribute {
  tableId: string
}

export type CollaborativeDocumentDecodeErrorCode =
  | 'COLLABORATIVE_DOCUMENT_CORRUPT'
  | 'COLLABORATIVE_DOCUMENT_SCHEMA_UNSUPPORTED'

export class CollaborativeDocumentDecodeError extends Error {
  readonly code: CollaborativeDocumentDecodeErrorCode

  constructor(code: CollaborativeDocumentDecodeErrorCode, message: string) {
    super(message)
    this.name = 'CollaborativeDocumentDecodeError'
    this.code = code
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonValue(
  value: unknown,
  maximumLength = MAX_ATTRIBUTE_JSON_LENGTH,
): unknown {
  if (typeof value !== 'string' || value.length > maximumLength) {
    return undefined
  }

  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

function parseAttribute<T extends object>(value: unknown): T | undefined {
  const parsed = parseJsonValue(value)
  return isRecord(parsed) ? (parsed as T) : undefined
}

function readCharacterAttributes(content: Y.Text): CharacterAttributes[] {
  const result: CharacterAttributes[] = []

  for (const operation of content.toDelta()) {
    if (typeof operation.insert !== 'string') continue
    const attributes = operation.attributes ?? {}
    const value: CharacterAttributes = {
      inlineRun:
        typeof attributes[DOCUMENT_INLINE_RUN_ATTRIBUTE] === 'string'
          ? attributes[DOCUMENT_INLINE_RUN_ATTRIBUTE]
          : undefined,
      paragraph:
        typeof attributes[DOCUMENT_PARAGRAPH_ATTRIBUTE] === 'string'
          ? attributes[DOCUMENT_PARAGRAPH_ATTRIBUTE]
          : undefined,
      sectionBreak:
        typeof attributes[DOCUMENT_SECTION_BREAK_ATTRIBUTE] === 'string'
          ? attributes[DOCUMENT_SECTION_BREAK_ATTRIBUTE]
          : undefined,
      table:
        typeof attributes[DOCUMENT_TABLE_ATTRIBUTE] === 'string'
          ? attributes[DOCUMENT_TABLE_ATTRIBUTE]
          : undefined,
      customBlock:
        typeof attributes[DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE] === 'string'
          ? attributes[DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE]
          : undefined,
    }

    for (let index = 0; index < operation.insert.length; index += 1) {
      result.push({ ...value })
    }
  }

  return result
}

function findTableEnd(dataStream: string, startIndex: number): number | null {
  let depth = 0
  for (let index = startIndex; index < dataStream.length; index += 1) {
    if (dataStream[index] === DOCUMENT_TABLE_START_TOKEN) depth += 1
    if (dataStream[index] !== DOCUMENT_TABLE_END_TOKEN) continue
    depth -= 1
    if (depth === 0) return index + 1
  }
  return null
}

function createBody(content: Y.Text): IDocumentBody {
  const dataStream = `${content.toString().replace(/\r?\n$/u, '')}\r\n`
  const attributes = readCharacterAttributes(content)
  const textRuns: ITextRun[] = []
  const paragraphs: IParagraph[] = []
  const sectionBreaks: ISectionBreak[] = []
  const tables: NonNullable<IDocumentBody['tables']> = []
  const customBlocks: ICustomBlock[] = []
  let index = 0

  while (index < dataStream.length) {
    const inlineRun = attributes[index]?.inlineRun
    if (!inlineRun) {
      index += 1
      continue
    }

    let end = index + 1
    while (end < dataStream.length && attributes[end]?.inlineRun === inlineRun) {
      end += 1
    }
    const value = parseAttribute<InlineRunAttribute>(inlineRun)
    if (value) textRuns.push({ st: index, ed: end, ...value })
    index = end
  }

  for (let characterIndex = 0; characterIndex < dataStream.length; characterIndex += 1) {
    const character = dataStream[characterIndex]
    if (character === '\r') {
      const value = parseAttribute<ParagraphAttribute>(
        attributes[characterIndex]?.paragraph,
      )
      paragraphs.push({
        startIndex: characterIndex,
        ...value,
        paragraphId: value?.paragraphId ?? `paragraph-${characterIndex}`,
      })
    } else if (character === '\n') {
      const value = parseAttribute<SectionBreakAttribute>(
        attributes[characterIndex]?.sectionBreak,
      )
      sectionBreaks.push({
        startIndex: characterIndex,
        ...value,
        sectionId: value?.sectionId ?? `section-${characterIndex}`,
      })
    }

    if (character === DOCUMENT_TABLE_START_TOKEN) {
      const value = parseAttribute<TableAnchorAttribute>(
        attributes[characterIndex]?.table,
      )
      const endIndex = findTableEnd(dataStream, characterIndex)
      if (value?.tableId && endIndex !== null) {
        tables.push({
          startIndex: characterIndex,
          endIndex,
          tableId: value.tableId,
        })
      }
    }
    if (character === DOCUMENT_CUSTOM_BLOCK_TOKEN) {
      const value = parseAttribute<CustomBlockAttribute>(
        attributes[characterIndex]?.customBlock,
      )
      if (value?.blockId) {
        customBlocks.push({ startIndex: characterIndex, ...value })
      }
    }
  }

  return {
    dataStream,
    textRuns,
    paragraphs,
    sectionBreaks,
    tables,
    customBlocks,
  }
}

function readCellEntity(entity: Y.Map<unknown>): ITableCell | undefined {
  return parseAttribute<ITableCell>(entity.get('data'))
}

function readRowEntity(entity: Y.Map<unknown>): ITableRow | undefined {
  const rowData = parseAttribute<Omit<ITableRow, 'tableCells'>>(
    entity.get('data'),
  )
  const cells = entity.get('cells')
  if (!rowData || !(cells instanceof Y.Array)) return undefined

  return {
    ...rowData,
    tableCells: (cells as Y.Array<Y.Map<unknown>>)
      .toArray()
      .map(readCellEntity)
      .filter((cell): cell is ITableCell => cell !== undefined),
  }
}

function readColumnEntity(entity: Y.Map<unknown>): ITableColumn | undefined {
  return parseAttribute<ITableColumn>(entity.get('data'))
}

function readTables(
  tables: Y.Map<Y.Map<unknown>>,
): NonNullable<IDocumentData['tableSource']> {
  const result: NonNullable<IDocumentData['tableSource']> = {}

  for (const [tableId, tableEntity] of tables.entries()) {
    const tableData = parseAttribute<
      Omit<ITable, 'tableRows' | 'tableColumns' | 'tableId'>
    >(tableEntity.get('data'))
    const rows = tableEntity.get('rows')
    const columns = tableEntity.get('columns')
    if (
      !tableData ||
      !(rows instanceof Y.Array) ||
      !(columns instanceof Y.Array)
    ) {
      continue
    }

    result[tableId] = {
      ...tableData,
      tableId,
      tableRows: (rows as Y.Array<Y.Map<unknown>>)
        .toArray()
        .map(readRowEntity)
        .filter((row): row is ITableRow => row !== undefined),
      tableColumns: (columns as Y.Array<Y.Map<unknown>>)
        .toArray()
        .map(readColumnEntity)
        .filter((column): column is ITableColumn => column !== undefined),
    }
  }

  return result
}

function readDrawings(
  drawings: Y.Map<Y.Map<unknown>>,
): NonNullable<IDocumentData['drawings']> {
  const result: NonNullable<IDocumentData['drawings']> = {}

  for (const [drawingId, entity] of drawings.entries()) {
    const drawing: Record<string, unknown> = { drawingId }
    for (const [key, serialized] of entity.entries()) {
      if (!key.startsWith(DOCUMENT_DRAWING_FIELD_PREFIX)) continue
      const value = parseJsonValue(serialized, MAX_DRAWING_FIELD_JSON_LENGTH)
      if (value !== undefined) {
        drawing[key.slice(DOCUMENT_DRAWING_FIELD_PREFIX.length)] = value
      }
    }
    if (!isRecord(drawing.docTransform)) continue
    result[drawingId] = drawing as unknown as IDocDrawingBase
  }

  return result
}

function readReferenceSegments<T extends DocumentReferenceSegment>(
  segments: Y.Map<Y.Map<unknown>>,
): Record<string, T> {
  const result: Record<string, T> = {}

  for (const [segmentId, entity] of segments.entries()) {
    const content = entity.get(DOCUMENT_SEGMENT_CONTENT_KEY)
    const parsedData = parseJsonValue(
      entity.get(DOCUMENT_SEGMENT_DATA_KEY),
      MAX_SEGMENT_DATA_JSON_LENGTH,
    )
    const data = isRecord(parsedData)
      ? (parsedData as Omit<T, 'body'>)
      : undefined
    if (!(content instanceof Y.Text) || !data) continue
    validateDocumentLists(data.lists)
    result[segmentId] = {
      ...data,
      body: createBody(content),
    } as T
  }

  return result
}

export function decodeCollaborativeDocumentUpdate(
  update: Uint8Array,
): IDocumentData {
  const document = new Y.Doc()

  try {
    Y.applyUpdate(document, update)
    const meta = document.getMap<unknown>(DOCUMENT_META_KEY)
    const schemaVersion = meta.get(DOCUMENT_SCHEMA_VERSION_KEY)
    const kind = meta.get(DOCUMENT_KIND_KEY)
    if (
      (schemaVersion !== COLLABORATIVE_DOCUMENT_SCHEMA_VERSION &&
        schemaVersion !== 4) ||
      kind !== 'document'
    ) {
      throw new CollaborativeDocumentDecodeError(
        'COLLABORATIVE_DOCUMENT_SCHEMA_UNSUPPORTED',
        `当前无法导出协同文档数据版本 ${String(schemaVersion)}。`,
      )
    }

    const properties = document.getMap<unknown>(DOCUMENT_PROPERTIES_KEY)
    const lists = parseDocumentLists<DocumentLists>(
      properties.get(DOCUMENT_LISTS_KEY),
    )
    const documentStyle = parseAttribute<IDocumentStyle>(
      properties.get(DOCUMENT_DOCUMENT_STYLE_KEY),
    )
    const headerFooterDrawingsOrder = parseJsonValue(
      properties.get(DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY),
    )

    return {
      id: 'exported-document',
      title: '导出的文档',
      locale: 'zhCN' as IDocumentData['locale'],
      body: createBody(document.getText(DOCUMENT_CONTENT_KEY)),
      documentStyle: {
        ...(documentStyle ?? structuredClone(DEFAULT_DOCUMENT_STYLE)),
        documentFlavor:
          documentStyle?.documentFlavor ?? DOCUMENT_FLAVOR_TRADITIONAL,
      },
      lists,
      tableSource: readTables(
        document.getMap<Y.Map<unknown>>(DOCUMENT_TABLES_KEY),
      ),
      drawings: readDrawings(
        document.getMap<Y.Map<unknown>>(DOCUMENT_DRAWINGS_KEY),
      ),
      drawingsOrder: document
        .getArray<string>(DOCUMENT_DRAWING_ORDER_KEY)
        .toArray(),
      headers: readReferenceSegments<IHeaderData>(
        document.getMap<Y.Map<unknown>>(DOCUMENT_HEADERS_KEY),
      ),
      footers: readReferenceSegments<IFooterData>(
        document.getMap<Y.Map<unknown>>(DOCUMENT_FOOTERS_KEY),
      ),
      headerFooterDrawingsOrder: Array.isArray(headerFooterDrawingsOrder)
        ? headerFooterDrawingsOrder.filter(
            (value): value is string => typeof value === 'string',
          )
        : [],
    }
  } catch (error) {
    if (error instanceof CollaborativeDocumentDecodeError || error instanceof DocumentListsMetadataError) throw error
    throw new CollaborativeDocumentDecodeError(
      'COLLABORATIVE_DOCUMENT_CORRUPT',
      '协作文档数据损坏，无法生成 DOCX。',
    )
  } finally {
    document.destroy()
  }
}
