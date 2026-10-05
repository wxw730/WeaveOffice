import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import ts from 'typescript'
import { computed, effectScope, reactive, ref, shallowRef, watch } from 'vue'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}
function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve']
  let reject!: Deferred<T>['reject']
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

// Execute the real SFC setup script with controlled lifecycle/API dependencies.
// Only imports and compiler macros are replaced; tested control flow is unchanged.
async function setup<T>(name: string, dependencies: Record<string, unknown>, exports: string[]) {
  const file = await readFile(new URL(`../src/features/document-versions/${name}.vue`, import.meta.url), 'utf8')
  const script = file.match(/<script setup lang="ts">([\s\S]*?)<\/script>/u)?.[1]
  assert.ok(script)
  const compiled = ts.transpileModule(script, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    transformers: { before: [context => {
      const visit: ts.Visitor = node => {
        if (ts.isImportDeclaration(node)) return undefined
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          if (node.expression.text === 'defineProps') return ts.factory.createIdentifier('__props')
          if (node.expression.text === 'defineEmits') return ts.factory.createIdentifier('__emit')
        }
        if (ts.isPropertyAccessExpression(node) && node.getText() === 'import.meta.env.VITE_ENABLE_E2E_DRIVER') {
          return ts.factory.createStringLiteral('false')
        }
        return ts.visitEachChild(node, visit, context)
      }
      return source => ts.visitNode(source, visit) as ts.SourceFile
    }] },
  }).outputText.replace(/\nexport \{\};?\s*$/u, '')
  const mounted: Array<() => void | Promise<void>> = []
  const unmounted: Array<() => void> = []
  const scope = effectScope()
  const bindings = {
    computed, ref, shallowRef, watch,
    defineAsyncComponent: () => ({}),
    onMounted: (callback: () => void | Promise<void>) => mounted.push(callback),
    onBeforeUnmount: (callback: () => void) => unmounted.push(callback),
    __emit: () => {},
    ...dependencies,
  }
  const state = scope.run(() => new Function(
    ...Object.keys(bindings), `${compiled}\nreturn { ${exports.join(', ')} };`,
  )(...Object.values(bindings))) as T
  return {
    state,
    async mount() { for (const callback of mounted) await callback() },
    unmount() { for (const callback of unmounted) callback(); scope.stop() },
  }
}

interface Version { id: string }
interface Controls {
  saving: { value: boolean }
  drawerVisible: { value: boolean }
  previewVisible: { value: boolean }
  previewLoadingId: { value: string | null }
  previewSnapshot: { value: Uint8Array | null }
  versions: { value: Version[] }
  saveCurrentVersion(): Promise<void>
  preview(version: Version): Promise<void>
}
async function controls() {
  const snapshot = deferred<Uint8Array | null>()
  const download = deferred<Uint8Array>()
  const saved = deferred<Version>()
  const notices: string[] = []
  const requests: Array<{ id: string; snapshot: Uint8Array }> = []
  const signals: AbortSignal[] = []
  let snapshotCalls = 0
  const props = reactive({
    documentId: 'first-document', role: 'owner', disabled: false,
    getSnapshot: () => { snapshotCalls++; return snapshot.promise },
  })
  const instance = await setup<Controls>('DocumentVersionControls', {
    __props: props,
    createDocumentVersion: (id: string, data: Uint8Array) => {
      requests.push({ id, snapshot: data })
      return requests.length === 1 ? saved.promise : Promise.resolve({ id: 'retry' })
    },
    getDocumentVersionSnapshot: (_id: string, _version: string, _token: string | undefined, signal: AbortSignal) => {
      signals.push(signal); return download.promise
    },
    ElMessage: {
      warning: () => notices.push('warning'), success: () => notices.push('success'),
      error: () => notices.push('error'),
    },
    toErrorPresentation: () => ({ message: 'test failure' }),
    window: { addEventListener() {}, removeEventListener() {} },
  }, ['saving', 'versions', 'drawerVisible', 'previewVisible', 'previewLoadingId', 'previewSnapshot', 'saveCurrentVersion', 'preview'])
  return { ...instance, props, snapshot, download, saved, notices, requests, signals, snapshotCalls: () => snapshotCalls }
}

let cases = 0
async function verify(name: string, run: () => Promise<void>) {
  await run(); cases++; console.log(`PASS ${name}`)
}

await verify('AUD-16: lock spans editing commit, snapshot and POST; repeats are ignored', async () => {
  const test = await controls()
  try {
    const first = test.state.saveCurrentVersion()
    assert.equal(test.state.saving.value, true)
    await Promise.all(Array.from({ length: 20 }, () => test.state.saveCurrentVersion()))
    assert.equal(test.snapshotCalls(), 1)
    assert.equal(test.requests.length, 0)
    const data = new Uint8Array([1, 2, 3])
    test.snapshot.resolve(data)
    await Promise.resolve()
    assert.equal(test.requests.length, 1)
    assert.equal(test.requests[0]?.snapshot, data)
    assert.equal(test.state.saving.value, true)
    await test.state.saveCurrentVersion()
    assert.equal(test.snapshotCalls(), 1)
    test.saved.resolve({ id: 'new-version' }); await first
    assert.equal(test.state.saving.value, false)
    assert.deepEqual(test.state.versions.value, [{ id: 'new-version' }])
    assert.deepEqual(test.notices, ['success'])
  } finally { test.unmount() }
})

for (const failure of ['snapshot', 'post', 'null'] as const) {
  await verify(`AUD-16: ${failure} failure is reported, unlocks and allows manual retry`, async () => {
    const test = await controls()
    try {
      const pending = test.state.saveCurrentVersion()
      if (failure === 'snapshot') test.snapshot.reject(new Error('commit failed'))
      else {
        test.snapshot.resolve(failure === 'null' ? null : new Uint8Array([1]))
        if (failure === 'post') { await Promise.resolve(); test.saved.reject(new Error('storage failed')) }
      }
      await pending
      assert.equal(test.state.saving.value, false)
      assert.deepEqual(test.notices, [failure === 'null' ? 'warning' : 'error'])
      assert.equal(test.requests.length, failure === 'post' ? 1 : 0)
      test.props.getSnapshot = () => Promise.resolve(new Uint8Array([2]))
      if (failure !== 'post') test.saved.resolve({ id: 'retry' })
      await test.state.saveCurrentVersion()
      assert.equal(test.state.saving.value, false)
      assert.equal(test.requests.length, failure === 'post' ? 2 : 1)
      assert.equal(test.notices.at(-1), 'success')
    } finally { test.unmount() }
  })
}

for (const transition of ['unmount', 'document', 'disabled', 'viewer', 'preview'] as const) {
  await verify(`AUD-16: ${transition} during snapshot prevents obsolete save`, async () => {
    const test = await controls()
    try {
      const pending = test.state.saveCurrentVersion()
      if (transition === 'unmount') test.unmount()
      if (transition === 'document') test.props.documentId = 'different-document'
      if (transition === 'disabled') test.props.disabled = true
      if (transition === 'viewer') test.props.role = 'viewer'
      if (transition === 'preview') test.state.previewSnapshot.value = new Uint8Array([9])
      test.snapshot.resolve(new Uint8Array([1])); await pending
      assert.equal(test.requests.length, 0)
      assert.equal(test.state.saving.value, false)
      assert.deepEqual(test.notices, [])
    } finally { if (transition !== 'unmount') test.unmount() }
  })
}

await verify('AUD-16: already dispatched save may finish, but cannot update an unmounted UI', async () => {
  const test = await controls()
  const pending = test.state.saveCurrentVersion()
  test.snapshot.resolve(new Uint8Array([1])); await Promise.resolve()
  assert.equal(test.requests.length, 1)
  test.unmount(); test.saved.resolve({ id: 'completed-after-leave' }); await pending
  assert.deepEqual(test.state.versions.value, [])
  assert.deepEqual(test.notices, [])
  assert.equal(test.state.saving.value, false)
})

for (const transition of ['drawer', 'dialog', 'unmount', 'document'] as const) {
  await verify(`AUD-14: ${transition} while downloading ignores the late snapshot`, async () => {
    const test = await controls()
    try {
      test.state.drawerVisible.value = true
      const pending = test.state.preview({ id: 'old' })
      assert.equal(test.signals[0]?.aborted, false)
      if (transition === 'drawer') test.state.drawerVisible.value = false
      if (transition === 'dialog') test.state.previewVisible.value = false
      if (transition === 'unmount') test.unmount()
      if (transition === 'document') test.props.documentId = 'different-document'
      assert.equal(test.signals[0]?.aborted, true)
      test.download.resolve(new Uint8Array([1])); await pending
      assert.equal(test.state.previewSnapshot.value, null)
      assert.equal(test.state.previewLoadingId.value, null)
      assert.deepEqual(test.notices, [])
    } finally { if (transition !== 'unmount') test.unmount() }
  })
}

await verify('AUD-14: canceled old download cannot clear the newer preview request', async () => {
  const test = await controls()
  try {
    test.state.drawerVisible.value = true
    const old = test.state.preview({ id: 'old' })
    test.state.drawerVisible.value = false
    test.state.drawerVisible.value = true
    const newer = test.state.preview({ id: 'new' })
    assert.equal(test.state.previewLoadingId.value, 'new')
    test.download.resolve(new Uint8Array([1])); await Promise.all([old, newer])
    assert.deepEqual(test.state.previewSnapshot.value, new Uint8Array([1]))
    assert.equal(test.signals[0]?.aborted, true)
    assert.equal(test.signals[1]?.aborted, false)
    assert.deepEqual(test.notices, [])
  } finally { test.unmount() }
})

for (const canceled of [false, true]) {
  await verify(`AUD-14: download rejection ${canceled ? 'after cancellation is quiet' : 'shows the real failure'}`, async () => {
    const test = await controls()
    try {
      test.state.drawerVisible.value = true
      const pending = test.state.preview({ id: 'version' })
      if (canceled) test.state.drawerVisible.value = false
      test.download.reject(new Error('download failed')); await pending
      assert.deepEqual(test.notices, canceled ? [] : ['error'])
      assert.equal(test.state.previewLoadingId.value, null)
    } finally { test.unmount() }
  })
}

interface Viewer {
  container: { value: object | null }
  error: { value: boolean }
}
for (const kind of ['Spreadsheet', 'Document'] as const) {
  for (const scenario of ['ready', 'late', 'abort', 'failure', 'invalid-snapshot', 'uninitialized'] as const) {
    await verify(`AUD-14: ${kind} preview ${scenario} releases exactly its owned resources`, async () => {
      const events: string[] = []
      const creation = deferred<{ dispose(): void; testDriver: object }>()
      let signal: AbortSignal | undefined
      const model = {
        isInitialized: () => scenario !== 'uninitialized',
        toWorkbookData: () => ({}), toDocumentData: () => ({}),
        destroy: () => { events.push('destroy-model'); events.push('destroy-doc') },
      }
      const factory = (_host: object, _data: object, options: { signal: AbortSignal }) => {
        signal = options.signal; return creation.promise
      }
      const instance = await setup<Viewer>(`${kind}VersionViewer`, {
        __props: { snapshot: new Uint8Array([1]), documentId: 'preview', role: 'owner' },
        Y: {
          Doc: class { destroy() { events.push('destroy-doc') } },
          applyUpdate: () => { if (scenario === 'invalid-snapshot') throw new Error('invalid snapshot') },
        },
        createLocalCollaborativeWorkbook: () => model,
        createLocalCollaborativeDocument: () => model,
        createBlankDocument: () => ({}),
        createStandaloneSpreadsheet: factory, createStandaloneDocument: factory,
        window: {}, console: { error: () => events.push('error') },
      }, ['container', 'error'])
      instance.state.container.value = {}
      const mount = instance.mount()
      if (scenario === 'late' || scenario === 'abort') {
        instance.unmount()
        assert.equal(signal?.aborted, true)
        assert.deepEqual(events, []) // The in-flight factory still owns access to the model.
      }
      if (scenario === 'failure' || scenario === 'abort') creation.reject(new Error('creation failed'))
      else if (scenario !== 'invalid-snapshot' && scenario !== 'uninitialized') {
        creation.resolve({ dispose: () => events.push('dispose-session'), testDriver: {} })
      }
      await mount
      if (scenario !== 'late' && scenario !== 'abort') instance.unmount()
      assert.equal(events.filter(value => value === 'destroy-doc').length, 1)
      assert.equal(events.filter(value => value === 'destroy-model').length, scenario === 'invalid-snapshot' ? 0 : 1)
      assert.equal(events.filter(value => value === 'dispose-session').length, ['ready', 'late'].includes(scenario) ? 1 : 0)
      assert.equal(events.filter(value => value === 'error').length, ['failure', 'invalid-snapshot', 'uninitialized'].includes(scenario) ? 1 : 0)
      if (scenario === 'ready' || scenario === 'late') {
        assert.deepEqual(events, ['dispose-session', 'destroy-model', 'destroy-doc'])
      }
    })
  }
}

console.log(`Version control and preview lifecycle verification passed: ${cases} cases.`)
