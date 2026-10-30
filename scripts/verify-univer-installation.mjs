import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// Check the actual installed packages, not just the application's manifest.
const expectedVersion = '1.3.0'
const expectedIconsVersion = '1.46.0'
const readJson = async path => JSON.parse(await readFile(resolve(path), 'utf8'))
const lock = await readJson('package-lock.json')
const manifestPaths = [
  'package.json',
  'packages/document-import/package.json',
  'packages/document-export/package.json',
  'packages/spreadsheet-import/package.json',
  'packages/spreadsheet-export/package.json',
]
for (const path of manifestPaths) {
  const manifest = await readJson(path)
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (!name.startsWith('@univerjs/')) continue
    assert.equal(version, expectedVersion, `${path}: ${name} must be exactly pinned`)
  }
}

let packageCount = 0
for (const [path, metadata] of Object.entries(lock.packages)) {
  const name = path.split('node_modules/').at(-1)
  assert.ok(!name?.startsWith('@univerjs-pro/'), `Commercial Univer package found: ${path}`)
  if (name === '@univerjs/icons') {
    assert.equal(metadata.version, expectedIconsVersion, `${path}: icon lock file version mismatch`)
    assert.equal((await readJson(`${path}/package.json`)).version, expectedIconsVersion,
      `${path}: installed icon version mismatch`)
    continue
  }
  if (!name?.startsWith('@univerjs/')) continue
  assert.equal(metadata.version, expectedVersion, `${path}: lock file version mismatch`)
  const installed = await readJson(`${path}/package.json`)
  assert.equal(installed.version, expectedVersion, `${path}: installed version mismatch`)
  packageCount += 1
}
assert.ok(packageCount > 0, 'No Univer packages found in the lock file')

for (const format of ['es/index.js', 'index.js', 'cjs/index.js']) {
  const ui = await readFile(resolve(`node_modules/@univerjs/ui/lib/${format}`), 'utf8')
  const start = ui.indexOf('function ContextMenuMenuItem(props) {')
  const end = ui.indexOf('function useContextGroupHiddenStates', start)
  assert.ok(start >= 0 && end > start, `${format}: missing native context-menu implementation`)
  const handlers = [...ui.slice(start, end).matchAll(
    /\tconst scheduleSubmenuClose = [^\n]+\n\t\tclearSubmenuCloseTimer\(\);\n\t\tsubmenuCloseTimerRef\.current = setTimeout\(\(\) => \{\n\t\t\tvar _submenuElementRef\$cu;\n\t\t\tsubmenuCloseTimerRef\.current = null;\n\t\t\tif \(!\(\(_submenuElementRef\$cu = submenuElementRef\.current\) === null \|\| _submenuElementRef\$cu === void 0 \? void 0 : _submenuElementRef\$cu\.contains\(document\.activeElement\)\)\) closeSubmenu\(\);\n\t\t\}, 0\);\n\t\}, \[clearSubmenuCloseTimer, closeSubmenu\]\);/g,
  )]
  assert.equal(handlers.length, 1, `${format}: instant submenu patch is missing`)

  const core = await readFile(resolve(`node_modules/@univerjs/core/lib/${format}`), 'utf8')
  assert.match(core, /DEFAULT_WORKBOOK_CALCULATION_SETTINGS = Object\.freeze\(\{\s*iterativeCalculation: false,\s*maxIterations: 100,\s*maxChange: \.001/,
    `${format}: unexpected native workbook calculation defaults`)
  const sheets = await readFile(resolve(`node_modules/@univerjs/sheets/lib/${format}`), 'utf8')
  assert.ok(sheets.includes('const textLineGap = this._config.textLineGap ?? 0;'),
    `${format}: unexpected native sheet text line gap default`)
  for (const marker of [
    '\t\tlet changedHeaderFooterSegments = false;',
    '\t\t\tif (path[0] === "headers" || path[0] === "footers") changedHeaderFooterSegments = true;',
    '\t\tif (changedHeaderFooterSegments) {',
  ]) assert.equal(core.split(marker).length - 1, 1, `${format}: header/footer patch is missing or duplicated`)

  const nativeDrawing = await readFile(resolve(`node_modules/@univerjs/sheets-drawing/lib/${format}`), 'utf8')
  assert.ok(nativeDrawing.includes('function getSheetDrawingPlacement(drawing)'))
  assert.ok(nativeDrawing.includes('function applySheetDrawingPlacement(drawing, input, skeleton)'))
  assert.ok(nativeDrawing.includes('function refreshSheetDrawingPlacement(drawing, skeleton)'))
  assert.ok(!nativeDrawing.includes('// CebOffice: keep Position image pixel size for every resize range.'),
    `${format}: obsolete resize patch must not replace the native placement implementation`)

  for (const [name, markers] of [
    ['sheets-drawing-ui', [
      format === 'cjs/index.js'
        ? '(0, _univerjs_sheets_drawing.refreshSheetDrawingPlacement)(drawingData, skeletonParam.skeleton)'
        : 'refreshSheetDrawingPlacement(drawingData, skeletonParam.skeleton)',
      '// CebOffice: retain the existing image panel without transparency controls.',
    ]],
    ['docs-ui', [
      '// CebOffice: keep the existing header/footer menu without the new fields tab.',
      '// CebOffice: retain the existing header/footer sidebar operation.',
      '// CebOffice: no new dynamic-field keyboard shortcut.',
    ]],
    ['sheets-ui', ['// CebOffice: retain immediate cell selection; no new move animation.']],
  ]) {
    const bundle = await readFile(resolve(`node_modules/@univerjs/${name}/lib/${format}`), 'utf8')
    for (const marker of markers) assert.equal(bundle.split(marker).length - 1, 1,
      `${name}/${format}: required patch is missing or duplicated`)
    if (name === 'docs-ui') {
      for (const marker of ['"doc.menu.zoom-ratio"', '[DOC_ZOOM_RATIO_MENU_ID]: {', 'ToggleFullscreenOperation.id]: {']) {
        assert.ok(bundle.includes(marker), `${name}/${format}: native Word view control is missing: ${marker}`)
      }
    }
  }
}
console.log(`Verified ${packageCount} installed Univer OSS packages at ${expectedVersion}, exact dependency pins, all three formats of the UI/core/product-scope patches, and native fixed-size image initialization.`)
