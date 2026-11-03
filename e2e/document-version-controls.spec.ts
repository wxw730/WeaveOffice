import { expect, test, type Page } from '@playwright/test'

declare global {
  interface Window {
    __VERSION_AUD_TEST__?: {
      release(): void
      fail(): void
      useNull(): void
      useImmediate(): void
      unmount(): void
      snapshotCalls: number
      snapshot: number[]
    }
  }
}

const version = {
  id: 'aud-version', documentId: 'aud-document', byteSize: 100,
  createdAt: '2026-10-04T00:00:00.000Z',
  createdBy: { userId: 'tester', userName: '版本测试' },
}

// Mount the actual Vue control and native preview components. The API is mocked
// so these failure/race tests cannot modify the developer's stored documents.
async function mountControls(page: Page, documentType: 'spreadsheet' | 'document' = 'spreadsheet') {
  await page.goto('/login')
  await page.evaluate(async documentType => {
    const componentPath = '/src/features/document-versions/DocumentVersionControls.vue'
    const source = await (await fetch(componentPath)).text()
    const vuePath = source.match(/from\s+["']([^"']*\/vue\.js[^"']*)["']/u)?.[1]
    if (!vuePath) throw new Error('Cannot find the component Vue runtime import')
    const { createApp, h } = await import(vuePath) as typeof import('vue')
    const { default: Controls } = await import(componentPath)
    const yPath = '/node_modules/.vite/deps/yjs.js'
    const { encodeStateAsUpdate } = await import(yPath) as typeof import('yjs')
    let snapshot: Uint8Array
    if (documentType === 'spreadsheet') {
      const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
      const modelPath = '/src/features/collaborative-sheet/collaboration/local-collaborative-workbook.ts'
      const { createBlankWorkbook } = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook.js')
      const { createLocalCollaborativeWorkbook } = await import(modelPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/local-collaborative-workbook.js')
      const model = createLocalCollaborativeWorkbook(createBlankWorkbook('aud-document'))
      snapshot = encodeStateAsUpdate(model.document); model.destroy()
    } else {
      const dataPath = '/src/features/collaborative-document/data/blank-document.ts'
      const modelPath = '/src/features/collaborative-document/collaboration/local-collaborative-document.ts'
      const { createBlankDocument } = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-document/data/blank-document.js')
      const { createLocalCollaborativeDocument } = await import(modelPath) as typeof import('../apps/web/src/features/collaborative-document/collaboration/local-collaborative-document.js')
      const model = createLocalCollaborativeDocument()
      model.initialize(createBlankDocument('aud-document', '版本测试'))
      snapshot = encodeStateAsUpdate(model.document); model.destroy()
    }
    let resolve!: (snapshot: Uint8Array) => void
    let reject!: (error: Error) => void
    const pending = new Promise<Uint8Array>((yes, no) => { resolve = yes; reject = no })
    let mode: 'pending' | 'null' | 'immediate' = 'pending'
    const host = document.createElement('div')
    host.id = 'version-aud-test'
    document.body.append(host)
    const app = createApp({ render: () => h(Controls, {
      documentId: 'aud-document', documentTitle: '版本测试', documentType,
      role: 'owner', getSnapshot: () => {
        window.__VERSION_AUD_TEST__!.snapshotCalls++
        return mode === 'null' ? null : mode === 'immediate' ? snapshot : pending
      },
    }) })
    window.__VERSION_AUD_TEST__ = {
      snapshotCalls: 0, snapshot: Array.from(snapshot),
      release: () => resolve(snapshot), fail: () => reject(new Error('snapshot commit test failure')),
      useNull: () => { mode = 'null' }, useImmediate: () => { mode = 'immediate' },
      unmount: () => { app.unmount(); host.remove() },
    }
    app.mount(host)
  }, documentType)
  await expect(page.locator('#version-aud-test').getByRole('button', { name: '保存', exact: true })).toBeVisible()
}

async function listVersions(page: Page) {
  await page.route('**/api/v1/documents/aud-document/versions', async route => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 201, json: { version } })
    return route.fulfill({ json: { versions: [version] } })
  })
}

test('AUD-16: repeated save shortcuts create one version and preserve the snapshot bytes', async ({ page }) => {
  const bodies: Buffer[] = []
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  await page.route('**/api/v1/documents/aud-document/versions', async route => {
    bodies.push(route.request().postDataBuffer() ?? Buffer.alloc(0))
    await gate
    await route.fulfill({ status: 201, json: { version } })
  })
  await mountControls(page)
  const save = page.locator('#version-aud-test').getByRole('button', { name: '保存', exact: true })
  await save.click()
  for (let index = 0; index < 10; index++) await page.keyboard.press('Control+s')
  expect(await page.evaluate(() => window.__VERSION_AUD_TEST__!.snapshotCalls)).toBe(1)
  expect(bodies).toHaveLength(0)
  await expect(save).toBeDisabled()
  await page.evaluate(() => window.__VERSION_AUD_TEST__!.release())
  await expect.poll(() => bodies.length).toBe(1)
  await page.keyboard.press('Control+s')
  expect(await page.evaluate(() => window.__VERSION_AUD_TEST__!.snapshotCalls)).toBe(1)
  const snapshot = await page.evaluate(() => window.__VERSION_AUD_TEST__!.snapshot)
  expect(bodies[0]).toEqual(Buffer.from(snapshot))
  finish()
  await expect(page.getByText('当前内容已保存为新版本。')).toBeVisible()
  await expect(save).toBeEnabled()
})

for (const failure of ['throw', 'null'] as const) {
  test(`AUD-16: ${failure} snapshot shows a message and allows the next manual save`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await listVersions(page); await mountControls(page)
    const save = page.locator('#version-aud-test').getByRole('button', { name: '保存', exact: true })
    if (failure === 'null') await page.evaluate(() => window.__VERSION_AUD_TEST__!.useNull())
    await save.click()
    if (failure === 'throw') await page.evaluate(() => window.__VERSION_AUD_TEST__!.fail())
    await expect(page.locator(failure === 'throw' ? '.el-message--error' : '.el-message--warning')).toBeVisible()
    await expect(save).toBeEnabled()
    await page.evaluate(() => window.__VERSION_AUD_TEST__!.useImmediate())
    await save.click()
    await expect(page.getByText('当前内容已保存为新版本。')).toBeVisible()
    expect(errors).toEqual([])
  })
}

test('AUD-14: closing the version drawer cancels download and cannot reopen an obsolete preview', async ({ page }) => {
  let started = false
  const canceled: string[] = []
  page.on('requestfailed', request => {
    if (request.url().includes('/versions/aud-version/content')) canceled.push(request.url())
  })
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  await listVersions(page)
  await page.route('**/versions/aud-version/content', async route => {
    started = true; await gate
    await route.fulfill({ body: Buffer.from([1, 2, 3]), contentType: 'application/octet-stream' })
  })
  await mountControls(page)
  await page.getByRole('button', { name: '查看版本', exact: true }).click()
  await page.getByRole('button', { name: '查看', exact: true }).click()
  await expect.poll(() => started).toBe(true)
  await page.locator('.el-drawer__close-btn').click()
  await expect(page.locator('.el-drawer')).toBeHidden()
  await expect.poll(() => canceled.length).toBe(1)
  finish()
  // Reopen to verify the old loading state is gone and no preview was mounted.
  await page.getByRole('button', { name: '查看版本', exact: true }).click()
  await expect(page.getByRole('button', { name: '查看', exact: true })).not.toHaveClass(/is-loading/u)
  await expect(page.locator('.document-version-preview')).toHaveCount(0)
  await expect(page.locator('.el-message--error')).toHaveCount(0)
})

for (const kind of ['spreadsheet', 'document'] as const) {
  test(`AUD-14: ${kind} native preview can open, close and reopen without errors`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await listVersions(page); await mountControls(page, kind)
    const snapshot = await page.evaluate(() => window.__VERSION_AUD_TEST__!.snapshot)
    await page.route('**/versions/aud-version/content', route => route.fulfill({
      body: Buffer.from(snapshot), contentType: 'application/vnd.weaveoffice.yjs-update',
    }))
    await page.getByRole('button', { name: '查看版本', exact: true }).click()
    for (let index = 0; index < 3; index++) {
      await page.getByRole('button', { name: '查看', exact: true }).click()
      const preview = page.locator('.document-version-preview')
      await expect(preview.locator('canvas').first()).toBeVisible()
      if (kind === 'spreadsheet') {
        await page.waitForFunction(() => Boolean(window.__SPREADSHEET_VERSION_PREVIEW_E2E__))
        const original = await page.evaluate(() => window.__SPREADSHEET_VERSION_PREVIEW_E2E__!.getCellValue('sheet-1', 0, 0))
        await preview.locator('canvas[id^="univer-sheet-main-canvas_"]').dblclick({ position: { x: 100, y: 45 } })
        await page.keyboard.insertText('预览不可写入')
        await page.keyboard.press('Enter')
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        await expect(page.locator('.sheet-permission-user-dialog:visible')).toHaveCount(0)
        expect(await page.evaluate(() => window.__SPREADSHEET_VERSION_PREVIEW_E2E__!.getCellValue('sheet-1', 0, 0))).toBe(original)
      }
      await preview.locator('.el-dialog__headerbtn').click()
      await expect(preview.locator('canvas')).toHaveCount(0)
      if (kind === 'spreadsheet') expect(await page.evaluate(() => Boolean(window.__SPREADSHEET_VERSION_PREVIEW_E2E__))).toBe(false)
    }
    await page.evaluate(() => window.__VERSION_AUD_TEST__!.unmount())
    expect(errors).toEqual([])
  })
}
