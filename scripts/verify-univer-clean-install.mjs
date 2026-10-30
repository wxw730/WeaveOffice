import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stage = await mkdtemp(path.join(tmpdir(), 'weaveoffice-clean-install-'))
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const output = path.join(root, 'test-results', `univer-${manifest.dependencies['@univerjs/core']}`)
await mkdir(output, { recursive: true })
let log = ''
async function run(command, args) {
  log += `\nRUN ${command} ${args.join(' ')}\n`
  const code = await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: stage, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log += data; process.stdout.write(data) })
    child.once('error', reject)
    child.once('close', resolve)
  })
  assert.equal(code, 0, `${command} ${args.join(' ')} failed; see clean-install.log`)
}
try {
  for (const name of ['package.json', 'package-lock.json', 'scripts']) await cp(path.join(root, name), path.join(stage, name), { recursive: true })
  // Only workspace manifests and verification inputs. Never copy .env, user
  // files, object storage or the current installed dependency tree.
  for (const group of ['apps', 'packages']) {
    for (const entry of await readdir(path.join(root, group), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const directory = path.join(stage, group, entry.name)
      await mkdir(directory, { recursive: true })
      await cp(path.join(root, group, entry.name, 'package.json'), path.join(directory, 'package.json'))
    }
  }
  await mkdir(path.join(stage, 'docs'))
  await cp(path.join(root, 'docs/univer-collaboration-capability-matrix.md'), path.join(stage, 'docs/univer-collaboration-capability-matrix.md'))
  await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'])
  for (const script of ['verify-univer-installation.mjs', 'verify-univer-patches.mjs', 'verify-univer-icon-ref.mjs', 'verify-univer-capability-inventory.mjs']) {
    await run(process.execPath, [`scripts/${script}`])
  }
  console.log('Clean install and all native patch gates passed.')
} finally {
  await writeFile(path.join(output, 'clean-install.log'), log)
  // Exact mkdtemp directory owned by this test, not a user/workspace directory.
  await rm(stage, { recursive: true, force: true })
}
