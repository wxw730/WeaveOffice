import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// 1.0.4 natively preserves Position geometry on resize and activation.
// Initialization still derives size from stale cell bounds. Keep only that
// missing fix, limited to floating images; do not patch the new placement API.
const version = '1.0.4'
const changes = []
for (const name of ['sheets-drawing', 'sheets-drawing-ui']) {
  const manifest = JSON.parse(await readFile(resolve(`node_modules/@univerjs/${name}/package.json`), 'utf8'))
  if (manifest.version !== version) throw new Error(`Expected @univerjs/${name} ${version}; review the sheet image size patch before upgrading.`)
}

for (const format of ['es/index.js', 'index.js', 'cjs/index.js']) {
  const native = await readFile(resolve(`node_modules/@univerjs/sheets-drawing/lib/${format}`), 'utf8')
  if (!native.includes('function getSheetDrawingPlacement(drawing)') ||
      !native.includes('function applySheetDrawingPlacement(drawing, input, skeleton)')) {
    throw new Error(`Missing native fixed-size placement support in sheets-drawing/${format}.`)
  }
  const path = `node_modules/@univerjs/sheets-drawing-ui/lib/${format}`
  const source = await readFile(resolve(path), 'utf8')
  const core = format === 'cjs/index.js' ? '_univerjs_core.' : ''
  const original = `\t\t\t\t\tdrawingData.transform = transform && drawingData.drawingType === ${core}DrawingTypeEnum.DRAWING_GROUP ? {`
  const replacement = `\t\t\t\t\t// CebOffice: initialization must honor Position image pixel size.\n\t\t\t\t\tif (transform && drawingData.drawingType === ${core}DrawingTypeEnum.DRAWING_IMAGE && (drawingData.anchorType ?? "0") === "0" && drawingData.transform) {\n\t\t\t\t\t\ttransform.width = drawingData.transform.width;\n\t\t\t\t\t\ttransform.height = drawingData.transform.height;\n\t\t\t\t\t}\n${original}`
  if (source.split(replacement).length - 1 === 1) continue
  const existingGuard = `if (transform && drawingData.drawingType === ${core}DrawingTypeEnum.DRAWING_IMAGE && (drawingData.anchorType ?? "0") === "0" && drawingData.transform)`
  if (source.includes(existingGuard) || source.split(original).length - 1 !== 1) {
    throw new Error(`Unexpected drawing initialization in ${path}; review the Univer patch.`)
  }
  changes.push({ path: resolve(path), source: source.replace(original, replacement) })
}

// Validate every format before modifying any installed bundle.
for (const change of changes) await writeFile(change.path, change.source)
if (changes.length) {
  for (const path of ['node_modules/.vite', 'apps/web/node_modules/.vite']) {
    await rm(resolve(path), { force: true, recursive: true })
  }
}
console.log(`${changes.length ? 'Applied' : 'Verified'} Univer ${version} Position image initialization patch (${changes.length} changed bundles); resize/activation use native placement.`)
