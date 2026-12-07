import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

type Kind = 'spreadsheet' | 'document'
function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(yes => { resolve = yes })
  return { promise, resolve }
}
const path = (kind: Kind, id: string) => `/collaborative-${kind === 'spreadsheet' ? 'sheet' : 'document'}/${id}`
const chunk = (kind: Kind) => new RegExp(`/assets/Standalone${kind === 'spreadsheet' ? 'Spreadsheet' : 'Document'}-[^/]+\\.js$`)
const user = { userId: 'parallel-user', userName: '并行测试' }
function body(id: string, kind: Kind, role: 'owner' | 'viewer' = 'owner', generation = 1) {
  return { document: { id, title: id, type: kind, collaborationGeneration: generation }, role, user }
}
async function mockBase(page: Page) {
  await page.route('**/runtime-config.json', route => route.fulfill({ json: {
    collaboration: { roomIdleTimeoutMinutes: 3, webSocketUrl: 'ws://127.0.0.1:1236/collaboration' },
  } }))
  await page.route('**/api/v1/auth/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/v1/documents/*/members', route => route.fulfill({ json: { members: [] } }))
}
async function ready(page: Page, kind: Kind) {
  await page.waitForFunction(kind => kind === 'spreadsheet'
    ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
}
async function expectNoEditor(page: Page, sockets: string[]) {
  expect(sockets).toEqual([])
  expect(await page.evaluate(() => !!window.__COLLABORATIVE_SHEET_E2E__ || !!window.__COLLABORATIVE_DOCUMENT_E2E__)).toBe(false)
  await expect(page.locator('canvas')).toHaveCount(0)
}
async function navigate(page: Page, url: string) {
  await page.evaluate(url => {
    history.pushState({}, '', url)
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  }, url)
}

for (const kind of ['spreadsheet', 'document'] as const) {
  for (const first of ['access', 'editor'] as const) {
    test(`parallel ${kind}: cold resources and access overlap, ${first} resolves first`, async ({ page }) => {
      const id = `parallel-${randomUUID()}`, permission = gate(), resource = gate()
      const accessStarted = gate(), editorStarted = gate()
      const sockets: string[] = [], errors: string[] = []
      let accessCount = 0
      page.on('websocket', socket => sockets.push(socket.url()))
      page.on('pageerror', error => errors.push(error.message))
      await mockBase(page)
      await page.route(`**/api/v1/documents/${id}/access*`, async route => {
        accessCount++; accessStarted.resolve(); await permission.promise
        await route.fulfill({ json: body(id, kind) })
      })
      await page.route(chunk(kind), async route => {
        editorStarted.resolve(); await resource.promise; await route.continue()
      })
      try {
        await page.goto(path(kind, id), { waitUntil: 'domcontentloaded' })
        // Serial implementations cannot reach both gates, regardless of timing.
        await Promise.all([accessStarted.promise, editorStarted.promise])
        await expectNoEditor(page, sockets)
        if (first === 'access') {
          const response = page.waitForResponse(response => response.url().includes(`/${id}/access`))
          permission.resolve(); await response
        } else {
          const response = page.waitForResponse(response => chunk(kind).test(response.url()))
          resource.resolve(); await response
        }
        await expectNoEditor(page, sockets)
        permission.resolve(); resource.resolve()
        await ready(page, kind)
        expect(accessCount).toBe(1)
        expect(sockets).toHaveLength(1)
        if (kind === 'spreadsheet') {
          await expect.poll(() => page.evaluate(() => window.__WEAVEOFFICE_DIAGNOSTICS__?.spreadsheetInitializations.at(-1)?.version)).toBe(2)
        }
        expect(errors).toEqual([])
      } finally { permission.resolve(); resource.resolve() }
    })
  }

  for (const status of [401, 403]) {
    test(`parallel ${kind}: HTTP ${status} wins while editor chunk is pending`, async ({ page }) => {
      const id = `denied-${randomUUID()}`, resource = gate(), editorStarted = gate()
      const sockets: string[] = [], errors: string[] = []
      page.on('websocket', socket => sockets.push(socket.url()))
      page.on('pageerror', error => errors.push(error.message))
      await mockBase(page)
      await page.route(`**/api/v1/documents/${id}/access*`, route => route.fulfill({ status,
        json: { error: { code: status === 401 ? 'AUTHENTICATION_REQUIRED' : 'DOCUMENT_ACCESS_DENIED' } },
      }))
      await page.route(chunk(kind), async route => {
        editorStarted.resolve(); await resource.promise; await route.abort('failed')
      })
      try {
        await page.goto(path(kind, id), { waitUntil: 'domcontentloaded' })
        await editorStarted.promise
        await expect(page.locator('.el-result__title')).toHaveText(status === 401 ? '登录状态已失效' : '无法打开文档')
        await expectNoEditor(page, sockets)
        const failed = page.waitForEvent('requestfailed', request => chunk(kind).test(request.url()))
        resource.resolve(); await failed
        expect(errors).toEqual([])
      } finally { resource.resolve() }
    })
  }

  test(`parallel ${kind}: chunk failure is visible and reload can recover`, async ({ page }) => {
    const id = `chunk-failure-${randomUUID()}`, sockets: string[] = [], errors: string[] = []
    let fail = true
    page.on('websocket', socket => sockets.push(socket.url()))
    page.on('pageerror', error => errors.push(error.message))
    await mockBase(page)
    await page.route(`**/api/v1/documents/${id}/access*`, route => route.fulfill({ json: body(id, kind) }))
    await page.route(chunk(kind), route => fail ? route.abort('failed') : route.continue())
    await page.goto(path(kind, id))
    await expect(page.locator('.el-result__title')).toHaveText('编辑器资源加载失败')
    await expectNoEditor(page, sockets)
    fail = false
    await page.getByRole('button', { name: '重新加载', exact: true }).click()
    await ready(page, kind)
    expect(sockets).toHaveLength(1)
    expect(errors).toEqual([])
  })

  test(`parallel ${kind}: route switch ignores late access from old document/share`, async ({ page }) => {
    const oldId = `old-${randomUUID()}`, newId = `new-${randomUUID()}`
    const oldAccess = gate(), started = gate(), finished = gate()
    const sockets: string[] = [], errors: string[] = []
    page.on('websocket', socket => sockets.push(socket.url()))
    page.on('pageerror', error => errors.push(error.message))
    await mockBase(page)
    await page.route(`**/api/v1/documents/${oldId}/access*`, async route => {
      started.resolve(); await oldAccess.promise
      // Request may already have been aborted by leaving the old page.
      try { await route.fulfill({ json: body(oldId, kind, 'owner', 3) }) } catch { /* cancelled */ }
      finally { finished.resolve() }
    })
    let newCount = 0
    await page.route(`**/api/v1/documents/${newId}/access*`, route => {
      newCount++
      expect(new URL(route.request().url()).searchParams.get('shareToken')).toBe('new-share')
      return route.fulfill({ json: body(newId, kind, 'viewer') })
    })
    try {
      await page.goto(`${path(kind, oldId)}?share=old-share`, { waitUntil: 'domcontentloaded' })
      await started.promise
      await navigate(page, `${path(kind, newId)}?share=new-share`)
      await ready(page, kind)
      oldAccess.resolve(); await finished.promise
      await expect(page.locator('.editor-detail-page__title')).toHaveText(newId)
      await expect(page.getByText('只读查看', { exact: true })).toBeVisible()
      expect(sockets).toHaveLength(1)
      expect(sockets[0]).toContain(newId)
      expect(newCount).toBe(1)
      expect(errors).toEqual([])
    } finally { oldAccess.resolve() }
  })

  test(`parallel ${kind}: idle reentry refreshes access instead of reusing old role`, async ({ page }) => {
    const id = `reenter-${randomUUID()}`
    let role: 'owner' | 'viewer' = 'owner', count = 0
    await mockBase(page)
    await page.route(`**/api/v1/documents/${id}/access*`, route => {
      count++; return route.fulfill({ json: body(id, kind, role) })
    })
    await page.goto(path(kind, id)); await ready(page, kind)
    await page.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
    await expect(page.getByRole('button', { name: '重新进入', exact: true })).toBeVisible()
    role = 'viewer'
    await page.getByRole('button', { name: '重新进入', exact: true }).click()
    await ready(page, kind)
    await expect(page.getByText('只读查看', { exact: true })).toBeVisible()
    expect(count).toBe(2)
  })

  test(`parallel ${kind}: share change during resource loading cannot mount the old grant`, async ({ page }) => {
    const id = `share-${randomUUID()}`, resource = gate(), started = gate()
    const shares: string[] = [], sockets: string[] = [], errors: string[] = []
    page.on('websocket', socket => sockets.push(socket.url()))
    page.on('pageerror', error => errors.push(error.message))
    await mockBase(page)
    await page.route(`**/api/v1/documents/${id}/access*`, route => {
      const share = new URL(route.request().url()).searchParams.get('shareToken') ?? ''
      shares.push(share)
      return route.fulfill({ json: body(id, kind, share === 'new' ? 'viewer' : 'owner') })
    })
    await page.route(chunk(kind), async route => {
      started.resolve(); await resource.promise; await route.continue()
    })
    try {
      await page.goto(`${path(kind, id)}?share=old`, { waitUntil: 'domcontentloaded' })
      await started.promise
      await expect.poll(() => shares).toEqual(['old'])
      await navigate(page, `${path(kind, id)}?share=new`)
      await expect.poll(() => shares).toEqual(['old', 'new'])
      await expectNoEditor(page, sockets)
      resource.resolve(); await ready(page, kind)
      await expect(page.getByText('只读查看', { exact: true })).toBeVisible()
      expect(sockets).toHaveLength(1)
      expect(new URL(sockets[0]!).searchParams.get('shareToken')).toBe('new')
      expect(new URL(sockets[0]!).searchParams.get('role')).toBe('viewer')
      expect(errors).toEqual([])
    } finally { resource.resolve() }
  })
}

test('parallel wrong-type redirect does not wait for the spreadsheet chunk or join its room', async ({ page }) => {
  const id = `type-${randomUUID()}`, resource = gate(), started = gate()
  const sockets: string[] = []
  page.on('websocket', socket => sockets.push(socket.url()))
  await mockBase(page)
  await page.route(`**/api/v1/documents/${id}/access*`, route => route.fulfill({ json: body(id, 'document') }))
  await page.route(chunk('spreadsheet'), async route => {
    started.resolve(); await resource.promise; await route.continue()
  })
  try {
    await page.goto(path('spreadsheet', id), { waitUntil: 'domcontentloaded' })
    await started.promise
    await ready(page, 'document')
    await expect(page).toHaveURL(new RegExp(`/collaborative-document/${id}$`))
    expect(sockets).toHaveLength(1)
    expect(sockets[0]).toContain(id)
    expect(await page.evaluate(() => !!window.__COLLABORATIVE_SHEET_E2E__)).toBe(false)
  } finally { resource.resolve() }
})
