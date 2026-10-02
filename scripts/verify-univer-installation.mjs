import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// Check the actual installed packages, not just the application's manifest.
const expectedVersion = '1.0.3'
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
  if (!name?.startsWith('@univerjs/') || name === '@univerjs/icons') continue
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
    /\tconst scheduleSubmenuClose = [^\n]+\n\t\tcloseSubmenu\(\);\n\t\}, \[clearSubmenuCloseTimer, closeSubmenu\]\);/g,
  )]
  assert.equal(handlers.length, 1, `${format}: instant submenu patch is missing`)

  const core = await readFile(resolve(`node_modules/@univerjs/core/lib/${format}`), 'utf8')
  for (const marker of [
    '\t\tlet changedHeaderFooterSegments = false;',
    '\t\t\tif (path[0] === "headers" || path[0] === "footers") changedHeaderFooterSegments = true;',
    '\t\tif (changedHeaderFooterSegments) {',
  ]) assert.equal(core.split(marker).length - 1, 1, `${format}: header/footer patch is missing or duplicated`)

  for (const [name, markers] of [
    ['sheets-drawing', ['// CebOffice: keep Position image pixel size for every resize range.']],
    ['sheets-drawing-ui', [
      '// CebOffice: initialization must honor Position image pixel size.',
      '// CebOffice: activation must honor Position image pixel size.',
    ]],
  ]) {
    const bundle = await readFile(resolve(`node_modules/@univerjs/${name}/lib/${format}`), 'utf8')
    for (const marker of markers) assert.equal(bundle.split(marker).length - 1, 1,
      `${name}/${format}: fixed-size sheet image patch is missing or duplicated`)
  }
}
console.log(`Verified ${packageCount} installed Univer OSS packages at ${expectedVersion}, exact dependency pins, and all three formats of the UI/core/sheet-image patches.`)
