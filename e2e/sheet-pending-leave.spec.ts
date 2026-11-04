import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'

declare global { interface Window { __PENDING_SHEET_API__?: FUniver } }

async function navigate(page: Page, path: string): Promise<void> {
  await page.evaluate(async path => {
    // Use the router installed on this app, not a separately imported module
    // during Vite HMR. Wait for its initial /login navigation to finish first.
    const host = document.querySelector('#app') as Element & { __vue_app__?: import('vue').App }
    const router = host.__vue_app__?.config.globalProperties.$router as import('vue-router').Router
    await router.isReady()
    await router.push(path)
  }, path)
}

async function open(page: Page, room: string): Promise<void> {
  await page.goto('/login')
  await expect(page.locator('.login-page')).toBeVisible()
  await page.evaluate(async () => {
    const facade = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const { FUniver: Api } = await import(facade) as typeof import('@univerjs/core/facade')
    const original = Api.newAPI
    Api.newAPI = wrapped => {
      const api = original(wrapped)
      window.__PENDING_SHEET_API__ = api
      return api
    }
  })
  await navigate(page, `/collaborative-sheet/${room}`)
  await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
}

const editing = (page: Page) => page.evaluate(() => window.__PENDING_SHEET_API__!.getActiveWorkbook()!.isCellEditing())
const value = (page: Page) => page.evaluate(() => {
  const value = window.__PENDING_SHEET_API__!.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').getValues(true)[0]?.[0]
  return typeof value === 'object' && value !== null ? value.toPlainText() : value
})
async function draftText(page: Page): Promise<string | undefined> {
  return page.evaluate(async () => {
    const source = '/node_modules/.vite/deps/@univerjs_core.js'
    const core = await import(source) as typeof import('@univerjs/core')
    const injector = window.__PENDING_SHEET_API__!.getActiveWorkbook()!.getActiveSheet()!.getInject()
    return injector.get(core.IUniverInstanceService).getUnit<import('@univerjs/core').DocumentDataModel>(
      core.DOCS_NORMAL_EDITOR_UNIT_ID_KEY, core.UniverInstanceType.UNIVER_DOC,
    )?.getBody()?.dataStream
  })
}

async function start(page: Page, formulaBar = false): Promise<void> {
  await page.evaluate(() => {
    const sheet = window.__PENDING_SHEET_API__!.getActiveWorkbook()!.getActiveSheet()!
    sheet.getRange('A1').setValue('base')
    sheet.getRange('A1').activate()
  })
  if (formulaBar) await page.locator('canvas').first().click({ position: { x: 24, y: 12 } })
  else {
    const point = await page.evaluate(() => {
      const rect = window.__PENDING_SHEET_API__!.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').getCellRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
    if (!canvas) throw new Error('Missing sheet canvas')
    await page.mouse.dblclick(canvas.x + point.x, canvas.y + point.y)
  }
  await expect.poll(() => editing(page)).toBe(true)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
}
const expire = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
const warningOnUnload = (page: Page) => page.evaluate(() => {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
})

for (const formulaBar of [false, true]) {
  test(`draft guards route/refresh; cancel preserves draft, explicit leave discards (formulaBar=${formulaBar})`, async ({ page }) => {
    const room = `pending-route-${randomUUID()}`
    await open(page, room)
    await start(page, formulaBar)
    expect(await warningOnUnload(page)).toBe(false)
    await page.keyboard.type('123')
    await expect.poll(() => draftText(page)).toBe('base123\r\n')
    expect(await warningOnUnload(page)).toBe(true)
    expect(await value(page)).toBe('base')
    page.once('dialog', async dialog => {
      expect(dialog.message()).toContain('未提交修改')
      await dialog.dismiss()
    })
    await navigate(page, `/collaborative-sheet/other-${randomUUID()}`)
    await expect(page).toHaveURL(new RegExp(room))
    expect(await editing(page)).toBe(true)
    expect(await draftText(page)).toBe('base123\r\n')
    // Native character undo returning to the baseline removes the warning.
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => draftText(page)).toBe('base\r\n')
    expect(await warningOnUnload(page)).toBe(false)
    await page.keyboard.type('discard')
    page.once('dialog', async dialog => { await dialog.accept() })
    await navigate(page, '/login')
    await expect(page).toHaveURL(/\/login$/)
    await navigate(page, `/collaborative-sheet/${room}`)
    await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
    expect(await value(page)).toBe('base')
    expect(await warningOnUnload(page)).toBe(false)
  })
}

test('idle draft prompt keeps native editor and peer connection, continue/submit restores normal idle exit', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `pending-idle-${randomUUID()}`
  try {
    await open(a, room); await open(b, room)
    await start(a)
    await a.keyboard.type('draft')
    await expect.poll(() => value(b)).toBe('base')
    const oldDriver = await a.evaluate(() => { window.__OLD_PENDING_DRIVER__ = window.__COLLABORATIVE_SHEET_E2E__; return true })
    expect(oldDriver).toBe(true)
    await expire(a)
    const prompt = a.getByRole('dialog', { name: '闲置退出已暂停' })
    await expect(prompt).toBeVisible()
    await expect(a.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
    expect(await editing(a)).toBe(true)
    expect(await draftText(a)).toBe('basedraft\r\n')
    expect(await value(b)).toBe('base')
    await a.keyboard.press('Escape')
    expect(await editing(a)).toBe(true)
    expect(await draftText(a)).toBe('basedraft\r\n')
    await prompt.getByRole('button', { name: '继续编辑' }).click()
    await expect(prompt).toBeHidden()
    expect(await editing(a)).toBe(true)
    expect(await a.evaluate(() => window.__OLD_PENDING_DRIVER__ === window.__COLLABORATIVE_SHEET_E2E__)).toBe(true)
    expect(await draftText(a)).toBe('basedraft\r\n')
    // Continue typing in the same native editor, then explicitly commit.
    await expect.poll(() => a.evaluate(() => document.activeElement?.getAttribute('contenteditable'))).toBe('true')
    await a.keyboard.type('X')
    await expect.poll(() => draftText(a)).toBe('basedraftX\r\n')
    expect(await value(b)).toBe('base')
    await a.keyboard.press('Enter')
    await expect.poll(() => value(b)).toBe('basedraftX')
    expect(await warningOnUnload(a)).toBe(false)
    await expire(a)
    await expect(a.getByRole('dialog', { name: '已自动退出协作' })).toBeVisible()
  } finally { await a.close(); await b.close() }
})

test('idle explicit discard releases room without publishing its draft', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `pending-discard-${randomUUID()}`
  try {
    await open(a, room); await open(b, room)
    await start(a)
    await a.keyboard.type('discard')
    await expire(a)
    await a.evaluate(() => { window.close = () => {} })
    await a.getByRole('dialog', { name: '闲置退出已暂停' }).getByRole('button', { name: '放弃修改并退出' }).click()
    await expect(a.getByTestId('document-exited-state')).toBeVisible()
    await expect(a).toHaveURL(new RegExp(room))
    expect(await warningOnUnload(a)).toBe(false)
    await expect.poll(() => a.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__ === undefined)).toBe(true)
    expect(await value(b)).toBe('base')
  } finally { await a.close(); await b.close() }
})

test('unchanged, Escape-cancelled and confirmed edits do not block idle or navigation', async ({ page }) => {
  await open(page, `pending-clean-${randomUUID()}`)
  await start(page)
  expect(await warningOnUnload(page)).toBe(false)
  await expire(page)
  await expect(page.getByRole('dialog', { name: '已自动退出协作' })).toBeVisible()
  await page.getByRole('button', { name: '重新进入' }).click()
  await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
  await start(page)
  await page.keyboard.type('cancel')
  await page.keyboard.press('Escape')
  expect(await warningOnUnload(page)).toBe(false)
  await start(page)
  await page.keyboard.type('committed')
  await page.keyboard.press('Enter')
  expect(await warningOnUnload(page)).toBe(false)
  await navigate(page, '/login')
  await expect(page).toHaveURL(/\/login$/)
})

declare global { interface Window { __OLD_PENDING_DRIVER__?: unknown } }

test('real browser refresh can be cancelled without losing the draft; Escape removes the unload listener', async ({ page }) => {
  const room = `pending-refresh-${randomUUID()}`
  await open(page, room)
  await start(page)
  await page.keyboard.insertText('中文')
  await expect.poll(() => draftText(page)).toBe('base中文\r\n')
  let dialogs = 0
  page.on('dialog', async dialog => {
    expect(dialog.type()).toBe('beforeunload')
    dialogs++
    await dialog.dismiss()
  })
  // A cancelled Chrome reload can leave page.reload() awaiting a navigation
  // that intentionally never happens. Initiate it without waiting for a load.
  await page.evaluate(() => { window.setTimeout(() => window.location.reload(), 0) })
  await expect.poll(() => dialogs).toBe(1)
  await expect(page).toHaveURL(new RegExp(room))
  expect(await draftText(page)).toBe('base中文\r\n')
  expect(await value(page)).toBe('base')
  await page.keyboard.press('Escape')
  expect(await warningOnUnload(page)).toBe(false)
  await page.reload()
  await page.waitForFunction(() => !!window.__COLLABORATIVE_SHEET_E2E__)
  expect(dialogs).toBe(1)
})

test('remote committed edits never mark a clean page dirty; typing-to-replace is protected', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `pending-remote-${randomUUID()}`
  try {
    await open(a, room); await open(b, room)
    await b.evaluate(() => window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('budget-sheet', 0, 0, 'peer'))
    await expect.poll(() => value(a)).toBe('peer')
    expect(await warningOnUnload(a)).toBe(false)
    const point = await a.evaluate(() => {
      const rect = window.__PENDING_SHEET_API__!.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').getCellRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    await a.locator('canvas[id^="univer-sheet-main-canvas"]').click({ position: point })
    await a.keyboard.type('replacement')
    await expect.poll(() => draftText(a)).toBe('replacement\r\n')
    expect(await warningOnUnload(a)).toBe(true)
    expect(await value(b)).toBe('peer')
    a.once('dialog', async dialog => { await dialog.dismiss() })
    await navigate(a, `/collaborative-sheet/${room}?share=different-access`)
    await expect(a).toHaveURL(new RegExp(`${room}$`))
    expect(await draftText(a)).toBe('replacement\r\n')
    await a.keyboard.press('Escape')
    expect(await warningOnUnload(a)).toBe(false)
    expect(await value(b)).toBe('peer')
  } finally { await a.close(); await b.close() }
})

test('mobile draft idle prompt preserves input and supports explicit discard', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  try {
    await open(page, `pending-mobile-${randomUUID()}`)
    await start(page)
    await page.keyboard.insertText('移动端')
    expect(await warningOnUnload(page)).toBe(true)
    await expire(page)
    const prompt = page.getByRole('dialog', { name: '闲置退出已暂停' })
    await expect(prompt).toBeVisible()
    expect(await draftText(page)).toBe('base移动端\r\n')
    await prompt.getByRole('button', { name: '继续编辑' }).tap()
    await expect(prompt).toBeHidden()
    expect(await editing(page)).toBe(true)
    await expire(page)
    const currentUrl = page.url()
    await page.evaluate(() => { window.close = () => {} })
    await prompt.getByRole('button', { name: '放弃修改并退出' }).tap()
    await expect(page.getByTestId('document-exited-state')).toBeVisible()
    await expect(page).toHaveURL(currentUrl)
    expect(await warningOnUnload(page)).toBe(false)
  } finally { await context.close() }
})

test('opening native formula, formatted number, multiline and empty editors is not a draft', async ({ page }) => {
  await open(page, `pending-native-values-${randomUUID()}`)
  for (const input of [
    { value: '=SUM(1,2)', format: 'General' },
    { value: '=SUM(1,2)', format: '@' },
    { value: 0.25, format: '0.00%' },
    { value: 'line one\nline two', format: '@' },
    { value: '', format: 'General' },
  ]) {
    await page.evaluate(input => {
      const workbook = window.__PENDING_SHEET_API__!.getActiveWorkbook()!
      const cell = workbook.getActiveSheet()!.getRange('A1')
      cell.setNumberFormat(input.format)
      cell.setValue(input.value)
      cell.activate()
    }, input)
    const point = await page.evaluate(() => {
      const rect = window.__PENDING_SHEET_API__!.getActiveWorkbook()!.getActiveSheet()!.getRange('A1').getCellRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    })
    await page.locator('canvas[id^="univer-sheet-main-canvas"]').dblclick({ position: point })
    expect(await editing(page)).toBe(true)
    expect(await warningOnUnload(page), `unchanged ${input.format}: ${input.value}`).toBe(false)
    if (input.value === '=SUM(1,2)' && input.format === 'General') {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
      await page.keyboard.type('3')
      expect(await warningOnUnload(page)).toBe(true)
      // Univer 1.3.0 executeEditorUndoRedoCommand intentionally skips formula
      // editors. Use native Backspace to restore this formula; ordinary-text
      // Ctrl+Z behavior is covered separately, without changing native rules.
      await page.keyboard.press('Backspace')
      await expect.poll(() => draftText(page)).toBe('=SUM(1,2)\r\n')
      await expect.poll(() => warningOnUnload(page)).toBe(false)
    }
    await page.evaluate(() => window.__PENDING_SHEET_API__!.getActiveWorkbook()!.endEditingAsync(false))
  }
})
