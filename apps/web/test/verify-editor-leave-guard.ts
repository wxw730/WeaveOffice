import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { computed, effectScope, ref, watch } from 'vue'

// Exercise the real composable with controlled browser/router lifecycle hooks.
const source = await readFile(new URL('../src/lib/use-persistence-suspension.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  transformers: { before: [context => file => ts.visitNode(file, function visit(node): ts.VisitResult<ts.Node> {
    if (ts.isImportDeclaration(node)) return undefined
    return ts.visitEachChild(node, visit, context)
  }) as ts.SourceFile] },
}).outputText.replace('export function', 'function').replace(/\nexport \{\};?\s*$/u, '')

function setup(withDraft = true) {
  const dirty = ref(false)
  const messages: string[] = []
  const events = new Set<(event: Event) => void>()
  const unmount: Array<() => void> = []
  let leave!: () => Promise<boolean>
  let updateRoute!: () => Promise<boolean>
  let accept = false
  let discarded = 0, stopped = 0, restarted = 0, reloaded = 0
  const scope = effectScope()
  const guard = scope.run(() => new Function(
    'computed', 'ref', 'watch', 'onBeforeUnmount', 'onBeforeRouteLeave', 'onBeforeRouteUpdate',
    'window', 'idle', 'recovered', 'pendingEdit', `${compiled}; return usePersistenceSuspension(idle, recovered, pendingEdit)`,
  )(
    computed, ref, watch, (cb: () => void) => unmount.push(cb),
    (cb: typeof leave) => { leave = cb }, (cb: typeof updateRoute) => { updateRoute = cb },
    {
      addEventListener(_name: string, listener: (event: Event) => void) { events.add(listener) },
      removeEventListener(_name: string, listener: (event: Event) => void) { events.delete(listener) },
      confirm(message: string) { messages.push(message); return accept },
    },
    { stop() { stopped++ }, restart() { restarted++ } }, () => { reloaded++ },
    withDraft ? { hasChanges: () => dirty.value, async discard() { discarded++; dirty.value = false; return true } } : undefined,
  )) as ReturnType<typeof import('../src/lib/use-persistence-suspension').usePersistenceSuspension>
  return {
    guard, dirty, events, messages,
    leave: () => leave(), updateRoute: () => updateRoute(), accept() { accept = true },
    counts: () => ({ discarded, stopped, restarted, reloaded }),
    dispose() { unmount.forEach(cb => cb()); scope.stop() },
  }
}

{
  const s = setup()
  assert.equal(s.events.size, 0)
  assert.equal(await s.leave(), true)
  s.dirty.value = true
  assert.equal(s.events.size, 1)
  assert.equal(await s.leave(), false)
  assert.equal(s.dirty.value, true)
  assert.equal(s.counts().discarded, 0)
  const event = new Event('beforeunload', { cancelable: true })
  s.events.forEach(listener => listener(event))
  assert.equal(event.defaultPrevented, true)
  s.accept()
  assert.equal(await s.updateRoute(), true)
  assert.equal(s.counts().discarded, 1)
  assert.equal(s.events.size, 0)
  s.dispose()
}
{
  const s = setup()
  s.dirty.value = true
  s.guard.update('paused')
  assert.equal(await s.leave(), false)
  assert.equal(s.messages.length, 1)
  assert.match(s.messages[0]!, /未提交修改/)
  assert.match(s.messages[0]!, /未保存修改/)
  assert.equal(s.counts().stopped, 1)
  s.guard.allowRequiredReload()
  assert.equal(s.events.size, 0)
  assert.equal(await s.leave(), true)
  assert.equal(s.counts().discarded, 0, 'required reload must not commit or replay stale drafts')
  s.guard.reset()
  assert.equal(s.events.size, 1, 'a new document resets the bypass')
  s.dispose()
  assert.equal(s.events.size, 0)
}
{
  const s = setup(false)
  s.guard.update('paused')
  assert.equal(s.events.size, 1)
  assert.equal(await s.leave(), false, 'Word retains its persistence warning')
  s.guard.update('recovering')
  s.guard.update('healthy')
  assert.deepEqual(s.counts(), { discarded: 0, stopped: 2, restarted: 1, reloaded: 1 })
  assert.equal(s.events.size, 0)
  s.dispose()
}
{
  const s = setup()
  s.guard.update('paused')
  s.dirty.value = true
  assert.equal(await s.guard.confirmLeave(), false, 'explicit window exit must use the same guard as router navigation')
  assert.equal(s.counts().discarded, 0)
  s.accept()
  assert.equal(await s.guard.confirmLeave(), true)
  assert.equal(s.counts().discarded, 1)
  assert.match(s.messages[1]!, /未保存修改/)
  s.guard.reset()
  assert.equal(s.events.size, 0, 'confirmed exit removes the stale beforeunload warning before close')
  s.dispose()
}
console.log('Editor leave guard passed: clean/draft, cancel/discard, combined warning, required reload, recovery and cleanup.')
