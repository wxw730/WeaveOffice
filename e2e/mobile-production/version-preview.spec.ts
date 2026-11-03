import { randomUUID } from 'node:crypto'
import { expect, test, type Frame, type Page } from '@playwright/test'
import * as Y from 'yjs'

import { createBlankWorkbook } from '../../apps/web/src/features/collaborative-sheet/data/blank-workbook'
import { createLocalCollaborativeWorkbook } from '../../apps/web/src/features/collaborative-sheet/collaboration/local-collaborative-workbook'
import { createBlankDocument } from '../../apps/web/src/features/collaborative-document/data/blank-document'
import { createLocalCollaborativeDocument } from '../../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document'

type Kind = 'spreadsheet' | 'document'
const user = { userId: 'preview-user', userName: '预览人员' }
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }

function previewPath(key: string, version: string): string {
  return `/document-preview/${key}/versions/${version}`
}

function snapshot(kind: Kind, marker = '历史版本A'): Buffer {
  if (kind === 'spreadsheet') {
    const model = createLocalCollaborativeWorkbook(createBlankWorkbook('preview-fixture'))
    try {
      model.getSheet('sheet-1')!.setCell(0, 0, { v: marker })
      return Buffer.from(Y.encodeStateAsUpdate(model.document))
    } finally { model.destroy() }
  }
  const model = createLocalCollaborativeDocument()
  try {
    model.initialize(createBlankDocument('preview-fixture', '历史版本'))
    model.content.insert(0, marker)
    return Buffer.from(Y.encodeStateAsUpdate(model.document))
  } finally { model.destroy() }
}

async function mockAuth(page: Page, authenticated = true): Promise<void> {
  await page.route('**/api/v1/auth/me', route => route.fulfill(authenticated
    ? { json: { user } }
    : { status: 401, json: { error: { code: 'AUTHENTICATION_REQUIRED' } } }))
  await page.route('**/api/v1/auth/config', route => route.fulfill({ json: { mode: 'local' } }))
}

async function mockAccess(page: Page, key: string, kind: Kind, role = 'viewer'): Promise<void> {
  await page.route(`**/api/v1/documents/${key}/access*`, route => route.fulfill({ json: {
    // The database ID intentionally differs from the collaboration key.
    document: { id: randomUUID(), title: `独立${kind}版本 · 很长的文档名称也不应遮挡预览内容`, type: kind, collaborationGeneration: 1 },
    role, user,
  } }))
}

async function mockSnapshot(page: Page, key: string, version: string, kind: Kind, marker?: string): Promise<void> {
  const bytes = snapshot(kind, marker)
  await page.route(`**/api/v1/documents/${key}/versions/${version}/content*`, route => route.fulfill({
    body: bytes, contentType: 'application/vnd.weaveoffice.yjs-update',
  }))
}

async function rendered(page: Page | Frame, kind: Kind): Promise<void> {
  await page.waitForFunction(kind => kind === 'spreadsheet'
    ? !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__ : !!window.__DOCUMENT_VERSION_PREVIEW_E2E__, kind)
  await expect(page.locator('.version-viewer canvas:visible').first()).toBeVisible()
}

async function content(page: Page | Frame, kind: Kind): Promise<unknown> {
  return page.evaluate(kind => kind === 'spreadsheet'
    ? window.__SPREADSHEET_VERSION_PREVIEW_E2E__?.getCellValue('sheet-1', 0, 0)
    : window.__DOCUMENT_VERSION_PREVIEW_E2E__?.getDataStream(), kind)
}

async function navigate(page: Page, path: string): Promise<void> {
  await page.evaluate(path => {
    history.pushState({}, '', path)
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  }, path)
}

for (const kind of ['spreadsheet', 'document'] as const) {
  for (const mobile of [false, true]) {
    test(`standalone ${kind} version is readonly without WebSocket or writes (mobile=${mobile})`, async ({ browser }) => {
      const context = await browser.newContext(mobile ? phone : { viewport: { width: 1440, height: 960 } })
      const page = await context.newPage()
      const sockets: string[] = [], writes: string[] = [], errors: string[] = []
      page.on('websocket', socket => sockets.push(socket.url()))
      page.on('request', request => {
        if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(request.url())
      })
      page.on('pageerror', error => errors.push(error.message))
      try {
        const key = `preview-${randomUUID()}`, version = randomUUID()
        await mockAuth(page); await mockAccess(page, key, kind); await mockSnapshot(page, key, version, kind)
        await page.goto(previewPath(key, version))
        await rendered(page, kind)
        await expect(page.getByText('只读预览', { exact: true })).toBeVisible()
        await expect(page.locator('.version-preview-page')).toHaveAttribute('data-editor-ui-mode', mobile ? 'mobile' : 'desktop')
        const expected = kind === 'spreadsheet' ? '历史版本A' : '历史版本A\r\n'
        expect(await content(page, kind)).toBe(expected)
        const canvas = page.locator(kind === 'spreadsheet' ? 'canvas[id^="univer-sheet-main-canvas_"]' : 'canvas#univer-doc-main-canvas').first()
        await canvas.click({ position: kind === 'spreadsheet' ? { x: 100, y: 45 } : { x: 300, y: 160 } })
        if (kind === 'spreadsheet') {
          await canvas.dblclick({ position: { x: 100, y: 45 } })
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
          await expect(page.locator('.sheet-permission-user-dialog:visible')).toHaveCount(0)
          await page.keyboard.press('F2')
          // Exercise native command rejection too: hiding a preview warning
          // must not grant write access, even outside pointer interaction.
          await page.evaluate(() => {
            try { window.__SPREADSHEET_VERSION_PREVIEW_E2E__!.setCellValue('sheet-1', 0, 0, '禁止写入') }
            catch { /* Native read-only permission rejection is expected. */ }
          })
        }
        await page.keyboard.insertText('禁止写入')
        await page.keyboard.press('Enter')
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        expect(await content(page, kind)).toBe(expected)
        await expect(page.locator('.sheet-permission-user-dialog:visible')).toHaveCount(0)
        await expect(page.getByText('该范围已被保护，目前无编辑权限。如需编辑，请联系创建者。', { exact: true })).toHaveCount(0)
        if (kind === 'spreadsheet') {
          expect(await page.evaluate(() => window.__SPREADSHEET_VERSION_PREVIEW_E2E__!.isSelectionDisabled())).toBe(false)
          if (!mobile) {
            await context.grantPermissions(['clipboard-read', 'clipboard-write'])
            // Enter above may have navigated to A2; do not match a fixed value.
            const nameBox = page.locator('[data-u-comp="defined-name"] input')
            await nameBox.fill('A1')
            await nameBox.press('Enter')
            await page.keyboard.press('Escape')
            await page.keyboard.press('ControlOrMeta+c')
            await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('历史版本A')
          }
        }
        await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
        await expect(page.getByRole('button', { name: '查看版本', exact: true })).toHaveCount(0)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        await page.screenshot({ path: test.info().outputPath(`standalone-${kind}-${mobile ? 'mobile' : 'desktop'}.png`) })
        await page.reload(); await rendered(page, kind)
        expect(await content(page, kind)).toBe(expected)
        await navigate(page, '/login')
        await expect(page.locator('.version-viewer')).toHaveCount(0)
        expect(await page.evaluate(() => !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__ || !!window.__DOCUMENT_VERSION_PREVIEW_E2E__)).toBe(false)
        expect(sockets).toEqual([]); expect(writes).toEqual([]); expect(errors).toEqual([])
      } finally { await context.close() }
    })
  }
}

test('standalone version route requires login before loading access or content', async ({ page }) => {
  const documentRequests: string[] = []
  page.on('request', request => { if (request.url().includes('/api/v1/documents/')) documentRequests.push(request.url()) })
  await mockAuth(page, false)
  const path = previewPath('private-document', randomUUID())
  await page.goto(path)
  await expect(page).toHaveURL(/\/login\?redirect=/u)
  expect(new URL(page.url()).searchParams.get('redirect')).toBe(path)
  expect(documentRequests).toEqual([])
})

test('standalone preview denies access before requesting version content', async ({ page }) => {
  const key = `denied-${randomUUID()}`, version = randomUUID()
  let contentRequests = 0
  await mockAuth(page)
  await page.route(`**/api/v1/documents/${key}/access`, route => route.fulfill({
    status: 403, json: { error: { code: 'DOCUMENT_ACCESS_DENIED' } },
  }))
  page.on('request', request => { if (request.url().includes('/content')) contentRequests++ })
  await page.goto(previewPath(key, version))
  await expect(page.getByRole('alert')).toContainText('没有访问权限')
  await expect(page.locator('.version-viewer')).toHaveCount(0)
  expect(contentRequests).toBe(0)
})

for (const status of [401, 404]) {
  test(`standalone preview reports version content HTTP ${status}`, async ({ page }) => {
    const key = `error-${randomUUID()}`, version = randomUUID()
    await mockAuth(page); await mockAccess(page, key, 'document')
    await page.route(`**/versions/${version}/content`, route => route.fulfill({ status, json: { error: {
      code: status === 401 ? 'AUTHENTICATION_REQUIRED' : 'DOCUMENT_VERSION_NOT_FOUND',
    } } }))
    await page.goto(previewPath(key, version))
    await expect(page.getByRole('alert')).toContainText(status === 401 ? '登录状态已失效' : '版本不存在')
    await expect(page.locator('.version-viewer')).toHaveCount(0)
    if (status === 401) {
      await page.getByRole('button', { name: '重新登录', exact: true }).click()
      await expect(page).toHaveURL(/\/login\?redirect=/u)
    }
  })
}

test('standalone preview can retry a failed download and forwards share access', async ({ page }) => {
  const key = `retry-${randomUUID()}`, version = randomUUID(), share = `share-${randomUUID()}`
  const bytes = snapshot('spreadsheet')
  const queries: string[] = []
  let requests = 0
  await mockAuth(page); await mockAccess(page, key, 'spreadsheet')
  page.on('request', request => {
    if (request.url().includes(`/api/v1/documents/${key}/`)) queries.push(new URL(request.url()).searchParams.get('shareToken') ?? '')
  })
  await page.route(`**/versions/${version}/content*`, route => ++requests === 1
    ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } })
    : route.fulfill({ body: bytes, contentType: 'application/vnd.weaveoffice.yjs-update' }))
  await page.goto(`${previewPath(key, version)}?share=${encodeURIComponent(share)}`)
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: '重新加载', exact: true }).click()
  await rendered(page, 'spreadsheet')
  expect(await content(page, 'spreadsheet')).toBe('历史版本A')
  expect(requests).toBe(2)
  expect(queries).toEqual([share, share, share, share])
})

for (const stage of ['access', 'snapshot'] as const) {
  test(`changing preview route cancels ${stage} and never renders the stale version`, async ({ page }) => {
    const key = `race-${randomUUID()}`, oldVersion = randomUUID(), newVersion = randomUUID()
    const oldBytes = snapshot('spreadsheet', '旧版本'), newBytes = snapshot('document', '新版本')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let started = false
    const canceled: string[] = [], errors: string[] = []
    page.on('requestfailed', request => { if (request.url().includes(`/api/v1/documents/${key}/`)) canceled.push(request.url()) })
    page.on('pageerror', error => errors.push(error.message))
    await mockAuth(page)
    await mockAccess(page, key, 'document')
    if (stage === 'access') {
      let accesses = 0
      await page.route(`**/documents/${key}/access`, async route => {
        if (++accesses === 1) {
          started = true; await gate
          return route.fulfill({ json: { document: { id: key, title: '旧文档', type: 'spreadsheet', collaborationGeneration: 1 }, role: 'viewer', user } }).catch(() => undefined)
        }
        return route.fulfill({ json: { document: { id: key, title: '新文档', type: 'document', collaborationGeneration: 1 }, role: 'viewer', user } })
      })
    }
    await page.route(`**/versions/${oldVersion}/content`, async route => {
      started = true; await gate
      await route.fulfill({ body: oldBytes, contentType: 'application/vnd.weaveoffice.yjs-update' }).catch(() => undefined)
    })
    await page.route(`**/versions/${newVersion}/content`, route => route.fulfill({ body: newBytes, contentType: 'application/vnd.weaveoffice.yjs-update' }))
    try {
      await page.goto(previewPath(key, oldVersion))
      await expect.poll(() => started).toBe(true)
      await navigate(page, previewPath(key, newVersion))
      await rendered(page, 'document')
      await expect.poll(() => canceled.length).toBeGreaterThan(0)
      release()
      expect(await content(page, 'document')).toBe('新版本\r\n')
      await expect(page.locator('.version-preview-page__version')).toContainText(newVersion)
      await expect(page.getByRole('alert')).toHaveCount(0)
      expect(errors).toEqual([])
    } finally { release() }
  })
}

test('standalone preview rejects malformed version IDs without loading a document', async ({ page }) => {
  const requests: string[] = []
  await mockAuth(page)
  page.on('request', request => { if (request.url().includes('/api/v1/documents/')) requests.push(request.url()) })
  await page.goto(previewPath('preview-document', 'not-a-version-id'))
  await expect(page.getByRole('alert')).toContainText('预览地址无效')
  expect(requests).toEqual([])
})

test('standalone route switches rendered Excel and Word previews without retaining the previous model', async ({ page }) => {
  const sheetKey = `sheet-${randomUUID()}`, wordKey = `word-${randomUUID()}`
  const sheetVersion = randomUUID(), wordVersion = randomUUID()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await mockAuth(page)
  await mockAccess(page, sheetKey, 'spreadsheet'); await mockSnapshot(page, sheetKey, sheetVersion, 'spreadsheet', '表格版本')
  await mockAccess(page, wordKey, 'document'); await mockSnapshot(page, wordKey, wordVersion, 'document', 'Word版本')
  await page.goto(previewPath(sheetKey, sheetVersion)); await rendered(page, 'spreadsheet')
  await navigate(page, previewPath(wordKey, wordVersion)); await rendered(page, 'document')
  expect(await content(page, 'document')).toBe('Word版本\r\n')
  expect(await page.evaluate(() => !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__)).toBe(false)
  await navigate(page, previewPath(sheetKey, sheetVersion)); await rendered(page, 'spreadsheet')
  expect(await content(page, 'spreadsheet')).toBe('表格版本')
  expect(await page.evaluate(() => !!window.__DOCUMENT_VERSION_PREVIEW_E2E__)).toBe(false)
  expect(errors).toEqual([])
})

test('leaving standalone preview cancels its pending download without mounting a late viewer', async ({ page }) => {
  const key = `leave-${randomUUID()}`, version = randomUUID()
  const canceled: string[] = [], errors: string[] = []
  let started = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await mockAuth(page); await mockAccess(page, key, 'document')
  page.on('pageerror', error => errors.push(error.message))
  page.on('requestfailed', request => { if (request.url().includes(`/versions/${version}/content`)) canceled.push(request.url()) })
  await page.route(`**/versions/${version}/content`, async route => {
    started = true; await gate
    await route.fulfill({ body: snapshot('document'), contentType: 'application/vnd.weaveoffice.yjs-update' }).catch(() => undefined)
  })
  try {
    await page.goto(previewPath(key, version))
    await expect.poll(() => started).toBe(true)
    await navigate(page, '/login')
    await expect.poll(() => canceled.length).toBe(1)
    release()
    await expect(page.locator('.version-preview-page')).toHaveCount(0)
    expect(await page.evaluate(() => !!window.__DOCUMENT_VERSION_PREVIEW_E2E__)).toBe(false)
    expect(errors).toEqual([])
  } finally { release() }
})

test('standalone preview reports a corrupt snapshot without exposing an editable document', async ({ page }) => {
  const key = `corrupt-${randomUUID()}`, version = randomUUID()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await mockAuth(page); await mockAccess(page, key, 'document')
  await page.route(`**/versions/${version}/content`, route => route.fulfill({
    body: Buffer.from([255]), contentType: 'application/vnd.weaveoffice.yjs-update',
  }))
  await page.goto(previewPath(key, version))
  await expect(page.getByText('该版本内容暂时无法显示。')).toBeVisible()
  expect(await page.evaluate(() => !!window.__DOCUMENT_VERSION_PREVIEW_E2E__)).toBe(false)
  expect(errors).toEqual([])
})

test('standalone Word version renders inside a same-origin iframe without joining a room', async ({ page }) => {
  const key = `iframe-${randomUUID()}`, version = randomUUID()
  const sockets: string[] = []
  page.on('websocket', socket => sockets.push(socket.url()))
  await mockAuth(page); await mockAccess(page, key, 'document'); await mockSnapshot(page, key, version, 'document')
  await page.goto('/login')
  await page.evaluate(path => {
    const frame = document.createElement('iframe')
    frame.id = 'version-preview-frame'; frame.src = path
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0'
    document.body.append(frame)
  }, previewPath(key, version))
  await expect(page.frameLocator('#version-preview-frame').locator('.version-viewer canvas').first()).toBeVisible()
  const frame = page.frames().find(frame => frame.url().includes(`/versions/${version}`))
  expect(frame).toBeTruthy()
  await rendered(frame!, 'document')
  expect(await content(frame!, 'document')).toBe('历史版本A\r\n')
  expect(sockets).toEqual([])
})
