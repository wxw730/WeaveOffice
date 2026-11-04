import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { ref } from 'vue'

const source = await readFile(new URL('../src/lib/use-detail-window-exit.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  transformers: { before: [context => file => ts.visitNode(file, function visit(node): ts.VisitResult<ts.Node> {
    if (ts.isImportDeclaration(node)) return undefined
    return ts.visitEachChild(node, visit, context)
  }) as ts.SourceFile] },
}).outputText.replace(/^export /gmu, '').replace(/\nexport \{\};?\s*$/u, '')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function setup(options: { iframe?: boolean; closeThrows?: boolean } = {}) {
  const unmount: Array<() => void> = []
  const order: string[] = []
  const errors: unknown[] = []
  const flush = deferred<void>()
  let confirm: () => Promise<boolean> = async () => true
  let reloads = 0
  const target = {
    self: {}, top: {},
    close() { order.push('close'); if (options.closeThrows) throw new Error('WebView refused') },
    location: { reload() { reloads++ } },
  }
  if (!options.iframe) target.top = target.self
  const controller = new Function('ref', 'nextTick', 'onBeforeUnmount', 'window', 'options',
    `${compiled}; return useDetailWindowExit(options)`,
  )(ref, () => { order.push('flush'); return flush.promise }, (cb: () => void) => unmount.push(cb), target, {
    async confirmExit() { order.push('confirm'); return confirm() },
    releaseSession() { order.push('release') },
    onError(error: unknown) { errors.push(error) },
  }) as ReturnType<typeof import('../src/lib/use-detail-window-exit').useDetailWindowExit>
  return {
    controller, order, errors, flush,
    confirm(callback: () => Promise<boolean>) { confirm = callback },
    reloads: () => reloads,
    unmount() { unmount.forEach(callback => callback()) },
  }
}

let cases = 0
async function verify(name: string, run: () => Promise<void>) {
  await run(); cases++; console.log(`PASS ${name}`)
}

await verify('release and render fallback before close; no-op close keeps an inert, reloadable page', async () => {
  const s = setup()
  const first = s.controller.exit()
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(s.controller.exited.value, true)
  assert.equal(s.controller.pending.value, true)
  assert.deepEqual(s.order, ['confirm', 'release', 'flush'])
  s.controller.reenter()
  assert.equal(s.reloads(), 0)
  await s.controller.exit()
  assert.equal(s.order.length, 3, 'repeated click must not confirm or release twice')
  s.flush.resolve(); await first
  assert.deepEqual(s.order, ['confirm', 'release', 'flush', 'close'])
  assert.equal(s.controller.pending.value, false)
  assert.equal(s.controller.exited.value, true)
  await s.controller.exit()
  assert.equal(s.order.length, 4)
  s.controller.reenter()
  assert.equal(s.reloads(), 1)
})

await verify('cancelled leave preserves the editor and allows another attempt', async () => {
  const s = setup()
  s.confirm(async () => false)
  await s.controller.exit()
  assert.equal(s.controller.exited.value, false)
  assert.equal(s.controller.pending.value, false)
  assert.deepEqual(s.order, ['confirm'])
  s.confirm(async () => true)
  s.flush.resolve()
  await s.controller.exit()
  assert.equal(s.controller.exited.value, true)
})

await verify('route/document reset cancels a pending confirmation', async () => {
  const s = setup()
  const answer = deferred<boolean>()
  s.confirm(() => answer.promise)
  const exiting = s.controller.exit()
  s.controller.reset()
  answer.resolve(true); await exiting
  assert.equal(s.controller.exited.value, false)
  assert.equal(s.controller.pending.value, false)
  assert.deepEqual(s.order, ['confirm'])
})

await verify('route reset during unmount flush prevents closing the new document', async () => {
  const s = setup()
  const exiting = s.controller.exit()
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(s.controller.exited.value, true)
  s.controller.reset()
  s.flush.resolve(); await exiting
  assert.equal(s.order.includes('close'), false)
  assert.equal(s.controller.exited.value, false)
})

await verify('view teardown invalidates a late confirmation', async () => {
  const s = setup()
  const answer = deferred<boolean>()
  s.confirm(() => answer.promise)
  const exiting = s.controller.exit()
  s.unmount(); answer.resolve(true); await exiting
  assert.deepEqual(s.order, ['confirm'])
})

await verify('a throwing WebView close still leaves the exited fallback', async () => {
  const s = setup({ closeThrows: true })
  s.flush.resolve(); await s.controller.exit()
  assert.equal(s.controller.exited.value, true)
  assert.deepEqual(s.errors, [])
})

await verify('iframe exit never closes or navigates the host tab', async () => {
  const s = setup({ iframe: true })
  s.flush.resolve(); await s.controller.exit()
  assert.equal(s.controller.exited.value, true)
  assert.equal(s.order.includes('close'), false)
  assert.equal(s.reloads(), 0)
})

await verify('confirmation/discard errors do not release or close the document', async () => {
  const s = setup()
  const error = new Error('discard failed')
  s.confirm(async () => { throw error })
  await s.controller.exit()
  assert.equal(s.controller.exited.value, false)
  assert.equal(s.controller.pending.value, false)
  assert.deepEqual(s.order, ['confirm'])
  assert.deepEqual(s.errors, [error])
})

console.log(`Detail window exit passed: ${cases} cases.`)
