import assert from 'node:assert/strict'
import { DrawingTypeEnum, ImageSourceType } from '@univerjs/core'
import type { FUniver } from '@univerjs/core/facade'
import { SheetDrawingService, type ISheetImage } from '@univerjs/sheets-drawing'
import { createUniverYjsDrawingAdapter } from '../src/features/collaborative-sheet/adapters/univer-yjs-drawing-adapter.js'
import { createLocalCollaborativeWorkbook } from '../src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js'
import { createBlankWorkbook } from '../src/features/collaborative-sheet/data/blank-workbook.js'

const data = createBlankWorkbook('drawing-notifications')
const workbook = createLocalCollaborativeWorkbook(data)
const service = new SheetDrawingService()
// This test uses the actual native drawing store and notification streams;
// no rendering is needed to distinguish a hidden object from a deleted one.
const api = { getWorkbook: () => undefined } as unknown as FUniver
const adapter = createUniverYjsDrawingAdapter({
  collaborativeWorkbook: workbook, drawingService: service, univerAPI: api, workbookId: data.id,
})
const position = {
  from: { row: 1, column: 1, rowOffset: 0, columnOffset: 0 },
  to: { row: 4, column: 4, rowOffset: 0, columnOffset: 0 },
}
const image: ISheetImage = {
  unitId: data.id, subUnitId: 'sheet-1', drawingId: 'first-image',
  drawingType: DrawingTypeEnum.DRAWING_IMAGE, imageSourceType: ImageSourceType.BASE64,
  source: 'data:image/png;base64,iVBORw0KGgo=',
  sheetTransform: position, axisAlignSheetTransform: position,
  transform: { left: 80, top: 30, width: 240, height: 120 },
}
const sheet = workbook.getSheet('sheet-1')!
try {
  const inserted = service.getBatchAddOp([image])
  service.applyJson1(data.id, 'sheet-1', inserted.redo)
  service.addNotification([image])
  assert.ok(sheet.getDrawing(image.drawingId), 'A real insertion enters Yjs.')

  service.removeNotification([image])
  assert.ok(service.getDrawingByParam(image), 'A view removal does not delete the native model.')
  assert.ok(sheet.getDrawing(image.drawingId), 'Hiding an inactive sheet must not delete its saved image.')
  service.addNotification([image])

  workbook.createSheet('sheet-2', { id: 'sheet-2', name: 'Second', rowCount: 10, columnCount: 10, cellData: {} }, 1)
  const secondImage: ISheetImage = { ...image, subUnitId: 'sheet-2', drawingId: 'second-image' }
  const secondSheet = workbook.getSheet('sheet-2')!
  const secondInserted = service.getBatchAddOp([secondImage])
  service.applyJson1(data.id, 'sheet-2', secondInserted.redo)
  service.addNotification([secondImage])
  const secondRemoved = service.getBatchRemoveOp([secondImage])
  service.applyJson1(data.id, 'sheet-2', secondRemoved.redo)
  // A notification batch can mix an inactive model with an actual deletion.
  service.removeNotification([image, secondImage])
  assert.ok(sheet.getDrawing(image.drawingId), 'A mixed batch keeps the hidden image.')
  assert.equal(secondSheet.getDrawing(secondImage.drawingId), undefined, 'A mixed batch still removes a real deletion.')

  const removed = service.getBatchRemoveOp([image])
  service.applyJson1(data.id, 'sheet-1', removed.redo)
  service.removeNotification([image])
  assert.equal(sheet.getDrawing(image.drawingId), undefined, 'A real model removal still deletes the saved image.')
  service.applyJson1(data.id, 'sheet-1', removed.undo)
  service.addNotification([image])
  assert.ok(sheet.getDrawing(image.drawingId), 'Undo restores the saved image.')

  adapter.dispose()
  service.removeNotification([image])
  assert.ok(sheet.getDrawing(image.drawingId), 'Teardown releases the deletion listener.')
  console.log('Native spreadsheet drawing view removal, actual deletion, undo and teardown checks passed.')
} finally { adapter.dispose(); service.dispose(); workbook.destroy() }
