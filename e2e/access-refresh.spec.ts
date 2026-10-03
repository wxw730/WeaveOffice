import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { readSessionToken, SESSION_COOKIE_NAME } from '@weaveoffice/auth'
import { createCollaborationServer } from '../apps/collaboration/src/main.js'
import { createCollaborationAccessRefresher } from '../apps/api/src/collaboration-admin-client.js'

for (const kind of ['sheet', 'word'] as const) for (const mobile of [false, true]) {
  test(`${kind}: affected user reloads read-only then loses access; other peer stays writable (mobile=${mobile})`, async ({ browser }) => {
    const id = randomUUID(), token = 'access-test-internal'
    let affectedRole: 'editor' | 'viewer' | null = 'editor'
    let checks = 0
    const server = createCollaborationServer({ host: '127.0.0.1', port: 0, internalToken: token,
      authorize(context) {
        checks++
        const userId = readSessionToken(context.request.headers.cookie)
        const role = userId === 'owner' ? 'owner' : userId === 'affected' ? affectedRole : null
        return role && userId ? { userId, role, canWrite: role !== 'viewer', collaborationGeneration: 1 } : false
      },
    })
    const address = await server.listen()
    const refresher = createCollaborationAccessRefresher({ baseUrl: `http://127.0.0.1:${address.port}`, token })
    const contexts = await Promise.all(['owner', 'affected'].map(async userId => {
      const context = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {})
      await context.addCookies([{ name: SESSION_COOKIE_NAME, value: userId, domain: '127.0.0.1', path: '/' }])
      await context.route('**/runtime-config.json', route => route.fulfill({ json: {
        collaboration: { webSocketUrl: `ws://127.0.0.1:${address.port}/collaboration`, roomIdleTimeoutMinutes: 3 },
      } }))
      await context.route('**/api/v1/auth/me', route => route.fulfill({ json: { user: { userId, userName: userId } } }))
      await context.route(`**/api/v1/documents/${id}/access*`, route => {
        const role = userId === 'owner' ? 'owner' : affectedRole
        return role ? route.fulfill({ json: {
          document: { id, title: '权限变更浏览器验收', type: kind === 'sheet' ? 'spreadsheet' : 'document', collaborationGeneration: 1 },
          role, user: { userId, userName: userId },
        } }) : route.fulfill({ status: 403, json: { error: { code: 'DOCUMENT_ACCESS_DENIED', message: 'Denied' } } })
      })
      return context
    }))
    const errors: string[] = []
    const pages = await Promise.all(contexts.map(context => context.newPage()))
    const ready = (page: Page) => page.waitForFunction(kind => kind === 'sheet'
      ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
    const write = (page: Page, value: string) => page.evaluate(({ kind, value }) => kind === 'sheet'
      ? window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('sheet-1', 1, 0, value)
      : window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText(value), { kind, value })
    const read = (page: Page) => page.evaluate(kind => kind === 'sheet'
      ? String(window.__COLLABORATIVE_SHEET_E2E__!.getCellValue('sheet-1', 1, 0) ?? '')
      : window.__COLLABORATIVE_DOCUMENT_E2E__!.getDataStream(), kind)
    try {
      for (const page of pages) {
        page.on('pageerror', error => errors.push(error.message))
        await page.goto(`/collaborative-${kind === 'sheet' ? 'sheet' : 'document'}/${id}`)
        await ready(page)
      }
      const [owner, affected] = pages as [Page, Page]
      await write(affected, '变更前内容')
      await expect.poll(() => read(owner)).toContain('变更前内容')
      await owner.evaluate(() => { window.__ACCESS_OLD_DRIVER__ = window.__COLLABORATIVE_SHEET_E2E__ ?? window.__COLLABORATIVE_DOCUMENT_E2E__ })
      await affected.evaluate(() => sessionStorage.setItem('access-reload-marker', 'before'))
      const beforeChange = checks
      affectedRole = 'viewer'
      await refresher.refresh({ documentId: id, userIds: ['affected'] })
      await expect(affected.getByText('只读查看', { exact: true })).toBeVisible()
      await ready(affected)
      expect(await affected.evaluate(() => sessionStorage.getItem('access-reload-marker'))).toBe('before')
      expect(await owner.evaluate(() => window.__ACCESS_OLD_DRIVER__ === (window.__COLLABORATIVE_SHEET_E2E__ ?? window.__COLLABORATIVE_DOCUMENT_E2E__))).toBe(true)
      expect(checks).toBe(beforeChange + 2) // recheck once + one fresh handshake
      await write(owner, '变更后内容')
      await expect.poll(() => read(affected)).toContain('变更后内容')
      const beforeBlocked = await read(owner)
      await write(affected, '只读禁止内容').catch(() => undefined)
      expect(await read(owner)).toBe(beforeBlocked)
      affectedRole = null
      await refresher.refresh({ documentId: id, userIds: ['affected'] })
      await expect(affected.getByText('无法打开文档', { exact: true })).toBeVisible()
      expect(await affected.evaluate(() => !!window.__COLLABORATIVE_SHEET_E2E__ || !!window.__COLLABORATIVE_DOCUMENT_E2E__)).toBe(false)
      await write(owner, '未受影响的编辑')
      await expect.poll(() => read(owner)).toContain('未受影响的编辑')
      expect(errors).toEqual([])
    } finally {
      await Promise.all(contexts.map(context => context.close()))
      await server.close()
    }
  })
}

declare global { interface Window { __ACCESS_OLD_DRIVER__?: unknown } }
