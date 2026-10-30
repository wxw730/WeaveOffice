import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// Product scope: preserve existing controls while allowing the native Docs
// zoom/fullscreen toolbar introduced in 1.1.0. There are no native config
// switches for the older controls hidden below. Do not change document
// data, command implementations, drawing placement, formulas, or collaboration.
const version = '1.2.0'
const names = ['docs-ui', 'sheets-drawing-ui', 'sheets-ui']
const changes = []

for (const name of names) {
  const manifest = JSON.parse(await readFile(resolve(`node_modules/@univerjs/${name}/package.json`), 'utf8'))
  if (manifest.version !== version) {
    throw new Error(`Unsupported @univerjs/${name} ${manifest.version}; review the ${version} UI scope patch before upgrading.`)
  }
}

for (const name of names) {
  for (const format of ['es/index.js', 'index.js', 'cjs/index.js']) {
    const path = resolve(`node_modules/@univerjs/${name}/lib/${format}`)
    const source = await readFile(path, 'utf8')
    let original
    let replacement
    if (name === 'docs-ui') {
      original = '\t\t\tif (visible) this._ribbonService.showContextualTab(DOC_HEADER_FOOTER_RIBBON_TAB, { activate: true });'
      replacement = '\t\t\t// CebOffice: keep the existing header/footer menu without the new fields tab.\n\t\t\tif (visible) this._ribbonService.hideContextualTab(DOC_HEADER_FOOTER_RIBBON_TAB);'
    } else if (name === 'sheets-drawing-ui') {
      const jsx = format === 'cjs/index.js' ? '(0, react_jsx_runtime.jsx)' : 'jsx'
      original = `\t\t\t/* @__PURE__ */ ${jsx}(SheetImageTransparency, { drawings }),`
      replacement = '\t\t\t// CebOffice: retain the existing image panel without transparency controls.'
    } else {
      original = '\t\tif (animate && rangeChanged && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) this._animateMove(previousRange);'
      replacement = '\t\t// CebOffice: retain immediate cell selection; no new move animation.'
    }
    const replacements = [[original, replacement]]
    if (name === 'docs-ui') {
      // 1.0.4 registers the ribbon handler under the old sidebar operation ID.
      // Reuse the still-shipped original operation; hiding only the tab would
      // leave the existing header/footer button without a settings panel.
      replacements.push([
        '\t\t\tDocHeaderFooterRibbonOperation\n',
        '\t\t\t// CebOffice: retain the existing header/footer sidebar operation.\n\t\t\tSidebarDocHeaderFooterPanelOperation\n',
      ], [
        '\t\t\tUpdateDocFieldsShortcut\n',
        '\t\t\t// CebOffice: no new dynamic-field keyboard shortcut.\n',
      ])
    }
    let patched = source
    for (const [before, after] of replacements) {
      const originalCount = patched.split(before).length - 1
      const replacementCount = patched.split(after).length - 1
      if (originalCount === 0 && replacementCount === 1) continue
      if (originalCount !== 1 || replacementCount !== 0) {
        throw new Error(`Unexpected ${name}/${format} UI source; refusing to apply the product scope patch.`)
      }
      patched = patched.replace(before, after)
    }
    if (patched !== source) changes.push({ path, source: patched })
  }
}

// Validate all entry points before writing, and make repeated installs safe.
for (const change of changes) await writeFile(change.path, change.source)
if (changes.length) {
  for (const path of ['node_modules/.vite', 'apps/web/node_modules/.vite']) {
    await rm(resolve(path), { force: true, recursive: true })
  }
}
console.log(`${changes.length ? 'Applied' : 'Verified'} Univer ${version} existing-feature UI scope (${changes.length} changed bundles).`)
