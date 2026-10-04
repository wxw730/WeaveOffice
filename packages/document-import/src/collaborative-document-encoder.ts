import { randomUUID } from 'node:crypto'

import type {
  IDocDrawingBase,
  IDocumentBody,
  IDocumentData,
  IFooterData,
  IHeaderData,
  ITable,
  ITableCell,
  ITableColumn,
  ITableRow,
} from '@univerjs/core'
import {
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
  DOCUMENT_CONTENT_KEY,
  DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE,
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
  DOCUMENT_TABLES_KEY,
  serializeDocumentLists,
  validateDocumentLists,
} from '@weaveoffice/shared'
import * as Y from 'yjs'

interface CharacterAttributes {
  inlineRun?: string
  paragraph?: string
  sectionBreak?: string
  table?: string
  customBlock?: string
}

type DocumentReferenceSegment = IHeaderData | IFooterData

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJsonValue)
  if (!isRecord(value)) return value

  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, normalizeJsonValue(value[key])]),
  )
}

function serializeAttribute(value: object | undefined): string | undefined {
  if (!value || Object.keys(value).length === 0) return undefined
  return JSON.stringify(normalizeJsonValue(value))
}

function normalizeDataStream(value: string): string {
  const content = value.replace(/\r?\n$/u, '')
  return `${content}\r\n`
}

function createCharacterAttributes(body: IDocumentBody): CharacterAttributes[] {
  const attributes = Array.from(
    { length: body.dataStream.length },
    (): CharacterAttributes => ({}),
  )

  for (const run of body.textRuns ?? []) {
    const value = serializeAttribute({
      ...(run.sId === undefined ? {} : { sId: run.sId }),
      ...(run.ts === undefined ? {} : { ts: run.ts }),
    })
    if (!value) continue
    const start = Math.max(0, run.st)
    const end = Math.min(body.dataStream.length, run.ed)
    for (let index = start; index < end; index += 1) {
      attributes[index]!.inlineRun = value
    }
  }

  for (const paragraph of body.paragraphs ?? []) {
    const { startIndex, ...value } = paragraph
    if (startIndex >= 0 && startIndex < attributes.length) {
      attributes[startIndex]!.paragraph = serializeAttribute(value)
    }
  }
  for (const sectionBreak of body.sectionBreaks ?? []) {
    const { startIndex, ...value } = sectionBreak
    if (startIndex >= 0 && startIndex < attributes.length) {
      attributes[startIndex]!.sectionBreak = serializeAttribute(value)
    }
  }
  for (const table of body.tables ?? []) {
    if (table.startIndex >= 0 && table.startIndex < attributes.length) {
      attributes[table.startIndex]!.table = serializeAttribute({
        tableId: table.tableId,
      })
    }
  }
  for (const customBlock of body.customBlocks ?? []) {
    const { startIndex, ...value } = customBlock
    if (startIndex >= 0 && startIndex < attributes.length) {
      attributes[startIndex]!.customBlock = serializeAttribute(value)
    }
  }

  return attributes
}

function insertFormattedContent(content: Y.Text, body: IDocumentBody): void {
  const dataStream = normalizeDataStream(body.dataStream)
  const attributes = createCharacterAttributes({ ...body, dataStream })
  let index = 0

  while (index < dataStream.length) {
    const current = attributes[index] ?? {}
    let end = index + 1
    while (
      end < dataStream.length &&
      JSON.stringify(attributes[end] ?? {}) === JSON.stringify(current)
    ) {
      end += 1
    }
    const yAttributes: Record<string, string> = {}
    if (current.inlineRun) {
      yAttributes[DOCUMENT_INLINE_RUN_ATTRIBUTE] = current.inlineRun
    }
    if (current.paragraph) {
      yAttributes[DOCUMENT_PARAGRAPH_ATTRIBUTE] = current.paragraph
    }
    if (current.sectionBreak) {
      yAttributes[DOCUMENT_SECTION_BREAK_ATTRIBUTE] = current.sectionBreak
    }
    if (current.table) {
      yAttributes[DOCUMENT_TABLE_ATTRIBUTE] = current.table
    }
    if (current.customBlock) {
      yAttributes[DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE] = current.customBlock
    }
    content.insert(index, dataStream.slice(index, end), yAttributes)
    index = end
  }
}

function setSerializedData(container: Y.Map<unknown>, value: object): void {
  container.set('data', JSON.stringify(normalizeJsonValue(value)))
}

function createCellEntity(cell: ITableCell): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  entity.set('id', `cell:${randomUUID()}`)
  setSerializedData(entity, cell)
  return entity
}

function createRowEntity(row: ITableRow): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  const { tableCells, ...rowData } = row
  entity.set('id', `row:${randomUUID()}`)
  setSerializedData(entity, rowData)
  const cells = new Y.Array<Y.Map<unknown>>()
  cells.push(tableCells.map(createCellEntity))
  entity.set('cells', cells)
  return entity
}

function createColumnEntity(column: ITableColumn): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  entity.set('id', `column:${randomUUID()}`)
  setSerializedData(entity, column)
  return entity
}

function createTableEntity(table: ITable): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  const { tableRows, tableColumns, tableId: _tableId, ...tableData } = table
  entity.set('id', table.tableId)
  setSerializedData(entity, tableData)
  const rows = new Y.Array<Y.Map<unknown>>()
  rows.push(tableRows.map(createRowEntity))
  entity.set('rows', rows)
  const columns = new Y.Array<Y.Map<unknown>>()
  columns.push(tableColumns.map(createColumnEntity))
  entity.set('columns', columns)
  return entity
}

function setDrawings(
  drawings: Y.Map<Y.Map<unknown>>,
  values: Record<string, IDocDrawingBase>,
): void {
  for (const [drawingId, drawing] of Object.entries(values)) {
    const entity = new Y.Map<unknown>()
    for (const [key, value] of Object.entries(
      drawing as unknown as Record<string, unknown>,
    )) {
      if (key === 'drawingId' || value === undefined) continue
      entity.set(
        `${DOCUMENT_DRAWING_FIELD_PREFIX}${key}`,
        JSON.stringify(normalizeJsonValue(value)),
      )
    }
    drawings.set(drawingId, entity)
  }
}

function setReferenceSegments(
  target: Y.Map<Y.Map<unknown>>,
  values: Record<string, DocumentReferenceSegment>,
): void {
  for (const [segmentId, segment] of Object.entries(values)) {
    const entity = new Y.Map<unknown>()
    const content = new Y.Text()
    insertFormattedContent(
      content,
      segment.body ?? { dataStream: '\r\n' },
    )
    entity.set(DOCUMENT_SEGMENT_CONTENT_KEY, content)
    const { body: _body, ...segmentData } = segment
    entity.set(
      DOCUMENT_SEGMENT_DATA_KEY,
      JSON.stringify(normalizeJsonValue(segmentData)),
    )
    target.set(segmentId, entity)
  }
}

export function encodeInitialDocumentUpdate(
  documentData: IDocumentData,
): Uint8Array {
  const serializedLists = serializeDocumentLists(
    normalizeJsonValue(documentData.lists),
  )
  for (const segment of [
    ...Object.values(documentData.headers ?? {}),
    ...Object.values(documentData.footers ?? {}),
  ]) validateDocumentLists(segment.lists)
  const document = new Y.Doc()
  const meta = document.getMap<unknown>(DOCUMENT_META_KEY)
  const content = document.getText(DOCUMENT_CONTENT_KEY)
  const properties = document.getMap<unknown>(DOCUMENT_PROPERTIES_KEY)
  const tables = document.getMap<Y.Map<unknown>>(DOCUMENT_TABLES_KEY)
  const drawings = document.getMap<Y.Map<unknown>>(DOCUMENT_DRAWINGS_KEY)
  const drawingOrder = document.getArray<string>(DOCUMENT_DRAWING_ORDER_KEY)
  const headers = document.getMap<Y.Map<unknown>>(DOCUMENT_HEADERS_KEY)
  const footers = document.getMap<Y.Map<unknown>>(DOCUMENT_FOOTERS_KEY)
  const body = documentData.body ?? { dataStream: '\r\n' }

  document.transact(() => {
    meta.set(
      DOCUMENT_SCHEMA_VERSION_KEY,
      COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
    )
    meta.set(DOCUMENT_KIND_KEY, 'document')
    insertFormattedContent(content, body)
    properties.set(
      DOCUMENT_LISTS_KEY,
      serializedLists,
    )
    properties.set(
      DOCUMENT_DOCUMENT_STYLE_KEY,
      JSON.stringify(normalizeJsonValue(documentData.documentStyle)),
    )
    properties.set(
      DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY,
      JSON.stringify(
        normalizeJsonValue(documentData.headerFooterDrawingsOrder ?? []),
      ),
    )
    for (const [tableId, table] of Object.entries(
      documentData.tableSource ?? {},
    )) {
      tables.set(tableId, createTableEntity(table))
    }
    setDrawings(drawings, documentData.drawings ?? {})
    drawingOrder.push(
      (documentData.drawingsOrder ?? []).filter((id) => drawings.has(id)),
    )
    setReferenceSegments(headers, documentData.headers ?? {})
    setReferenceSegments(footers, documentData.footers ?? {})
  }, 'initialize-imported-collaborative-document')

  const update = Y.encodeStateAsUpdate(document)
  document.destroy()
  return update
}
