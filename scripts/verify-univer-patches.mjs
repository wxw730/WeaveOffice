import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stage = await mkdtemp(path.join(tmpdir(), 'weaveoffice-patch-verification-'))
const bundles = ['lib/es/index.js', 'lib/index.js', 'lib/cjs/index.js']
const packages = ['core', 'ui', 'icons', 'sheets-drawing', 'sheets-drawing-ui', 'docs-ui', 'sheets-ui']
const scripts = [
  ['patch-univer-context-menu.mjs', 'ui', 'lib/es/index.js', 'const scheduleSubmenuClose'],
  ['patch-univer-document-segment-models.mjs', 'core', 'lib/es/index.js', 'let changedHeaderFooterSegments = false;'],
  ['patch-univer-icon-ref.mjs', 'icons', 'dist/esm/base.js', 'forwardRef(function IconBase'],
  ['patch-univer-sheet-image-size.mjs', 'sheets-drawing-ui', 'lib/es/index.js', '// CebOffice: initialization must honor Position image pixel size.'],
  ['patch-univer-1.0.4-ui-scope.mjs', 'docs-ui', 'lib/es/index.js', '// CebOffice: keep the existing header/footer menu without the new fields tab.'],
]
const copied = []
const fingerprint = async () => {
  const hash = createHash('sha256')
  for (const relative of copied) hash.update(relative).update(await readFile(path.join(stage, relative)))
  return hash.digest('hex')
}
const run = (script) => spawnSync(process.execPath, [path.join(root, 'scripts', script)], {
  cwd: stage, encoding: 'utf8', timeout: 30_000,
})

try {
  // Copy only relevant files into a disposable workspace. Never corrupt or
  // rewrite the application's installed dependencies during negative tests.
  for (const name of packages) {
    const files = name === 'icons'
      ? ['package.json', 'dist/esm/base.js', 'dist/cjs/base.cjs']
      : ['package.json', ...bundles]
    for (const file of files) {
      const relative = `node_modules/@univerjs/${name}/${file}`
      await mkdir(path.dirname(path.join(stage, relative)), { recursive: true })
      await cp(path.join(root, relative), path.join(stage, relative))
      copied.push(relative)
    }
  }
  const installed = await fingerprint()
  for (const [script] of scripts) {
    const result = run(script)
    assert.equal(result.status, 0, `${script}: ${result.stderr}`)
  }
  assert.equal(await fingerprint(), installed, 'Repeated patch execution must not change installed bundles')

  for (const [script, name, bundle, marker] of scripts) {
    const manifestPath = path.join(stage, `node_modules/@univerjs/${name}/package.json`)
    const originalManifest = await readFile(manifestPath, 'utf8')
    await writeFile(manifestPath, JSON.stringify({ ...JSON.parse(originalManifest), version: '999.0.0' }))
    const beforeVersionFailure = await fingerprint()
    assert.notEqual(run(script).status, 0, `${script} must reject an unsupported version`)
    assert.equal(await fingerprint(), beforeVersionFailure, `${script} modified files on a version mismatch`)
    await writeFile(manifestPath, originalManifest)

    const bundlePath = path.join(stage, `node_modules/@univerjs/${name}/${bundle}`)
    const originalBundle = await readFile(bundlePath, 'utf8')
    assert.ok(originalBundle.includes(marker), `${script}: missing test marker`)
    await writeFile(bundlePath, originalBundle.replace(marker, 'unexpected-source-for-negative-test'))
    const beforeSourceFailure = await fingerprint()
    assert.notEqual(run(script).status, 0, `${script} must reject an unexpected source`)
    assert.equal(await fingerprint(), beforeSourceFailure, `${script} modified files on a source mismatch`)
    await writeFile(bundlePath, originalBundle)
    console.log(`PASS ${script}: repeat-safe, version guard, source guard, no writes after rejection`)
  }
  assert.equal(await fingerprint(), installed)
} finally {
  // Only the exact mkdtemp directory created above; no repository/cache/data.
  await rm(stage, { recursive: true, force: true })
}
