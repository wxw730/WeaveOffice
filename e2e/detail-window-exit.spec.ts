import { randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page, type WebSocket } from '@playwright/test'

type Kind = 'sheet' | 'word'
declare global { interface Window { __DETAIL_EXIT_CLOSE_ATTEMPTS__?: number } }

async function mockAccess(context: BrowserContext, room: string, kind: Kind): Promise<void> {
  await context.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
    document: { id: room, title: '退出窗口验收', type: kind === 'sheet' ? 'spreadsheet' : 'document', collaborationGeneration: 1 },
    role: 'owner', user: { userId: 'exit-test-user', userName: '退出测试者' },
  } }))
}

async function ready(page: Page, kind: Kind): Promise<void> {
  await page.waitForFunction(kind => kind === 'sheet'
    ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
}

async function write(page: Page, kind: Kind, value: string): Promise<void> {
  await page.evaluate(({ kind, value }) => {
    if (kind === 'sheet') window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('budget-sheet', 1, 0, value)
    else return window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText(value)
  }, { kind, value })
}

async function read(page: Page, kind: Kind): Promise<string> {
  return page.evaluate(kind => kind === 'sheet'
    ? String(window.__COLLABORATIVE_SHEET_E2E__?.getCellValue('budget-sheet', 1, 0) ?? '')
    : window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '', kind)
}

for (const mobile of [false, true]) for (const kind of ['sheet', 'word'] as const) {
  test(`${kind}: blocked close leaves an inactive detail page; reenter reads peer updates (mobile=${mobile})`, async ({ browser }) => {
    const context = await browser.newContext(mobile ? {
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    } : {})
    const room = `window-exit-${randomUUID()}`
    const path = `/collaborative-${kind === 'sheet' ? 'sheet' : 'document'}/${room}`
    await mockAccess(context, room, kind)
    const errors: string[] = []
    const sockets: WebSocket[] = []
    const a = await context.newPage(), b = await context.newPage()
    await a.addInitScript(throws => {
      window.__DETAIL_EXIT_CLOSE_ATTEMPTS__ = 0
      window.close = () => {
        window.__DETAIL_EXIT_CLOSE_ATTEMPTS__!++
        if (throws) throw new Error('Host client refused window.close')
      }
    }, mobile && kind === 'word')
    a.on('websocket', socket => sockets.push(socket))
    a.on('pageerror', error => errors.push(error.message))
    b.on('pageerror', error => errors.push(error.message))
    try {
      await a.goto(path); await ready(a, kind)
      await b.goto(path); await ready(b, kind)
      await write(a, kind, '退出前')
      await expect.poll(() => read(b, kind)).toContain('退出前')
      const url = a.url()
      await a.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
      const prompt = a.getByRole('dialog', { name: '已自动退出协作' })
      await expect(prompt).toBeVisible()
      await prompt.getByRole('button', { name: '退出', exact: true }).click()
      await expect(a.getByTestId('document-exited-state')).toContainText('请手动关闭当前标签页或窗口')
      await expect(a).toHaveURL(url)
      expect(a.isClosed()).toBe(false)
      expect(await a.evaluate(() => window.__DETAIL_EXIT_CLOSE_ATTEMPTS__)).toBe(1)
      await expect(a.locator('canvas')).toHaveCount(0)
      await expect(a.getByTestId('collaboration-connection')).toHaveCount(0)
      await expect(a.locator('.editor-detail-page__header')).toHaveCount(0)
      await expect.poll(() => a.evaluate(() => !window.__COLLABORATIVE_SHEET_E2E__ && !window.__COLLABORATIVE_DOCUMENT_E2E__)).toBe(true)
      const roomSockets = sockets.filter(socket => socket.url().includes('/collaboration/'))
      expect(roomSockets.length).toBeGreaterThan(0)
      await expect.poll(() => roomSockets.every(socket => socket.isClosed())).toBe(true)
      expect(await a.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      })).toBe(false)
      await write(b, kind, '退出后更新')
      await expect.poll(() => read(b, kind)).toContain('退出后更新')
      await Promise.all([
        a.waitForEvent('domcontentloaded'),
        a.getByRole('button', { name: '重新进入文档', exact: true }).click(),
      ])
      await ready(a, kind)
      await expect(a).toHaveURL(url)
      await expect.poll(() => read(a, kind)).toContain('退出后更新')
      await expect(a.getByTestId('document-exited-state')).toHaveCount(0)
      expect(errors).toEqual([])
    } finally { await context.close() }
  })
}

for (const kind of ['sheet', 'word'] as const) {
  test(`${kind}: a real script-opened document window closes without closing its opener`, async ({ page, context }) => {
    const room = `window-popup-${randomUUID()}`
    const path = `/collaborative-${kind === 'sheet' ? 'sheet' : 'document'}/${room}`
    await mockAccess(context, room, kind)
    await page.goto('/login')
    const popupPromise = page.waitForEvent('popup')
    await page.evaluate(path => { window.open(path, '_blank') }, path)
    const popup = await popupPromise
    await ready(popup, kind)
    await popup.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
    const closed = popup.waitForEvent('close')
    await popup.getByRole('dialog', { name: '已自动退出协作' }).getByRole('button', { name: '退出', exact: true }).click()
    await closed
    expect(popup.isClosed()).toBe(true)
    expect(page.isClosed()).toBe(false)
    await expect(page).toHaveURL(/\/login$/)
  })
}

test('iframe fallback stays inside the editor and never closes the host tab', async ({ page, context }) => {
  const room = `window-frame-${randomUUID()}`
  const path = `/collaborative-document/${room}`
  await mockAccess(context, room, 'word')
  await context.addInitScript(() => {
    window.__DETAIL_EXIT_CLOSE_ATTEMPTS__ = 0
    window.close = () => { window.__DETAIL_EXIT_CLOSE_ATTEMPTS__!++ }
  })
  await page.goto('/login')
  await page.evaluate(path => {
    const frame = document.createElement('iframe')
    frame.title = '宿主文档窗口'
    frame.src = path
    frame.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;z-index:9999'
    document.body.append(frame)
  }, path)
  await expect.poll(() => page.frames().some(frame => frame.url().endsWith(path))).toBe(true)
  const frame = page.frames().find(frame => frame.url().endsWith(path))!
  await frame.waitForFunction(() => !!window.__COLLABORATIVE_DOCUMENT_E2E__)
  await frame.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
  await frame.getByRole('dialog', { name: '已自动退出协作' }).getByRole('button', { name: '退出', exact: true }).click()
  await expect(frame.getByTestId('document-exited-state')).toBeVisible()
  expect(await frame.evaluate(() => window.__DETAIL_EXIT_CLOSE_ATTEMPTS__)).toBe(0)
  expect(await page.evaluate(() => window.__DETAIL_EXIT_CLOSE_ATTEMPTS__)).toBe(0)
  await expect(page).toHaveURL(/\/login$/)
  expect(frame.url()).toContain(path)
})
