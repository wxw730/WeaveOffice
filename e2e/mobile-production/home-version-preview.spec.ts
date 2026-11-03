import { randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import * as Y from 'yjs'

import { createBlankWorkbook } from '../../apps/web/src/features/collaborative-sheet/data/blank-workbook'
import { createLocalCollaborativeWorkbook } from '../../apps/web/src/features/collaborative-sheet/collaboration/local-collaborative-workbook'
import { createBlankDocument } from '../../apps/web/src/features/collaborative-document/data/blank-document'
import { createLocalCollaborativeDocument } from '../../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document'

type Kind = 'spreadsheet' | 'document'
type Role = 'owner' | 'editor' | 'viewer'
const user = { userId: 'home-preview-user', userName: '首页预览人员' }

function document(kind: Kind, role: Role, status: 'active' | 'trashed' = 'active') {
  return {
    id: randomUUID(), collaborationKey: `home-preview-${randomUUID()}`,
    title: `${kind}-${role}-${status}版本预览`, type: kind, status, role,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z',
    trashedAt: status === 'trashed' ? '2026-11-02T00:00:00.000Z' : null,
  }
}
type Document = ReturnType<typeof document>

function versions(item: Document) {
  return ['甲', '乙'].map((name, index) => ({
    id: randomUUID(), documentId: item.id, byteSize: (index + 1) * 2048,
    createdAt: `2026-11-0${2 - index}T00:00:00.000Z`,
    createdBy: { userId: `creator-${index}`, userName: `保存人员${name}` },
  }))
}

function snapshot(kind: Kind): Buffer {
  if (kind === 'spreadsheet') {
    const model = createLocalCollaborativeWorkbook(createBlankWorkbook('home-preview-fixture'))
    try {
      model.getSheet('sheet-1')!.setCell(0, 0, { v: '所选历史版本' })
      return Buffer.from(Y.encodeStateAsUpdate(model.document))
    } finally { model.destroy() }
  }
  const model = createLocalCollaborativeDocument()
  try {
    model.initialize(createBlankDocument('home-preview-fixture'))
    model.content.insert(0, '所选历史版本')
    return Buffer.from(Y.encodeStateAsUpdate(model.document))
  } finally { model.destroy() }
}

async function mockHome(context: BrowserContext, items: Document[]): Promise<void> {
  await context.route('**/api/v1/auth/me', route => route.fulfill({ json: { user } }))
  await context.route('**/api/v1/auth/config', route => route.fulfill({ json: { mode: 'local' } }))
  await context.route('**/api/v1/documents?status=*', route => route.fulfill({ json: {
    documents: items.filter(item => item.status === new URL(route.request().url()).searchParams.get('status')),
  } }))
}

function row(page: Page, item: Document) {
  return page.getByTestId('document-list').locator('.document-card').filter({
    has: page.locator(`[data-document-id="${item.id}"]`),
  })
}

async function openPicker(page: Page, item: Document) {
  await row(page, item).getByRole('button', { name: '预览版本', exact: true }).click()
  const picker = page.getByRole('dialog', { name: `预览版本 · ${item.title}`, exact: true })
  await expect(picker).toBeVisible()
  return picker
}

for (const kind of ['spreadsheet', 'document'] as const) {
  test(`home ${kind} version action selects a version and opens the standalone readonly page`, async ({ page, context }) => {
    const item = document(kind, 'owner'), saved = versions(item)
    const listingRequests: string[] = [], writes: string[] = []
    let contentRequests = 0
    await mockHome(context, [item])
    await context.route(`**/documents/${item.collaborationKey}/versions`, route => {
      listingRequests.push(route.request().url())
      return route.fulfill({ json: { versions: saved } })
    })
    await context.route(`**/documents/${item.collaborationKey}/access`, route => route.fulfill({ json: {
      document: { id: item.id, title: item.title, type: kind, collaborationGeneration: 1 }, role: 'owner', user,
    } }))
    await context.route(`**/documents/${item.collaborationKey}/versions/${saved[1]!.id}/content`, route => {
      contentRequests++
      return route.fulfill({ body: snapshot(kind), contentType: 'application/vnd.weaveoffice.yjs-update' })
    })
    context.on('request', request => {
      if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(request.url())
    })
    await page.goto('/')
    await expect(row(page, item)).toBeVisible()
    expect(listingRequests).toEqual([])
    const picker = await openPicker(page, item)
    await expect(picker.getByTestId('version-preview-list').locator('.el-table__row')).toHaveCount(2)
    await expect(picker).toContainText('保存人员甲')
    await expect(picker).toContainText('保存人员乙')
    await page.screenshot({ path: test.info().outputPath(`home-${kind}-version-picker.png`), animations: 'disabled' })
    expect(contentRequests).toBe(0)
    const chosen = picker.getByRole('link', { name: '预览', exact: true }).nth(1)
    await expect(chosen).toHaveAttribute('href', `/document-preview/${item.collaborationKey}/versions/${saved[1]!.id}`)
    await expect(chosen).toHaveAttribute('target', '_blank')
    await expect(chosen).toHaveAttribute('rel', 'noopener noreferrer')
    const [preview] = await Promise.all([page.waitForEvent('popup'), chosen.click()])
    try {
      await expect(preview).toHaveURL(new RegExp(`/document-preview/${item.collaborationKey}/versions/${saved[1]!.id}$`))
      await preview.waitForFunction(kind => kind === 'spreadsheet'
        ? !!window.__SPREADSHEET_VERSION_PREVIEW_E2E__ : !!window.__DOCUMENT_VERSION_PREVIEW_E2E__, kind)
      await expect(preview.getByText('只读预览', { exact: true })).toBeVisible()
      expect(await preview.evaluate(kind => kind === 'spreadsheet'
        ? window.__SPREADSHEET_VERSION_PREVIEW_E2E__!.getCellValue('sheet-1', 0, 0)
        : window.__DOCUMENT_VERSION_PREVIEW_E2E__!.getDataStream(), kind))
        .toBe(kind === 'spreadsheet' ? '所选历史版本' : '所选历史版本\r\n')
      expect(contentRequests).toBe(1)
      expect(writes).toEqual([])
      await expect(page).toHaveURL(/\/$/u)
      await expect(picker).toBeVisible()
    } finally { await preview.close() }
  })
}

for (const role of ['editor', 'viewer'] as const) {
  test(`participating ${role} can select historical versions without management actions`, async ({ page, context }) => {
    const item = document('document', role), saved = versions(item)
    await mockHome(context, [item])
    await context.route(`**/documents/${item.collaborationKey}/versions`, route => route.fulfill({ json: { versions: saved } }))
    await page.goto('/')
    await page.getByRole('menuitem', { name: '我参与的', exact: true }).click()
    const picker = await openPicker(page, item)
    await expect(picker.getByRole('link', { name: '预览', exact: true })).toHaveCount(2)
    await expect(picker.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
    await expect(picker.getByRole('button', { name: '删除', exact: true })).toHaveCount(0)
    await expect(picker.getByRole('button', { name: '切换到此版本', exact: true })).toHaveCount(0)
  })
}

test('home version picker shows an empty state without opening or downloading a document', async ({ page, context }) => {
  const item = document('spreadsheet', 'owner')
  let downloads = 0
  context.on('request', request => { if (request.url().includes('/content')) downloads++ })
  await mockHome(context, [item])
  await context.route(`**/documents/${item.collaborationKey}/versions`, route => route.fulfill({ json: { versions: [] } }))
  await page.goto('/')
  const picker = await openPicker(page, item)
  await expect(picker.getByText('暂无已保存版本', { exact: true })).toBeVisible()
  await expect(picker.getByRole('link', { name: '预览', exact: true })).toHaveCount(0)
  expect(downloads).toBe(0)
})

test('home version picker reports loading failures and retries on demand', async ({ page, context }) => {
  const item = document('spreadsheet', 'owner'), saved = versions(item)
  let calls = 0
  await mockHome(context, [item])
  await context.route(`**/documents/${item.collaborationKey}/versions`, route => ++calls === 1
    ? route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } })
    : route.fulfill({ json: { versions: saved } }))
  await page.goto('/')
  const picker = await openPicker(page, item)
  await expect(picker).toContainText('服务暂时无法完成请求')
  await picker.getByRole('button', { name: '重新加载', exact: true }).click()
  await expect(picker.getByRole('link', { name: '预览', exact: true })).toHaveCount(2)
  expect(calls).toBe(2)
})

test('home version picker preserves permission errors instead of presenting an empty list', async ({ page, context }) => {
  const item = document('document', 'owner')
  await mockHome(context, [item])
  await context.route(`**/documents/${item.collaborationKey}/versions`, route => route.fulfill({
    status: 403, json: { error: { code: 'DOCUMENT_ACCESS_DENIED' } },
  }))
  await page.goto('/')
  const picker = await openPicker(page, item)
  await expect(picker).toContainText('没有访问权限')
  await expect(picker.getByRole('link', { name: '预览', exact: true })).toHaveCount(0)
  await expect(picker.getByText('暂无已保存版本', { exact: true })).toHaveCount(0)
})

test('closing the picker cancels a pending list and cannot contaminate another document', async ({ page, context }) => {
  const first = document('spreadsheet', 'owner'), second = document('document', 'owner')
  let started = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const canceled: string[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('requestfailed', request => { if (request.url().includes(`${first.collaborationKey}/versions`)) canceled.push(request.url()) })
  await mockHome(context, [first, second])
  await context.route(`**/documents/${first.collaborationKey}/versions`, async route => {
    started = true; await gate
    await route.fulfill({ json: { versions: versions(first) } }).catch(() => undefined)
  })
  const secondVersions = versions(second)
  await context.route(`**/documents/${second.collaborationKey}/versions`, route => route.fulfill({ json: { versions: secondVersions } }))
  try {
    await page.goto('/')
    const firstPicker = await openPicker(page, first)
    await expect.poll(() => started).toBe(true)
    await firstPicker.getByRole('button', { name: '关闭', exact: true }).click()
    await expect.poll(() => canceled.length).toBe(1)
    const secondPicker = await openPicker(page, second)
    await expect(secondPicker.getByRole('link', { name: '预览', exact: true })).toHaveCount(2)
    release()
    const hrefs = await secondPicker.getByRole('link', { name: '预览', exact: true }).evaluateAll(links =>
      links.map(link => link.getAttribute('href')))
    expect(hrefs).toEqual(secondVersions.map(version => `/document-preview/${second.collaborationKey}/versions/${version.id}`))
    expect(errors).toEqual([])
  } finally { release() }
})

test('leaving home cancels the version picker request and does not reopen a late dialog', async ({ page, context }) => {
  const item = document('document', 'owner')
  let started = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const canceled: string[] = []
  page.on('requestfailed', request => { if (request.url().includes(`${item.collaborationKey}/versions`)) canceled.push(request.url()) })
  await mockHome(context, [item])
  await context.route(`**/documents/${item.collaborationKey}/versions`, async route => {
    started = true; await gate
    await route.fulfill({ json: { versions: versions(item) } }).catch(() => undefined)
  })
  try {
    await page.goto('/'); await openPicker(page, item)
    await expect.poll(() => started).toBe(true)
    await page.evaluate(() => {
      history.pushState({}, '', '/login')
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
    })
    await expect.poll(() => canceled.length).toBe(1)
    release()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally { release() }
})

test('trash rows retain restore and delete but do not offer version preview', async ({ page, context }) => {
  const item = document('spreadsheet', 'owner', 'trashed')
  await mockHome(context, [item])
  await page.goto('/')
  await page.getByRole('menuitem', { name: '回收站', exact: true }).click()
  await expect(row(page, item)).toBeVisible()
  await expect(row(page, item).getByRole('button', { name: '预览版本', exact: true })).toHaveCount(0)
  await expect(row(page, item).getByRole('button', { name: '恢复', exact: true })).toBeVisible()
  await expect(row(page, item).getByRole('button', { name: '永久删除', exact: true })).toBeVisible()
})
