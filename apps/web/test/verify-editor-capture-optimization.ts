import assert from 'node:assert/strict'
import type { ICellData, IDocumentData, IRange, IStyleData, IWorkbookData } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import * as Y from 'yjs'
import { DOCUMENT_LISTS_KEY } from '@weaveoffice/shared'
import { createLocalCollaborativeDocument } from '../src/features/collaborative-document/collaboration/local-collaborative-document.js'
import { materializeDocumentImageDocument, persistDocumentImageDocument } from '../src/features/documents/document-image-model.js'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'
import { createUniverYjsAdapter } from '../src/features/collaborative-sheet/adapters/univer-yjs-adapter.js'
import { createUniverYjsRemoteApplyGuard } from '../src/features/collaborative-sheet/adapters/univer-yjs-remote-apply-guard.js'
import { visitUniqueRangeCells } from '../src/features/collaborative-sheet/adapters/visit-range-cells.js'

function verifyWordReferences(): void {
  const marker = 'weaveoffice-file://12345678-1234-4123-8123-123456789abc/image.png'
  const drawing = { source: marker, imageSourceType: 'UUID', drawingId: 'image', docTransform: { size: { width: 10, height: 10 } } }
  const initial = {
    id: 'capture-word', title: 'Capture', documentStyle: {},
    body: { dataStream: `${'正文'.repeat(50_000)}\r\n` },
    drawings: { image: drawing }, drawingsOrder: ['image'],
    headers: { header: { headerId: 'header', body: { dataStream: '页眉\r\n' }, drawings: { image: drawing } } },
    footers: { footer: { footerId: 'footer', body: { dataStream: '页脚\r\n' }, drawings: { image: drawing } } },
    settings: { preserved: { value: 42 } },
  } as unknown as IDocumentData & { settings: { preserved: { value: number } } }
  const model = createLocalCollaborativeDocument()
  try {
    model.initialize(initial)
    // A reference lookup must not rebuild any text body, even for long docs.
    const delta = model.content.toDelta
    model.content.toDelta = () => { throw new Error('Unexpected full-body reconstruction') }
    const references = model.readImageReferences()
    model.content.toDelta = delta
    assert.deepEqual(references.drawings, { image: { source: marker } })
    const context = { collaborationKey: 'capture-word', shareToken: 'share-test' }
    const runtime = materializeDocumentImageDocument(initial, context)
    const restored = persistDocumentImageDocument(runtime, references, context)
    assert.deepEqual(restored.drawings, initial.drawings)
    assert.deepEqual(restored.headers, initial.headers)
    assert.deepEqual(restored.footers, initial.footers)
    const snapshot = model.toDocumentData(initial) as typeof initial
    assert.equal(snapshot.body?.dataStream, initial.body?.dataStream)
    assert.deepEqual(snapshot.settings, initial.settings)
    snapshot.settings.preserved.value = 0
    assert.equal(initial.settings.preserved.value, 42, 'Non-rebuilt base metadata must remain deep-cloned')
    model.properties.set(DOCUMENT_LISTS_KEY, '{broken')
    assert.throws(() => model.readImageReferences(), 'Narrow lookup must retain fail-closed list validation')
  } finally { model.destroy() }
}

function verifyRangeSweep(): void {
  const horizontal = { startRow: 0, endRow: 0, startColumn: 0, endColumn: 3 }
  const vertical = { startRow: 0, endRow: 3, startColumn: 0, endColumn: 0 }
  const cells: string[] = []
  visitUniqueRangeCells([vertical, horizontal, horizontal], (row, column) => cells.push(`${row}:${column}`))
  assert.deepEqual(cells, ['0:0', '0:1', '0:2', '0:3', '1:0', '2:0', '3:0'])
  let visited = 0
  visitUniqueRangeCells(Array.from({ length: 2000 }, (_, row) => ({ startRow: row * 2, endRow: row * 2, startColumn: row % 3, endColumn: row % 3 })), () => { visited++ })
  assert.equal(visited, 2000, 'Disjoint ranges and empty bands do not expand into gaps')
  assert.throws(() => visitUniqueRangeCells([{ ...horizontal, startRow: -1 }], () => {}), /Invalid/)
  assert.throws(() => visitUniqueRangeCells([{ ...horizontal, endRow: Number.MAX_SAFE_INTEGER }], () => {}), /Invalid/)
}

function verifySpreadsheetCapture(): void {
  const initial: IWorkbookData = { id: 'capture-sheet', name: 'Capture', appVersion: '1.0.3', locale: 'zhCN' as IWorkbookData['locale'], styles: {}, sheetOrder: ['sheet'],
    sheets: { sheet: { id: 'sheet', name: 'Sheet', rowCount: 200, columnCount: 4, cellData: { 0: { 3: { v: 'to-clear' } } } } } }
  const model = createLocalCollaborativeWorkbook(initial)
  const sheet = model.getSheet('sheet')!
  const raw = new Map<string, ICellData>()
  const fill: IStyleData = { bg: { rgb: '#ff0000' }, bd: { b: { s: 1, cl: { rgb: '#000000' } } } }
  raw.set('0:0', { v: 0, t: 2 }); raw.set('0:1', { v: false, t: 3 }); raw.set('0:2', { v: '', s: 'styled' })
  raw.set('1:0', { f: '=SUM(1,2)', v: 3, t: 2 })
  for (let row = 2; row < 200; row++) raw.set(`${row}:0`, { s: 'styled' })
  const listeners = new Map<string, (event: unknown) => void>()
  let reads = 0
  const worksheet = { getRowCount: () => 200, getColumnCount: () => 4,
    getCellRaw: (row: number, column: number) => { reads++; return raw.get(`${row}:${column}`) ?? null } }
  const api = { Event: { BeforeCommandExecute: 'before', SheetValueChanged: 'value', CommandExecuted: 'command' },
    addEvent(name: string, listener: (event: unknown) => void) { listeners.set(name, listener); return { dispose() { listeners.delete(name) } } },
    getWorkbook: () => ({ getWorkbook: () => ({ getStyles: () => ({ getStyleByCell: (cell: ICellData) => cell.s === 'styled' ? fill : null }) }),
      getSheetBySheetId: () => ({ getSheet: () => worksheet }), getRange: () => { throw new Error('Dense range read is forbidden') } }),
    syncExecuteCommand: () => true,
  } as unknown as FUniver
  const adapter = createUniverYjsAdapter({ collaborativeWorkbook: model, remoteApplyGuard: createUniverYjsRemoteApplyGuard(), univerAPI: api, workbookId: initial.id })
  let transactions = 0
  model.document.on('afterTransaction', transaction => { if (transaction.origin === adapter.getTransactionOrigin()) transactions++ })
  const emit = (ranges: IRange[]) => listeners.get('value')!({ payload: { params: {} }, effectedRanges: ranges.map(range => ({ getUnitId: () => initial.id, getSheetId: () => 'sheet', getRange: () => range })) })
  const range = { startRow: 0, endRow: 199, startColumn: 0, endColumn: 3 }
  try {
    emit([range, range])
    assert.equal(transactions, 1, 'Large capture remains one synchronous origin transaction')
    assert.equal(reads, 1600, 'Large capture preflights and streams exact range union, not duplicate ranges')
    assert.equal(sheet.getCell(0, 0)?.v, 0)
    assert.equal(sheet.getCell(0, 1)?.v, false)
    assert.equal(sheet.getCell(0, 2)?.v, '')
    assert.deepEqual(sheet.getCell(199, 0)?.s, fill, 'Blank styled cells retain fill and borders')
    assert.equal(sheet.getCell(0, 3), undefined, 'Null native cells clear persisted values')
    assert.deepEqual(sheet.getCell(1, 0), { f: '=SUM(1,2)' }, 'Formula source preserved, cached result not synchronized')
    const numfmt = { ...fill, n: { pattern: '0.00' } }
    raw.set('0:0', { v: 0, t: 2, s: numfmt })
    listeners.get('command')!({ id: 'sheet.mutation.set.numfmt', params: { unitId: initial.id, subUnitId: 'sheet', values: { format: { ranges: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }] } } } })
    assert.deepEqual(sheet.getCell(0, 0)?.s, numfmt)
    raw.set('0:0', { v: 'must-not-leak' })
    // Last cell fails conversion after crossing bounded staging capacity.
    const invalid = { v: 'invalid', custom: { unsupported: () => {} } } as unknown as ICellData
    raw.set('199:3', invalid)
    const before = Y.encodeStateAsUpdate(model.document)
    assert.throws(() => emit([range]), /clone|cloned/i)
    assert.deepEqual(Y.encodeStateAsUpdate(model.document), before, 'Conversion error must occur before any Yjs writes')
    raw.delete('199:3')
    assert.throws(() => emit([{ ...range, endRow: 200 }]), /bounds/)
    assert.deepEqual(Y.encodeStateAsUpdate(model.document), before)
    assert.equal(transactions, 2)
  } finally { adapter.dispose(); model.destroy() }
}

verifyWordReferences()
verifyRangeSweep()
verifySpreadsheetCapture()
console.log('Editor capture optimization passed: narrow Word image references; cloned base metadata; exact range union; bounded staging; one origin transaction; blank styles, clear, zero/false/empty values, formulas and number formats; pre-write conversion failure.')
