import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IDocumentData } from '@univerjs/core'
import { expect, test, type Page } from '@playwright/test'
import { createDocxImporter } from '../packages/document-import/src/index.js'
import type { WebsocketDocumentSession } from '../apps/web/src/features/collaborative-document/collaboration/websocket-document-session'
import type { StandaloneDocumentSession } from '../apps/web/src/features/collaborative-document/services/create-standalone-document'

declare global {
  interface Window {
    __UPGRADE_OUTLINE__?: {
      editor: StandaloneDocumentSession
      connection: WebsocketDocumentSession
      scrollTop(): number
    }
  }
}

async function mount(page: Page, room: string, initial: IDocumentData): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, initial }) => {
    const connectionPath = '/src/features/collaborative-document/collaboration/websocket-document-session.ts'
    const editorPath = '/src/features/collaborative-document/services/create-standalone-document.ts'
    const corePath = '/node_modules/.vite/deps/@univerjs_core.js'
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const renderPath = '/node_modules/.vite/deps/@univerjs_engine-render.js'
    const { createWebsocketDocumentSession } = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-document/collaboration/websocket-document-session')
    const { createStandaloneDocument } = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-document/services/create-standalone-document')
    const { Univer } = await import(corePath) as typeof import('@univerjs/core')
    const { FUniver } = await import(facadePath) as typeof import('@univerjs/core/facade')
    const { IRenderManagerService } = await import(renderPath) as typeof import('@univerjs/engine-render')
    await import('/src/features/collaborative-document/styles/univer-document.css')
    const connection = await createWebsocketDocumentSession({ documentId: room, initialDocument: initial })
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;inset:0'
    document.body.replaceChildren(host)
    let scrollTop = () => -1
    const newAPI = FUniver.newAPI
    FUniver.newAPI = wrapped => {
      const injector = wrapped instanceof Univer ? wrapped.__getInjector() : wrapped
      scrollTop = () => injector.get(IRenderManagerService).getRenderUnitById(initial.id)
        ?.scene.getViewport('viewMain')?.viewportScrollY ?? -1
      return newAPI(wrapped)
    }
    try {
      const editor = await createStandaloneDocument(host, connection.collaborativeDocument.toDocumentData(initial), {
        collaborativeDocument: connection.collaborativeDocument, awareness: connection.awareness,
      })
      window.__UPGRADE_OUTLINE__ = { editor, connection, scrollTop }
      window.addEventListener('pagehide', () => { editor.dispose(); connection.destroy() }, { once: true })
    } finally { FUniver.newAPI = newAPI }
  }, { room, initial })
}

test('imported Traditional Word outline navigates by paragraph identity and updates on both peers', async ({ browser }) => {
  const room = `upgrade-outline-${randomUUID()}`
  const imported = await createDocxImporter().importDocx(new Uint8Array(await readFile('word-demo/大纲导航测试.docx')), {
    documentId: room, fileName: '大纲导航测试.docx',
  })
  expect(imported.document.documentStyle.documentFlavor).toBe(1)
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, imported.document); await mount(b, room, imported.document)
    for (const page of [a, b]) {
      const toggle = page.getByRole('button', { name: '文档大纲', exact: true })
      await expect(toggle).toBeVisible()
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      const nav = page.getByRole('navigation', { name: '文档大纲', exact: true })
      await expect(nav.getByRole('button')).not.toHaveCount(0)
      await nav.getByRole('button').last().click()
      await expect.poll(() => page.evaluate(() => window.__UPGRADE_OUTLINE__!.scrollTop())).toBeGreaterThan(0)
    }
    const before = await a.evaluate(() => Array.from(window.__UPGRADE_OUTLINE__!.connection.encodeSnapshot()))
    await a.getByRole('button', { name: '文档大纲', exact: true }).click()
    expect(await a.evaluate(() => Array.from(window.__UPGRADE_OUTLINE__!.connection.encodeSnapshot()))).toEqual(before)
    await a.evaluate(async () => {
      const d = window.__UPGRADE_OUTLINE__!.editor.testDriver
      const offset = d.getDataStream().length - 2
      await d.insertText(offset, '\r升级后新增标题')
      await d.applyHeading(offset + 1, offset + 8, 'heading1')
    })
    for (const page of [a, b]) {
      const toggle = page.getByRole('button', { name: '文档大纲', exact: true })
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
      await expect(page.getByRole('navigation', { name: '文档大纲', exact: true })
        .getByRole('button', { name: '升级后新增标题', exact: true })).toBeVisible()
    }
    await mount(b, room, imported.document)
    const toggle = b.getByRole('button', { name: '文档大纲', exact: true })
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    await expect(b.getByRole('navigation', { name: '文档大纲', exact: true })
      .getByRole('button', { name: '升级后新增标题', exact: true })).toBeVisible()
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})
