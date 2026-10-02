import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import type { IDocumentData } from '@univerjs/core'
import { createDocxImporter } from '../packages/document-import/src/index.js'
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

async function mount(page: Page, documentId: string, name: string, readOnly = false,
  presence = true, initialDocument?: IDocumentData): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ documentId, name, readOnly, presence, initialDocument }) => {
    const dataPath = '/src/features/collaborative-document/data/blank-document.ts'
    const sessionPath = '/src/features/collaborative-document/collaboration/websocket-document-session.ts'
    const editorPath = '/src/features/collaborative-document/services/create-standalone-document.ts'
    const dataModule = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-document/data/blank-document')
    const sessionModule = await import(sessionPath) as typeof import('../apps/web/src/features/collaborative-document/collaboration/websocket-document-session')
    const editorModule = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-document/services/create-standalone-document')
    await import('/src/features/collaborative-document/styles/univer-document.css')
    const initial = initialDocument ?? dataModule.createBlankDocument(documentId, 'Presence')
    const collaboration = await sessionModule.createWebsocketDocumentSession({
      documentId, initialDocument: initial, user: { id: name, name },
    })
    const host = document.createElement('div')
    host.style.position = 'fixed'; host.style.inset = '0'
    document.body.replaceChildren(host)
    const session = await editorModule.createStandaloneDocument(host,
      collaboration.collaborativeDocument.toDocumentData(initial), {
        collaborativeDocument: collaboration.collaborativeDocument,
        awareness: presence ? collaboration.awareness : undefined,
        readOnly,
      })
    window.__DOCUMENT_PRESENCE_TEST__ = { session, collaboration, host }
  }, { documentId, name, readOnly, presence, initialDocument })
  if (await page.locator('[data-editor-ui-mode]').getAttribute('data-editor-ui-mode') === 'desktop') {
    await expect(page.getByRole('tab', { name: '插入', exact: true })).toBeVisible()
  }
  await expect(page.locator('canvas').first()).toBeVisible()
}

async function focusNativeInput(page: Page, offset: number, segmentId = ''): Promise<void> {
  await page.evaluate(({ offset, segmentId }) => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(offset, offset, segmentId), { offset, segmentId })
  await expect.poll(() => page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
    .toEqual([{ startOffset: offset, endOffset: offset }])
  await page.locator('[contenteditable="true"][data-u-comp="editor"]').focus()
}

for (const presence of [true, false]) {
  test(`native table typing, Chinese text, deletion and line breaks stay in the cell (presence=${presence})`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await mount(page, `table-input-${randomUUID()}`, 'Writer', false, presence)
    await focusNativeInput(page, 0)
    expect(await page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.createTable(0, 3, 5))).toBe(true)
    const offset = await page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().indexOf('\u001c') + 1)
    expect(offset).toBeGreaterThan(0)
    await focusNativeInput(page, offset)
    await page.keyboard.type('12345678', { delay: 150 })
    await expect.poll(() => page.evaluate(offset => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().slice(offset, offset + 11), offset))
      .toBe('12345678\r\n\u001d')
    await expect.poll(() => page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
      .toEqual([{ startOffset: offset + 8, endOffset: offset + 8 }])
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
    await page.keyboard.type('ABCDEF')
    await page.keyboard.insertText('中文连续输入')
    const text = '1234567\rABCDEF中文连续输入'
    await expect.poll(() => page.evaluate(offset => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().slice(offset).split('\u001d')[0], offset))
      .toBe(`${text}\r\n`)
    await expect.poll(() => page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
      .toEqual([{ startOffset: offset + text.length, endOffset: offset + text.length }])
    // Other cells/rows must behave identically, not just the first cell.
    for (const cellIndex of [1, 7, 14]) {
      const cellOffset = await page.evaluate(cellIndex => {
        const stream = window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream()
        return [...stream.matchAll(/\u001c/g)][cellIndex]!.index! + 1
      }, cellIndex)
      await focusNativeInput(page, cellOffset)
      await page.keyboard.type(`Cell${cellIndex}`, { delay: 80 })
      await expect.poll(() => page.evaluate(cellOffset => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().slice(cellOffset).split('\u001d')[0], cellOffset))
        .toBe(`Cell${cellIndex}\r\n`)
    }
    expect(await page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().endsWith('\u000f\r\n'))).toBe(true)
    expect(errors).toEqual([])
  })
}

test('native body, header and footer input keep their caret and synchronize without table-specific handling', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const room = `native-segment-input-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice')
    await mount(b, room, 'Bob')
    await focusNativeInput(a, 0)
    await a.keyboard.type('Body12345678', { delay: 80 })
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toBe('Body12345678\r\n')
    for (const kind of ['header', 'footer'] as const) {
      const segmentId = await a.evaluate(kind => {
        const d = window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver
        return kind === 'header' ? d.ensureHeader() : d.ensureFooter()
      }, kind)
      await expect.poll(() => b.evaluate(segmentId => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getSegmentDataStream(segmentId), segmentId)).toBe('\r\n')
      await focusNativeInput(a, 0, segmentId)
      await a.keyboard.type(`${kind}12345678`, { delay: 80 })
      await a.keyboard.insertText('中文')
      await expect.poll(() => b.evaluate(segmentId => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getSegmentDataStream(segmentId), segmentId))
        .toBe(`${kind}12345678中文\r\n`)
      const offset = kind.length + 10
      await expect.poll(() => a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
        .toEqual([{ startOffset: offset, endOffset: offset }])
    }
    expect(await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toBe('Body12345678\r\n')
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

for (const mobile of [false, true]) {
  test(`imported Word table keeps the typing caret after peer edits and reload (mobile=${mobile})`, async ({ browser }) => {
    const context = await browser.newContext(mobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : {})
    const a = await context.newPage()
    const b = await browser.newPage()
    const room = `imported-table-input-${randomUUID()}`
    const fileName = '05-复杂表格与合并单元格.docx'
    const imported = await createDocxImporter().importDocx(new Uint8Array(await readFile(`word-demo/${fileName}`)), { documentId: room, fileName })
    const errors: string[] = []
    for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
    try {
      await mount(a, room, 'Alice', false, true, imported.document)
      await mount(b, room, 'Bob', false, true, imported.document)
      const cellText = '普通单元格'
      const offset = await a.evaluate(cellText => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().indexOf(cellText) + cellText.length, cellText)
      await focusNativeInput(a, offset)
      await a.keyboard.type('12345678', { delay: 100 })
      await a.keyboard.insertText('中文')
      const firstText = `${cellText}12345678中文\r\n\u001d`
      await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toContain(firstText)
      await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
        .filter(range => range.userName === 'Alice').map(({ startOffset, endOffset }) => [startOffset, endOffset])))
        .toEqual([[offset + 10, offset + 10]])
      // A peer insertion before the table moves the relative caret, without
      // taking it out of the table or stealing the native input focus.
      await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.insertText(0, 'Peer-'))
      await expect.poll(() => a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection()))
        .toEqual([{ startOffset: offset + 15, endOffset: offset + 15 }])
      expect(await a.evaluate(() => document.activeElement?.getAttribute('contenteditable'))).toBe('true')
      await a.keyboard.type('abcdef', { delay: 100 })
      await a.keyboard.insertText('继续')
      const finalText = `${cellText}12345678中文abcdef继续\r\n\u001d`
      await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toContain(finalText)
      const saved = await a.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())
      await mount(b, room, 'Bob', false, true, imported.document)
      await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toBe(saved)
      expect(await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getTableAnchors().length)).toBe(1)
      expect(errors).toEqual([])
    } finally { await context.close(); await b.close() }
  })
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

test('long Word selections survive scrolling, remote insertion and editor recreation', async ({ browser }) => {
  const a = await browser.newPage()
  const b = await browser.newPage()
  const room = `long-selection-${randomUUID()}`
  const text = Array.from({ length: 240 }, (_, index) => `段落${index}：长文档滚动与远端选区回归测试。\r`).join('')
  const start = 3
  const end = text.length - 30
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  const selection = (page: Page) => page.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getLocalSelection())
  const peerSelection = () => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRemoteSelections()
    .filter(range => range.userName === 'Alice').map(({ startOffset, endOffset }) => ({ startOffset, endOffset })))
  try {
    await mount(a, room, 'Alice')
    await a.evaluate(text => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.appendText(text), text)
    await mount(b, room, 'Bob')
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toContain(text)
    await a.evaluate(({ start, end }) => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(start, end), { start, end })
    await expect.poll(() => selection(a)).toEqual([{ startOffset: start, endOffset: end }])
    await expect.poll(peerSelection).toEqual([{ startOffset: start, endOffset: end }])
    const canvas = await a.locator('canvas').first().boundingBox()
    expect(canvas).not.toBeNull()
    await a.mouse.move(canvas!.x + canvas!.width / 2, canvas!.y + canvas!.height / 2)
    for (const delta of [4000, 4000, -8000]) await a.mouse.wheel(0, delta)
    await expect.poll(() => selection(a)).toEqual([{ startOffset: start, endOffset: end }])
    await b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.insertText(0, 'Peer-'))
    await expect.poll(() => selection(a)).toEqual([{ startOffset: start + 5, endOffset: end + 5 }])
    await expect.poll(peerSelection).toEqual([{ startOffset: start + 5, endOffset: end + 5 }])
    await mount(b, room, 'Bob')
    await expect.poll(peerSelection).toEqual([{ startOffset: start + 5, endOffset: end + 5 }])
    await expect.poll(() => b.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toContain(`Peer-${text}`)
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

for (const mobile of [false, true]) {
  test(`REG-01 readonly Word receives live content without allowing local edits (mobile=${mobile})`, async ({ browser }) => {
    const context = await browser.newContext(mobile
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }
      : {})
    const writer = await browser.newPage()
    const reader = await context.newPage()
    const room = `readonly-live-${randomUUID()}`
    const errors: string[] = []
    for (const page of [writer, reader]) page.on('pageerror', error => errors.push(error.message))
    const stream = () => reader.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())
    try {
      await mount(writer, room, 'Writer')
      await mount(reader, room, 'Reader', true)
      await focusNativeInput(writer, 0)
      await writer.keyboard.type('Live12345678', { delay: 40 })
      await writer.keyboard.insertText('中文')
      await expect.poll(stream).toBe('Live12345678中文\r\n')
      await writer.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.applyBold(0, 4))
      await expect.poll(() => reader.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getTextRuns()
        .some(run => run.st === 0 && run.ed === 4 && run.ts?.bl === 1))).toBe(true)
      for (const kind of ['header', 'footer'] as const) {
        const segmentId = await writer.evaluate(kind => {
          const d = window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver
          return kind === 'header' ? d.ensureHeader() : d.ensureFooter()
        }, kind)
        await expect.poll(() => reader.evaluate(id => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getSegmentDataStream(id), segmentId)).toBe('\r\n')
        await focusNativeInput(writer, 0, segmentId)
        await writer.keyboard.type(`${kind}12345678`, { delay: 40 })
        await expect.poll(() => reader.evaluate(id => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getRenderedSegmentDataStream(id), segmentId))
          .toBe(`${kind}12345678\r\n`)
      }
      // Return from the footer to the body before using the native table command.
      await focusNativeInput(writer, 0)
      expect(await writer.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.createTable(0, 2, 2))).toBe(true)
      await expect.poll(() => reader.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getTableAnchors().length)).toBe(1)
      const offset = await writer.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream().indexOf('\u001c') + 1)
      await focusNativeInput(writer, offset)
      await writer.keyboard.type('Table12345678', { delay: 40 })
      await expect.poll(stream).toContain('Table12345678\r\n\u001d')
      const expected = await stream()
      const before = await reader.evaluate(() => [...window.__DOCUMENT_PRESENCE_TEST__!.collaboration.encodeSnapshot()])
      // Exercise the native input, not only the test driver's readOnly checks.
      await focusNativeInput(reader, offset)
      await reader.keyboard.insertText('FORBIDDEN')
      await reader.keyboard.press('Backspace')
      await expect.poll(stream).toBe(expected)
      expect(await reader.evaluate(() => [...window.__DOCUMENT_PRESENCE_TEST__!.collaboration.encodeSnapshot()])).toEqual(before)
      expect(await writer.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.getDataStream())).toBe(expected)
      expect(await reader.evaluate(() => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.appendText('forbidden'))).toBe(false)
      if (!mobile) {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        await reader.evaluate(offset => window.__DOCUMENT_PRESENCE_TEST__!.session.testDriver.setSelection(offset, offset + 5), offset)
        await reader.keyboard.press('ControlOrMeta+c')
        await expect.poll(() => reader.evaluate(() => navigator.clipboard.readText())).toBe('Table')
      }
      await mount(reader, room, 'Reader', true)
      await expect.poll(stream).toBe(expected)
      expect(errors).toEqual([])
    } finally { await context.close(); await writer.close() }
  })
}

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
