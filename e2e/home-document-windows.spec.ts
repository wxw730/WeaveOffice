import { randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'

import type { DocumentSummary, DocumentType } from '../apps/web/src/features/documents/document-client'

const user = { userId: 'home-window-user', userName: '列表窗口测试者' }

function document(type: DocumentType, role: DocumentSummary['role'] = 'owner'): DocumentSummary {
  return {
    id: randomUUID(), collaborationKey: `home-window-${randomUUID()}`,
    title: `${type}-${randomUUID()}`, type, role, status: 'active',
    createdAt: '2026-11-04T00:00:00.000Z', updatedAt: '2026-11-04T00:00:00.000Z', trashedAt: null,
  }
}

function documentPath(item: DocumentSummary): string {
  return `/collaborative-${item.type === 'spreadsheet' ? 'sheet' : 'document'}/${item.collaborationKey}`
}

async function mockHome(context: BrowserContext, items: DocumentSummary[] = []): Promise<void> {
  await context.route('**/api/v1/auth/me', route => route.fulfill({ json: { user } }))
  await context.route('**/api/v1/documents?status=*', route => route.fulfill({ json: {
    documents: items.filter(item => item.status === new URL(route.request().url()).searchParams.get('status')),
  } }))
  await context.route('**/api/v1/documents/*/access', route => {
    const key = new URL(route.request().url()).pathname.split('/').at(-2)
    const item = items.find(candidate => candidate.collaborationKey === key)
    return route.fulfill({ json: {
      document: { id: item?.id ?? key, title: item?.title ?? '新窗口测试', type: item?.type ?? 'spreadsheet', collaborationGeneration: 1 },
      role: item?.role ?? 'owner', user,
    } })
  })
}

async function ready(page: Page, item: DocumentSummary): Promise<void> {
  await expect(page).toHaveURL(new RegExp(`${documentPath(item)}$`))
  await page.waitForFunction(type => type === 'spreadsheet'
    ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, item.type)
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
  expect(await page.evaluate(() => window.opener === null)).toBe(true)
}

async function startOperation(page: Page, type: DocumentType, importing: boolean): Promise<void> {
  if (importing) {
    const extension = type === 'spreadsheet' ? 'xlsx' : 'docx'
    await page.locator(`input[type="file"][accept*=".${extension}"]`).setInputFiles({
      name: `新窗口导入.${extension}`, mimeType: 'application/octet-stream', buffer: Buffer.from('mock-import-file'),
    })
  } else {
    await page.getByRole('button', { name: type === 'spreadsheet' ? '新建表格' : '新建文档', exact: true }).click()
    await page.getByRole('button', { name: '新建并打开', exact: true }).click()
  }
}

function operationPath(type: DocumentType, importing: boolean): string {
  return importing ? `**/api/v1/imports/${type === 'spreadsheet' ? 'xlsx' : 'docx'}?*` : '**/api/v1/documents'
}

function result(item: DocumentSummary, importing: boolean) {
  return importing ? { document: item, import: { warnings: ['保留原有导入兼容性警告'] } } : { document: item }
}

for (const type of ['spreadsheet', 'document'] as const) {
  for (const role of ['owner', 'editor', 'viewer'] as const) {
    test(`${type}/${role}: a document link opens a closable detail tab and leaves the list intact`, async ({ page, context }) => {
      const item = document(type, role)
      await mockHome(context, [item])
      await page.goto('/')
      if (role !== 'owner') await page.getByRole('menuitem', { name: '我参与的', exact: true }).click()
      const link = page.getByRole('link', { name: item.title, exact: true })
      await expect(link).toHaveAttribute('href', documentPath(item))
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
      const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
      try {
        await ready(popup, item)
        await expect(page).toHaveURL(/\/$/u)
        await expect(link).toBeVisible()
        // Use the actual detail exit handler, not a test-only popup.close().
        await popup.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
        const closed = popup.waitForEvent('close')
        await popup.getByRole('dialog', { name: '已自动退出协作' }).getByRole('button', { name: '退出', exact: true }).click()
        await closed
        expect(page.isClosed()).toBe(false)
        await expect(link).toBeVisible()
      } finally { if (!popup.isClosed()) await popup.close() }
    })
  }

  for (const importing of [false, true]) {
    test(`${type}/${importing ? 'import' : 'create'}: reserves a new tab before the API finishes and retains the saved item`, async ({ page, context }) => {
      const item = document(type), items: DocumentSummary[] = []
      await mockHome(context, items)
      let complete!: () => void
      const gate = new Promise<void>(resolve => { complete = resolve })
      let calls = 0
      await context.route(operationPath(type, importing), async route => {
        calls++
        await gate
        items.push(item)
        await route.fulfill({ json: result(item, importing) })
      })
      await page.goto('/')
      const [popup] = await Promise.all([page.waitForEvent('popup'), startOperation(page, type, importing)])
      try {
        await expect(popup).toHaveURL('about:blank')
        await expect(popup.getByText('正在准备文档，请稍候…', { exact: true })).toBeVisible()
        await expect(page).toHaveURL(/\/$/u)
        complete()
        await ready(popup, item)
        await expect(page.getByRole('link', { name: item.title, exact: true })).toBeVisible()
        if (importing) await expect(page.locator('.el-message--warning')).toContainText('保留原有导入兼容性警告')
        else await expect(page.getByRole('dialog', { name: type === 'spreadsheet' ? '创建协作表格' : '创建在线文档', exact: true })).toHaveCount(0)
        await page.goto('/login')
        expect(popup.isClosed()).toBe(false)
        expect(calls).toBe(1)
      } finally { complete(); await popup.close() }
    })
  }
}

for (const [type, importing] of [['spreadsheet', false], ['spreadsheet', true], ['document', true]] as const) {
  test(`${type}/${importing ? 'import' : 'create'} failure closes its pending tab and allows retry without leaving home`, async ({ page, context }) => {
    await mockHome(context)
    await context.route(operationPath(type, importing), route => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }))
    await page.goto('/')
    const [popup] = await Promise.all([page.waitForEvent('popup'), startOperation(page, type, importing)])
    await expect.poll(() => popup.isClosed()).toBe(true)
    await expect(page.locator('.el-message--error')).toContainText('服务暂时无法完成请求')
    await expect(page).toHaveURL(/\/$/u)
    expect(context.pages()).toHaveLength(1)
    if (importing) await expect(page.getByRole('button', { name: type === 'spreadsheet' ? '导入 Excel' : '导入 DOCX', exact: true })).toBeEnabled()
    else await expect(page.getByRole('button', { name: '新建并打开', exact: true })).toBeEnabled()
  })
}

for (const throws of [false, true]) {
  test(`blocked popup (throws=${throws}) preserves the saved result without navigating or retrying the write`, async ({ page, context }) => {
    const item = document('spreadsheet')
    await mockHome(context)
    let calls = 0
    await context.route(operationPath('spreadsheet', false), route => {
      calls++
      return route.fulfill({ json: result(item, false) })
    })
    await page.goto('/')
    await page.evaluate(throws => {
      window.open = () => {
        if (throws) throw new Error('Window blocked')
        return null
      }
    }, throws)
    await startOperation(page, 'spreadsheet', false)
    await expect(page.getByRole('link', { name: item.title, exact: true })).toBeVisible()
    await expect(page.locator('.el-message--warning')).toContainText('文档已保存，但新窗口未能打开')
    await expect(page).toHaveURL(/\/$/u)
    expect(calls).toBe(1)
    expect(context.pages()).toHaveLength(1)
    // A normal native link remains usable even when script popups are denied.
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByRole('link', { name: item.title, exact: true }).click()])
    await expect(popup).toHaveURL(new RegExp(`${documentPath(item)}$`))
    await popup.close()
  })
}

test('closing a pending import tab retains the successful document and never opens a replacement', async ({ page, context }) => {
  const item = document('document')
  await mockHome(context)
  let complete!: () => void
  const gate = new Promise<void>(resolve => { complete = resolve })
  let calls = 0
  await context.route(operationPath('document', true), async route => {
    calls++
    await gate
    await route.fulfill({ json: result(item, true) })
  })
  await page.goto('/')
  const [popup] = await Promise.all([page.waitForEvent('popup'), startOperation(page, 'document', true)])
  try {
    await popup.close()
    complete()
    await expect(page.getByRole('link', { name: item.title, exact: true })).toBeVisible()
    await expect(page.locator('.el-message--warning').filter({ hasText: '文档已保存，但新窗口未能打开' })).toBeVisible()
    expect(context.pages()).toHaveLength(1)
    expect(calls).toBe(1)
    await expect(page).toHaveURL(/\/$/u)
  } finally { complete() }
})

test('invalid import files are rejected before reserving a window or writing to the API', async ({ page, context }) => {
  await mockHome(context)
  let writes = 0
  context.on('request', request => { if (request.method() !== 'GET') writes++ })
  await page.goto('/')
  await expect(page.getByRole('button', { name: '导入 Excel', exact: true })).toBeVisible()
  await page.locator('input[type="file"][accept*=".xlsx"]').setInputFiles({
    name: '不支持的文件.ods', mimeType: 'application/octet-stream', buffer: Buffer.from('invalid-extension'),
  })
  await expect(page.locator('.el-message--error')).toContainText('文件格式不支持')
  expect(context.pages()).toHaveLength(1)
  expect(writes).toBe(0)
})

test('leaving home closes an uncompleted reservation and ignores a late successful create', async ({ page, context }) => {
  const item = document('document')
  await mockHome(context)
  let complete!: () => void, fulfilled!: () => void
  const gate = new Promise<void>(resolve => { complete = resolve })
  const done = new Promise<void>(resolve => { fulfilled = resolve })
  await context.route(operationPath('document', false), async route => {
    await gate
    try { await route.fulfill({ json: result(item, false) }) } finally { fulfilled() }
  })
  await page.goto('/')
  const [popup] = await Promise.all([page.waitForEvent('popup'), startOperation(page, 'document', false)])
  try {
    // A SPA navigation exercises unmount guards while the fetch still resolves.
    await page.evaluate(async () => {
      const app = document.querySelector('#app') as (Element & { __vue_app__?: { config: { globalProperties: { $router: { push(path: string): Promise<unknown> } } } } }) | null
      await app!.__vue_app__!.config.globalProperties.$router.push('/login')
    })
    await expect.poll(() => popup.isClosed()).toBe(true)
    complete()
    await done
    await expect(page).toHaveURL(/\/login$/u)
    await expect(page.locator('.el-message--warning')).toHaveCount(0)
    expect(context.pages()).toHaveLength(1)
  } finally { complete(); if (!popup.isClosed()) await popup.close() }
})
