import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const univerSheetsUiFacadeBundles = [
  {
    path: 'node_modules/@univerjs/sheets-ui/lib/es/facade.js',
    lifecycleStage: 'LifecycleStages.Rendered',
    hoverService: 'HoverManagerService',
    dragService: 'DragManagerService',
  },
  {
    path: 'node_modules/@univerjs/sheets-ui/lib/facade.js',
    lifecycleStage: 'LifecycleStages.Rendered',
    hoverService: 'HoverManagerService',
    dragService: 'DragManagerService',
  },
  {
    path: 'node_modules/@univerjs/sheets-ui/lib/cjs/facade.js',
    lifecycleStage: '_univerjs_core.LifecycleStages.Rendered',
    hoverService: '_univerjs_sheets_ui.HoverManagerService',
    dragService: '_univerjs_sheets_ui.DragManagerService',
  },
]

let patchedBundleCount = 0

for (const bundle of univerSheetsUiFacadeBundles) {
  const absolutePath = resolve(bundle.path)
  const source = await readFile(absolutePath, 'utf8')
  const lifecycleGuard = `\t\t\tif (lifecycle !== ${bundle.lifecycleStage}) return;`
  const serviceGuard = `\t\t\tif (!injector.has(${bundle.hoverService}) || !injector.has(${bundle.dragService})) return;`
  const unpatchedSequence = `${lifecycleGuard}\n\t\t\tconst hoverManagerService = injector.get(${bundle.hoverService});`
  const patchedSequence = `${lifecycleGuard}\n${serviceGuard}\n\t\t\tconst hoverManagerService = injector.get(${bundle.hoverService});`
  const unpatchedCount = source.split(unpatchedSequence).length - 1
  const patchedCount = source.split(patchedSequence).length - 1

  if (unpatchedCount === 1 && patchedCount === 0) {
    await writeFile(
      absolutePath,
      source.replace(unpatchedSequence, patchedSequence),
    )
    patchedBundleCount += 1
    continue
  }

  if (unpatchedCount !== 0 || patchedCount !== 1) {
    throw new Error(
      `Unexpected Univer Sheets UI facade source in ${bundle.path}: expected exactly one guarded observer initializer.`,
    )
  }
}

// Vite does not include dependency source contents in its optimizer cache key.
// Clear only its generated dependency cache after changing the installed bundle.
if (patchedBundleCount > 0) {
  await rm(resolve('apps/web/node_modules/.vite'), {
    force: true,
    recursive: true,
  })
}

console.log(
  patchedBundleCount > 0
    ? `Applied Word-safe Univer Sheets facade patch to ${patchedBundleCount} bundle(s) for @univerjs/sheets-ui 0.25.1.`
    : 'Verified Word-safe Univer Sheets facade patch for @univerjs/sheets-ui 0.25.1.',
)
