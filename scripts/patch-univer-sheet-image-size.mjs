import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// Univer's default Position anchor means move with cells, but keep pixel size.
// 1.0.3 loses that size for multi-range resizing and during drawing activation.
// Keep this version-checked patch limited to ungrouped floating sheet images.
const version = '1.0.3'
let changed = 0

function replaceOnce(source, original, replacement, path) {
  if (source.split(replacement).length - 1 === 1) return source
  if (source.split(original).length - 1 !== 1) {
    throw new Error(`Unexpected sheet image size implementation in ${path}; review the Univer patch.`)
  }
  return source.replace(original, replacement)
}

for (const name of ['sheets-drawing', 'sheets-drawing-ui']) {
  const manifest = JSON.parse(await readFile(resolve(`node_modules/@univerjs/${name}/package.json`), 'utf8'))
  if (manifest.version !== version) throw new Error(`Expected @univerjs/${name} ${version}; review the sheet image size patch before upgrading.`)
  for (const format of ['es/index.js', 'index.js', 'cjs/index.js']) {
    const path = `node_modules/@univerjs/${name}/lib/${format}`
    const source = await readFile(resolve(path), 'utf8')
    const core = format === 'cjs/index.js' ? '_univerjs_core.' : ''
    const drawing = format === 'cjs/index.js' ? '_univerjs_sheets_drawing.' : ''
    let patched = source
    if (name === 'sheets-drawing') {
      const original = '\t\t\t\t\tif (anchorType === "0") {\n\t\t\t\t\t\tif (fromRow <= startRow && toRow >= endRow || fromColumn <= startColumn && toColumn >= endColumn) {\n\t\t\t\t\t\t\tthis._remainDrawingSize(transform, updateDrawings, drawing, skeleton);\n\t\t\t\t\t\t\tcontinue;\n\t\t\t\t\t\t}\n\t\t\t\t\t}'
      const replacement = `\t\t\t\t\t// CebOffice: keep Position image pixel size for every resize range.\n\t\t\t\t\tif (anchorType === "0" && drawing.drawingType === ${core}DrawingTypeEnum.DRAWING_IMAGE && !drawing.groupId && transform) {\n\t\t\t\t\t\tconst position = drawingPositionToTransform(sheetTransform, sheetSkeletonParam);\n\t\t\t\t\t\tif (position) this._remainDrawingSize({ ...transform, left: position.left, top: position.top }, updateDrawings, drawing, skeleton);\n\t\t\t\t\t\tbreak;\n\t\t\t\t\t}\n${original}`
      patched = replaceOnce(patched, original, replacement, path)
    } else {
      const original = `\t\t\t\t\tdrawingData.transform = transform && drawingData.drawingType === ${core}DrawingTypeEnum.DRAWING_GROUP ? {`
      const replacement = `\t\t\t\t\t// CebOffice: initialization must honor Position image pixel size.\n\t\t\t\t\tif (transform && drawingData.drawingType === ${core}DrawingTypeEnum.DRAWING_IMAGE && (drawingData.anchorType ?? "0") === "0" && drawingData.transform) {\n\t\t\t\t\t\ttransform.width = drawingData.transform.width;\n\t\t\t\t\t\ttransform.height = drawingData.transform.height;\n\t\t\t\t\t}\n${original}`
      patched = replaceOnce(patched, original, replacement, path)
      const resolveTransform = format === 'cjs/index.js'
        ? '(0, _univerjs_sheets_drawing.drawingPositionToTransform)(drawing.sheetTransform, sheetSkeletonParam)'
        : 'drawingPositionToTransform(drawing.sheetTransform, sheetSkeletonParam)'
      const activateOriginal = `\t\t\t\t\t\t\tif (drawing.sheetTransform && drawing.anchorType !== ${drawing}SheetDrawingAnchorType.None) drawing.transform = ${resolveTransform};`
      const activateReplacement = `\t\t\t\t\t\t\tif (drawing.sheetTransform && drawing.anchorType !== ${drawing}SheetDrawingAnchorType.None) {\n\t\t\t\t\t\t\t\t// CebOffice: activation must honor Position image pixel size.\n\t\t\t\t\t\t\t\tconst transform = ${resolveTransform};\n\t\t\t\t\t\t\t\tif (transform && drawing.drawingType === ${core}DrawingTypeEnum.DRAWING_IMAGE && !drawing.groupId && (drawing.anchorType ?? "0") === "0" && drawing.transform) {\n\t\t\t\t\t\t\t\t\ttransform.width = drawing.transform.width;\n\t\t\t\t\t\t\t\t\ttransform.height = drawing.transform.height;\n\t\t\t\t\t\t\t\t}\n\t\t\t\t\t\t\t\tdrawing.transform = transform;\n\t\t\t\t\t\t\t}`
      patched = replaceOnce(patched, activateOriginal, activateReplacement, path)
    }
    if (patched !== source) { await writeFile(resolve(path), patched); changed++ }
  }
}

if (changed) {
  for (const path of ['node_modules/.vite', 'apps/web/node_modules/.vite']) {
    await rm(resolve(path), { force: true, recursive: true })
  }
}
console.log(`${changed ? 'Applied' : 'Verified'} Univer ${version} fixed-size sheet image patch (${changed} changed bundles).`)
