import { spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const group = process.argv[2] ?? 'model'
const groups = {
  model: [
    'verify:univer-installation', 'verify:univer-patches', 'verify:model',
    'verify:document-model', 'verify:worksheet', 'verify:dimension-moves',
    'verify:lifecycle', 'verify:spreadsheet-import', 'verify:spreadsheet-export',
    'verify:spreadsheet-dates', 'verify:document-import', 'verify:document-export',
    'verify:document-lists', 'verify:spreadsheet-readonly-copy',
    'verify:spreadsheet-permission-selection', 'verify:spreadsheet-performance',
    'verify:editor-caches', 'verify:editor-queue-optimization',
    'verify:version-controls', 'verify:files', 'verify:api',
    'verify:collaboration', 'verify:collaboration-metrics', 'verify:persistence',
    'verify:snapshot-migration', 'verify:access-refresh', 'verify:conversion',
    'verify:compaction', 'verify:object-storage-timeouts', 'verify:document-session-safety',
    'verify:wps-cell-images', 'verify:gdt-token', 'verify:gdt-login',
    'verify:session-authentication', 'verify:document-images', 'verify:export-client',
    'verify:spreadsheet-edit-lock', 'verify:spreadsheet-drawing-lifecycle', 'verify:host-root',
  ],
  integration: [
    'verify:database', 'verify:documents', 'verify:shares', 'verify:no-foreign-keys',
    'verify:files:integration', 'verify:document-versions', 'verify:imports',
    'verify:authentication', 'verify:mysql-persistence', 'verify:document-member-batch',
    'verify:object-storage',
    'verify:gdt-login:integration', 'verify:host-login', 'verify:session-row-count',
    'verify:document-images:integration', 'verify:host-home',
  ],
}
if (!Object.hasOwn(groups, group)) throw new Error('Use model or integration.')
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const output = path.join(root, 'test-results', `univer-${manifest.dependencies['@univerjs/core']}`, group)
await mkdir(output, { recursive: true })
const results = []
for (const script of groups[group]) {
  const started = Date.now()
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  let stdout = '', stderr = ''
  console.log(`RUN ${script}`)
  const code = await new Promise((resolve, reject) => {
    const child = spawn(npm, ['run', script], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    child.once('error', reject)
    child.once('close', code => resolve(code))
  })
  await writeFile(path.join(output, `${script.replaceAll(':', '-')}.log`), stdout + stderr)
  const result = { script, code, elapsedMs: Date.now() - started }
  results.push(result)
  console.log(`${code === 0 ? 'PASS' : 'FAIL'} ${script} (${result.elapsedMs}ms)`)
  if (code !== 0) console.log((stdout + stderr).slice(-4000))
  await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2))
}
console.log(`${group}: ${results.filter(result => result.code === 0).length}/${results.length} passed.`)
if (results.some(result => result.code !== 0)) process.exitCode = 1
