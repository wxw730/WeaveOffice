import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { computed, ref } from 'vue'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
}
function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve']
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}
interface Editor {
  testDriver: object
  handleKeyboardShortcut(event: KeyboardEvent): void
  setEditingPaused(paused: boolean): Promise<void>
  dispose(): void
}
interface Collaboration {
  awareness: { subscribe(listener: () => void): () => void }
  collaborativeDocument: { toDocumentData(initial: object): object }
  destroy(): void
}
interface State {
  container: { value: HTMLElement | null }
  initialized: { value: boolean }
  composing: { value: boolean }
  editingPaused: { value: boolean }
  errorPresentation: { value: { title: string; message: string } | null }
  handleKeyboardShortcut(event: KeyboardEvent): void
}

const file = await readFile(new URL('../src/features/collaborative-document/components/StandaloneDocument.vue', import.meta.url), 'utf8')
const script = file.match(/<script setup lang="ts">([\s\S]*?)<\/script>/u)?.[1]
assert.ok(script)
// Run the actual component control flow, replacing only imports/compiler macros.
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

function setup() {
  const events: string[] = []
  let mounted!: () => Promise<void>
  let unmounted!: () => void
  let signal!: AbortSignal
  let metadataError!: (error: Error) => void
  const props = { documentId: 'safety-test', documentTitle: 'test', collaborationGeneration: 1, readOnly: false }
  const collaboration: Collaboration = {
    awareness: { subscribe() { events.push('subscribe'); return () => { events.push('unsubscribe') } } },
    collaborativeDocument: { toDocumentData(initial) { return initial } },
    destroy() { events.push('destroy') },
  }
  const editor: Editor = {
    testDriver: {},
    handleKeyboardShortcut() { events.push('shortcut') },
    async setEditingPaused() { events.push('pause') },
    dispose() { events.push('dispose-editor') },
  }
  let createCollaboration: () => Promise<Collaboration> = async () => collaboration
  let createEditor: () => Promise<Editor> = async () => editor
  const dependencies = {
    ref, computed, __props: props, __emit: () => {}, defineExpose: () => {},
    onMounted: (callback: () => Promise<void>) => { mounted = callback },
    onBeforeUnmount: (callback: () => void) => { unmounted = callback },
    window: { addEventListener() { events.push('listen') }, removeEventListener() { events.push('unlisten') } },
    console: { warn() { events.push('cleanup-warning') } },
    createBlankDocument: () => ({}), reloadForCollaborationAccessChange() {},
    createWebsocketDocumentSession: (options: { signal: AbortSignal; onPersistenceStatus(status: string): void }) => {
      signal = options.signal
      return createCollaboration()
    },
    createStandaloneDocument: (_container: unknown, _data: unknown, options: { onMetadataError(error: Error): void }) => {
      metadataError = options.onMetadataError
      return createEditor()
    },
    toErrorPresentation: (error: Error, defaults: { title: string }) => ({ title: defaults.title, message: error.message }),
  }
  const state = new Function(...Object.keys(dependencies), `${compiled}\nreturn { container, initialized, composing, editingPaused, errorPresentation, handleKeyboardShortcut };`)(...Object.values(dependencies)) as State
  state.container.value = {} as HTMLElement
  return {
    state, props, events, collaboration, editor,
    mount: () => mounted(), unmount: () => unmounted(), signal: () => signal,
    metadataError: (error: Error) => metadataError(error),
    setCreateCollaboration: (factory: () => Promise<Collaboration>) => { createCollaboration = factory },
    setCreateEditor: (factory: () => Promise<Editor>) => { createEditor = factory },
  }
}

const count = (events: string[], event: string) => events.filter(value => value === event).length

{
  const t = setup()
  t.setCreateEditor(async () => { throw new Error('native initialization failed') })
  await t.mount()
  assert.equal(t.state.errorPresentation.value?.message, 'native initialization failed')
  assert.equal(t.state.initialized.value, false)
  assert.equal(t.signal().aborted, true)
  assert.equal(count(t.events, 'unsubscribe'), 1)
  assert.equal(count(t.events, 'destroy'), 1)
  assert.equal(count(t.events, 'unlisten'), 1)
  t.unmount()
  assert.equal(count(t.events, 'destroy'), 1)
}
{
  const t = setup()
  t.setCreateCollaboration(async () => { throw new Error('initial sync failed') })
  await t.mount()
  assert.equal(t.state.errorPresentation.value?.message, 'initial sync failed')
  assert.equal(t.signal().aborted, true)
  assert.equal(count(t.events, 'subscribe'), 0)
  assert.equal(count(t.events, 'unlisten'), 1)
  t.unmount()
}
{
  const t = setup()
  t.setCreateEditor(async () => { throw new DOMException('canceled', 'AbortError') })
  await t.mount()
  assert.equal(t.state.errorPresentation.value, null)
  assert.equal(count(t.events, 'destroy'), 1)
  t.unmount()
}
for (const stage of ['collaboration', 'editor'] as const) {
  const t = setup()
  const pending = deferred<Collaboration | Editor>()
  if (stage === 'collaboration') t.setCreateCollaboration(async () => await pending.promise as Collaboration)
  else t.setCreateEditor(async () => await pending.promise as Editor)
  const mounted = t.mount()
  await Promise.resolve(); await Promise.resolve()
  t.unmount()
  pending.resolve(stage === 'collaboration' ? t.collaboration : t.editor)
  await mounted
  assert.equal(t.state.initialized.value, false)
  assert.equal(t.state.errorPresentation.value, null)
  assert.equal(count(t.events, 'destroy'), 1)
  if (stage === 'editor') {
    assert.equal(count(t.events, 'dispose-editor'), 1)
    assert.equal(count(t.events, 'unsubscribe'), 1)
  }
}
{
  const t = setup()
  t.state.editingPaused.value = true
  t.editor.setEditingPaused = async () => { throw new Error('permission initialization failed') }
  t.editor.dispose = () => { t.events.push('dispose-editor'); throw new Error('cleanup failed') }
  await t.mount()
  assert.equal(t.state.errorPresentation.value?.message, 'permission initialization failed')
  assert.equal(count(t.events, 'destroy'), 1)
  assert.equal(count(t.events, 'cleanup-warning'), 1)
  t.unmount()
  assert.equal(count(t.events, 'dispose-editor'), 1)
}
{
  const t = setup()
  await t.mount()
  assert.equal(t.state.initialized.value, true)
  t.state.handleKeyboardShortcut({} as KeyboardEvent)
  assert.equal(count(t.events, 'shortcut'), 1)
  t.state.composing.value = true
  t.state.handleKeyboardShortcut({} as KeyboardEvent)
  t.state.composing.value = false
  t.props.readOnly = true
  t.state.handleKeyboardShortcut({} as KeyboardEvent)
  t.props.readOnly = false
  t.metadataError(new Error('runtime metadata failed'))
  assert.equal(t.state.editingPaused.value, true)
  t.state.handleKeyboardShortcut({} as KeyboardEvent)
  assert.equal(count(t.events, 'shortcut'), 1)
  assert.equal(count(t.events, 'destroy'), 0)
  assert.equal(t.signal().aborted, false)
  t.unmount()
  assert.equal(count(t.events, 'destroy'), 1)
}
console.log('Document session safety passed: 7 lifecycle/shortcut cases; failure cleanup, late results, idempotency and runtime draft retention.')
