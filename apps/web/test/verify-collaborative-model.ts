import assert from 'node:assert/strict'

import type {
  DrawingTypeEnum,
  ImageSourceType,
  IStyleData,
  IWorkbookData,
  IWorksheetData,
} from '@univerjs/core'
import type { ISheetImage } from '@univerjs/sheets-drawing'
import * as Y from 'yjs'

import {
  CURRENT_COLLABORATION_SCHEMA_VERSION,
  createLocalCollaborativeWorkbook,
} from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook'
import { createCollaborativeUndoManager } from '../src/features/collaborative-sheet/collaboration/collaborative-undo-manager'
import { toCollaborativeCellData } from '../src/features/collaborative-sheet/collaboration/collaborative-cell-data'
import { createUuidV4 } from '../src/features/collaborative-sheet/collaboration/random-uuid.js'

const initialWorkbook: IWorkbookData = {
  id: 'model-verification',
  name: 'Model verification',
  sheetOrder: ['sheet-1'],
  sheets: {
    'sheet-1': {
      id: 'sheet-1',
      name: 'Sheet 1',
      rowCount: 3,
      columnCount: 3,
      rowData: { 1: { h: 28 } },
      columnData: { 2: { w: 120 } },
      mergeData: [
        { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
      ],
      cellData: {
        1: {
          1: { v: 6, t: 2 },
          2: { f: '=B2*2', t: 2, v: 12 },
        },
      },
    },
  },
}

const completeCellStyle: IStyleData = {
  ff: 'Arial',
  fs: 12,
  bl: 1,
  bg: { rgb: '#FFF2CC' },
  cl: { rgb: '#C00000' },
  bd: {
    t: { s: 1, cl: { rgb: '#4472C4' } },
    r: { s: 1, cl: { rgb: '#4472C4' } },
    b: { s: 1, cl: { rgb: '#4472C4' } },
    l: { s: 1, cl: { rgb: '#4472C4' } },
  },
  n: { pattern: '¥#,##0.00' },
}

function verifyHttpCompatibleUuidGeneration(): void {
  const uuid = createUuidV4((bytes) => {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = index
    }
  })

  assert.equal(uuid, '00010203-0405-4607-8809-0a0b0c0d0e0f')
}

function verifyMetadataOnlyInitializationRecovery(): void {
  const document = new Y.Doc()
  const collaborationMeta = document.getMap<unknown>('collaborationMeta')
  const workbookMeta = document.getMap<unknown>('workbookMeta')

  document.transact(() => {
    collaborationMeta.set(
      'schemaVersion',
      CURRENT_COLLABORATION_SCHEMA_VERSION,
    )
    workbookMeta.set('id', initialWorkbook.id)
    workbookMeta.set('name', initialWorkbook.name)
  }, 'simulate-incomplete-http-initialization')

  const workbook = createLocalCollaborativeWorkbook(undefined, document)
  assert.equal(workbook.isInitialized(), false)

  workbook.initialize(initialWorkbook)

  assert.equal(workbook.isInitialized(), true)
  assert.equal(workbook.getSheet('sheet-1')?.rowOrder.length, 3)
  assert.equal(workbook.getSheet('sheet-1')?.columnOrder.length, 3)
  assert.equal(workbook.getSheet('sheet-1')?.getCell(1, 1)?.v, 6)
  workbook.destroy()
}

function verifyStyleIdMaterialization(): void {
  const collaborativeCell = toCollaborativeCellData(
    { v: 1200, t: 2, s: 'client-local-money-style' },
    completeCellStyle,
  )

  assert.deepEqual(collaborativeCell.s, completeCellStyle)
  assert.notEqual(collaborativeCell.s, completeCellStyle)
  assert.notEqual(
    (collaborativeCell.s as IStyleData).bd,
    completeCellStyle.bd,
  )

  const formulaCell = toCollaborativeCellData(
    {
      f: '=A1*2',
      v: 2400,
      t: 2,
      s: 'client-local-formula-style',
    },
    completeCellStyle,
  )

  assert.equal(formulaCell.f, '=A1*2')
  assert.equal(formulaCell.v, undefined)
  assert.equal(formulaCell.t, undefined)
  assert.deepEqual(formulaCell.s, completeCellStyle)
}

function verifyCompleteCellStyleConvergence(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  sourceDocument.transact(() => {
    sourceSheet.setCell(0, 0, {
      v: 1200,
      t: 2,
      s: structuredClone(completeCellStyle),
    })
    sourceSheet.setCell(
      0,
      1,
      toCollaborativeCellData(
        {
          f: '=A1*2',
          v: 2400,
          t: 2,
          s: 'source-only-style-id',
        },
        completeCellStyle,
      ),
    )
  }, 'verify-complete-cell-style')

  const firstStoredStyle = sourceSheet.cells.get(
    sourceSheet.getCellKey(0, 0) as string,
  )?.s
  const secondStoredStyle = sourceSheet.cells.get(
    sourceSheet.getCellKey(0, 1) as string,
  )?.s

  assert.equal(typeof firstStoredStyle, 'string')
  assert.equal(secondStoredStyle, firstStoredStyle)
  assert.equal(sourceWorkbook.styleCatalog.size, 1)
  assert.deepEqual(
    sourceWorkbook.styleCatalog.get(firstStoredStyle as string),
    completeCellStyle,
  )

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.deepEqual(peerSheet.getCell(0, 0)?.s, completeCellStyle)
  assert.deepEqual(peerSheet.getCell(0, 1)?.s, completeCellStyle)
  assert.equal(peerSheet.getCell(0, 1)?.f, '=A1*2')
  assert.equal(peerSheet.getCell(0, 1)?.v, undefined)
  assert.equal(peerSheet.getCell(0, 1)?.t, undefined)
  assert.equal(peerWorkbook.styleCatalog.size, 1)

  const peerStateBeforeStyleChange = Y.encodeStateVector(peerDocument)
  const updatedStyle = structuredClone(completeCellStyle)
  updatedStyle.bg = { rgb: '#DDEBF7' }
  updatedStyle.cl = { rgb: '#006100' }
  updatedStyle.n = { pattern: '0.00%' }

  sourceDocument.transact(() => {
    sourceSheet.setCell(0, 0, { v: 0.125, t: 2, s: updatedStyle })
  }, 'verify-style-update')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeStyleChange),
  )

  assert.equal(peerSheet.getCell(0, 0)?.v, 0.125)
  assert.deepEqual(peerSheet.getCell(0, 0)?.s, updatedStyle)
  assert.equal(sourceWorkbook.styleCatalog.size, 2)
  assert.equal(peerWorkbook.styleCatalog.size, 2)

  const restoredWorkbook = peerWorkbook.toWorkbookData()
  const restoredStyleId = peerSheet.cells.get(
    peerSheet.getCellKey(0, 0) as string,
  )?.s
  assert.equal(typeof restoredStyleId, 'string')
  assert.deepEqual(
    restoredWorkbook.styles[restoredStyleId as string],
    updatedStyle,
  )

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyLogicalEmptyCellNormalization(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  const initialCellCount = sourceSheet.cells.size

  sourceSheet.setCell(0, 0, { v: null, s: null, t: 2 })
  assert.equal(sourceSheet.getCell(0, 0), undefined)
  assert.equal(sourceSheet.cells.size, initialCellCount)

  sourceSheet.setCell(0, 0, { v: 'temporary value', t: 1 })
  assert.equal(sourceSheet.getCell(0, 0)?.v, 'temporary value')
  sourceSheet.setCell(0, 0, { v: null, t: 1 })
  assert.equal(sourceSheet.getCell(0, 0), undefined)
  assert.equal(sourceSheet.cells.size, initialCellCount)

  sourceSheet.setCell(0, 0, { s: structuredClone(completeCellStyle) })
  sourceSheet.setCell(0, 1, { v: '', t: 1 })
  sourceSheet.setCell(0, 2, {
    p: {
      id: 'rich-text-cell',
      body: { dataStream: '需要保留的富文本\r\n' },
      documentStyle: {},
    },
  })
  sourceSheet.setCell(2, 0, {
    custom: { drawingId: 'cell-image-reference' },
  })

  assert.deepEqual(sourceSheet.getCell(0, 0)?.s, completeCellStyle)
  assert.equal(sourceSheet.getCell(0, 1)?.v, '')
  assert.equal(
    sourceSheet.getCell(0, 2)?.p?.body?.dataStream,
    '需要保留的富文本\r\n',
  )
  assert.equal(
    sourceSheet.getCell(2, 0)?.custom?.drawingId,
    'cell-image-reference',
  )

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.equal(peerSheet.getCell(0, 0)?.s !== undefined, true)
  assert.equal(peerSheet.getCell(0, 1)?.v, '')
  assert.equal(
    peerSheet.getCell(0, 2)?.p?.body?.dataStream,
    '需要保留的富文本\r\n',
  )
  assert.equal(
    peerSheet.getCell(2, 0)?.custom?.drawingId,
    'cell-image-reference',
  )

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyCollaborativeDataValidationsAndMigration(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')
  assert(sourceSheet)
  sourceDocument.transact(() => {
    sourceSheet.setDataValidationRule({
      uid: 'validation-list',
      type: 'listMultiple',
      formula1: '["研发","测试","发布"]',
      showDropDown: true,
      ranges: [{ startRow: 1, endRow: 2, startColumn: 1, endColumn: 1 }],
    })
    sourceSheet.setDataValidationRule({
      uid: 'validation-checkbox',
      type: 'checkbox',
      formula1: 'TRUE',
      formula2: 'FALSE',
      ranges: [{ startRow: 0, endRow: 0, startColumn: 2, endColumn: 2 }],
    })
  }, 'verify-data-validation-create')

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')
  assert(peerSheet)
  assert.deepEqual(peerSheet.getDataValidationRules(), sourceSheet.getDataValidationRules())

  sourceDocument.transact(() => {
    sourceSheet.insertRows(0, 1)
  }, 'verify-data-validation-row-insert')
  const peerVector = Y.encodeStateVector(peerDocument)
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument, peerVector))
  assert.deepEqual(
    peerSheet.getDataValidationRules().find((rule) => rule.uid === 'validation-list')?.ranges,
    [{ startRow: 2, endRow: 3, startColumn: 1, endColumn: 1 }],
  )

  sourceDocument.transact(() => {
    sourceSheet.removeColumns(2, 1)
  }, 'verify-data-validation-column-delete')
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument, Y.encodeStateVector(peerDocument)))
  assert.equal(sourceSheet.getDataValidationRules().some((rule) => rule.uid === 'validation-checkbox'), false)
  assert.equal(peerSheet.getDataValidationRules().some((rule) => rule.uid === 'validation-checkbox'), false)

  sourceWorkbook.collaborationMeta.set('schemaVersion', 10)
  sourceSheet.root.delete('dataValidations')
  const migratedWorkbook = createLocalCollaborativeWorkbook(undefined, sourceDocument)
  assert.equal(migratedWorkbook.getSchemaVersion(), CURRENT_COLLABORATION_SCHEMA_VERSION)
  assert.equal(migratedWorkbook.getSheet('sheet-1')?.dataValidations.size, 0)

  migratedWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyCollaborativeConditionalFormattingAndMigration(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')
  assert(sourceSheet)
  sourceDocument.transact(() => {
    sourceSheet.setConditionalFormattingRule({
      cfId: 'conditional-number',
      priority: 0,
      ranges: [{ startRow: 1, endRow: 2, startColumn: 1, endColumn: 1 }],
      rule: {
        type: 'highlightCell',
        subType: 'number',
        operator: 'greaterThan',
        value: 100,
        style: {
          bg: { rgb: '#FDE2E2' },
          cl: { rgb: '#C45656' },
        },
      },
      stopIfTrue: false,
    })
    sourceSheet.setConditionalFormattingRule({
      cfId: 'conditional-scale',
      priority: 1,
      ranges: [{ startRow: 0, endRow: 2, startColumn: 2, endColumn: 2 }],
      rule: {
        type: 'colorScale',
        config: [
          { index: 0, color: '#FFFFFF', value: { type: 'min' } },
          { index: 1, color: '#409EFF', value: { type: 'max' } },
        ],
      },
      stopIfTrue: false,
    })
  }, 'verify-conditional-formatting-create')

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')
  assert(peerSheet)
  assert.deepEqual(
    peerSheet.getConditionalFormattingRules(),
    sourceSheet.getConditionalFormattingRules(),
  )

  // 1.3 exposes the existing field in its native UI. It remains an incremental
  // rule update, including false, and must survive a fresh snapshot model.
  for (const stopIfTrue of [true, false, true]) {
    const rule = sourceSheet.getConditionalFormattingRules()[0]!
    sourceSheet.setConditionalFormattingRule({ ...rule, stopIfTrue })
    Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument, Y.encodeStateVector(peerDocument)))
    assert.equal(peerSheet.getConditionalFormattingRules()[0]?.stopIfTrue, stopIfTrue)
  }
  const restoredDocument = new Y.Doc()
  Y.applyUpdate(restoredDocument, Y.encodeStateAsUpdate(sourceDocument))
  const restored = createLocalCollaborativeWorkbook(undefined, restoredDocument)
  assert.equal(restored.getSheet('sheet-1')?.getConditionalFormattingRules()[0]?.stopIfTrue, true)
  restored.destroy()

  sourceDocument.transact(() => {
    sourceSheet.insertRows(0, 1)
  }, 'verify-conditional-formatting-row-insert')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, Y.encodeStateVector(peerDocument)),
  )
  assert.deepEqual(
    peerSheet
      .getConditionalFormattingRules()
      .find((rule) => rule.cfId === 'conditional-number')?.ranges,
    [{ startRow: 2, endRow: 3, startColumn: 1, endColumn: 1 }],
  )

  sourceDocument.transact(() => {
    sourceSheet.removeColumns(2, 1)
  }, 'verify-conditional-formatting-column-delete')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, Y.encodeStateVector(peerDocument)),
  )
  assert.equal(
    sourceSheet
      .getConditionalFormattingRules()
      .some((rule) => rule.cfId === 'conditional-scale'),
    false,
  )
  assert.equal(
    peerSheet
      .getConditionalFormattingRules()
      .some((rule) => rule.cfId === 'conditional-scale'),
    false,
  )

  sourceWorkbook.collaborationMeta.set('schemaVersion', 11)
  sourceSheet.root.delete('conditionalFormats')
  const migratedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    sourceDocument,
  )
  assert.equal(
    migratedWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(
    migratedWorkbook.getSheet('sheet-1')?.conditionalFormats.size,
    0,
  )

  migratedWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyRepeatedStyleCompression(): void {
  const rowCount = 20
  const columnCount = 20
  const cellData: NonNullable<IWorksheetData['cellData']> = {}

  for (let row = 0; row < rowCount; row += 1) {
    const rowCells: NonNullable<IWorksheetData['cellData']>[number] = {}
    for (let column = 0; column < columnCount; column += 1) {
      rowCells[column] = {
        v: row * columnCount + column,
        t: 2,
        s: structuredClone(completeCellStyle),
      }
    }
    cellData[row] = rowCells
  }

  const document = new Y.Doc()
  const workbook = createLocalCollaborativeWorkbook(
    {
      id: 'style-compression-verification',
      name: 'Style compression verification',
      styles: {},
      sheetOrder: ['sheet-1'],
      sheets: {
        'sheet-1': {
          id: 'sheet-1',
          name: 'Sheet 1',
          rowCount,
          columnCount,
          cellData,
        },
      },
    },
    document,
  )

  try {
    const sheet = workbook.getSheet('sheet-1')
    assert(sheet)
    const storedStyles = [...sheet.cells.values()].map((cell) => cell.s)
    const uniqueStyleIds = new Set(storedStyles)

    assert.equal(storedStyles.length, rowCount * columnCount)
    assert.equal(
      storedStyles.every((style) => typeof style === 'string'),
      true,
    )
    assert.equal(uniqueStyleIds.size, 1)
    assert.equal(workbook.styleCatalog.size, 1)

    const referencedSnapshot = workbook.toWorksheetData('sheet-1')
    const materializedSnapshot = workbook.toWorksheetData('sheet-1', true)
    assert.equal(typeof referencedSnapshot?.cellData?.[0]?.[0]?.s, 'string')
    assert.deepEqual(
      materializedSnapshot?.cellData?.[0]?.[0]?.s,
      completeCellStyle,
    )

    const styleId = storedStyles[0]
    assert.equal(typeof styleId, 'string')
    const styleBytes = new TextEncoder().encode(
      JSON.stringify(completeCellStyle),
    ).byteLength
    const styleIdBytes = new TextEncoder().encode(styleId as string).byteLength
    const repeatedPayloadBytes = styleBytes * storedStyles.length
    const catalogPayloadBytes =
      styleBytes + styleIdBytes * storedStyles.length

    assert.ok(catalogPayloadBytes < repeatedPayloadBytes * 0.4)
  } finally {
    workbook.destroy()
  }
}

function verifyNewSchema(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  assert.equal(
    sourceWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(sourceSheet.rowOrder.length, 3)
  assert.equal(sourceSheet.columnOrder.length, 3)
  assert.equal(sourceSheet.getCell(1, 1)?.v, 6)
  assert.equal(sourceSheet.getCell(1, 2)?.f, '=B2*2')
  assert.equal(sourceSheet.getCell(1, 2)?.v, undefined)
  assert.equal(sourceSheet.getRow(1)?.h, 28)
  assert.equal(sourceSheet.getRow(1)?.ia, 0)
  assert.equal(sourceSheet.getColumn(2)?.w, 120)
  assert.deepEqual(sourceSheet.getMergeRanges(), [
    { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
  ])
  assert(!sourceSheet.cells.has('1:1'))

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.deepEqual(peerSheet.rowOrder.toArray(), sourceSheet.rowOrder.toArray())
  assert.deepEqual(
    peerSheet.columnOrder.toArray(),
    sourceSheet.columnOrder.toArray(),
  )
  assert.equal(peerSheet.getCell(1, 1)?.v, 6)
  assert.deepEqual(peerWorkbook.toWorkbookData().sheets['sheet-1']?.rowData, {
    1: { h: 28, ia: 0 },
  })
  assert.deepEqual(
    peerWorkbook.toWorkbookData().sheets['sheet-1']?.mergeData,
    [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 }],
  )

  sourceDocument.transact(() => {
    sourceSheet.removeMerges([
      { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
    ])
  })
  assert.equal(sourceSheet.merges.size, 0)

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifySharedFilterModelAndMigration(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  sourceDocument.transact(() => {
    sourceSheet.setSharedFilterRange({
      startRow: 0,
      endRow: 2,
      startColumn: 0,
      endColumn: 2,
    })
    sourceSheet.setSharedFilterCriteria(1, {
      filters: { filters: ['6', '12'] },
    })
  }, 'verify-shared-filter')

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.deepEqual(peerSheet.getSharedFilterRange(), {
    startRow: 0,
    endRow: 2,
    startColumn: 0,
    endColumn: 2,
  })
  assert.deepEqual(
    peerSheet.sharedFilterCriteria.get(peerSheet.getColumnId(1) as string),
    { filters: { filters: ['6', '12'] } },
  )

  peerDocument.transact(() => {
    peerSheet.insertRows(1, 1)
    peerSheet.insertColumns(0, 1)
  }, 'verify-shared-filter-stable-anchors')
  assert.deepEqual(peerSheet.getSharedFilterRange(), {
    startRow: 0,
    endRow: 3,
    startColumn: 1,
    endColumn: 3,
  })
  assert.equal(
    peerSheet.sharedFilterCriteria.has(peerSheet.getColumnId(2) as string),
    true,
  )

  const migrationDocument = new Y.Doc()
  Y.applyUpdate(migrationDocument, Y.encodeStateAsUpdate(sourceDocument))
  const collaborationMeta = migrationDocument.getMap<unknown>(
    'collaborationMeta',
  )
  const legacySheetRoot = migrationDocument
    .getMap<Y.Map<unknown>>('sheets')
    .get('sheet-1')
  assert(legacySheetRoot)
  collaborationMeta.set('schemaVersion', 6)
  legacySheetRoot.delete('sharedFilter')

  const migratedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    migrationDocument,
  )
  const migratedSheet = migratedWorkbook.getSheet('sheet-1')
  assert(migratedSheet)
  assert.equal(
    migratedWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(migratedSheet.getSharedFilterRange(), undefined)
  assert.equal(migratedSheet.sharedFilterCriteria.size, 0)
  assert.equal(migratedSheet.sharedFilter.get('scope'), 'shared')

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
  migratedWorkbook.destroy()
}

function verifyCollaborativeNotesAndMigration(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')
  assert(sourceSheet)

  const createdAt = 1_700_000_000_000
  sourceDocument.transact(() => {
    sourceSheet.setNote(1, 1, {
      id: 'note-1',
      content: '请复核这个数量',
      width: 180,
      height: 96,
      createdAt,
      createdBy: { userId: 'user-a', userName: '用户 A' },
      updatedAt: createdAt,
      updatedBy: { userId: 'user-a', userName: '用户 A' },
    })
  }, 'verify-note-create')

  assert.equal(sourceSheet.notes.size, 1)
  assert.equal(sourceSheet.getNote(1, 1)?.content, '请复核这个数量')

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')
  assert(peerSheet)
  assert.deepEqual(peerSheet.getNote(1, 1), sourceSheet.getNote(1, 1))

  const noteRowId = peerSheet.getRowId(1)
  const noteColumnId = peerSheet.getColumnId(1)
  assert(noteRowId)
  assert(noteColumnId)
  assert.equal(peerSheet.notes.has(`${noteRowId}:${noteColumnId}`), true)

  peerDocument.transact(() => {
    peerSheet.insertRows(0, 1)
    peerSheet.insertColumns(0, 1)
  }, 'verify-note-stable-anchor')
  assert.equal(peerSheet.getNote(1, 1), undefined)
  assert.equal(peerSheet.getNote(2, 2)?.id, 'note-1')

  peerDocument.transact(() => {
    peerSheet.setNote(2, 2, {
      ...(peerSheet.getNote(2, 2) as NonNullable<
        ReturnType<typeof peerSheet.getNote>
      >),
      content: '数量已复核',
      updatedAt: createdAt + 1_000,
      updatedBy: { userId: 'user-b', userName: '用户 B' },
    })
  }, 'verify-note-update')
  assert.equal(peerSheet.getNote(2, 2)?.createdAt, createdAt)
  assert.equal(peerSheet.getNote(2, 2)?.updatedBy.userId, 'user-b')

  peerDocument.transact(() => {
    peerSheet.removeRows(2, 1)
  }, 'verify-note-anchor-deletion')
  assert.equal(peerSheet.notes.size, 0)

  const migrationDocument = new Y.Doc()
  Y.applyUpdate(migrationDocument, Y.encodeStateAsUpdate(sourceDocument))
  const collaborationMeta = migrationDocument.getMap<unknown>(
    'collaborationMeta',
  )
  const legacySheetRoot = migrationDocument
    .getMap<Y.Map<unknown>>('sheets')
    .get('sheet-1')
  assert(legacySheetRoot)
  collaborationMeta.set('schemaVersion', 7)
  legacySheetRoot.delete('notes')

  const migratedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    migrationDocument,
  )
  const migratedSheet = migratedWorkbook.getSheet('sheet-1')
  assert(migratedSheet)
  assert.equal(
    migratedWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(migratedSheet.notes.size, 0)

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
  migratedWorkbook.destroy()
}

function verifyCurrentSchemaInvariantRepair(): void {
  const document = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    document,
  )
  const root = sourceWorkbook.sheets.get('sheet-1')
  assert(root)
  const sharedFilter = root.get('sharedFilter')
  assert(sharedFilter instanceof Y.Map)

  document.transact(() => {
    root.delete('config')
    root.delete('freeze')
    root.delete('drawings')
    root.delete('notes')
    root.delete('permissionRules')
    root.delete('dataValidations')
    root.delete('conditionalFormats')
    sharedFilter.delete('criteria')
    sharedFilter.set('scope', 'invalid-stale-value')
  }, 'simulate-interrupted-v8-migration')
  assert.equal(
    sourceWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )

  let repairUpdateCount = 0
  const repairOrigins: unknown[] = []
  const updateListener = (_update: Uint8Array, origin: unknown): void => {
    repairUpdateCount += 1
    repairOrigins.push(origin)
  }
  document.on('update', updateListener)

  const repairedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    document,
  )
  const repairedSheet = repairedWorkbook.getSheet('sheet-1')
  assert(repairedSheet)
  assert.equal(repairUpdateCount, 1)
  assert.deepEqual(repairOrigins, ['migrate-collaboration-schema'])
  assert.equal(repairedSheet.config.size, 0)
  assert.equal(repairedSheet.freeze.size, 0)
  assert.equal(repairedSheet.drawings.size, 0)
  assert.equal(repairedSheet.notes.size, 0)
  assert.equal(repairedSheet.permissionRules.size, 0)
  assert.equal(repairedSheet.dataValidations.size, 0)
  assert.equal(repairedSheet.conditionalFormats.size, 0)
  assert.equal(repairedSheet.sharedFilterCriteria.size, 0)
  assert.equal(repairedSheet.sharedFilter.get('scope'), 'shared')
  assert.equal(repairedSheet.getCell(1, 1)?.v, 6)
  assert.equal(repairedSheet.getCell(1, 2)?.f, '=B2*2')
  assert.equal(
    repairedWorkbook.toWorkbookData().sheets['sheet-1']?.name,
    'Sheet 1',
  )

  repairUpdateCount = 0
  repairOrigins.length = 0
  const stableStateVector = Y.encodeStateVector(document)
  assert(repairedWorkbook.getSheet('sheet-1'))
  assert.deepEqual(Y.encodeStateVector(document), stableStateVector)
  assert.equal(repairUpdateCount, 0)

  document.transact(() => {
    root.delete('notes')
  }, 'simulate-stale-client-sheet-write')
  repairUpdateCount = 0
  repairOrigins.length = 0
  assert.equal(repairedWorkbook.getSheet('sheet-1')?.notes.size, 0)
  assert.equal(repairUpdateCount, 1)
  assert.deepEqual(repairOrigins, ['repair-collaboration-sheet-structure'])

  document.off('update', updateListener)
  sourceWorkbook.destroy()
}

function verifyLegacyMigration(): void {
  const document = new Y.Doc()
  const workbookMeta = document.getMap<unknown>('workbookMeta')
  const sheets = document.getMap<Y.Map<unknown>>('sheets')
  const sheetOrder = document.getArray<string>('sheetOrder')
  const root = new Y.Map<unknown>()
  const meta = new Y.Map<unknown>()
  const cells = new Y.Map<unknown>()
  const rows = new Y.Map<unknown>()
  const columns = new Y.Map<unknown>()

  document.transact(() => {
    workbookMeta.set('id', 'legacy-workbook')
    workbookMeta.set('name', 'Legacy workbook')
    meta.set('id', 'legacy-sheet')
    meta.set('name', 'Legacy sheet')
    meta.set('rowCount', 2)
    meta.set('columnCount', 2)
    cells.set('1:1', { v: 'legacy' })
    rows.set('1', { h: 30 })
    columns.set('1', { w: 90 })
    root.set('meta', meta)
    root.set('cells', cells)
    root.set('rows', rows)
    root.set('columns', columns)
    const merges = new Y.Array<{
      startRow: number
      endRow: number
      startColumn: number
      endColumn: number
    }>()
    merges.push([
      { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
    ])
    root.set('merges', merges)
    root.set('config', new Y.Map())
    sheets.set('legacy-sheet', root)
    sheetOrder.push(['legacy-sheet'])
  })

  const workbook = createLocalCollaborativeWorkbook(undefined, document)
  const sheet = workbook.getSheet('legacy-sheet')

  assert(sheet)
  assert.equal(
    workbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(sheet.getCell(1, 1)?.v, 'legacy')
  assert.equal(sheet.getRow(1)?.h, 30)
  assert.equal(sheet.getRow(1)?.ia, 0)
  assert.equal(sheet.getColumn(1)?.w, 90)
  assert(!sheet.cells.has('1:1'))
  assert.equal(workbook.toWorkbookData().sheets['legacy-sheet']?.rowCount, 2)
  assert.deepEqual(sheet.getMergeRanges(), [
    { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
  ])

  workbook.destroy()
}

function verifyVersionTwoMergeMigration(): void {
  const document = new Y.Doc()
  const collaborationMeta = document.getMap<unknown>('collaborationMeta')
  const workbookMeta = document.getMap<unknown>('workbookMeta')
  const sheets = document.getMap<Y.Map<unknown>>('sheets')
  const sheetOrder = document.getArray<string>('sheetOrder')
  const root = new Y.Map<unknown>()
  const meta = new Y.Map<unknown>()
  const rowOrder = new Y.Array<string>()
  const columnOrder = new Y.Array<string>()
  const merges = new Y.Array<{
    startRow: number
    endRow: number
    startColumn: number
    endColumn: number
  }>()
  const config = new Y.Map<unknown>()

  document.transact(() => {
    collaborationMeta.set('schemaVersion', 2)
    workbookMeta.set('id', 'version-two-workbook')
    meta.set('id', 'version-two-sheet')
    meta.set('rowCount', 2)
    meta.set('columnCount', 2)
    rowOrder.push(['row-a', 'row-b'])
    columnOrder.push(['column-a', 'column-b'])
    merges.push([
      { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
    ])
    config.set('freeze', {
      startRow: 1,
      startColumn: -1,
      ySplit: 1,
      xSplit: 0,
    })
    root.set('meta', meta)
    root.set('cells', new Y.Map())
    root.set('rows', new Y.Map())
    root.set('columns', new Y.Map())
    root.set('rowOrder', rowOrder)
    root.set('columnOrder', columnOrder)
    root.set('merges', merges)
    root.set('config', config)
    sheets.set('version-two-sheet', root)
    sheetOrder.push(['version-two-sheet'])
  })

  const workbook = createLocalCollaborativeWorkbook(undefined, document)
  const sheet = workbook.getSheet('version-two-sheet')

  assert(sheet)
  assert.deepEqual(sheet.rowOrder.toArray(), ['row-a', 'row-b'])
  assert.deepEqual(sheet.columnOrder.toArray(), ['column-a', 'column-b'])
  assert.deepEqual(sheet.getMergeRanges(), [
    { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
  ])
  assert.deepEqual(sheet.getFreeze(), {
    startRow: 1,
    startColumn: -1,
    ySplit: 1,
    xSplit: 0,
  })
  assert.equal(sheet.config.has('freeze'), false)
  assert.equal(
    workbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )

  workbook.destroy()
}

function verifyVersionFourExplicitHeightMigration(): void {
  const document = new Y.Doc()
  const seedWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    document,
  )
  const seedSheet = seedWorkbook.getSheet('sheet-1')

  assert(seedSheet)
  const fixedRowId = seedSheet.getRowId(1)
  const automaticRowId = seedSheet.getRowId(2)
  assert(fixedRowId)
  assert(automaticRowId)

  document.transact(() => {
    seedWorkbook.collaborationMeta.set('schemaVersion', 4)
    seedSheet.rows.set(fixedRowId, { h: 28 })
    seedSheet.rows.set(automaticRowId, { h: 40, ah: 44, ia: 1 })
  }, 'prepare-version-four-row-data')

  const migratedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    document,
  )
  const migratedSheet = migratedWorkbook.getSheet('sheet-1')

  assert(migratedSheet)
  assert.equal(
    migratedWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.deepEqual(migratedSheet.getRow(1), { h: 28, ia: 0 })
  assert.deepEqual(migratedSheet.getRow(2), { h: 40, ah: 44, ia: 1 })

  migratedWorkbook.destroy()
}

function verifyAutomaticRowHeightOperations(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  sourceDocument.transact(() => {
    sourceSheet.setRowAutoHeight(2, 86)
  }, 'verify-automatic-row-height')

  assert.deepEqual(sourceSheet.getRow(2), { ah: 86 })
  assert.deepEqual(
    sourceWorkbook.toWorkbookData().sheets['sheet-1']?.rowData?.[2],
    { ah: 86 },
  )

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.deepEqual(peerSheet.getRow(2), { ah: 86 })

  const peerStateBeforeFixedHeight = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    sourceSheet.setRowHeight(2, 42)
  }, 'verify-fixed-row-height')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeFixedHeight),
  )

  assert.deepEqual(peerSheet.getRow(2), { ah: 86, h: 42, ia: 0 })

  const peerStateBeforeAutoHeight = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    sourceSheet.setRowIsAutoHeight(2, 1)
    sourceSheet.setRowAutoHeight(2, 94)
  }, 'verify-restore-automatic-row-height')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeAutoHeight),
  )

  assert.deepEqual(peerSheet.getRow(2), { ah: 94, h: 42, ia: 1 })
  assert.deepEqual(
    peerWorkbook.toWorkbookData().sheets['sheet-1']?.rowData?.[2],
    { ah: 94, h: 42, ia: 1 },
  )

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyFreezeOperations(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    {
      id: 'freeze-verification',
      name: 'Freeze verification',
      sheetOrder: ['sheet-1'],
      sheets: {
        'sheet-1': {
          id: 'sheet-1',
          name: 'Sheet 1',
          rowCount: 4,
          columnCount: 4,
          freeze: {
            startRow: 2,
            startColumn: 2,
            ySplit: 2,
            xSplit: 1,
          },
        },
      },
    },
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  assert.deepEqual(sourceSheet.getFreeze(), {
    startRow: 2,
    startColumn: 2,
    ySplit: 2,
    xSplit: 1,
  })
  assert.equal(sourceSheet.config.has('freeze'), false)
  assert.equal(typeof sourceSheet.getFreezeData().rowStartId, 'string')
  assert.equal(typeof sourceSheet.getFreezeData().columnEndId, 'string')

  sourceDocument.transact(() => {
    sourceSheet.insertRows(0, 1)
    sourceSheet.insertColumns(0, 1)
  }, 'verify-freeze-stable-anchors')

  assert.deepEqual(sourceSheet.getFreeze(), {
    startRow: 3,
    startColumn: 3,
    ySplit: 2,
    xSplit: 1,
  })

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.deepEqual(peerSheet.getFreeze(), sourceSheet.getFreeze())
  assert.deepEqual(
    peerWorkbook.toWorksheetData('sheet-1')?.freeze,
    sourceSheet.getFreeze(),
  )

  const peerStateBeforeRemoval = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    sourceSheet.removeRows(1, 1)
    sourceSheet.removeColumns(2, 1)
  }, 'verify-freeze-anchor-removal')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeRemoval),
  )

  assert.deepEqual(sourceSheet.getFreeze(), {
    startRow: 2,
    startColumn: -1,
    ySplit: 1,
    xSplit: 0,
  })
  assert.deepEqual(peerSheet.getFreeze(), sourceSheet.getFreeze())

  const peerStateBeforeCancel = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    sourceSheet.setFreeze(undefined)
  }, 'verify-cancel-freeze')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeCancel),
  )

  assert.equal(sourceSheet.getFreeze(), undefined)
  assert.equal(peerSheet.getFreeze(), undefined)

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyStructuralOperationsAndConvergence(): void {
  const leftDocument = new Y.Doc()
  const leftWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    leftDocument,
  )
  const leftSheet = leftWorkbook.getSheet('sheet-1')

  assert(leftSheet)
  const originalRowId = leftSheet.getRowId(1)
  const originalColumnId = leftSheet.getColumnId(1)

  leftDocument.transact(() => {
    leftSheet.insertRows(1, 1, [{ h: 36 }])
    leftSheet.insertColumns(1, 1, [{ w: 144 }])
  }, 'verify-local-structure')

  assert.equal(leftSheet.getRowId(2), originalRowId)
  assert.equal(leftSheet.getColumnId(2), originalColumnId)
  assert.equal(leftSheet.getCell(2, 2)?.v, 6)
  assert.equal(leftSheet.getRow(1)?.h, 36)
  assert.equal(leftSheet.getColumn(1)?.w, 144)
  assert.deepEqual(leftSheet.getMergeRanges(), [
    { startRow: 0, endRow: 0, startColumn: 0, endColumn: 2 },
  ])

  leftDocument.transact(() => {
    leftSheet.removeRows(1, 1)
    leftSheet.removeColumns(1, 1)
  }, 'verify-local-structure')

  assert.equal(leftSheet.getCell(1, 1)?.v, 6)
  assert.deepEqual(leftSheet.getMergeRanges(), [
    { startRow: 0, endRow: 0, startColumn: 0, endColumn: 1 },
  ])

  const rightDocument = new Y.Doc()
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  const rightWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    rightDocument,
  )
  const rightSheet = rightWorkbook.getSheet('sheet-1')

  assert(rightSheet)
  const leftStateBeforeConcurrentInsert = Y.encodeStateVector(leftDocument)
  const rightStateBeforeConcurrentInsert = Y.encodeStateVector(rightDocument)

  leftDocument.transact(() => leftSheet.insertRows(1, 1), 'left-insert')
  rightDocument.transact(() => rightSheet.insertRows(1, 1), 'right-insert')

  const leftUpdate = Y.encodeStateAsUpdate(
    leftDocument,
    rightStateBeforeConcurrentInsert,
  )
  const rightUpdate = Y.encodeStateAsUpdate(
    rightDocument,
    leftStateBeforeConcurrentInsert,
  )
  Y.applyUpdate(leftDocument, rightUpdate)
  Y.applyUpdate(rightDocument, leftUpdate)

  assert.deepEqual(leftSheet.rowOrder.toArray(), rightSheet.rowOrder.toArray())
  assert.equal(leftSheet.rowOrder.length, 5)
  assert.equal(rightSheet.rowOrder.length, 5)

  leftDocument.transact(() => {
    const originalRowIndex = leftSheet.getRowIndex(originalRowId as string)
    assert.notEqual(originalRowIndex, undefined)
    leftSheet.removeRows(originalRowIndex as number, 1)
  })
  assert.equal(
    [...leftSheet.cells.values()].some((cell) => cell.v === 6),
    false,
  )

  leftWorkbook.destroy()
  rightWorkbook.destroy()
}

function verifyVisibilityOperations(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')

  assert(sourceSheet)
  sourceDocument.transact(() => {
    sourceSheet.setRowHidden(0, true)
    sourceSheet.setRowHidden(1, true)
    sourceSheet.setColumnHidden(2, true)
  }, 'verify-hide-dimensions')

  assert.equal(sourceSheet.getRow(0)?.hd, 1)
  assert.equal(sourceSheet.getRow(1)?.hd, 1)
  assert.equal(sourceSheet.getRow(1)?.h, 28)
  assert.equal(sourceSheet.getColumn(2)?.hd, 1)
  assert.equal(sourceSheet.getColumn(2)?.w, 120)

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert.equal(peerSheet.getRow(0)?.hd, 1)
  assert.equal(peerSheet.getRow(1)?.hd, 1)
  assert.equal(peerSheet.getColumn(2)?.hd, 1)

  const peerStateBeforeShowing = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    sourceSheet.setRowHidden(0, false)
    sourceSheet.setRowHidden(1, false)
    sourceSheet.setColumnHidden(2, false)
  }, 'verify-show-dimensions')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeShowing),
  )

  assert.equal(sourceSheet.getRow(0), undefined)
  assert.equal(peerSheet.getRow(0), undefined)
  assert.equal(peerSheet.getRow(1)?.hd, undefined)
  assert.equal(peerSheet.getRow(1)?.h, 28)
  assert.equal(peerSheet.getColumn(2)?.hd, undefined)
  assert.equal(peerSheet.getColumn(2)?.w, 120)

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyWorksheetOperations(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )

  sourceDocument.transact(() => {
    sourceWorkbook.createSheet(
      'sheet-2',
      {
        id: 'sheet-2',
        name: 'Sheet 2',
        rowCount: 2,
        columnCount: 2,
        cellData: { 0: { 0: { v: 'new sheet' } } },
      },
      0,
    )
    sourceWorkbook.createSheet(
      'sheet-3',
      {
        id: 'sheet-3',
        name: 'Sheet 3',
        rowCount: 1,
        columnCount: 1,
      },
      2,
    )
    sourceWorkbook.renameSheet('sheet-2', 'Renamed sheet')
    sourceWorkbook.moveSheet('sheet-3', 0)
  }, 'verify-worksheet-operations')

  assert.deepEqual(sourceWorkbook.sheetOrder.toArray(), [
    'sheet-3',
    'sheet-2',
    'sheet-1',
  ])
  assert.equal(sourceWorkbook.getSheet('sheet-2')?.getMeta().name, 'Renamed sheet')
  assert.equal(
    sourceWorkbook.toWorksheetData('sheet-2')?.cellData?.[0]?.[0]?.v,
    'new sheet',
  )

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)

  assert.deepEqual(
    peerWorkbook.sheetOrder.toArray(),
    sourceWorkbook.sheetOrder.toArray(),
  )
  assert.equal(peerWorkbook.getSheet('sheet-2')?.getMeta().name, 'Renamed sheet')

  const peerStateBeforeRemoval = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    assert.equal(sourceWorkbook.removeSheet('sheet-2'), true)
  }, 'verify-remove-worksheet')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerStateBeforeRemoval),
  )

  assert.equal(sourceWorkbook.getSheet('sheet-2'), undefined)
  assert.equal(peerWorkbook.getSheet('sheet-2'), undefined)
  assert.deepEqual(peerWorkbook.sheetOrder.toArray(), ['sheet-3', 'sheet-1'])

  sourceWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyConcurrentWorksheetOrderConvergence(): void {
  const leftDocument = new Y.Doc()
  const leftWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    leftDocument,
  )

  leftDocument.transact(() => {
    leftWorkbook.createSheet('sheet-2', {
      id: 'sheet-2',
      name: 'Sheet 2',
      rowCount: 1,
      columnCount: 1,
    })
    leftWorkbook.createSheet('sheet-3', {
      id: 'sheet-3',
      name: 'Sheet 3',
      rowCount: 1,
      columnCount: 1,
    })
  })

  const rightDocument = new Y.Doc()
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  const rightWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    rightDocument,
  )
  const leftState = Y.encodeStateVector(leftDocument)
  const rightState = Y.encodeStateVector(rightDocument)

  leftDocument.transact(() => leftWorkbook.moveSheet('sheet-3', 0))
  rightDocument.transact(() => rightWorkbook.moveSheet('sheet-3', 1))

  const leftUpdate = Y.encodeStateAsUpdate(leftDocument, rightState)
  const rightUpdate = Y.encodeStateAsUpdate(rightDocument, leftState)
  Y.applyUpdate(leftDocument, rightUpdate)
  Y.applyUpdate(rightDocument, leftUpdate)

  const rightStateBeforeNormalization = Y.encodeStateVector(rightDocument)
  leftDocument.transact(() => leftWorkbook.normalizeSheetOrder())
  Y.applyUpdate(
    rightDocument,
    Y.encodeStateAsUpdate(leftDocument, rightStateBeforeNormalization),
  )
  rightDocument.transact(() => rightWorkbook.normalizeSheetOrder())

  assert.deepEqual(leftWorkbook.sheetOrder.toArray(), rightWorkbook.sheetOrder.toArray())
  assert.equal(leftWorkbook.sheetOrder.length, 3)
  assert.deepEqual(
    new Set(leftWorkbook.sheetOrder.toArray()),
    new Set(['sheet-1', 'sheet-2', 'sheet-3']),
  )

  leftWorkbook.destroy()
  rightWorkbook.destroy()
}

function verifyCollaborativeUndoRedoIsolation(): void {
  const leftDocument = new Y.Doc()
  const leftWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    leftDocument,
  )
  const leftOrigin = Symbol('verify-left-origin')
  const leftUndoManager = createCollaborativeUndoManager(leftDocument, {
    trackedOrigins: [leftOrigin],
  })
  const leftSheet = leftWorkbook.getSheet('sheet-1')

  assert(leftSheet)
  const rightDocument = new Y.Doc()
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  const rightWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    rightDocument,
  )
  const rightOrigin = Symbol('verify-right-origin')
  const rightUndoManager = createCollaborativeUndoManager(rightDocument, {
    trackedOrigins: [rightOrigin],
  })
  const rightSheet = rightWorkbook.getSheet('sheet-1')

  assert(rightSheet)
  leftDocument.transact(() => {
    leftSheet.setCell(0, 0, { v: 'left value' })
  }, leftOrigin)
  leftUndoManager.stopCapturing()
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))

  rightDocument.transact(() => {
    rightSheet.setCell(0, 1, { v: 'right value' })
  }, rightOrigin)
  rightUndoManager.stopCapturing()
  Y.applyUpdate(leftDocument, Y.encodeStateAsUpdate(rightDocument))

  assert.equal(leftSheet.getCell(0, 0)?.v, 'left value')
  assert.equal(leftSheet.getCell(0, 1)?.v, 'right value')
  assert.equal(leftUndoManager.undo(), true)
  assert.equal(leftSheet.getCell(0, 0), undefined)
  assert.equal(leftSheet.getCell(0, 1)?.v, 'right value')
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  assert.equal(rightSheet.getCell(0, 0), undefined)
  assert.equal(rightSheet.getCell(0, 1)?.v, 'right value')

  assert.equal(leftUndoManager.redo(), true)
  assert.equal(leftSheet.getCell(0, 0)?.v, 'left value')
  assert.equal(leftSheet.getCell(0, 1)?.v, 'right value')
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))

  leftDocument.transact(() => {
    leftSheet.setCell(0, 2, { v: 'left first' })
  }, leftOrigin)
  leftUndoManager.stopCapturing()
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  rightDocument.transact(() => {
    rightSheet.setCell(0, 2, { v: 'right wins' })
  }, rightOrigin)
  rightUndoManager.stopCapturing()
  Y.applyUpdate(leftDocument, Y.encodeStateAsUpdate(rightDocument))

  assert.equal(leftSheet.getCell(0, 2)?.v, 'right wins')
  assert.equal(leftUndoManager.undo(), true)
  assert.equal(leftSheet.getCell(0, 2)?.v, 'right wins')

  leftDocument.transact(() => {
    leftSheet.insertRows(1, 1)
  }, leftOrigin)
  leftUndoManager.stopCapturing()
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  rightDocument.transact(() => {
    rightSheet.setCell(2, 0, { v: 'right stable row value' })
  }, rightOrigin)
  rightUndoManager.stopCapturing()
  Y.applyUpdate(leftDocument, Y.encodeStateAsUpdate(rightDocument))

  assert.equal(leftSheet.rowOrder.length, 4)
  assert.equal(leftUndoManager.undo(), true)
  assert.equal(leftSheet.rowOrder.length, 3)
  assert.equal(
    [...leftSheet.cells.values()].some(
      (cell) => cell.v === 'right stable row value',
    ),
    true,
  )
  Y.applyUpdate(rightDocument, Y.encodeStateAsUpdate(leftDocument))
  assert.deepEqual(leftSheet.rowOrder.toArray(), rightSheet.rowOrder.toArray())
  assert.equal(
    [...rightSheet.cells.values()].some(
      (cell) => cell.v === 'right stable row value',
    ),
    true,
  )

  leftUndoManager.dispose()
  rightUndoManager.dispose()
  leftWorkbook.destroy()
  rightWorkbook.destroy()
}

function verifyRemoteOnlyChangesCannotBeUndone(): void {
  const localDocument = new Y.Doc()
  const localWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    localDocument,
  )
  const localOrigin = Symbol('verify-local-only-origin')
  const localUndoManager = createCollaborativeUndoManager(localDocument, {
    trackedOrigins: [localOrigin],
  })
  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(localDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')
  const localSheet = localWorkbook.getSheet('sheet-1')

  assert(peerSheet)
  assert(localSheet)
  peerDocument.transact(() => {
    peerSheet.setCell(0, 0, { v: 'peer-only value' })
  }, Symbol('verify-peer-origin'))
  Y.applyUpdate(localDocument, Y.encodeStateAsUpdate(peerDocument))

  assert.equal(localSheet.getCell(0, 0)?.v, 'peer-only value')
  assert.equal(localUndoManager.canUndo(), false)
  assert.equal(localUndoManager.undo(), false)
  assert.equal(localSheet.getCell(0, 0)?.v, 'peer-only value')

  localUndoManager.dispose()
  localWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyFloatingImageConvergenceAndMigration(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')
  assert(sourceSheet)

  const position = {
    from: { row: 1, column: 1, rowOffset: 4, columnOffset: 6 },
    to: { row: 4, column: 3, rowOffset: 8, columnOffset: 10 },
  }
  const drawing: ISheetImage = {
    unitId: initialWorkbook.id,
    subUnitId: 'sheet-1',
    drawingId: 'floating-image-1',
    drawingType: 0 as DrawingTypeEnum,
    imageSourceType: 'BASE64' as ImageSourceType,
    source: 'data:image/png;base64,iVBORw0KGgo=',
    transform: { left: 100, top: 40, width: 240, height: 120, angle: 0 },
    sheetTransform: structuredClone(position),
    axisAlignSheetTransform: structuredClone(position),
  }

  sourceDocument.transact(() => {
    sourceSheet.setDrawing(drawing)
  }, 'verify-floating-image-insert')

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')
  assert(peerSheet)
  assert.equal(peerSheet.getDrawing(drawing.drawingId)?.transform?.width, 240)
  assert.equal(peerSheet.getDrawing(drawing.drawingId)?.transform?.height, 120)

  const peerState = Y.encodeStateVector(peerDocument)
  sourceDocument.transact(() => {
    sourceSheet.setDrawing({
      ...drawing,
      transform: { ...drawing.transform, width: 360, height: 180 },
    })
  }, 'verify-floating-image-resize')
  Y.applyUpdate(
    peerDocument,
    Y.encodeStateAsUpdate(sourceDocument, peerState),
  )
  assert.equal(peerSheet.getDrawing(drawing.drawingId)?.transform?.width, 360)
  assert.equal(peerSheet.getDrawing(drawing.drawingId)?.transform?.height, 180)

  sourceWorkbook.collaborationMeta.set('schemaVersion', 5)
  sourceSheet.root.delete('drawings')
  const migratedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    sourceDocument,
  )
  assert.equal(
    migratedWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(migratedWorkbook.getSheet('sheet-1')?.drawings.size, 0)

  migratedWorkbook.destroy()
  peerWorkbook.destroy()
}

function verifyCollaborativePermissionsAndMigration(): void {
  const sourceDocument = new Y.Doc()
  const sourceWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    sourceDocument,
  )
  const sourceSheet = sourceWorkbook.getSheet('sheet-1')
  assert(sourceSheet)

  sourceDocument.transact(() => {
    sourceSheet.setPermissionRule({
      editSubjects: [
        { id: 'editor-2', type: 'user' },
        { id: 'editor-1', type: 'user' },
        { id: 'editor-1', type: 'user' },
      ],
      createdBy: 'owner-1',
      description: 'Input cells',
      editState: 'designedUserCanEdit',
      nativeRuleId: 'native-range-1',
      permissionId: 'protected-range-1',
      ranges: [
        { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
      ],
      strategies: [],
      unitType: 'range',
      viewMode: 'specified',
      viewSubjects: [
        { id: 'viewer-1', type: 'user' },
        { id: 'editor-1', type: 'user' },
      ],
    })
    sourceSheet.setPermissionRule({
      createdBy: 'owner-1',
      description: 'Sheet lock',
      editSubjects: [],
      editState: 'onlyMe',
      nativeRuleId: 'worksheet:sheet-1',
      permissionId: 'protected-sheet-1',
      ranges: [],
      strategies: [{ action: 6, role: 2 }],
      unitType: 'worksheet',
      viewMode: 'allMembers',
      viewSubjects: [],
    })
  }, 'verify-permission-create')

  assert.deepEqual(
    sourceSheet
      .getPermissionRule('protected-range-1')
      ?.editSubjects.map((subject) => subject.id),
    ['editor-1', 'editor-2'],
  )
  assert.deepEqual(
    sourceSheet
      .getPermissionRule('protected-range-1')
      ?.viewSubjects.map((subject) => subject.id),
    ['viewer-1'],
  )
  assert.deepEqual(
    sourceSheet.getPermissionRuleRanges(
      sourceSheet.getPermissionRule('protected-range-1')!,
    )[0],
    { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
  )

  sourceDocument.transact(() => {
    sourceSheet.insertRows(1, 1)
  }, 'verify-permission-stable-row-insert')
  assert.deepEqual(
    sourceSheet.getPermissionRuleRanges(
      sourceSheet.getPermissionRule('protected-range-1')!,
    )[0],
    { startRow: 0, endRow: 2, startColumn: 0, endColumn: 1 },
  )

  sourceDocument.transact(() => {
    sourceSheet.removeRows(0, 1)
  }, 'verify-permission-stable-row-delete')
  assert.deepEqual(
    sourceSheet.getPermissionRuleRanges(
      sourceSheet.getPermissionRule('protected-range-1')!,
    )[0],
    { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
  )

  const peerDocument = new Y.Doc()
  Y.applyUpdate(peerDocument, Y.encodeStateAsUpdate(sourceDocument))
  const peerWorkbook = createLocalCollaborativeWorkbook(undefined, peerDocument)
  const peerSheet = peerWorkbook.getSheet('sheet-1')
  assert(peerSheet)
  assert.equal(peerSheet.getPermissionRules().length, 2)
  assert.deepEqual(
    peerSheet.getPermissionRuleRanges(
      peerSheet.getPermissionRule('protected-range-1')!,
    )[0],
    { startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 },
  )

  sourceDocument.transact(() => {
    sourceSheet.removeColumns(0, 2)
  }, 'verify-permission-protected-axis-delete')
  assert.equal(sourceSheet.getPermissionRule('protected-range-1'), undefined)
  assert(sourceSheet.getPermissionRule('protected-sheet-1'))

  const legacyRule = sourceSheet.permissionRules.get('protected-sheet-1')
  assert(legacyRule)
  sourceWorkbook.collaborationMeta.set('schemaVersion', 9)
  legacyRule.set('allowedSubjects', [{ id: 'legacy-editor', type: 'user' }])
  legacyRule.set('editState', 'designedUserCanEdit')
  legacyRule.set('viewState', 'noOneElseCanView')
  legacyRule.delete('editSubjects')
  legacyRule.delete('viewMode')
  legacyRule.delete('viewSubjects')
  const migratedPermissionWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    sourceDocument,
  )
  assert.deepEqual(
    migratedPermissionWorkbook
      .getSheet('sheet-1')
      ?.getPermissionRule('protected-sheet-1'),
    {
      createdBy: 'owner-1',
      description: 'Sheet lock',
      editState: 'designedUserCanEdit',
      editSubjects: [{ id: 'legacy-editor', type: 'user' }],
      nativeRuleId: 'worksheet:sheet-1',
      permissionId: 'protected-sheet-1',
      ranges: [],
      strategies: [{ action: 6, role: 2 }],
      unitType: 'worksheet',
      viewMode: 'specified',
      viewSubjects: [],
    },
  )

  sourceWorkbook.collaborationMeta.set('schemaVersion', 8)
  sourceSheet.root.delete('permissionRules')
  const migratedWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    sourceDocument,
  )
  assert.equal(
    migratedWorkbook.getSchemaVersion(),
    CURRENT_COLLABORATION_SCHEMA_VERSION,
  )
  assert.equal(migratedWorkbook.getSheet('sheet-1')?.permissionRules.size, 0)

  migratedWorkbook.destroy()
  peerWorkbook.destroy()

  const concurrentDocument = new Y.Doc()
  const concurrentWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    concurrentDocument,
  )
  const concurrentSheet = concurrentWorkbook.getSheet('sheet-1')
  assert(concurrentSheet)
  concurrentDocument.transact(() => {
    concurrentSheet.setPermissionRule({
      createdBy: 'owner-1',
      description: 'Concurrent boundaries',
      editSubjects: [],
      editState: 'onlyMe',
      nativeRuleId: 'native-concurrent-boundaries',
      permissionId: 'concurrent-boundaries',
      ranges: [
        { startRow: 0, endRow: 2, startColumn: 0, endColumn: 0 },
      ],
      strategies: [],
      unitType: 'range',
      viewMode: 'allMembers',
      viewSubjects: [],
    })
  }, 'verify-concurrent-permission-create')
  const concurrentPeerDocument = new Y.Doc()
  Y.applyUpdate(
    concurrentPeerDocument,
    Y.encodeStateAsUpdate(concurrentDocument),
  )
  const concurrentPeerWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    concurrentPeerDocument,
  )
  const concurrentPeerSheet = concurrentPeerWorkbook.getSheet('sheet-1')
  assert(concurrentPeerSheet)
  const localBaseline = Y.encodeStateVector(concurrentDocument)
  const peerBaseline = Y.encodeStateVector(concurrentPeerDocument)

  concurrentDocument.transact(() => {
    concurrentSheet.removeRows(0, 1)
  }, 'verify-concurrent-permission-start-delete')
  concurrentPeerDocument.transact(() => {
    concurrentPeerSheet.removeRows(2, 1)
  }, 'verify-concurrent-permission-end-delete')

  const localDelta = Y.encodeStateAsUpdate(concurrentDocument, peerBaseline)
  const peerDelta = Y.encodeStateAsUpdate(concurrentPeerDocument, localBaseline)
  Y.applyUpdate(concurrentDocument, peerDelta)
  Y.applyUpdate(concurrentPeerDocument, localDelta)
  const concurrentRule = concurrentSheet.getPermissionRule(
    'concurrent-boundaries',
  )
  const concurrentPeerRule = concurrentPeerSheet.getPermissionRule(
    'concurrent-boundaries',
  )
  assert(concurrentRule)
  assert(concurrentPeerRule)
  assert.deepEqual(
    concurrentSheet.getPermissionRuleRanges(concurrentRule),
    [],
  )
  assert.deepEqual(concurrentPeerRule, concurrentRule)

  concurrentWorkbook.destroy()
  concurrentPeerWorkbook.destroy()

  const replacementDocument = new Y.Doc()
  const replacementWorkbook = createLocalCollaborativeWorkbook(
    initialWorkbook,
    replacementDocument,
  )
  const replacementSheet = replacementWorkbook.getSheet('sheet-1')
  assert(replacementSheet)
  const originalCellValue = replacementSheet.getCell(0, 0)?.v
  replacementDocument.transact(() => {
    replacementSheet.setPermissionRule({
      createdBy: 'owner-1',
      description: 'Original permission object',
      editSubjects: [{ id: 'editor-1', type: 'user' }],
      editState: 'designedUserCanEdit',
      nativeRuleId: 'stable-native-rule',
      permissionId: 'replaced-permission-id',
      ranges: [
        { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 },
      ],
      strategies: [],
      unitType: 'range',
      viewMode: 'specified',
      viewSubjects: [{ id: 'viewer-1', type: 'user' }],
    })
    replacementSheet.setPermissionRule({
      createdBy: 'owner-1',
      description: 'Replacement permission object',
      editSubjects: [{ id: 'editor-2', type: 'user' }],
      editState: 'designedUserCanEdit',
      nativeRuleId: 'stable-native-rule',
      permissionId: 'replacement-permission-id',
      ranges: [
        { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 },
      ],
      strategies: [],
      unitType: 'range',
      viewMode: 'specified',
      viewSubjects: [{ id: 'editor-1', type: 'user' }],
    })
  }, 'verify-permission-id-replacement')
  assert.deepEqual(
    replacementSheet.getPermissionRules().map((rule) => rule.permissionId),
    ['replacement-permission-id'],
  )
  assert.equal(replacementSheet.getCell(0, 0)?.v, originalCellValue)

  const replacementPeerDocument = new Y.Doc()
  Y.applyUpdate(
    replacementPeerDocument,
    Y.encodeStateAsUpdate(replacementDocument),
  )
  const replacementPeerWorkbook = createLocalCollaborativeWorkbook(
    undefined,
    replacementPeerDocument,
  )
  assert.deepEqual(
    replacementPeerWorkbook
      .getSheet('sheet-1')
      ?.getPermissionRules()
      .map((rule) => rule.permissionId),
    ['replacement-permission-id'],
  )
  assert.equal(
    replacementPeerWorkbook.getSheet('sheet-1')?.getCell(0, 0)?.v,
    originalCellValue,
  )
  replacementWorkbook.destroy()
  replacementPeerWorkbook.destroy()
}

verifyHttpCompatibleUuidGeneration()
verifyMetadataOnlyInitializationRecovery()
verifyStyleIdMaterialization()
verifyCompleteCellStyleConvergence()
verifyLogicalEmptyCellNormalization()
verifyCollaborativeDataValidationsAndMigration()
verifyCollaborativeConditionalFormattingAndMigration()
verifyRepeatedStyleCompression()
verifyNewSchema()
verifySharedFilterModelAndMigration()
verifyCollaborativeNotesAndMigration()
verifyCurrentSchemaInvariantRepair()
verifyLegacyMigration()
verifyVersionTwoMergeMigration()
verifyVersionFourExplicitHeightMigration()
verifyAutomaticRowHeightOperations()
verifyFreezeOperations()
verifyStructuralOperationsAndConvergence()
verifyVisibilityOperations()
verifyWorksheetOperations()
verifyConcurrentWorksheetOrderConvergence()
verifyCollaborativeUndoRedoIsolation()
verifyRemoteOnlyChangesCannotBeUndone()
verifyFloatingImageConvergenceAndMigration()
verifyCollaborativePermissionsAndMigration()
console.log(
  'Collaborative model verification passed: HTTP-compatible UUIDs, metadata-only recovery, stable IDs, shared style catalog compression, complete cell styles, conservative empty-cell normalization, rich text, fixed and automatic row dimensions, formula normalization, merge and freeze migration, shared filter state and migration, collaborative notes, data validation, conditional formatting, and permission rules with stable anchors and migration, current-version invariant repair, floating image resize data, structure, visibility, worksheet operations, isolated undo/redo with remote-only protection, and concurrent convergence.',
)
