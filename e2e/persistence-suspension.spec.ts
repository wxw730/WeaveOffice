import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import * as Y from 'yjs'
import type { CollaborationPersistence } from '../packages/collaboration-core/src/index.js'
import { createCollaborationServer } from '../apps/collaboration/src/main.js'

for (const mobile of [false, true]) for (const kind of ['sheet', 'word'] as const) {
  test(`${kind}: save fault preserves editor, stops idle exit, retries and resyncs both peers (mobile=${mobile})`, async ({ browser }) => {
    test.setTimeout(120_000)
    let failing = false
    let saves = 0
    const durable = new Y.Doc()
    const persistence: CollaborationPersistence = {
      async load() { return Y.encodeStateAsUpdate(durable) },
      async save(_id, update) {
        saves++
        if (failing) throw new Error('Injected SQL failure')
        Y.applyUpdate(durable, update)
      },
      async compact() {}, async replace() { return 1 }, async close() {},
    }
    const server = createCollaborationServer({ host: '127.0.0.1', port: 0, persistence, compactAfterUpdates: 0 })
    const address = await server.listen()
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'],
      ...(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}),
    })
    const room = `suspension-${randomUUID()}`
    const errors: string[] = []
    const open = async (): Promise<Page> => {
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/runtime-config.json', route => route.fulfill({ json: {
        collaboration: { webSocketUrl: `ws://127.0.0.1:${address.port}/collaboration`, roomIdleTimeoutMinutes: 3 },
      } }))
      await page.route(`**/api/v1/documents/${room}/access*`, route => route.fulfill({ json: {
        document: { id: room, title: '保存异常验收', type: 'document', collaborationGeneration: 1 },
        role: 'owner', user: { userId: 'test-owner', userName: '测试者' },
      } }))
      await page.goto(`/collaborative-${kind === 'sheet' ? 'sheet' : 'document'}/${room}`)
      await page.waitForFunction(kind => kind === 'sheet' ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
      return page
    }
    const write = (page: Page, value: string) => page.evaluate(({ kind, value }) => {
      if (kind === 'sheet') window.__COLLABORATIVE_SHEET_E2E__!.setCellValue('budget-sheet', 1, 0, value)
      else return window.__COLLABORATIVE_DOCUMENT_E2E__!.appendText(value)
    }, { kind, value })
    const read = (page: Page) => page.evaluate(kind => kind === 'sheet'
      ? String(window.__COLLABORATIVE_SHEET_E2E__?.getCellValue('budget-sheet', 1, 0) ?? '')
      : window.__COLLABORATIVE_DOCUMENT_E2E__?.getDataStream() ?? '', kind)
    try {
      const a = await open(), b = await open()
      await write(a, '正常内容')
      await expect.poll(() => read(b)).toContain('正常内容')
      await expect.poll(() => saves).toBeGreaterThan(0)
      await a.evaluate(kind => {
        if (kind === 'sheet') window.__OLD_SUSPENSION_DRIVER__ = window.__COLLABORATIVE_SHEET_E2E__
        else window.__OLD_SUSPENSION_DRIVER__ = window.__COLLABORATIVE_DOCUMENT_E2E__
      }, kind)
      failing = true
      await write(a, '故障前到达服务器的内容')
      for (const page of [a, b]) {
        await expect(page.getByTestId('persistence-suspension')).toBeVisible()
        await expect(page.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
        await page.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
        await expect(page.getByRole('dialog', { name: '已自动退出协作' })).not.toBeVisible()
      }
      expect(await a.evaluate(kind => window.__OLD_SUSPENSION_DRIVER__ === (kind === 'sheet'
        ? window.__COLLABORATIVE_SHEET_E2E__ : window.__COLLABORATIVE_DOCUMENT_E2E__), kind)).toBe(true)
      const callsAtPause = saves
      const beforeBlocked = await read(a)
      if (kind === 'word') {
        await expect(a.getByRole('button', { name: '保存', exact: true })).toBeDisabled()
        await expect(a.getByRole('button', { name: '查看版本', exact: true })).toBeDisabled()
      }
      a.once('dialog', dialog => { expect(dialog.message()).toContain('未保存修改'); void dialog.dismiss() })
      await a.getByTestId('persistence-suspension').getByRole('button', { name: '退出', exact: true }).click()
      await expect(a.getByTestId('persistence-suspension')).toBeVisible()
      await expect(a.getByTestId('collaboration-connection')).toHaveAttribute('data-status', 'connected')
      if (!mobile && kind === 'word') {
        await a.evaluate(() => window.__COLLABORATIVE_DOCUMENT_E2E__!.setSelection(0, 4))
        await a.keyboard.press('ControlOrMeta+c')
        await expect.poll(() => a.evaluate(() => navigator.clipboard.readText())).toBe('正常内容')
      } else if (!mobile) {
        // Name-box navigation and copy must remain available while writes pause.
        const nameBox = a.locator('input[value="A1"]')
        await nameBox.fill('A2')
        await a.keyboard.press('Enter')
        await a.keyboard.press('Escape')
        await a.keyboard.press('ControlOrMeta+c')
        await expect.poll(() => a.evaluate(() => navigator.clipboard.readText())).toContain('故障前到达服务器的内容')
      }
      // These go through native facade commands, not a direct Y.Doc write.
      await write(a, '不应写入').catch(() => undefined)
      expect(await read(a)).toBe(beforeBlocked)
      expect(saves).toBe(callsAtPause)
      const nativeWarning = a.getByRole('dialog').getByRole('button', { name: '确定', exact: true })
      if (await nativeWarning.isVisible()) await nativeWarning.click()
      await a.evaluate(kind => {
        if (kind === 'sheet') window.__COLLABORATIVE_SHEET_E2E__!.undoShared()
        else window.__COLLABORATIVE_DOCUMENT_E2E__!.undo()
      }, kind)
      expect(await read(a)).toBe(beforeBlocked)
      const c = await open()
      await expect(c.getByTestId('persistence-suspension')).toBeVisible()
      await expect.poll(() => read(c)).toContain('故障前到达服务器的内容')
      await a.getByRole('button', { name: '重试恢复', exact: true }).click()
      await expect.poll(() => saves).toBe(callsAtPause + 1)
      await expect(a.getByTestId('persistence-suspension')).toBeVisible()
      failing = false
      await b.getByRole('button', { name: '重试恢复', exact: true }).click()
      for (const page of [a, b, c]) {
        await expect(page.getByTestId('persistence-suspension')).not.toBeVisible()
        await page.waitForFunction(kind => kind === 'sheet' ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
      }
      await expect.poll(() => a.evaluate(kind => window.__OLD_SUSPENSION_DRIVER__ !== (kind === 'sheet'
        ? window.__COLLABORATIVE_SHEET_E2E__ : window.__COLLABORATIVE_DOCUMENT_E2E__), kind)).toBe(true)
      await write(a, '恢复后再次编辑')
      await expect.poll(() => read(b)).toContain('恢复后再次编辑')
      await b.reload()
      await b.waitForFunction(kind => kind === 'sheet' ? !!window.__COLLABORATIVE_SHEET_E2E__ : !!window.__COLLABORATIVE_DOCUMENT_E2E__, kind)
      await expect.poll(() => read(b)).toContain('恢复后再次编辑')
      expect(errors).toEqual([])
      await b.evaluate(() => window.dispatchEvent(new Event('weaveoffice:test-room-idle-timeout')))
      await expect(b.getByRole('dialog', { name: '已自动退出协作' })).toBeVisible()
      // Explicitly accepting the save-loss warning now closes or stays on an
      // inert fallback; it must not navigate home or warn a second time.
      await a.evaluate(() => {
        window.__DETAIL_EXIT_CLOSE_ATTEMPTS__ = 0
        window.close = () => { window.__DETAIL_EXIT_CLOSE_ATTEMPTS__!++ }
      })
      failing = true
      await write(a, '退出前再次保存失败')
      await expect(a.getByTestId('persistence-suspension')).toBeVisible()
      let exitConfirmations = 0
      a.on('dialog', async dialog => {
        expect(dialog.type()).toBe('confirm')
        expect(dialog.message()).toContain('未保存修改')
        exitConfirmations++
        await dialog.accept()
      })
      const exitingUrl = a.url()
      await a.getByTestId('persistence-suspension').getByRole('button', { name: '退出', exact: true }).click()
      await expect(a.getByTestId('document-exited-state')).toBeVisible()
      await expect(a).toHaveURL(exitingUrl)
      expect(exitConfirmations).toBe(1)
      expect(await a.evaluate(() => window.__DETAIL_EXIT_CLOSE_ATTEMPTS__)).toBe(1)
      expect(await a.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      })).toBe(false)
      await expect.poll(() => a.evaluate(() => !window.__COLLABORATIVE_SHEET_E2E__ && !window.__COLLABORATIVE_DOCUMENT_E2E__)).toBe(true)
      expect(errors).toEqual([])
    } finally {
      await context.close()
      await server.close()
      durable.destroy()
    }
  })
}

declare global { interface Window { __OLD_SUSPENSION_DRIVER__?: unknown } }
