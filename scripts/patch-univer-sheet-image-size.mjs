import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// Retain the postinstall entry point as a fail-closed native regression guard.
// 1.2.0 initializes images through the same placement API as resize/activation;
// the old initialization replacement is no longer needed. Do not patch it twice.
const version = '1.2.0'
for (const name of ['sheets-drawing', 'sheets-drawing-ui']) {
  const manifest = JSON.parse(await readFile(resolve(`node_modules/@univerjs/${name}/package.json`), 'utf8'))
  assert.equal(manifest.version, version, `Review native ${name} placement before upgrading.`)
}

for (const format of ['es/index.js', 'index.js', 'cjs/index.js']) {
  const native = await readFile(resolve(`node_modules/@univerjs/sheets-drawing/lib/${format}`), 'utf8')
  for (const marker of [
    'function getSheetDrawingPlacement(drawing)',
    'function applySheetDrawingPlacement(drawing, input, skeleton)',
    'function refreshSheetDrawingPlacement(drawing, skeleton)',
    'function tryRefreshSheetDrawingPlacement(drawing, skeleton)',
    'getVisibleCellPosition(placement.from, skeleton), placement.width, placement.height, skeleton)',
  ]) assert.ok(native.includes(marker), `${format}: missing native fixed-size placement: ${marker}`)
  const position = native.slice(native.indexOf('function getSheetDrawingPlacement(drawing)'),
    native.indexOf('function applySheetDrawingPlacement(drawing, input, skeleton)'))
  assert.match(position, /width: [^\n]+drawing\.transform[^\n]+\.width/)
  assert.match(position, /height: [^\n]+drawing\.transform[^\n]+\.height/)

  const ui = await readFile(resolve(`node_modules/@univerjs/sheets-drawing-ui/lib/${format}`), 'utf8')
  const initialize = format === 'cjs/index.js'
    ? '(0, _univerjs_sheets_drawing.refreshSheetDrawingPlacement)(drawingData, skeletonParam.skeleton)'
    : 'refreshSheetDrawingPlacement(drawingData, skeletonParam.skeleton)'
  assert.equal(ui.split(initialize).length - 1, 1,
    `${format}: image initialization must use native fixed-size placement`)
  assert.ok(ui.includes('Skipping drawing placement initialization'), `${format}: invalid-drawing isolation is missing`)
  assert.ok(!ui.includes('// CebOffice: initialization must honor Position image pixel size.'),
    `${format}: remove obsolete initialization patch`)
}

console.log(`Verified Univer ${version} native Position image initialization/resize/activation; no bundle changes needed.`)
