import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const expectedUniverCoreVersion = '1.2.0'
const univerCoreBundlePaths = [
  'node_modules/@univerjs/core/lib/es/index.js',
  'node_modules/@univerjs/core/lib/index.js',
  'node_modules/@univerjs/core/lib/cjs/index.js',
]
const inheritedStyleLine = '\t\tlet changedInheritedNoteStyles = false;'
const patchedStateLines = `${inheritedStyleLine}\n\t\tlet changedHeaderFooterSegments = false;`
const inheritedStyleCheck =
  '\t\t\tif (path[0] === "styles" || path[0] === "documentStyle") changedInheritedNoteStyles = true;'
const patchedPathChecks = `${inheritedStyleCheck}\n\t\t\tif (path[0] === "headers" || path[0] === "footers") changedHeaderFooterSegments = true;`
const brokenHeaderFooterCheck =
  '\t\tif (actions === null || actions === void 0 ? void 0 : actions.some((a) => Array.isArray(a) && ((a === null || a === void 0 ? void 0 : a[0]) === "headers" || (a === null || a === void 0 ? void 0 : a[0]) === "footers"))) {'
const patchedHeaderFooterCheck =
  '\t\tif (changedHeaderFooterSegments) {'

const packageJson = JSON.parse(
  await readFile(resolve('node_modules/@univerjs/core/package.json'), 'utf8'),
)
if (packageJson.version !== expectedUniverCoreVersion) {
  throw new Error(
    `Unsupported @univerjs/core version ${packageJson.version}; expected ${expectedUniverCoreVersion}. Review the document segment model patch before upgrading Univer.`,
  )
}

let patchedBundleCount = 0

for (const bundlePath of univerCoreBundlePaths) {
  const absolutePath = resolve(bundlePath)
  const source = await readFile(absolutePath, 'utf8')
  const isAlreadyPatched =
    source.includes(patchedStateLines) &&
    source.includes(patchedPathChecks) &&
    source.includes(patchedHeaderFooterCheck)
  if (isAlreadyPatched) continue

  if (
    !source.includes(inheritedStyleLine) ||
    !source.includes(inheritedStyleCheck) ||
    !source.includes(brokenHeaderFooterCheck)
  ) {
    throw new Error(
      `Unable to locate the Univer document header/footer model refresh implementation in ${bundlePath}.`,
    )
  }

  const patchedSource = source
    .replace(inheritedStyleLine, patchedStateLines)
    .replace(inheritedStyleCheck, patchedPathChecks)
    .replace(brokenHeaderFooterCheck, patchedHeaderFooterCheck)
  await writeFile(absolutePath, patchedSource)
  patchedBundleCount += 1
}

if (patchedBundleCount > 0) {
  await Promise.all(
    ['node_modules/.vite', 'apps/web/node_modules/.vite'].map((cachePath) =>
      rm(resolve(cachePath), {
        force: true,
        recursive: true,
      }),
    ),
  )
}

console.log(
  patchedBundleCount > 0
    ? `Applied Univer document header/footer segment model refresh patch to ${patchedBundleCount} bundle(s) for @univerjs/core ${expectedUniverCoreVersion}.`
    : `Verified Univer document header/footer segment model refresh patch for @univerjs/core ${expectedUniverCoreVersion}.`,
)
