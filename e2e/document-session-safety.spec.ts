import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

async function openWord(page: Page, room: string): Promise<void> {
  const userId = randomUUID()
  await page.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
    document: { id: room, title: '文档会话安全回归', type: 'document', collaborationGeneration: 1 },
    role: 'owner', user: { userId, userName: userId },
  } }))
  await page.goto(`/collaborative-document/${room}`)
  await page.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
}
const body = (page: Page) => page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream())
const input = (page: Page, room: string) => page.locator(`[id="__editor_${room}"]`)

test('AUD2-01: historical preview undo/redo never changes the live document or its peer', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `safe-preview-${randomUUID()}`
  const version = { id: 'safety-version', documentId: room, byteSize: 100, createdAt: new Date().toISOString(), createdBy: { userId: 'test', userName: '测试' } }
  let snapshot: Buffer | null = null
  try {
    await a.route(`**/api/v1/documents/${room}/versions`, route => {
      if (route.request().method() === 'POST') {
        snapshot = route.request().postDataBuffer()
        return route.fulfill({ status: 201, json: { version } })
      }
      return route.fulfill({ json: { versions: [version] } })
    })
    await a.route(`**/api/v1/documents/${room}/versions/safety-version/content*`, route => {
      if (!snapshot) throw new Error('Missing test version snapshot')
      return route.fulfill({ body: snapshot, contentType: 'application/vnd.weaveoffice.yjs-update' })
    })
    await openWord(a, room); await openWord(b, room)
    await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('已保存正文'))
    await expect.poll(() => body(b)).toBe('已保存正文\r\n')
    await a.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(() => snapshot !== null).toBe(true)
    await expect(a.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    await a.waitForTimeout(600) // Separate the two Yjs undo captures.
    await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('后来新增'))
    const before = await body(a)
    await expect.poll(() => body(b)).toBe(before)
    await a.getByRole('button', { name: '查看版本', exact: true }).click()
    await a.getByRole('button', { name: '查看', exact: true }).click()
    const preview = a.locator('.document-version-preview')
    await expect(preview.locator('canvas').first()).toBeVisible()
    await preview.locator('canvas').first().click({ position: { x: 180, y: 180 } })
    for (const shortcut of ['Control+z', 'Control+y', 'Meta+z', 'Meta+Shift+z']) await a.keyboard.press(shortcut)
    expect(await body(a)).toBe(before)
    expect(await body(b)).toBe(before)
    await expect(preview).toBeVisible()
  } finally { await a.close(); await b.close() }
})

test('AUD2-01: outside inputs and IME shortcuts do not undo the document', async ({ page }) => {
  const room = `safe-input-${randomUUID()}`
  await openWord(page, room)
  await page.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('保留的正文'))
  const before = await body(page)
  await input(page, room).focus()
  await input(page, room).evaluate(element => element.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true, cancelable: true, composed: true, key: 'z', ctrlKey: true, isComposing: true,
  })))
  expect(await body(page)).toBe(before)
  await page.evaluate(() => {
    const field = document.createElement('input')
    field.id = 'safety-outside-input'
    field.style.cssText = 'position:fixed;top:10px;left:10px;z-index:99999'
    document.body.append(field)
  })
  const field = page.locator('#safety-outside-input')
  await field.fill('外围输入')
  for (const shortcut of ['Control+z', 'Control+y', 'Meta+z', 'Meta+Shift+z']) await field.press(shortcut)
  expect(await body(page)).toBe(before)
  // An available redo must also remain untouched while focus is outside.
  await input(page, room).focus()
  await page.keyboard.press('Control+z')
  await expect.poll(() => body(page)).toBe('\r\n')
  await field.focus()
  for (const shortcut of ['Control+y', 'Meta+Shift+z']) await field.press(shortcut)
  expect(await body(page)).toBe('\r\n')
  await input(page, room).focus()
  await page.keyboard.press('Control+y')
  await expect.poll(() => body(page)).toBe(before)
  // A native teleported dialog belongs to the same Univer instance, but its
  // ordinary text input must not use the document's undo manager either.
  const dialog = page.locator('[data-u-comp="find-replace-dialog"]')
  await expect.poll(async () => {
    await page.keyboard.press('Control+h')
    return dialog.isVisible()
  }, { intervals: [500] }).toBe(true)
  const find = dialog.getByPlaceholder('输入查找内容')
  await find.fill('保留')
  await find.press('Control+z')
  expect(await body(page)).toBe(before)
})

for (const mobile of [false, true]) {
  test(`AUD2-01: native body/header/footer keyboard undo stays collaborative (mobile=${mobile})`, async ({ browser }) => {
    const context = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {})
    const a = await context.newPage(), b = await browser.newPage()
    const room = `safe-shortcut-${randomUUID()}`
    try {
      await openWord(a, room); await openWord(b, room)
      for (const segment of ['body', 'header', 'footer'] as const) {
        const segmentId = await a.evaluate(segment => {
          const driver = window.__COLLABORATIVE_DOCUMENT_E2E__!
          return segment === 'header' ? driver.ensureHeader() : segment === 'footer' ? driver.ensureFooter() : ''
        }, segment)
        await a.evaluate(segmentId => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 0, segmentId), segmentId)
        await input(a, room).focus()
        const read = (page: Page) => page.evaluate(segmentId => segmentId
          ? window.__COLLABORATIVE_DOCUMENT_E2E__!.getSegmentDataStream(segmentId)
          : window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream(), segmentId)
        const before = await read(a)
        await a.waitForTimeout(600)
        await a.keyboard.type('123中文')
        await expect.poll(() => read(b)).toBe(await read(a))
        const edited = await read(a)
        expect(edited).not.toBe(before)
        await a.keyboard.press('Control+z')
        await expect.poll(() => read(a)).toBe(before)
        await expect.poll(() => read(b)).toBe(before)
        await a.keyboard.press('Control+y')
        await expect.poll(() => read(b)).toBe(edited)
        await a.keyboard.press('Meta+z')
        await expect.poll(() => read(b)).toBe(before)
        await a.keyboard.press('Meta+Shift+z')
        await expect.poll(() => read(b)).toBe(edited)
      }
    } finally { await context.close(); await b.close() }
  })
}

test('AUD2-02: failed Word initialization releases collaboration before closing the page', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `safe-failure-${randomUUID()}`
  let connected = 0, closed = 0
  try {
    await openWord(b, room)
    await a.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
      document: { id: room, title: '初始化故障测试', type: 'document', collaborationGeneration: 1 },
      role: 'owner', user: { userId: 'failed-user', userName: 'failed-user' },
    } }))
    await a.route('**/src/features/collaborative-document/services/create-standalone-document.ts*', route => route.fulfill({
      contentType: 'application/javascript', body: 'export async function createStandaloneDocument() { throw new Error("Test injected native initialization failure") }',
    }))
    a.on('websocket', socket => {
      if (!/\/collaboration(?:\/|\?)/u.test(socket.url())) return
      connected++
      socket.on('close', () => { closed++ })
    })
    await a.goto(`/collaborative-document/${room}`)
    await expect(a.getByText('文档加载失败', { exact: true })).toBeVisible()
    await expect.poll(() => connected).toBe(1)
    await expect.poll(() => closed).toBe(1)
    await expect.poll(() => b.locator('.presence-bar__users').innerText()).toContain('1 人在线')
    expect(a.isClosed()).toBe(false)
    await b.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText('健康用户继续编辑'))
    expect(await body(b)).toContain('健康用户继续编辑')
  } finally { await a.close(); await b.close() }
})
