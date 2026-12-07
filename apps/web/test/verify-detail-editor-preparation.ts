import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import type { DocumentAccess } from '../src/features/auth/auth-client.js'
import { EditorResourceLoadError, prepareDetailEditor } from '../src/lib/prepare-detail-editor.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const access: DocumentAccess = {
  document: { id: 'doc', type: 'spreadsheet', title: 'test', collaborationGeneration: 7 },
  role: 'viewer', user: { userId: 'employee', userName: '测试' },
}
let count = 0
const unhandled: unknown[] = []
const onUnhandled = (error: unknown) => unhandled.push(error)
process.on('unhandledRejection', onUnhandled)
try {
  for (const first of ['access', 'editor'] as const) {
    const permission = deferred<DocumentAccess>(), resource = deferred<string>()
    const calls: string[] = []
    let time = 0, finished = false
    const result = prepareDetailEditor({
      loadAccess: async () => { calls.push('access'); return permission.promise },
      loadEditor: async () => { calls.push('editor'); return resource.promise },
      expectedType: 'spreadsheet', signal: new AbortController().signal, now: () => time,
    }).then(value => { finished = true; return value })
    await setImmediate()
    assert.deepEqual(calls, ['access', 'editor'])
    time = 10
    if (first === 'access') permission.resolve(access)
    else resource.resolve('module')
    await setImmediate()
    assert.equal(finished, false)
    time = 20
    if (first === 'access') resource.resolve('module')
    else permission.resolve(access)
    const prepared = await result
    assert.equal(prepared.access, access)
    assert.equal(prepared.editor, 'module')
    assert.deepEqual(prepared.timing, {
      startedAt: 0, documentAccessMs: first === 'access' ? 10 : 20,
      editorResourcesMs: first === 'editor' ? 10 : 20, totalMs: 20,
    })
    count++
  }
  // Denial and wrong-type routing must not wait for (or expose) editor resources.
  for (const resourceFailsFirst of [false, true]) {
    const denied = new Error('403'), permission = deferred<DocumentAccess>(), resource = deferred<string>()
    const result = prepareDetailEditor({
      loadAccess: () => permission.promise, loadEditor: () => resource.promise,
      expectedType: 'spreadsheet', signal: new AbortController().signal,
    })
    const rejected = assert.rejects(result, error => error === denied)
    if (resourceFailsFirst) resource.reject(new Error('chunk failed'))
    await setImmediate()
    permission.reject(denied)
    await rejected
    if (!resourceFailsFirst) resource.reject(new Error('late chunk failure'))
    count++
  }
  const wrong = await prepareDetailEditor({
    loadAccess: async () => ({ ...access, document: { ...access.document, type: 'document' } }),
    loadEditor: () => new Promise<never>(() => undefined), expectedType: 'spreadsheet',
    signal: new AbortController().signal,
  })
  assert.equal(wrong.editor, null)
  assert.equal(wrong.access?.document.type, 'document')
  count++

  for (const phase of ['before-start', 'access', 'editor'] as const) {
    const controller = new AbortController(), permission = deferred<DocumentAccess>(), resource = deferred<string>()
    let starts = 0
    if (phase === 'before-start') controller.abort()
    const result = prepareDetailEditor({
      loadAccess: signal => { starts++; assert.equal(signal, controller.signal); return permission.promise },
      loadEditor: () => { starts++; return resource.promise }, expectedType: 'spreadsheet', signal: controller.signal,
    })
    const rejected = assert.rejects(result, { name: 'AbortError' })
    await setImmediate()
    if (phase === 'editor') { permission.resolve(access); await setImmediate() }
    controller.abort()
    await rejected
    assert.equal(starts, phase === 'before-start' ? 0 : 2)
    if (phase !== 'before-start') {
      permission.reject(new Error('late access'))
      resource.reject(new Error('late resource'))
    }
    count++
  }
  // A failed call must not poison a later load or preserve the previous role/generation.
  await assert.rejects(prepareDetailEditor({
    loadAccess: async () => access, loadEditor: async () => { throw new Error('missing chunk') },
    expectedType: 'spreadsheet', signal: new AbortController().signal,
  }), EditorResourceLoadError)
  const refreshed = { ...access, role: 'editor' as const, document: { ...access.document, collaborationGeneration: 8 } }
  const retry = await prepareDetailEditor({
    loadAccess: async () => refreshed, loadEditor: async () => 'reloaded',
    expectedType: 'spreadsheet', signal: new AbortController().signal,
  })
  assert.equal(retry.access, refreshed)
  assert.equal(retry.editor, 'reloaded')
  count++
  const demo = await prepareDetailEditor({
    loadAccess: async () => null, loadEditor: async () => 'demo',
    expectedType: 'spreadsheet', signal: new AbortController().signal,
  })
  assert.equal(demo.access, null)
  assert.equal(demo.editor, 'demo')
  count++
  await setImmediate()
  assert.deepEqual(unhandled, [])
  console.log(`Detail editor preparation: ${count} cases passed, no unhandled rejections.`)
} finally { process.off('unhandledRejection', onUnhandled) }
