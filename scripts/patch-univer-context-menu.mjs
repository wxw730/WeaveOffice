import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const expectedUniverUiVersion = '1.3.0'
const univerUiBundlePaths = [
  'node_modules/@univerjs/ui/lib/es/index.js',
  'node_modules/@univerjs/ui/lib/index.js',
  'node_modules/@univerjs/ui/lib/cjs/index.js',
]
const contextMenuStart = 'function ContextMenuMenuItem(props) {'
const contextMenuEnd = 'function useContextGroupHiddenStates'
const delayedSubmenuClosePattern =
  /(\tconst scheduleSubmenuClose = [^\n]+\n\t\tclearSubmenuCloseTimer\(\);\n\t\tsubmenuCloseTimerRef\.current = setTimeout\(\(\) => \{\n\t\t\tvar _submenuElementRef\$cu;\n\t\t\tsubmenuCloseTimerRef\.current = null;\n\t\t\tif \(!\(\(_submenuElementRef\$cu = submenuElementRef\.current\) === null \|\| _submenuElementRef\$cu === void 0 \? void 0 : _submenuElementRef\$cu\.contains\(document\.activeElement\)\)\) closeSubmenu\(\);\n\t\t\}, )500(\);\n\t\}, \[clearSubmenuCloseTimer, closeSubmenu\]\);)/g
const immediateSubmenuClosePattern =
  new RegExp(delayedSubmenuClosePattern.source.replace(')500(', ')0('), 'g')

const packageJson = JSON.parse(
  await readFile(resolve('node_modules/@univerjs/ui/package.json'), 'utf8'),
)
if (packageJson.version !== expectedUniverUiVersion) {
  throw new Error(
    `Unsupported @univerjs/ui version ${packageJson.version}; expected ${expectedUniverUiVersion}. Review the context-menu patch before upgrading Univer.`,
  )
}

let patchedBundleCount = 0

for (const bundlePath of univerUiBundlePaths) {
  const absolutePath = resolve(bundlePath)
  const source = await readFile(absolutePath, 'utf8')
  const sectionStart = source.indexOf(contextMenuStart)
  const sectionEnd = source.indexOf(contextMenuEnd, sectionStart)

  if (sectionStart < 0 || sectionEnd < 0) {
    throw new Error(
      `Unable to locate Univer context-menu implementation in ${bundlePath}.`,
    )
  }

  const beforeSection = source.slice(0, sectionStart)
  const contextMenuSection = source.slice(sectionStart, sectionEnd)
  const afterSection = source.slice(sectionEnd)
  let patchedContextMenuSection = contextMenuSection

  const delayedCloseCount = [
    ...patchedContextMenuSection.matchAll(delayedSubmenuClosePattern),
  ].length
  const immediateCloseCount = [
    ...patchedContextMenuSection.matchAll(immediateSubmenuClosePattern),
  ].length
  if (delayedCloseCount === 1 && immediateCloseCount === 0) {
    patchedContextMenuSection = patchedContextMenuSection.replace(
      delayedSubmenuClosePattern,
      // Keep 1.3's native keyboard-focus protection and cancellable timer.
      // Only remove the visible 500 ms pointer-switching delay.
      (_match, beforeDelay, afterDelay) => `${beforeDelay}0${afterDelay}`,
    )
  } else if (delayedCloseCount !== 0 || immediateCloseCount !== 1) {
    throw new Error(
      `Unexpected Univer context-menu source in ${bundlePath}: expected one submenu close handler.`,
    )
  }

  const patchedSource = `${beforeSection}${patchedContextMenuSection}${afterSection}`
  if (patchedSource !== source) {
    await writeFile(absolutePath, patchedSource)
    patchedBundleCount += 1
  }
}

// Vite does not include dependency source contents in its optimizer cache key.
// Remove only its generated cache when a bundle changed, so an existing
// checkout cannot keep serving the pre-patch Univer bundle after npm install.
if (patchedBundleCount > 0) {
  await rm(resolve('apps/web/node_modules/.vite'), {
    force: true,
    recursive: true,
  })
}

console.log(
  patchedBundleCount > 0
    ? `Applied instant Univer context-menu submenu switching patch to ${patchedBundleCount} bundle(s) for @univerjs/ui ${expectedUniverUiVersion}.`
    : `Verified instant Univer context-menu submenu switching patch for @univerjs/ui ${expectedUniverUiVersion}.`,
)
