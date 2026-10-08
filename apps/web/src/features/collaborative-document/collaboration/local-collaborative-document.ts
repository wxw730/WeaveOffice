import type {
  DocumentFlavor,
  ICustomBlock,
  IDocDrawingBase,
  IDocumentBody,
  IDocumentData,
  IFooterData,
  IHeaderData,
  ITable,
  ITableCell,
  ITableColumn,
  ITableRow,
  IListData,
  IParagraph,
  ISectionBreak,
  ITextRun,
} from '@univerjs/core'
import {
  COLLABORATIVE_DOCUMENT_SCHEMA_VERSION,
  DOCUMENT_CONTENT_KEY,
  DOCUMENT_CUSTOM_BLOCK_ATTRIBUTE as CUSTOM_BLOCK_ATTRIBUTE,
  DOCUMENT_CUSTOM_BLOCK_TOKEN as CUSTOM_BLOCK_TOKEN,
  DOCUMENT_DOCUMENT_STYLE_KEY,
  DOCUMENT_DRAWING_FIELD_PREFIX as DRAWING_FIELD_PREFIX,
  DOCUMENT_DRAWING_ORDER_KEY,
  DOCUMENT_DRAWINGS_KEY,
  DOCUMENT_FOOTERS_KEY,
  DOCUMENT_HEADERS_KEY,
  DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY,
  DOCUMENT_INLINE_RUN_ATTRIBUTE as INLINE_RUN_ATTRIBUTE,
  DOCUMENT_KIND_KEY,
  DOCUMENT_LISTS_KEY,
  DOCUMENT_META_KEY,
  DOCUMENT_PARAGRAPH_ATTRIBUTE as PARAGRAPH_ATTRIBUTE,
  DOCUMENT_PROPERTIES_KEY,
  DOCUMENT_SCHEMA_VERSION_KEY as SCHEMA_VERSION_KEY,
  DOCUMENT_SECTION_BREAK_ATTRIBUTE as SECTION_BREAK_ATTRIBUTE,
  DOCUMENT_SEGMENT_CONTENT_KEY,
  DOCUMENT_SEGMENT_DATA_KEY,
  DOCUMENT_TABLE_ATTRIBUTE as TABLE_ATTRIBUTE,
  DOCUMENT_TABLE_END_TOKEN as TABLE_END_TOKEN,
  DOCUMENT_TABLE_START_TOKEN as TABLE_START_TOKEN,
  DOCUMENT_TABLES_KEY,
  parseDocumentLists,
  serializeDocumentLists,
  validateDocumentLists,
} from '@weaveoffice/shared'
import * as Y from 'yjs'

import { createUuidV4 } from '../../../lib/random-uuid.js'
import type { DocumentImageReferences } from '../../documents/document-image-model.js'

const DOCUMENT_SCHEMA_VERSION = COLLABORATIVE_DOCUMENT_SCHEMA_VERSION
const MAX_ATTRIBUTE_JSON_LENGTH = 64 * 1024
const MAX_DRAWING_FIELD_JSON_LENGTH = 20 * 1024 * 1024
const MAX_SEGMENT_DATA_JSON_LENGTH = 20 * 1024 * 1024
const EMPTY_DOCUMENT_DATA_STREAM = '\r\n'
const DOCUMENT_FLAVOR_TRADITIONAL = 1 as DocumentFlavor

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeJsonValue)
  }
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

function parseAttribute<T extends object>(value: unknown): T | undefined {
  const parsed = parseJsonValue(value)
  return isRecord(parsed) ? (parsed as T) : undefined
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
    if (startIndex < 0 || startIndex >= attributes.length) continue
    attributes[startIndex]!.paragraph = serializeAttribute(value)
  }

  for (const sectionBreak of body.sectionBreaks ?? []) {
    const { startIndex, ...value } = sectionBreak
    if (startIndex < 0 || startIndex >= attributes.length) continue
    attributes[startIndex]!.sectionBreak = serializeAttribute(value)
  }

  for (const table of body.tables ?? []) {
    if (table.startIndex < 0 || table.startIndex >= attributes.length) continue
    attributes[table.startIndex]!.table = serializeAttribute({
      tableId: table.tableId,
    })
  }

  for (const customBlock of body.customBlocks ?? []) {
    if (
      customBlock.startIndex < 0 ||
      customBlock.startIndex >= attributes.length
    ) {
      continue
    }
    const { startIndex: _startIndex, ...value } = customBlock
    attributes[customBlock.startIndex]!.customBlock = serializeAttribute(value)
  }

  return attributes
}

function readCharacterAttributes(content: Y.Text): CharacterAttributes[] {
  const result: CharacterAttributes[] = []

  for (const operation of content.toDelta()) {
    if (typeof operation.insert !== 'string') continue
    const attributes = operation.attributes ?? {}
    const value: CharacterAttributes = {
      inlineRun:
        typeof attributes[INLINE_RUN_ATTRIBUTE] === 'string'
          ? attributes[INLINE_RUN_ATTRIBUTE]
          : undefined,
      paragraph:
        typeof attributes[PARAGRAPH_ATTRIBUTE] === 'string'
          ? attributes[PARAGRAPH_ATTRIBUTE]
          : undefined,
      sectionBreak:
        typeof attributes[SECTION_BREAK_ATTRIBUTE] === 'string'
          ? attributes[SECTION_BREAK_ATTRIBUTE]
          : undefined,
      table:
        typeof attributes[TABLE_ATTRIBUTE] === 'string'
          ? attributes[TABLE_ATTRIBUTE]
          : undefined,
      customBlock:
        typeof attributes[CUSTOM_BLOCK_ATTRIBUTE] === 'string'
          ? attributes[CUSTOM_BLOCK_ATTRIBUTE]
          : undefined,
    }

    for (let index = 0; index < operation.insert.length; index += 1) {
      result.push({ ...value })
    }
  }

  return result
}

function attributesEqual(
  left: CharacterAttributes,
  right: CharacterAttributes,
): boolean {
  return (
    left.inlineRun === right.inlineRun &&
    left.paragraph === right.paragraph &&
    left.sectionBreak === right.sectionBreak &&
    left.table === right.table &&
    left.customBlock === right.customBlock
  )
}

function createFormattingChanges(
  current: CharacterAttributes,
  desired: CharacterAttributes,
): Record<string, string | null> {
  const changes: Record<string, string | null> = {}

  if (current.inlineRun !== desired.inlineRun) {
    changes[INLINE_RUN_ATTRIBUTE] = desired.inlineRun ?? null
  }
  if (current.paragraph !== desired.paragraph) {
    changes[PARAGRAPH_ATTRIBUTE] = desired.paragraph ?? null
  }
  if (current.sectionBreak !== desired.sectionBreak) {
    changes[SECTION_BREAK_ATTRIBUTE] = desired.sectionBreak ?? null
  }
  if (current.table !== desired.table) {
    changes[TABLE_ATTRIBUTE] = desired.table ?? null
  }
  if (current.customBlock !== desired.customBlock) {
    changes[CUSTOM_BLOCK_ATTRIBUTE] = desired.customBlock ?? null
  }

  return changes
}

function formattingChangesEqual(
  left: Record<string, string | null>,
  right: Record<string, string | null>,
): boolean {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => left[key] === right[key])
  )
}

function reconcileFormatting(content: Y.Text, body: IDocumentBody): void {
  const current = readCharacterAttributes(content)
  const desired = createCharacterAttributes(body)
  const length = Math.min(content.length, desired.length)
  let index = 0

  while (index < length) {
    if (attributesEqual(current[index] ?? {}, desired[index] ?? {})) {
      index += 1
      continue
    }

    const changes = createFormattingChanges(
      current[index] ?? {},
      desired[index] ?? {},
    )
    let end = index + 1
    while (
      end < length &&
      formattingChangesEqual(
        changes,
        createFormattingChanges(current[end] ?? {}, desired[end] ?? {}),
      )
    ) {
      end += 1
    }
    content.format(index, end - index, changes)
    index = end
  }
}

function createStableEntityId(prefix: string): string {
  return `${prefix}:${createUuidV4()}`
}

function getOrCreateEntityArray(
  container: Y.Map<unknown>,
  key: string,
): Y.Array<Y.Map<unknown>> {
  const existing = container.get(key)
  if (existing instanceof Y.Array) {
    return existing as Y.Array<Y.Map<unknown>>
  }

  const value = new Y.Array<Y.Map<unknown>>()
  container.set(key, value)
  return value
}

function setSerializedData(
  container: Y.Map<unknown>,
  value: object,
): void {
  const serialized = JSON.stringify(normalizeJsonValue(value))
  if (container.doc === null || container.get('data') !== serialized) {
    container.set('data', serialized)
  }
}

function createCellEntity(cell: ITableCell): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  entity.set('id', createStableEntityId('cell'))
  setSerializedData(entity, cell)
  return entity
}

function createRowEntity(row: ITableRow): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  const { tableCells, ...rowData } = row
  entity.set('id', createStableEntityId('row'))
  setSerializedData(entity, rowData)
  const cells = new Y.Array<Y.Map<unknown>>()
  cells.insert(0, tableCells.map(createCellEntity))
  entity.set('cells', cells)
  return entity
}

function createColumnEntity(column: ITableColumn): Y.Map<unknown> {
  const entity = new Y.Map<unknown>()
  entity.set('id', createStableEntityId('column'))
  setSerializedData(entity, column)
  return entity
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

function findChangedRange<T>(
  current: T[],
  next: T[],
): { index: number; deleteCount: number; insertCount: number } {
  let prefixLength = 0
  while (
    prefixLength < current.length &&
    prefixLength < next.length &&
    JSON.stringify(normalizeJsonValue(current[prefixLength])) ===
      JSON.stringify(normalizeJsonValue(next[prefixLength]))
  ) {
    prefixLength += 1
  }

  let suffixLength = 0
  while (
    suffixLength < current.length - prefixLength &&
    suffixLength < next.length - prefixLength &&
    JSON.stringify(normalizeJsonValue(current[current.length - suffixLength - 1])) ===
      JSON.stringify(normalizeJsonValue(next[next.length - suffixLength - 1]))
  ) {
    suffixLength += 1
  }

  return {
    index: prefixLength,
    deleteCount: current.length - prefixLength - suffixLength,
    insertCount: next.length - prefixLength - suffixLength,
  }
}

function reconcileCells(
  rowEntity: Y.Map<unknown>,
  nextCells: ITableCell[],
): void {
  const cells = getOrCreateEntityArray(rowEntity, 'cells')
  const currentCells = cells
    .toArray()
    .map(readCellEntity)
    .filter((cell): cell is ITableCell => cell !== undefined)
  const changed = findChangedRange(currentCells, nextCells)

  if (changed.deleteCount > 0) cells.delete(changed.index, changed.deleteCount)
  if (changed.insertCount > 0) {
    cells.insert(
      changed.index,
      nextCells
        .slice(changed.index, changed.index + changed.insertCount)
        .map(createCellEntity),
    )
  }
  cells.toArray().forEach((cell, index) => {
    const nextCell = nextCells[index]
    if (nextCell) setSerializedData(cell, nextCell)
  })
}

function reconcileRows(
  tableEntity: Y.Map<unknown>,
  nextRows: ITableRow[],
): void {
  const rows = getOrCreateEntityArray(tableEntity, 'rows')
  const currentRows = rows
    .toArray()
    .map(readRowEntity)
    .filter((row): row is ITableRow => row !== undefined)
  const rowDataWithoutCells = ({ tableCells: _tableCells, ...row }: ITableRow) =>
    row
  const changed = findChangedRange(
    currentRows.map(rowDataWithoutCells),
    nextRows.map(rowDataWithoutCells),
  )

  if (changed.deleteCount > 0) rows.delete(changed.index, changed.deleteCount)
  if (changed.insertCount > 0) {
    rows.insert(
      changed.index,
      nextRows
        .slice(changed.index, changed.index + changed.insertCount)
        .map(createRowEntity),
    )
  }
  rows.toArray().forEach((row, index) => {
    const nextRow = nextRows[index]
    if (!nextRow) return
    const { tableCells, ...rowData } = nextRow
    setSerializedData(row, rowData)
    reconcileCells(row, tableCells)
  })
}

function reconcileColumns(
  tableEntity: Y.Map<unknown>,
  nextColumns: ITableColumn[],
): void {
  const columns = getOrCreateEntityArray(tableEntity, 'columns')
  const currentColumns = columns
    .toArray()
    .map(readColumnEntity)
    .filter((column): column is ITableColumn => column !== undefined)
  const changed = findChangedRange(currentColumns, nextColumns)

  if (changed.deleteCount > 0) {
    columns.delete(changed.index, changed.deleteCount)
  }
  if (changed.insertCount > 0) {
    columns.insert(
      changed.index,
      nextColumns
        .slice(changed.index, changed.index + changed.insertCount)
        .map(createColumnEntity),
    )
  }
  columns.toArray().forEach((column, index) => {
    const nextColumn = nextColumns[index]
    if (nextColumn) setSerializedData(column, nextColumn)
  })
}

function reconcileTables(
  tables: Y.Map<Y.Map<unknown>>,
  nextTables: NonNullable<IDocumentData['tableSource']>,
): void {
  for (const tableId of [...tables.keys()]) {
    if (!(tableId in nextTables)) tables.delete(tableId)
  }

  for (const [tableId, table] of Object.entries(nextTables)) {
    let tableEntity = tables.get(tableId)
    if (!tableEntity) {
      tableEntity = new Y.Map<unknown>()
      tableEntity.set('id', tableId)
      tables.set(tableId, tableEntity)
    }
    const { tableRows, tableColumns, tableId: _tableId, ...tableData } = table
    setSerializedData(tableEntity, tableData)
    reconcileRows(tableEntity, tableRows)
    reconcileColumns(tableEntity, tableColumns)
  }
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

function reconcileDrawingEntity(
  entity: Y.Map<unknown>,
  drawing: IDocDrawingBase,
): void {
  const drawingData = drawing as unknown as Record<string, unknown>
  const desiredKeys = new Set<string>()

  for (const [key, value] of Object.entries(drawingData)) {
    if (key === 'drawingId' || value === undefined) continue
    const entityKey = `${DRAWING_FIELD_PREFIX}${key}`
    const serialized = JSON.stringify(normalizeJsonValue(value))
    if (serialized === undefined) continue
    desiredKeys.add(entityKey)
    if (entity.get(entityKey) !== serialized) entity.set(entityKey, serialized)
  }

  for (const key of [...entity.keys()]) {
    if (key.startsWith(DRAWING_FIELD_PREFIX) && !desiredKeys.has(key)) {
      entity.delete(key)
    }
  }
}

function reconcileDrawings(
  drawings: Y.Map<Y.Map<unknown>>,
  nextDrawings: NonNullable<IDocumentData['drawings']>,
): void {
  for (const drawingId of [...drawings.keys()]) {
    if (!(drawingId in nextDrawings)) drawings.delete(drawingId)
  }

  for (const [drawingId, drawing] of Object.entries(nextDrawings)) {
    let entity = drawings.get(drawingId)
    if (!entity) {
      entity = new Y.Map<unknown>()
      drawings.set(drawingId, entity)
    }
    reconcileDrawingEntity(entity, drawing)
  }
}

function readDrawings(
  drawings: Y.Map<Y.Map<unknown>>,
): NonNullable<IDocumentData['drawings']> {
  const result: NonNullable<IDocumentData['drawings']> = {}

  for (const [drawingId, entity] of drawings.entries()) {
    const drawing: Record<string, unknown> = { drawingId }
    for (const [key, serialized] of entity.entries()) {
      if (!key.startsWith(DRAWING_FIELD_PREFIX)) continue
      const value = parseJsonValue(serialized, MAX_DRAWING_FIELD_JSON_LENGTH)
      if (value !== undefined) {
        drawing[key.slice(DRAWING_FIELD_PREFIX.length)] = value
      }
    }
    if (!isRecord(drawing.docTransform)) continue
    result[drawingId] = drawing as unknown as IDocDrawingBase
  }

  return result
}

function readDrawingSources(drawings: Y.Map<Y.Map<unknown>>): Record<string, object> {
  const result: Record<string, object> = {}
  for (const [drawingId, entity] of drawings) {
    // Keep the same validity boundary as readDrawings, without decoding every
    // layout field or reconstructing the document's text and table bodies.
    if (!isRecord(parseJsonValue(entity.get(`${DRAWING_FIELD_PREFIX}docTransform`), MAX_DRAWING_FIELD_JSON_LENGTH))) continue
    const source = parseJsonValue(entity.get(`${DRAWING_FIELD_PREFIX}source`), MAX_DRAWING_FIELD_JSON_LENGTH)
    if (typeof source === 'string') result[drawingId] = { source }
  }
  return result
}

function readReferenceDrawingSources(segments: Y.Map<Y.Map<unknown>>): NonNullable<DocumentImageReferences['headers']> {
  const result: NonNullable<DocumentImageReferences['headers']> = {}
  for (const [segmentId, entity] of segments) {
    const data = parseJsonValue(entity.get(DOCUMENT_SEGMENT_DATA_KEY), MAX_SEGMENT_DATA_JSON_LENGTH)
    if (!(entity.get(DOCUMENT_SEGMENT_CONTENT_KEY) instanceof Y.Text) || !isRecord(data)) continue
    // Preserve AUD-05's fail-closed metadata validation on this narrower path.
    validateDocumentLists(data.lists)
    if (isRecord(data.drawings)) result[segmentId] = { drawings: data.drawings as Record<string, object> }
  }
  return result
}

function reconcileDrawingOrder(
  drawingOrder: Y.Array<string>,
  nextDrawingOrder: string[],
): void {
  const changed = findChangedRange(drawingOrder.toArray(), nextDrawingOrder)
  if (changed.deleteCount > 0) {
    drawingOrder.delete(changed.index, changed.deleteCount)
  }
  if (changed.insertCount > 0) {
    drawingOrder.insert(
      changed.index,
      nextDrawingOrder.slice(
        changed.index,
        changed.index + changed.insertCount,
      ),
    )
  }
}

function getOrCreateSegmentContent(entity: Y.Map<unknown>): Y.Text {
  const existing = entity.get(DOCUMENT_SEGMENT_CONTENT_KEY)
  if (existing instanceof Y.Text) return existing

  const content = new Y.Text()
  entity.set(DOCUMENT_SEGMENT_CONTENT_KEY, content)
  return content
}

function reconcileReferenceSegments(
  segments: Y.Map<Y.Map<unknown>>,
  nextSegments: Record<string, DocumentReferenceSegment>,
): void {
  for (const segmentId of [...segments.keys()]) {
    if (!(segmentId in nextSegments)) segments.delete(segmentId)
  }

  for (const [segmentId, segment] of Object.entries(nextSegments)) {
    let entity = segments.get(segmentId)
    if (!entity) {
      entity = new Y.Map<unknown>()
      segments.set(segmentId, entity)
    }

    const content = getOrCreateSegmentContent(entity)
    const body = segment.body ?? { dataStream: EMPTY_DOCUMENT_DATA_STREAM }
    const nextDataStream = normalizeDataStream(body.dataStream)
    const difference = findTextDifference(content.toString(), nextDataStream)
    if (difference) {
      if (difference.deleteCount > 0) {
        content.delete(difference.index, difference.deleteCount)
      }
      if (difference.insertText) {
        content.insert(difference.index, difference.insertText)
      }
    }
    reconcileFormatting(content, { ...body, dataStream: nextDataStream })

    const { body: _body, ...segmentData } = segment
    const serialized = JSON.stringify(normalizeJsonValue(segmentData))
    if (entity.get(DOCUMENT_SEGMENT_DATA_KEY) !== serialized) {
      entity.set(DOCUMENT_SEGMENT_DATA_KEY, serialized)
    }
  }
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

function findTableEnd(dataStream: string, startIndex: number): number | null {
  let depth = 0
  for (let index = startIndex; index < dataStream.length; index += 1) {
    if (dataStream[index] === TABLE_START_TOKEN) depth += 1
    if (dataStream[index] !== TABLE_END_TOKEN) continue
    depth -= 1
    if (depth === 0) return index + 1
  }
  return null
}

function createBody(content: Y.Text): IDocumentBody {
  const dataStream = normalizeDataStream(content.toString())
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

    if (character === TABLE_START_TOKEN) {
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
    if (character === CUSTOM_BLOCK_TOKEN) {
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

function findTextDifference(
  previousValue: string,
  nextValue: string,
): { index: number; deleteCount: number; insertText: string } | null {
  if (previousValue === nextValue) return null

  let prefixLength = 0
  const maximumPrefixLength = Math.min(previousValue.length, nextValue.length)
  while (
    prefixLength < maximumPrefixLength &&
    previousValue[prefixLength] === nextValue[prefixLength]
  ) {
    prefixLength += 1
  }

  let suffixLength = 0
  while (
    suffixLength < previousValue.length - prefixLength &&
    suffixLength < nextValue.length - prefixLength &&
    previousValue[previousValue.length - suffixLength - 1] ===
      nextValue[nextValue.length - suffixLength - 1]
  ) {
    suffixLength += 1
  }

  return {
    index: prefixLength,
    deleteCount: previousValue.length - prefixLength - suffixLength,
    insertText: nextValue.slice(prefixLength, nextValue.length - suffixLength),
  }
}

export interface LocalCollaborativeDocument {
  readonly document: Y.Doc
  readonly content: Y.Text
  readonly properties: Y.Map<unknown>
  readonly tables: Y.Map<Y.Map<unknown>>
  readonly drawings: Y.Map<Y.Map<unknown>>
  readonly drawingOrder: Y.Array<string>
  readonly headers: Y.Map<Y.Map<unknown>>
  readonly footers: Y.Map<Y.Map<unknown>>
  isInitialized(): boolean
  initialize(initialDocument: IDocumentData): void
  applyDocumentData(documentData: IDocumentData, origin: unknown): void
  toDocumentData(initialDocument: IDocumentData): IDocumentData
  readImageReferences(): DocumentImageReferences
  destroy(): void
}

export function createLocalCollaborativeDocument(
  document = new Y.Doc(),
): LocalCollaborativeDocument {
  const meta = document.getMap<unknown>(DOCUMENT_META_KEY)
  const content = document.getText(DOCUMENT_CONTENT_KEY)
  const properties = document.getMap<unknown>(DOCUMENT_PROPERTIES_KEY)
  const tables = document.getMap<Y.Map<unknown>>(DOCUMENT_TABLES_KEY)
  const drawings = document.getMap<Y.Map<unknown>>(DOCUMENT_DRAWINGS_KEY)
  const drawingOrder = document.getArray<string>(DOCUMENT_DRAWING_ORDER_KEY)
  const headers = document.getMap<Y.Map<unknown>>(DOCUMENT_HEADERS_KEY)
  const footers = document.getMap<Y.Map<unknown>>(DOCUMENT_FOOTERS_KEY)
  let destroyed = false

  const isInitialized = (): boolean =>
    meta.get(SCHEMA_VERSION_KEY) === DOCUMENT_SCHEMA_VERSION &&
    meta.get(DOCUMENT_KIND_KEY) === 'document'

  const applyDocumentData = (
    documentData: IDocumentData,
    origin: unknown,
  ): void => {
    const body = documentData.body ?? {
      dataStream: EMPTY_DOCUMENT_DATA_STREAM,
    }
    const nextDataStream = normalizeDataStream(body.dataStream)

    // Yjs transactions do not roll back on exceptions. Validate all lists
    // before touching text, formatting, tables or any other shared state.
    const serializedLists = serializeDocumentLists(
      normalizeJsonValue(documentData.lists),
    )
    for (const segment of [
      ...Object.values(documentData.headers ?? {}),
      ...Object.values(documentData.footers ?? {}),
    ]) validateDocumentLists(segment.lists)

    document.transact(() => {
      const difference = findTextDifference(content.toString(), nextDataStream)
      if (difference) {
        if (difference.deleteCount > 0) {
          content.delete(difference.index, difference.deleteCount)
        }
        if (difference.insertText) {
          content.insert(difference.index, difference.insertText)
        }
      }
      reconcileFormatting(content, { ...body, dataStream: nextDataStream })

      if (properties.get(DOCUMENT_LISTS_KEY) !== serializedLists) {
        properties.set(DOCUMENT_LISTS_KEY, serializedLists)
      }
      const serializedDocumentStyle = JSON.stringify(
        normalizeJsonValue(documentData.documentStyle),
      )
      if (
        properties.get(DOCUMENT_DOCUMENT_STYLE_KEY) !== serializedDocumentStyle
      ) {
        properties.set(DOCUMENT_DOCUMENT_STYLE_KEY, serializedDocumentStyle)
      }
      reconcileTables(tables, documentData.tableSource ?? {})
      reconcileDrawings(drawings, documentData.drawings ?? {})
      reconcileDrawingOrder(
        drawingOrder,
        (documentData.drawingsOrder ?? []).filter((drawingId) =>
          drawings.has(drawingId),
        ),
      )
      reconcileReferenceSegments(headers, documentData.headers ?? {})
      reconcileReferenceSegments(footers, documentData.footers ?? {})
      const serializedHeaderFooterDrawingOrder = JSON.stringify(
        normalizeJsonValue(documentData.headerFooterDrawingsOrder ?? []),
      )
      if (
        properties.get(DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY) !==
        serializedHeaderFooterDrawingOrder
      ) {
        properties.set(
          DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY,
          serializedHeaderFooterDrawingOrder,
        )
      }
    }, origin)
  }

  return {
    document,
    content,
    properties,
    tables,
    drawings,
    drawingOrder,
    headers,
    footers,
    isInitialized,
    initialize(initialDocument) {
      if (destroyed || isInitialized()) return
      const hasExistingContent = content.length > 0

      // Do not mark a rejected initial snapshot as successfully initialized.
      if (!hasExistingContent) {
        validateDocumentLists(initialDocument.lists)
        for (const segment of [
          ...Object.values(initialDocument.headers ?? {}),
          ...Object.values(initialDocument.footers ?? {}),
        ]) validateDocumentLists(segment.lists)
      }

      document.transact(() => {
        if (isInitialized()) return
        meta.set(SCHEMA_VERSION_KEY, DOCUMENT_SCHEMA_VERSION)
        meta.set(DOCUMENT_KIND_KEY, 'document')
      }, 'initialize-collaborative-document-schema')
      if (hasExistingContent) {
        document.transact(() => {
          if (!properties.has(DOCUMENT_LISTS_KEY)) {
            properties.set(DOCUMENT_LISTS_KEY, '{}')
          }
        }, 'migrate-collaborative-document-v1')
      } else {
        applyDocumentData(initialDocument, 'initialize-collaborative-document')
      }
    },
    applyDocumentData,
    readImageReferences() {
      parseDocumentLists(properties.get(DOCUMENT_LISTS_KEY))
      return { drawings: readDrawingSources(drawings), headers: readReferenceDrawingSources(headers), footers: readReferenceDrawingSources(footers) }
    },
    toDocumentData(initialDocument) {
      const serializedLists = properties.get(DOCUMENT_LISTS_KEY)
      const parsedLists = parseDocumentLists<DocumentLists>(serializedLists)
      const parsedDocumentStyle = parseAttribute<IDocumentData['documentStyle']>(
        properties.get(DOCUMENT_DOCUMENT_STYLE_KEY),
      )
      const parsedHeaderFooterDrawingOrder = parseJsonValue(
        properties.get(DOCUMENT_HEADER_FOOTER_DRAWING_ORDER_KEY),
      )

      // These fields are rebuilt below. Do not clone their old bodies/tables
      // only to immediately discard them. Preserve every other base field.
      const { body: _body, tableSource: _tables, drawings: _drawings,
        drawingsOrder: _order, headers: _headers, footers: _footers,
        headerFooterDrawingsOrder: _segmentOrder, lists: _lists,
        documentStyle: _style, ...base } = initialDocument
      return {
        ...structuredClone(base),
        documentStyle: {
          ...(parsedDocumentStyle ??
            structuredClone(initialDocument.documentStyle)),
          documentFlavor:
            parsedDocumentStyle?.documentFlavor ??
            initialDocument.documentStyle?.documentFlavor ??
            DOCUMENT_FLAVOR_TRADITIONAL,
        },
        body: createBody(content),
        lists: parsedLists,
        tableSource: readTables(tables),
        drawings: readDrawings(drawings),
        drawingsOrder: drawingOrder.toArray(),
        headers: readReferenceSegments<IHeaderData>(headers),
        footers: readReferenceSegments<IFooterData>(footers),
        headerFooterDrawingsOrder: Array.isArray(
          parsedHeaderFooterDrawingOrder,
        )
          ? parsedHeaderFooterDrawingOrder.filter(
              (value): value is string => typeof value === 'string',
            )
          : [],
      }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      document.destroy()
    },
  }
}
