import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { StandaloneDocumentSession } from '../apps/web/src/features/collaborative-document/services/create-standalone-document'
import type { WebsocketDocumentSession } from '../apps/web/src/features/collaborative-document/collaboration/websocket-document-session'

declare global {
  interface Window {
    __DOCUMENT_PRESENCE_TEST__?: {
      session: StandaloneDocumentSession
      collaboration: WebsocketDocumentSession
      host: HTMLElement
    }
  }
}

async function mount(page: Page, documentId: string, name: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ documentId, name, readOnly }) => {
    const dataPath = '/src/features/collaborative-document/data/blank-document.ts'
    const sessionPath = '/src/features/collaborative-document/collaboration/websocket-document-session.ts'
    const editorPath = '/src/features/collaborative-document/services/create-standalone-document.ts'
    const dataModule = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-document/data/blank-document')
    const sessionModule = await import(sessionPath) as typeof import('../apps/web/src/features/collaborative-document/collaboration/websocket-document-session')
    const editorModule = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-document/services/create-standalone-document')
    await import('/src/features/collaborative-document/styles/univer-document.css')
    const initial = dataModule.createBlankDocument(documentId, 'Presence')
    const collaboration = await sessionModule.createWebsocketDocumentSession({
      documentId, initialDocument: initial, user: { id: name, name },
    })
    const host = document.createElement('div')
    host.style.position = 'fixed'; host.style.inset = '0'
    document.body.replaceChildren(host)
    const session = await editorModule.createStandaloneDocument(host,
      collaboration.collaborativeDocument.toDocumentData(initial), {
        collaborativeDocument: collaboration.collaborativeDocument,
        awareness: collaboration.awareness,
        readOnly,
      })
    window.__DOCUMENT_PRESENCE_TEST__ = { session, collaboration, host }
  }, { documentId, name, readOnly })
}

test('DOC-04 native peer cursors and selections follow relative text positions and disappear on exit', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const room = `presence-${randomUUID()}`
  const errors: string[] = []
  a.on('pageerror', error => errors.push(error.message))
  b.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice')
    await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.appendText('abcdefghij'))
    await mount(b, room, 'Bob')
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toContain('abcdefghij')
    const before = await a.evaluate(() => [...window.__DOCUMENT_PRESENCE_TEST__!.collaboration.encodeSnapshot()])
    await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(2, 6))
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ userName, startOffset, endOffset, segmentId }) => ({ userName, startOffset, endOffset, segmentId }))))
      .toEqual([{ userName: 'Alice', startOffset: 2, endOffset: 6, segmentId: '' }])
    await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(4, 4))
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset }) => [startOffset, endOffset]))).toEqual([[4, 4]])
    expect(await a.evaluate(() => [...window.__DOCUMENT_PRESENCE_TEST__!.collaboration.encodeSnapshot()])).toEqual(before)
    await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.insertText(0, 'ZZ'))
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset }) => [startOffset, endOffset]))).toEqual([[6, 6]])
    await expect.poll(() => a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
      .toEqual([{ startOffset: 6, endOffset: 6 }])
    // Explicitly moving back to the old absolute offset must not be mistaken for a layout refresh.
    await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(4, 4))
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset }) => [startOffset, endOffset]))).toEqual([[4, 4]])
    const header = await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.ensureHeader())
    await a.evaluate(header => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.insertSegmentText(header, 0, 'HeaderText'), header)
    await expect.poll(() => b.evaluate(header => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getSegmentDataStream(header), header)).toContain('HeaderText')
    await a.evaluate(header => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(1, 4, header, 0), header)
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset, segmentId }) => ({ startOffset, endOffset, segmentId }))))
      .toEqual([{ startOffset: 1, endOffset: 4, segmentId: header }])
    const footer = await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.ensureFooter())
    await a.evaluate(footer => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.insertSegmentText(footer, 0, 'FooterText'), footer)
    await expect.poll(() => b.evaluate(footer => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getSegmentDataStream(footer), footer)).toContain('FooterText')
    await a.evaluate(footer => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(2, 5, footer), footer)
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset, segmentId }) => ({ startOffset, endOffset, segmentId }))))
      .toEqual([{ startOffset: 2, endOffset: 5, segmentId: footer }])
    await a.evaluate(() => {
      const d = window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver
      d.setSelection(10, 10)
      return d.createTable(10, 1, 2)
    })
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getTableAnchors().length)).toBe(1)
    const cellOffset = await a.evaluate(() => {
      const d = window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver
      return d.getDataStream().indexOf('\u001c') + 1
    })
    await a.evaluate(cellOffset => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.insertText(cellOffset, 'CellText'), cellOffset)
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toContain('CellText')
    await a.evaluate(cellOffset => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(cellOffset, cellOffset + 4), cellOffset)
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset, segmentId }) => ({ startOffset, endOffset, segmentId }))))
      .toEqual([{ startOffset: cellOffset, endOffset: cellOffset + 4, segmentId: '' }])
    await a.evaluate(() => {
      const state = window.__DOCUMENT_PRESENCE_TEST__!
      state.session.dispose(); state.collaboration.destroy(); state.host.remove()
      delete window.__DOCUMENT_PRESENCE_TEST__
    })
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections())).toEqual([])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('DOC-04 readonly peers can select text, receive cursors after reload, and keep their local focus', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const room = `presence-readonly-${randomUUID()}`
  try {
    await mount(a, room, 'Writer')
    await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.appendText('Readonly selection'))
    await mount(b, room, 'Reader', true)
    await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(0, 8))
    await expect.poll(() => a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ userName, startOffset, endOffset }) => ({ userName, startOffset, endOffset }))))
      .toEqual([{ userName: 'Reader', startOffset: 0, endOffset: 8 }])
    expect(await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.appendText('forbidden'))).toBe(false)
    await b.evaluate(() => {
      const input = document.createElement('input'); input.id = 'focus-proof'
      document.body.append(input); input.focus()
    })
    await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(9, 9))
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset }) => [startOffset, endOffset]))).toEqual([[9, 9]])
    expect(await b.evaluate(() => document.activeElement?.id)).toBe('focus-proof')
    expect(await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
      .toEqual([{ startOffset: 0, endOffset: 8 }])
    await mount(b, room, 'Reader', true)
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
      .map(({ startOffset, endOffset }) => [startOffset, endOffset]))).toEqual([[9, 9]])
  } finally { await a.close(); await b.close() }
})
