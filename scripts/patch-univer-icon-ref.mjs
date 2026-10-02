import { readFile, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'

// @univerjs/icons 1.43.1 reads ref from props (React 19), although its peer
// range and Univer 1.0.3 also support React 18. Forward the same SVG ref using
// the React 18/19-compatible API; leave SVG rendering and effects untouched.
const expectedIconsVersion = '1.43.1'
const originalSignature = 'function IconBase({ ref, ...props }) {'
const originalEnd = '\n}\n/**\n* use react createElement to render an IconElement with other props'
const patchedEnd = '\n});\n/**\n* use react createElement to render an IconElement with other props'
const bundles = [
  {
    path: 'node_modules/@univerjs/icons/dist/esm/base.js',
    originalImport: 'import { createElement, useId, useImperativeHandle, useLayoutEffect, useRef } from "react";',
    patchedImport: 'import { createElement, forwardRef, useId, useImperativeHandle, useLayoutEffect, useRef } from "react";',
    signature: 'const IconBase = forwardRef(function IconBase(props, ref) {',
  },
  {
    path: 'node_modules/@univerjs/icons/dist/cjs/base.cjs',
    originalImport: 'let react = require("react");',
    patchedImport: 'let react = require("react");',
    signature: 'const IconBase = (0, react.forwardRef)(function IconBase(props, ref) {',
  },
]

const packageJson = JSON.parse(await readFile(resolve('node_modules/@univerjs/icons/package.json'), 'utf8'))
if (packageJson.version !== expectedIconsVersion) {
  throw new Error(`Unsupported @univerjs/icons version ${packageJson.version}; expected ${expectedIconsVersion}. Review the icon ref patch before upgrading.`)
}

function count(source, text) {
  return source.split(text).length - 1
}

// Validate both entry points before writing either, and allow repeat installs.
const changes = await Promise.all(bundles.map(async bundle => {
  const path = resolve(bundle.path)
  const source = await readFile(path, 'utf8')
  if (count(source, bundle.signature) === 1 && count(source, patchedEnd) === 1 &&
      count(source, bundle.patchedImport) === 1 && count(source, originalSignature) === 0 &&
      count(source, originalEnd) === 0) return null
  if (count(source, originalSignature) !== 1 || count(source, originalEnd) !== 1 ||
      count(source, bundle.originalImport) !== 1 || count(source, bundle.signature) !== 0) {
    throw new Error(`Unexpected Univer IconBase source in ${bundle.path}; review the ref patch.`)
  }
  return {
    path,
    source: source.replace(bundle.originalImport, bundle.patchedImport)
      .replace(originalSignature, bundle.signature).replace(originalEnd, patchedEnd),
  }
}))
const pending = changes.filter(change => change !== null)
for (const change of pending) await writeFile(change.path, change.source)

// Only generated dependency optimizer caches; no document/user data removed.
if (pending.length > 0) {
  for (const cachePath of ['node_modules/.vite', 'apps/web/node_modules/.vite']) {
    await rm(resolve(cachePath), { recursive: true, force: true })
  }
}
console.log(`${pending.length > 0 ? 'Applied' : 'Verified'} React-compatible Univer icon ref patch for @univerjs/icons ${expectedIconsVersion} (${pending.length} changed entry points).`)
