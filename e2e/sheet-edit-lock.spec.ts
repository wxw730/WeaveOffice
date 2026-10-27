import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { FUniver } from '@univerjs/core/facade'
import type { WebsocketCollaborationSession } from '../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session'
import type { StandaloneSpreadsheetSession } from '../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet'

declare global {
  interface Window {
    __SHEET_LOCK_TEST__?: {
      api: FUniver
      session: StandaloneSpreadsheetSession
      connection: WebsocketCollaborationSession
      notices: string[]
    }
  }
}

async function mount(page: Page, room: string, name: string, readOnly = false): Promise<void> {
  await page.goto('/login')
  await page.evaluate(async ({ room, name, readOnly }) => {
    const dataPath = '/src/features/collaborative-sheet/data/blank-workbook.ts'
    const connectionPath = '/src/features/collaborative-sheet/collaboration/websocket-collaboration-session.ts'
    const editorPath = '/src/features/collaborative-sheet/services/create-standalone-spreadsheet.ts'
    const facadePath = '/node_modules/.vite/deps/@univerjs_core_facade.js'
    const uiPath = '/node_modules/.vite/deps/@univerjs_ui.js'
    const { createBlankWorkbook } = await import(dataPath) as typeof import('../apps/web/src/features/collaborative-sheet/data/blank-workbook')
    const { createWebsocketCollaborationSession } = await import(connectionPath) as typeof import('../apps/web/src/features/collaborative-sheet/collaboration/websocket-collaboration-session')
    const { createStandaloneSpreadsheet } = await import(editorPath) as typeof import('../apps/web/src/features/collaborative-sheet/services/create-standalone-spreadsheet')
    const { FUniver: Facade } = await import(facadePath) as typeof import('@univerjs/core/facade')
    const { IMessageService } = await import(uiPath) as typeof import('@univerjs/ui')
    await import('/src/features/collaborative-sheet/styles/univer.css')
    const user = { id: name, name }
    const connection = await createWebsocketCollaborationSession({
      documentId: room, initialWorkbookData: createBlankWorkbook(room), user,
    })
    await connection.waitForSync()
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;inset:0'
    document.body.replaceChildren(host)
    let api: FUniver | undefined
    const newAPI = Facade.newAPI
    Facade.newAPI = wrapped => { api = newAPI(wrapped); return api }
    let session: StandaloneSpreadsheetSession
    try {
      session = await createStandaloneSpreadsheet(host, connection.workbook.toWorkbookData(), {
        collaborativeWorkbook: connection.workbook, collaborationAwareness: connection.awareness, user, readOnly,
      })
    } finally { Facade.newAPI = newAPI }
    if (!api) throw new Error('Missing sheet Facade')
    const notices: string[] = []
    const messages = api.getActiveWorkbook()!.getActiveSheet()!.getInject().get(IMessageService)
    const show = messages.show.bind(messages)
    messages.show = props => { notices.push(String(props.content)); return show(props) }
    window.__SHEET_LOCK_TEST__ = { api, session, connection, notices }
    window.addEventListener('pagehide', () => { session.dispose(); connection.destroy() }, { once: true })
  }, { room, name, readOnly })
  await expect(page.locator('canvas[id^="univer-sheet-main-canvas"]')).toBeVisible()
}

async function clickCell(page: Page, address: string, double = false): Promise<void> {
  const point = await page.evaluate(address => {
    const rect = window.__SHEET_LOCK_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange(address).getCellRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, address)
  const canvas = await page.locator('canvas[id^="univer-sheet-main-canvas"]').boundingBox()
  if (!canvas) throw new Error('Missing sheet canvas')
  if (double) await page.mouse.dblclick(canvas.x + point.x, canvas.y + point.y)
  else await page.mouse.click(canvas.x + point.x, canvas.y + point.y)
}

const editing = (page: Page) => page.evaluate(() => window.__SHEET_LOCK_TEST__!.api.getActiveWorkbook()!.isCellEditing())
const locks = (page: Page) => page.evaluate(() => window.__SHEET_LOCK_TEST__!.connection.awareness.getSnapshot().connections
  .filter(presence => !!presence.editingCell).map(presence => ({
    clientId: presence.clientId, local: presence.isLocal, name: presence.user.name, range: presence.editingCell!.range,
  })))
const values = (page: Page, address = 'A1:C2') => page.evaluate(address => window.__SHEET_LOCK_TEST__!.api
  .getActiveWorkbook()!.getActiveSheet()!.getRange(address).getValues(true)
  .map(row => row.map(value => typeof value === 'object' && value !== null ? value.toPlainText() : value ?? null)), address)
async function start(page: Page, address = 'A1'): Promise<void> {
  await clickCell(page, address, true)
  await expect.poll(() => editing(page)).toBe(true)
}

test('actual edit owns a soft lock; selection alone does not, other cells and submit still synchronize', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-lock-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
    await clickCell(a, 'A1')
    expect(await locks(a)).toEqual([])
    await start(a)
    await a.keyboard.type('draft')
    await expect.poll(() => locks(b)).toEqual([expect.objectContaining({ name: 'Alice', local: false })])
    await clickCell(b, 'A1', true)
    expect(await editing(b)).toBe(false)
    expect(await b.evaluate(() => window.__SHEET_LOCK_TEST__!.notices)).toContain('Alice 正在编辑该单元格，请稍后再试。')
    expect(await values(b, 'A1')).toEqual([[null]])
    await start(b, 'B1')
    await b.keyboard.type('peer')
    await b.keyboard.press('Enter')
    await expect.poll(() => values(a, 'B1')).toEqual([['peer']])
    await expect.poll(() => locks(a)).toHaveLength(1)
    await a.keyboard.press('Enter')
    await expect.poll(() => values(b, 'A1:B1')).toEqual([['draft', 'peer']])
    await expect.poll(() => locks(b)).toEqual([])
    await start(b)
    await b.keyboard.press('Escape')
    await expect.poll(() => locks(a)).toEqual([])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('locked cells reject value/style/delete, atomic paste, cut-source, fill, move and structural changes', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const room = `sheet-lock-commands-${randomUUID()}`
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
    await b.evaluate(() => window.__SHEET_LOCK_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      .getRange('A1:C2').setValues([['base', 'safe', 'copy'], [null, null, 'copy2']]))
    await expect.poll(() => values(a, 'A1')).toEqual([['base']])
    await start(a)
    await expect.poll(() => locks(b)).toHaveLength(1)
    await clickCell(b, 'A1')
    await b.keyboard.press('Backspace')
    await b.evaluate(() => {
      const { api } = window.__SHEET_LOCK_TEST__!
      const cell = api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1')
      cell.setValue('blocked'); cell.setBackgroundColor('#ff0000'); cell.setNumberFormat('0.00')
    })
    expect(await values(b, 'A1')).toEqual([['base']])
    const results = await b.evaluate(async () => {
      const { session, api } = window.__SHEET_LOCK_TEST__!
      const d = session.testDriver, s = d.getActiveSheetId()
      const r = (row: number, col: number, rows = 1, cols = 1) => ({
        startRow: row, endRow: row + rows - 1, startColumn: col, endColumn: col + cols - 1,
      })
      const rowsBefore = api.getActiveWorkbook()!.getActiveSheet()!.getMaxRows()
      const paste = await d.copyRange(s, r(0, 2, 2), s, r(0, 0))
      const cut = await d.copyRange(s, r(0, 0), s, r(2, 0), 'default-paste', true)
      const fill = await d.autoFill(s, r(0, 2), r(0, 0, 1, 3))
      const move = await d.moveRange(s, r(0, 0), s, r(2, 1))
      d.insertRows(s, 0, 1)
      const rowsAfterInsert = api.getActiveWorkbook()!.getActiveSheet()!.getMaxRows()
      d.deleteRows(s, 0, 1)
      const rowsAfter = api.getActiveWorkbook()!.getActiveSheet()!.getMaxRows()
      const style = d.getCellStyleData(s, 0, 0)
      d.setColumnWidth(s, 0, 140); d.setRowHeight(s, 0, 42)
      return { paste, cut, fill, move, rowsBefore, rowsAfterInsert, rowsAfter, style }
    })
    expect(results).toMatchObject({ paste: false, cut: false, fill: false, move: false })
    expect(results.rowsAfter).toBe(results.rowsBefore)
    expect(results.rowsAfterInsert).toBe(results.rowsBefore)
    expect(results.style?.bg?.rgb).not.toBe('#ff0000')
    expect(results.style?.n?.pattern).not.toBe('0.00')
    expect(await values(b, 'A1:A3')).toEqual([['base'], [null], [null]])
    await expect.poll(() => a.evaluate(() => {
      const d = window.__SHEET_LOCK_TEST__!.session.testDriver, s = d.getActiveSheetId()
      return [d.getColumnWidth(s, 0), d.getRowHeight(s, 0)]
    })).toEqual([140, 42])
    await a.keyboard.press('Escape')
    await expect.poll(() => locks(b)).toEqual([])
    // A larger paste whose selected top-left cell is free must also be atomic.
    await start(a, 'A2')
    await expect.poll(() => locks(b)).toHaveLength(1)
    expect(await b.evaluate(() => {
      const d = window.__SHEET_LOCK_TEST__!.session.testDriver, s = d.getActiveSheetId()
      return d.copyRange(s, { startRow: 0, endRow: 1, startColumn: 2, endColumn: 2 },
        s, { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 })
    })).toBe(false)
    expect(await values(b, 'A1:A2')).toEqual([['base'], [null]])
    await a.keyboard.press('Escape')
    await expect.poll(() => locks(b)).toEqual([])
    const paste = await b.evaluate(() => {
      const d = window.__SHEET_LOCK_TEST__!.session.testDriver, s = d.getActiveSheetId()
      return d.copyRange(s, { startRow: 0, endRow: 1, startColumn: 2, endColumn: 2 },
        s, { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 })
    })
    expect(paste).toBe(true)
    await expect.poll(() => values(a, 'A1:A2')).toEqual([['copy'], ['copy2']])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('rapid cell switches, explicit commit and editing pause do not leave stale locks', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage(), late = await browser.newPage()
  try {
    const room = `sheet-lock-lifecycle-${randomUUID()}`
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
    await start(a); await a.keyboard.type('first')
    await clickCell(a, 'B1', true)
    await expect.poll(() => locks(b)).toEqual([expect.objectContaining({ range: {
      startRow: 0, endRow: 0, startColumn: 1, endColumn: 1,
    } })])
    await a.keyboard.type('second')
    await mount(late, room, 'Late')
    await expect.poll(() => locks(late)).toHaveLength(1)
    await clickCell(late, 'B1', true)
    expect(await editing(late)).toBe(false)
    // The existing export/save preparation commits through the native editor.
    await a.evaluate(() => window.__SHEET_LOCK_TEST__!.session.commitPendingEdits())
    await expect.poll(() => values(b, 'A1:B1')).toEqual([['first', 'second']])
    await expect.poll(() => locks(b)).toEqual([])
    await start(a, 'B1'); await a.keyboard.type('discard on pause')
    await a.evaluate(() => window.__SHEET_LOCK_TEST__!.session.setEditingPaused(true))
    await expect.poll(() => editing(a)).toBe(false)
    await expect.poll(() => locks(b)).toEqual([])
    expect(await values(b, 'B1')).toEqual([['second']])
    await a.evaluate(() => window.__SHEET_LOCK_TEST__!.session.setEditingPaused(false))
    await start(a, 'B1'); await a.keyboard.press('Escape')
    await expect.poll(() => locks(b)).toEqual([])
  } finally { await a.close(); await b.close(); await late.close() }
})

test('native formulas still calculate on commit while another cell is being edited', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  const errors: string[] = []
  for (const page of [a, b]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `sheet-lock-formula-${randomUUID()}`
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
    await a.evaluate(() => window.__SHEET_LOCK_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      .getRange('A1:B1').setValues([[1, '=A1*2']]))
    await expect.poll(() => values(b, 'B1')).toEqual([[2]])
    await start(b, 'B1')
    await expect.poll(() => locks(a)).toHaveLength(1)
    await start(a, 'A1')
    await a.keyboard.press('ControlOrMeta+a'); await a.keyboard.type('3'); await a.keyboard.press('Enter')
    await expect.poll(() => values(a, 'A1:B1')).toEqual([[3, 6]])
    await expect.poll(() => values(b, 'A1:B1')).toEqual([[3, 6]])
    expect(await editing(b)).toBe(true)
    await b.keyboard.press('Escape')
    await expect.poll(() => locks(a)).toEqual([])
    expect(errors).toEqual([])
  } finally { await a.close(); await b.close() }
})

test('mobile sheet entry shares the same advisory occupation with desktop', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const mobile = await context.newPage(), desktop = await browser.newPage()
  const errors: string[] = []
  for (const page of [mobile, desktop]) page.on('pageerror', error => errors.push(error.message))
  try {
    const room = `sheet-lock-mobile-${randomUUID()}`
    await mount(mobile, room, 'Mobile'); await mount(desktop, room, 'Desktop')
    await start(mobile)
    await mobile.keyboard.insertText('移动端')
    await expect.poll(() => locks(desktop)).toHaveLength(1)
    await clickCell(desktop, 'A1', true)
    expect(await editing(desktop)).toBe(false)
    await mobile.evaluate(() => window.__SHEET_LOCK_TEST__!.session.commitPendingEdits())
    await expect.poll(() => values(desktop, 'A1')).toEqual([['移动端']])
    await expect.poll(() => locks(desktop)).toEqual([])
    expect(errors).toEqual([])
  } finally { await context.close(); await desktop.close() }
})

test('merge claims cover all children; Escape cancels draft and read-only peers never claim', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage(), viewer = await browser.newPage()
  const room = `sheet-lock-merge-${randomUUID()}`
  try {
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob'); await mount(viewer, room, 'Viewer', true)
    await a.evaluate(() => window.__SHEET_LOCK_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!.getRange('A1:B2').merge())
    await expect.poll(() => b.evaluate(() => window.__SHEET_LOCK_TEST__!.api.getActiveWorkbook()!.getActiveSheet()!
      .getSheet().getMergedCell(1, 1)?.endColumn)).toBe(1)
    await start(a, 'A1:B2')
    await a.keyboard.type('discard')
    await expect.poll(() => locks(b)).toEqual([expect.objectContaining({ range: {
      startRow: 0, endRow: 1, startColumn: 0, endColumn: 1,
    } })])
    await clickCell(b, 'A1:B2', true)
    expect(await editing(b)).toBe(false)
    await clickCell(viewer, 'C1', true)
    expect(await editing(viewer)).toBe(false)
    expect((await locks(a)).some(lock => lock.name === 'Viewer')).toBe(false)
    await a.keyboard.press('Escape')
    await expect.poll(() => locks(b)).toEqual([])
    expect(await values(b, 'A1')).toEqual([[null]])
    await start(b, 'A1:B2'); await b.keyboard.press('Enter')
    await expect.poll(() => locks(a)).toEqual([])
  } finally { await a.close(); await b.close(); await viewer.close() }
})

for (const entry of ['F2', 'direct', 'formula'] as const) {
  test(`${entry} entry advertises and releases occupation, character undo remains native`, async ({ browser }) => {
    const a = await browser.newPage(), b = await browser.newPage()
    try {
      const room = `sheet-lock-entry-${randomUUID()}`
      await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
      await clickCell(a, 'A1')
      if (entry === 'formula') await a.locator('canvas').first().click({ position: { x: 24, y: 12 } })
      else if (entry === 'F2') await a.keyboard.press('F2')
      else await a.keyboard.type('x')
      await expect.poll(() => editing(a)).toBe(true)
      await expect.poll(() => locks(b)).toHaveLength(1)
      await a.keyboard.type('123')
      await a.keyboard.press('ControlOrMeta+z')
      expect(await editing(a)).toBe(true)
      expect(await values(b, 'A1')).toEqual([[null]])
      await a.keyboard.press('Escape')
      await expect.poll(() => locks(b)).toEqual([])
      await start(b); await b.keyboard.press('Escape')
    } finally { await a.close(); await b.close() }
  })
}

test('shared undo waits for peer edit; native draft undo and unrelated normal editing remain available', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  try {
    const room = `sheet-lock-history-${randomUUID()}`
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
    await b.evaluate(() => {
      const state = window.__SHEET_LOCK_TEST__!
      state.api.getActiveWorkbook()!.getActiveSheet()!.getRange('B1').setValue('keep')
      state.session.testDriver.stopUndoCapturing()
    })
    await expect.poll(() => values(a, 'B1')).toEqual([['keep']])
    await start(a)
    await expect.poll(() => locks(b)).toHaveLength(1)
    await b.evaluate(() => window.__SHEET_LOCK_TEST__!.api.executeCommand('univer.command.undo'))
    expect(await values(b, 'B1')).toEqual([['keep']])
    await start(b, 'B1')
    await b.keyboard.type('123'); await b.keyboard.press('ControlOrMeta+z')
    expect(await editing(b)).toBe(true)
    await b.keyboard.press('Escape'); await a.keyboard.press('Escape')
    await expect.poll(() => locks(b)).toEqual([])
    await b.evaluate(() => window.__SHEET_LOCK_TEST__!.api.executeCommand('univer.command.undo'))
    await expect.poll(() => values(a, 'B1')).toEqual([[null]])
  } finally { await a.close(); await b.close() }
})

test('disconnect releases occupation and reconnect cancels a stale draft when the cell now has an owner', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  try {
    const room = `sheet-lock-reconnect-${randomUUID()}`
    // Same user in two browsers must still count as two independent editing connections.
    await mount(a, room, 'Alice'); await mount(b, room, 'Alice')
    const clientId = (page: Page) => page.evaluate(() => window.__SHEET_LOCK_TEST__!.connection.awareness
      .getSnapshot().connections.find(p => p.isLocal)!.clientId)
    // The reconnecting lower ID must not steal an established higher-ID claim.
    const offline = (await clientId(a)) < (await clientId(b)) ? a : b
    const owner = offline === a ? b : a
    await start(offline); await offline.keyboard.type('offline draft')
    await expect.poll(() => locks(owner)).toHaveLength(1)
    await offline.evaluate(() => window.__SHEET_LOCK_TEST__!.connection.disconnect())
    await expect.poll(() => locks(owner)).toEqual([])
    expect(await editing(offline)).toBe(true)
    await start(owner); await owner.keyboard.type('new owner')
    await offline.evaluate(() => window.__SHEET_LOCK_TEST__!.connection.reconnect())
    await expect.poll(() => editing(offline)).toBe(false)
    expect(await editing(owner)).toBe(true)
    await owner.keyboard.press('Enter')
    await expect.poll(() => values(offline, 'A1')).toEqual([['new owner']])
    expect(await offline.evaluate(() => window.__SHEET_LOCK_TEST__!.notices)).toContain('Alice 正在编辑该单元格，本次未提交编辑已取消。')
    await start(owner, 'B1')
    await expect.poll(() => locks(offline)).toHaveLength(1)
    await owner.close()
    await expect.poll(() => locks(offline)).toEqual([])
    await start(offline, 'B1'); await offline.keyboard.press('Escape')
  } finally { if (!a.isClosed()) await a.close(); if (!b.isClosed()) await b.close() }
})

test('near-simultaneous online claims converge by connection ID, without submitting the losing draft', async ({ browser }) => {
  const a = await browser.newPage(), b = await browser.newPage()
  let hold = false
  const pending: Array<() => void> = []
  const errors: string[] = []
  for (const page of [a, b]) {
    page.on('pageerror', error => errors.push(error.message))
    await page.routeWebSocket(/\/collaboration\//u, socket => {
      const server = socket.connectToServer()
      socket.onMessage(message => {
        // Only delay client Awareness messages, never document/sync messages.
        if (hold && Buffer.isBuffer(message) && message[0] === 1) pending.push(() => server.send(message))
        else server.send(message)
      })
    })
  }
  try {
    const room = `sheet-lock-race-${randomUUID()}`
    await mount(a, room, 'Alice'); await mount(b, room, 'Bob')
    hold = true
    await start(a); await a.keyboard.type('Alice draft')
    await start(b); await b.keyboard.type('Bob draft')
    expect(await editing(a)).toBe(true); expect(await editing(b)).toBe(true)
    const aId = (await locks(a)).find(lock => lock.local)!.clientId
    const bId = (await locks(b)).find(lock => lock.local)!.clientId
    const winner = aId < bId ? a : b, loser = aId < bId ? b : a
    const winningText = aId < bId ? 'Alice draft' : 'Bob draft'
    expect(pending.length).toBeGreaterThan(0)
    hold = false
    for (const send of pending.splice(0)) send()
    await expect.poll(() => editing(loser)).toBe(false)
    expect(await editing(winner)).toBe(true)
    expect(await values(winner, 'A1')).toEqual([[null]])
    await winner.keyboard.press('Enter')
    await expect.poll(() => values(loser, 'A1')).toEqual([[winningText]])
    await expect.poll(() => locks(loser)).toEqual([])
    // Deterministic priority applies only to simultaneous claims: a known
    // higher-ID owner still excludes a later lower-ID connection.
    await start(loser, 'B1')
    await expect.poll(() => locks(winner)).toHaveLength(1)
    await clickCell(winner, 'B1', true)
    expect(await editing(winner)).toBe(false)
    expect(await editing(loser)).toBe(true)
    await loser.keyboard.press('Escape')
    expect(errors).toEqual([])
  } finally { hold = false; await a.close(); await b.close() }
})
