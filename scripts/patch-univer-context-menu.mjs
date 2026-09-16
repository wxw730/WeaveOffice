import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const univerUiBundlePaths = [
  'node_modules/@univerjs/ui/lib/es/index.js',
  'node_modules/@univerjs/ui/lib/index.js',
  'node_modules/@univerjs/ui/lib/cjs/index.js',
]
const contextMenuStart = 'function ContextMenuMenuItem(props) {'
const contextMenuEnd = 'function useContextGroupHiddenStates'
const stalePositionResetPattern =
  /^(\t+)setSubmenuPositionReady\(false\);\n\1setSubmenuVisible\(true\);/gm
const guardedPositionResetPattern =
  /^(\t+)if \(!submenuVisible\) setSubmenuPositionReady\(false\);\n\1setSubmenuVisible\(true\);/gm
const submenuOpenPattern = /^(\t+)setSubmenuVisible\(true\);/gm
const delayedSubmenuClosePattern =
  /(\tconst scheduleSubmenuClose = [^\n]+\n)\t\tclearSubmenuCloseTimer\(\);\n\t\tsubmenuCloseTimerRef\.current = setTimeout\(\(\) => \{\n\t\t\tsubmenuCloseTimerRef\.current = null;\n\t\t\tsetSubmenuVisible\(false\);\n\t\t\}, 500\);(\n\t\}, \[clearSubmenuCloseTimer\]\);)/g
const immediateSubmenuClosePattern =
  /\tconst scheduleSubmenuClose = [^\n]+\n\t\tclearSubmenuCloseTimer\(\);\n\t\tsetSubmenuVisible\(false\);\n\t\}, \[clearSubmenuCloseTimer\]\);/g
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
  const staleResetCount = [
    ...contextMenuSection.matchAll(stalePositionResetPattern),
  ].length
  const guardedResetCount = [
    ...contextMenuSection.matchAll(guardedPositionResetPattern),
  ].length
  const submenuOpenCount = [
    ...contextMenuSection.matchAll(submenuOpenPattern),
  ].length

  const positionResetCount = staleResetCount + guardedResetCount
  if (
    submenuOpenCount !== 2 ||
    (positionResetCount !== 0 && positionResetCount !== 2)
  ) {
    throw new Error(
      `Unexpected Univer context-menu source in ${bundlePath}: expected two submenu position resets.`,
    )
  }

  let patchedContextMenuSection = contextMenuSection
    .replace(
      stalePositionResetPattern,
      (_match, indentation) => `${indentation}setSubmenuVisible(true);`,
    )
    .replace(
      guardedPositionResetPattern,
      (_match, indentation) => `${indentation}setSubmenuVisible(true);`,
    )

  const delayedCloseCount = [
    ...patchedContextMenuSection.matchAll(delayedSubmenuClosePattern),
  ].length
  const immediateCloseCount = [
    ...patchedContextMenuSection.matchAll(immediateSubmenuClosePattern),
  ].length
  if (delayedCloseCount === 1 && immediateCloseCount === 0) {
    patchedContextMenuSection = patchedContextMenuSection.replace(
      delayedSubmenuClosePattern,
      '$1\t\tclearSubmenuCloseTimer();\n\t\tsetSubmenuVisible(false);$2',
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
    ? `Applied instant Univer context-menu submenu switching patch to ${patchedBundleCount} bundle(s) for @univerjs/ui 0.25.1.`
    : 'Verified instant Univer context-menu submenu switching patch for @univerjs/ui 0.25.1.',
)
