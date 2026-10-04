import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { docs } from '@y/websocket-server/utils'
import * as Y from 'yjs'
import { createCollaborationServer } from '../apps/collaboration/src/main.js'
import type { CollaborationPersistence } from '../packages/collaboration-core/src/index.js'
import { createDocxImporter, encodeInitialDocumentUpdate } from '../packages/document-import/src/index.js'
import { decodeCollaborativeDocumentUpdate, exportDocumentToDocx } from '../packages/document-export/src/index.js'
import { createCollaborationRoomName, DOCUMENT_LISTS_KEY, DOCUMENT_PROPERTIES_KEY, MAX_DOCUMENT_LISTS_JSON_LENGTH } from '../packages/shared/src/index.js'

async function createRoom(rawLists?: string) {
  const room = `lists-${randomUUID()}`
  const imported = await createDocxImporter().importDocx(await readFile('word-demo/AUD-05-列表元数据超限.docx'), {
    documentId: room, fileName: 'AUD-05-列表元数据超限.docx',
  })
  const durable = new Y.Doc()
  Y.applyUpdate(durable, encodeInitialDocumentUpdate(imported.document))
  if (rawLists !== undefined) durable.getMap(DOCUMENT_PROPERTIES_KEY).set(DOCUMENT_LISTS_KEY, rawLists)
  const persistence: CollaborationPersistence = {
    async load() { return Y.encodeStateAsUpdate(durable) },
    async save(_id, update) { Y.applyUpdate(durable, update) },
    async compact() {}, async replace() { return 1 }, async close() {},
  }
  const server = createCollaborationServer({ host: '127.0.0.1', port: 0, persistence, compactAfterUpdates: 0 })
  const address = await server.listen()
  return { room, imported, durable, server, address }
}

async function configure(context: BrowserContext, state: Awaited<ReturnType<typeof createRoom>>) {
  await context.route('**/runtime-config.json', route => route.fulfill({ json: {
    collaboration: { webSocketUrl: `ws://127.0.0.1:${state.address.port}/collaboration`, roomIdleTimeoutMinutes: 3 },
  } }))
  await context.route('**/api/v1/**', route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname.endsWith('/access')) return route.fulfill({ json: {
      document: { id: state.room, title: 'AUD-05', type: 'document', collaborationGeneration: 1 },
      role: 'owner', user: { userId: 'tester', userName: 'Tester' },
    } })
    if (pathname.endsWith('/members')) return route.fulfill({ json: { members: [] } })
    if (pathname.endsWith('/me')) return route.fulfill({ json: { user: { userId: 'tester', userName: 'Tester' } } })
    return route.fulfill({ status: 404, json: { error: { code: 'TEST_ROUTE_UNUSED' } } })
  })
}

async function open(page: Page, room: string) {
  await page.goto(`/collaborative-document/${room}`)
  await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_DOCUMENT_E2E__))
  await expect(page.locator('canvas').first()).toBeVisible()
}
async function focus(page: Page, offset: number) {
  await expect(page.locator('canvas').first()).toBeVisible()
  await page.evaluate(offset => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(offset, offset), offset)
  await expect.poll(() => page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getLocalSelection()))
    .toEqual([{ startOffset: offset, endOffset: offset }])
  const input = page.locator('[contenteditable="true"][data-u-comp="editor"]')
  await input.focus()
  await expect(input).toBeFocused()
}
async function text(page: Page) {
  return page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())
}
async function lists(page: Page) {
  return page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getLists())
}

test('AUD-05: imported lists survive native typing, two browsers, refresh and DOCX export', async ({ browser }) => {
  const state = await createRoom()
  const contexts = await Promise.all([browser.newContext(), browser.newContext()])
  const errors: string[] = []
  try {
    for (const context of contexts) await configure(context, state)
    const a = await contexts[0]!.newPage(), b = await contexts[1]!.newPage()
    for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
    await open(a, state.room); await open(b, state.room)
    for (const page of [a, b]) expect(await lists(page)).toEqual(state.imported.document.lists)
    await focus(a, 0)
    await a.keyboard.type('Native12345678', { delay: 30 })
    await a.keyboard.insertText('中文')
    for (const page of [a, b]) {
      await expect.poll(() => text(page)).toContain('Native12345678中文')
      expect(await lists(page)).toEqual(state.imported.document.lists)
    }
    await b.reload(); await b.waitForFunction(() => Boolean(window.__COLLABORATIVE_DOCUMENT_E2E__))
    await expect.poll(() => text(b)).toContain('Native12345678中文')
    expect(await lists(b)).toEqual(state.imported.document.lists)
    await focus(b, 0); await b.keyboard.type('Peer', { delay: 30 })
    await expect.poll(() => text(a)).toContain('PeerNative12345678中文')
    await expect.poll(() => decodeCollaborativeDocumentUpdate(Y.encodeStateAsUpdate(state.durable)).body?.dataStream)
      .toContain('PeerNative12345678中文')
    const decoded = decodeCollaborativeDocumentUpdate(Y.encodeStateAsUpdate(state.durable))
    expect(decoded.lists).toEqual(state.imported.document.lists)
    const reimported = await createDocxImporter().importDocx(await exportDocumentToDocx(decoded), { fileName: 'roundtrip.docx' })
    expect(reimported.document.body?.dataStream).toContain('PeerNative12345678中文')
    expect(Object.keys(reimported.document.lists ?? {})).toHaveLength(1)
    expect(errors).toEqual([])
  } finally {
    await Promise.all(contexts.map(context => context.close()))
    await state.server.close(); state.durable.destroy()
  }
})

for (const [raw, title] of [
  ['{', '文档列表数据异常'],
  [' '.repeat(MAX_DOCUMENT_LISTS_JSON_LENGTH + 1), '文档列表规则过多'],
] as const) {
  test(`AUD-05: initial ${title} stops loading without overwriting persisted lists`, async ({ browser }) => {
    const state = await createRoom(raw)
    const context = await browser.newContext()
    try {
      await configure(context, state)
      const page = await context.newPage()
      await page.goto(`/collaborative-document/${state.room}`)
      await expect(page.getByText(title, { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: '重新加载', exact: true })).toBeVisible()
      expect(await page.evaluate(() => Boolean(window.__COLLABORATIVE_DOCUMENT_E2E__))).toBe(false)
      expect(state.durable.getMap(DOCUMENT_PROPERTIES_KEY).get(DOCUMENT_LISTS_KEY)).toBe(raw)
    } finally { await context.close(); await state.server.close(); state.durable.destroy() }
  })
}

test('AUD-05: invalid remote lists show an error and stop subsequent keyboard/undo writes until reload', async ({ browser }) => {
  const state = await createRoom()
  const context = await browser.newContext()
  const errors: string[] = []
  try {
    await configure(context, state)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await open(page, state.room)
    const activeRoom = docs.get(createCollaborationRoomName(state.room))!
    activeRoom.getMap(DOCUMENT_PROPERTIES_KEY).set(DOCUMENT_LISTS_KEY, '{')
    await expect(page.getByText('文档列表数据异常', { exact: true })).toBeVisible()
    await expect(page.getByText(/本次未保存的修改不会继续同步/)).toBeVisible()
    const vector = Y.encodeStateVector(activeRoom)
    expect(await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('SHOULD_NOT_SAVE'))).toBe(false)
    await page.keyboard.type('NO_WRITE')
    await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.undo())
    expect(Y.encodeStateVector(activeRoom)).toEqual(vector)
    expect(activeRoom.getMap(DOCUMENT_PROPERTIES_KEY).get(DOCUMENT_LISTS_KEY)).toBe('{')
    // Repairing stored data does not silently resume an already failed editor.
    activeRoom.getMap(DOCUMENT_PROPERTIES_KEY).set(DOCUMENT_LISTS_KEY, JSON.stringify(state.imported.document.lists))
    expect(await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('STILL_BLOCKED'))).toBe(false)
    await page.reload(); await page.waitForFunction(() => Boolean(window.__COLLABORATIVE_DOCUMENT_E2E__))
    await focus(page, 0); await page.keyboard.type('Recovered')
    await expect.poll(() => text(page)).toContain('Recovered')
    expect(errors).toEqual([])
  } finally { await context.close(); await state.server.close(); state.durable.destroy() }
})

test('AUD-05: a locally oversized native snapshot cannot partially save text or later empty lists', async ({ page }) => {
  await page.goto('/login')
  const result = await page.evaluate(async () => {
    const modelPath = '/src/features/collaborative-document/collaboration/local-collaborative-document.ts'
    const adapterPath = '/src/features/collaborative-document/adapters/univer-yjs-document-adapter.ts'
    const blankPath = '/src/features/collaborative-document/data/blank-document.ts'
    const { createLocalCollaborativeDocument } = await import(modelPath) as typeof import('../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document')
    const { UniverYjsDocumentAdapter } = await import(adapterPath) as typeof import('../apps/web/src/features/collaborative-document/adapters/univer-yjs-document-adapter')
    const { createBlankDocument } = await import(blankPath) as typeof import('../apps/web/src/features/collaborative-document/data/blank-document')
    // Browser-evaluated imports are not rewritten by Vite; use the native mutation ID.
    const richTextEditingMutationId = 'doc.mutation.rich-text-editing'
    const model = createLocalCollaborativeDocument()
    const initial = createBlankDocument('local-guard-test')
    model.initialize(initial)
    type Command = { id: string; params?: unknown }
    let listener: ((command: Command) => void) | undefined
    let snapshot = {
      ...initial,
      body: { ...initial.body!, dataStream: 'SHOULD_NOT_SAVE\r\n' },
      lists: { bad: { listType: 'ORDER_LIST', nestingLevel: [], padding: 'x'.repeat(1024 * 1024) } },
    }
    let notices = 0
    const fakeAPI = {
      Event: { CommandExecuted: 'command-executed' },
      addEvent(_event: string, callback: (command: Command) => void) { listener = callback; return { dispose() {} } },
      getDocument() { return { save: () => snapshot } },
    } as unknown as import('@univerjs/core/facade').FUniver
    const adapter = new UniverYjsDocumentAdapter({
      collaborativeDocument: model, documentId: initial.id, univerAPI: fakeAPI,
      onMetadataError() { notices += 1 },
    })
    try {
      listener?.({ id: richTextEditingMutationId })
      const afterFailure = model.content.toString()
      snapshot = { ...initial, lists: {} } as typeof snapshot
      listener?.({ id: richTextEditingMutationId })
      return { notices, afterFailure, afterRetry: model.content.toString(), lists: model.properties.get('lists') }
    } finally { adapter.dispose(); model.destroy() }
  })
  expect(result).toEqual({ notices: 1, afterFailure: '\r\n', afterRetry: '\r\n', lists: '{}' })
})
