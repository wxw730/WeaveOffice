// Standalone Vue 2 page verification; does not add Vue 2 to the Vue 3 application.
// Downloads pinned test-only Vue/Element runtime assets, or reads them from
// HOST_OFFICE_TEST_RUNTIME_DIR (vue.js, element.js, element.css, element-icons.woff).
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { Script } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import { chromium, expect } from '@playwright/test'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { createMySqlAuthenticationService, createMySqlHostLoginService, SESSION_COOKIE_NAME } from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createSpreadsheetImporter } from '@weaveoffice/spreadsheet-import'
import { createDocxImporter } from '@weaveoffice/document-import'
import { createApiServer } from '../apps/api/src/routes/index.js'
import { cleanupDatabaseTestUsers } from './test-database-fixtures.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = await readFile(path.join(root, 'HostOfficeHome.txt'), 'utf8')
const { descriptor, errors } = parse(source)
assert.deepEqual(errors, [])
assert.ok(descriptor.template && descriptor.script && descriptor.styles.length === 1)
assert.equal(descriptor.script.lang, undefined)
assert.doesNotMatch(descriptor.script.content, /^import\s/mu)
assert.doesNotMatch(descriptor.template.content, /回收站|分享|退出登录|topbar/u)
assert.doesNotMatch(source, /host-office-home__pending|pendingDocument|已保存，已尝试/u)
assert.doesNotMatch(descriptor.script.content, /prepareWindow|finishWindow|closeWaitingWindow|handle\.(?:document|location|opener)|windows: new Set/u)
new Script(descriptor.script.content.replace('export default', 'globalThis.component ='))

const assets = {
  'vue.js': 'vue@2.6.14/dist/vue.js',
  'element.js': 'element-ui@2.15.14/lib/index.js',
  'element.css': 'element-ui@2.15.14/lib/theme-chalk/index.css',
  'element-icons.woff': 'element-ui@2.15.14/lib/theme-chalk/fonts/element-icons.woff',
}
const runtime = Object.fromEntries(await Promise.all(Object.entries(assets).map(async ([name, asset]) => {
  if (process.env.HOST_OFFICE_TEST_RUNTIME_DIR) return [name, await readFile(path.join(process.env.HOST_OFFICE_TEST_RUNTIME_DIR, name))]
  const cache = path.join(root, 'test-results/host-office-home/runtime-vue2.6.14-element2.15.14', name)
  try { return [name, await readFile(cache)] } catch (error) { if (error.code !== 'ENOENT') throw error }
  let lastError
  for (const base of ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/']) {
    try {
      const response = await fetch(base + asset, { signal: AbortSignal.timeout(30000) })
      if (!response.ok) throw new Error(`Test runtime download failed: HTTP ${response.status}`)
      const bytes = Buffer.from(await response.arrayBuffer())
      await mkdir(path.dirname(cache), { recursive: true })
      await writeFile(cache, bytes)
      return [name, bytes]
    } catch (error) { lastError = error }
  }
  throw lastError
})))

const config = readDatabaseConfig()
assert.ok(['127.0.0.1', 'localhost', '::1'].includes(config.host), 'Test only against the local development database')
const database = createMySqlDatabase(config)
const authentication = createMySqlAuthenticationService(database)
const documents = createMySqlDocumentService(database)
const suffix = randomUUID().slice(0, 8)
const ownerId = `HostHomeA_${suffix}`, peerId = `HostHomeB_${suffix}`
const users = [ownerId, peerId]
let browser, api
const passed = []
const record = label => { passed.push(label); console.log('PASS ' + label) }

try {
  for (const [index, userId] of users.entries()) await authentication.register({ userId, userName: `宿主页测试 ${index}`, password: 'host-home-fixture-password' })
  const owned = await documents.create(ownerId, { title: '宿主列表测试表格', type: 'spreadsheet' })
  const differentKey = `host-home-${suffix}`
  await database.execute('update documents set collaboration_key = ? where id = ?', [differentKey, owned.id])
  owned.collaborationKey = differentKey
  const participating = await documents.create(peerId, { title: '只读参与的文档', type: 'document' })
  await documents.addMember(peerId, participating.id, ownerId, 'viewer')
  api = createApiServer({ authenticationMode: 'host', authentication,
    hostLogin: createMySqlHostLoginService(database), documents,
    spreadsheetImporter: createSpreadsheetImporter(), documentImporter: createDocxImporter() })
  browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  context.setDefaultTimeout(15000)
  const page = await context.newPage()
  const browserErrors = []
  page.on('pageerror', error => browserErrors.push(error.message))
  const requests = []
  let rejectLogin = true, rejectCreate = false, rejectImport = false, rejectList = false
  let createBarrier = null, importBarrier = null
  const origin = 'http://127.0.0.1:4389'
  await context.route(origin + '/**', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/')) {
      const method = request.method(), headers = await request.allHeaders()
      requests.push({ method, path: url.pathname, contentType: headers['content-type'], bytes: request.postDataBuffer() })
      if (url.pathname.endsWith('/host-login') && rejectLogin) return route.fulfill({ status: 503, json: { error: { message: '测试登录暂不可用' } } })
      if (method === 'GET' && url.pathname === '/api/v1/documents' && rejectList) return route.fulfill({ status: 401, json: { error: { code: 'AUTHENTICATION_REQUIRED' } } })
      if (method === 'POST' && url.pathname === '/api/v1/documents') {
        if (createBarrier) await createBarrier
        if (rejectCreate) return route.fulfill({ status: 503, json: { error: { message: '测试创建失败' } } })
      }
      if (method === 'POST' && url.pathname.startsWith('/api/v1/imports/')) {
        if (importBarrier) await importBarrier
        if (rejectImport) return route.fulfill({ status: 503, json: { error: { message: '测试导入失败' } } })
      }
      const raw = request.postDataBuffer()
      const payload = headers['content-type'] === 'application/json' && raw ? JSON.parse(raw.toString()) : raw || undefined
      const response = await api.inject({ method, url: url.pathname + url.search, headers, payload })
      return route.fulfill({ status: response.statusCode, headers: response.headers, body: response.body })
    }
    if (url.pathname.endsWith('element-icons.woff')) return route.fulfill({ contentType: 'font/woff', body: runtime['element-icons.woff'] })
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div id="app"></div></body></html>' })
  })
  await page.goto(origin + '/host-home')
  await page.addScriptTag({ content: runtime['vue.js'].toString() })
  await page.addScriptTag({ content: runtime['element.js'].toString() })
  await page.addStyleTag({ content: runtime['element.css'].toString() + '\n' + descriptor.styles[0].content })
  await page.evaluate(({ script, template, userId }) => {
    window.__vueWarnings = []
    window.Vue.config.warnHandler = message => window.__vueWarnings.push(message)
    if (window.Vue.version !== '2.6.14' || window.ELEMENT.version !== '2.15.14') throw new Error('Unexpected legacy runtime version')
    const component = new Function(script.replace('export default', 'return'))()
    component.methods.getHostUserId = function () { return userId }
    component.template = template
    const originalOpen = window.open.bind(window), originalFetch = window.fetch.bind(window)
    window.__openTimeline = []
    window.__openCalls = []
    window.__openLoading = []
    window.__openMode = 'browser'
    window.open = function (...args) {
      window.__openTimeline.push('open')
      window.__openCalls.push(args)
      window.__openLoading.push({ busy: window.hostOfficeVm.operationBusy,
        loadingButtons: document.querySelectorAll('.host-office-home__actions .is-loading, .host-office-home__dialog-actions .is-loading').length })
      if (window.__openMode === 'blocked') return null
      if (window.__openMode === 'throw') throw new Error('测试客户端拒绝打开')
      const handle = originalOpen(...args)
      if (window.__openMode === 'native-null') return null
      if (window.__openMode === 'native-opaque') return new Proxy({}, {
        get() { throw new Error('不能读取客户端窗口对象') },
        set() { throw new Error('不能修改客户端窗口对象') },
      })
      return handle
    }
    window.fetch = function (...args) { window.__openTimeline.push('fetch'); return originalFetch(...args) }
    window.hostOfficeVm = new window.Vue(component).$mount('#app')
  }, { script: descriptor.script.content, template: descriptor.template.content, userId: ownerId })
  const expectedWindowFeatures = await page.evaluate(() => [
    'popup=yes', 'left=0', 'top=0', `width=${window.screen.availWidth}`,
    `height=${window.screen.availHeight}`, 'resizable=yes', 'scrollbars=yes',
  ].join(','))
  const assertOpenCall = (args, href) => assert.deepEqual(args, [href, '_blank', expectedWindowFeatures])

  await expect(page.getByRole('alert')).toContainText('测试登录暂不可用')
  assert.equal(requests.filter(item => item.path === '/api/v1/documents').length, 0)
  rejectLogin = false
  await page.getByRole('button', { name: '重新登录并加载' }).click()
  await expect(page.getByRole('link', { name: owned.title })).toBeVisible()
  assert.ok((await context.cookies()).find(cookie => cookie.name === SESSION_COOKIE_NAME && cookie.httpOnly))
  assert.equal(requests[0].path, '/api/v1/auth/host-login')
  record('Vue 2.6.14 / Element UI 2.15.14 compile/mount; failed login gates all APIs; retry stores real HttpOnly cookie automatically')

  await page.getByRole('menuitem', { name: '我参与的' }).click()
  await expect(page.getByRole('link', { name: participating.title })).toBeVisible()
  await expect(page.getByRole('button', { name: '重命名', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '成员', exact: true }).click()
  await expect(page.getByText('你可以查看成员列表；只有文档所有者可以调整权限。')).toBeVisible()
  await expect(page.getByRole('button', { name: '添加成员', exact: true })).toHaveCount(0)
  await page.locator('.el-dialog__wrapper:visible').getByRole('button', { name: '关闭', exact: true }).click()
  await page.getByRole('menuitem', { name: '我的文档' }).click()
  await expect(page.getByRole('link', { name: owned.title })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '我的文档' })).toHaveClass(/is-active/)
  await expect(page.getByText('回收站', { exact: true })).toHaveCount(0)
  await expect(page.getByText('分享', { exact: true })).toHaveCount(0)
  await mkdir(path.join(root, 'test-results/host-office-home'), { recursive: true })
  await page.screenshot({ path: path.join(root, 'test-results/host-office-home/home.png'), fullPage: true })
  record('owned/participating menus, viewer read-only actions, member visibility and removed features')

  const openExisting = context.waitForEvent('page')
  await page.getByRole('link', { name: owned.title }).click()
  const existingWindow = await openExisting
  await existingWindow.waitForURL(origin + '/collaborative-sheet/' + differentKey)
  assertOpenCall(await page.evaluate(() => window.__openCalls.at(-1)), '/collaborative-sheet/' + differentKey)
  await existingWindow.close()
  record('existing documents pass the real relative details URL, collaborationKey and full available-screen window features, with no blank reservation')

  const create = async (type, title) => {
    await page.getByRole('button', { name: type === 'document' ? '新建文档' : '新建表格', exact: true }).click()
    await page.getByRole('textbox', { name: '新建名称' }).fill(title)
    await page.evaluate(() => { window.__openTimeline = [] })
    const opensBefore = await page.evaluate(() => window.__openCalls.length)
    let release
    createBarrier = new Promise(resolve => { release = resolve })
    const popup = context.waitForEvent('page')
    try {
      await page.getByRole('button', { name: '创建', exact: true }).click()
      await expect(page.locator('.host-office-home__dialog-actions .el-button--primary')).toHaveClass(/is-loading/)
      await expect(page.locator('.host-office-home__dialog-actions .el-button--primary')).toContainText('创建中…')
      await expect(page.getByRole('textbox', { name: '新建名称' })).toBeDisabled()
      assert.equal(await page.evaluate(() => window.__openCalls.length), opensBefore)
    } finally { createBarrier = null; release() }
    const handle = await popup
    await handle.waitForURL(new RegExp('/collaborative-' + (type === 'document' ? 'document' : 'sheet') + '/'))
    assert.deepEqual(await page.evaluate(() => window.__openTimeline), ['fetch', 'open'])
    assertOpenCall(await page.evaluate(() => window.__openCalls.at(-1)), new URL(handle.url()).pathname)
    assert.deepEqual(await page.evaluate(() => window.__openLoading.at(-1)), { busy: false, loadingButtons: 0 })
    assert.equal(await page.evaluate(() => window.__openCalls.length), opensBefore + 1)
    await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
    await expect(page.getByText('已保存，已尝试在新窗口打开', { exact: false })).toHaveCount(0)
    await handle.close()
  }
  await create('document', '宿主新建 Word')
  await create('spreadsheet', '宿主新建 Excel')
  record('new Word/Excel clear Loading before automatic real-URL opening exactly once, request full-screen-sized windows and show no redundant success notice/button')

  const row = page.locator('.el-table__row').filter({ hasText: owned.title })
  await row.getByRole('button', { name: '重命名', exact: true }).click()
  await page.getByRole('textbox', { name: '文档名称' }).fill('宿主重命名成功')
  await page.locator('.host-office-home__rename').getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByRole('link', { name: '宿主重命名成功', exact: true })).toBeVisible()
  record('inline rename calls PATCH with database ID and updates the list')

  await page.locator('.el-table__row').filter({ hasText: '宿主重命名成功' }).getByRole('button', { name: '成员', exact: true }).click()
  const memberDialog = page.locator('.el-dialog__wrapper:visible')
  await memberDialog.getByRole('textbox', { name: '成员工号' }).fill(peerId)
  await memberDialog.getByRole('button', { name: '添加成员', exact: true }).click()
  const memberRow = memberDialog.locator('.el-table__row').filter({ hasText: peerId })
  await expect(memberRow).toBeVisible()
  await memberRow.locator('.el-select input').click()
  await page.locator('.el-select-dropdown:visible').getByText('只读', { exact: true }).click()
  await expect.poll(async () => (await documents.listMembers(ownerId, owned.id)).find(item => item.userId === peerId)?.role).toBe('viewer')
  await expect(memberRow.locator('.el-select input')).toBeEnabled()
  page.once('dialog', dialog => dialog.accept())
  await memberRow.getByRole('button', { name: '移除', exact: true }).click()
  await expect(memberRow).toHaveCount(0)
  await memberDialog.getByRole('button', { name: '添加成员', exact: true }).click()
  await expect(memberRow).toBeVisible()
  await expect(memberRow.locator('.el-select input')).toBeEnabled()
  page.once('dialog', dialog => dialog.accept())
  await memberRow.getByRole('button', { name: '转让所有权', exact: true }).click()
  await expect(memberDialog.getByText('你可以查看成员列表；只有文档所有者可以调整权限。')).toBeVisible()
  assert.equal((await documents.listMembers(ownerId, owned.id)).find(item => item.userId === peerId)?.role, 'owner')
  await memberDialog.getByRole('button', { name: '关闭', exact: true }).click()
  record('member add/change/remove/ownership transfer use real API/SQL and ownership changes update visible controls')

  const workbook = new ExcelJS.Workbook()
  const worksheet = workbook.addWorksheet('测试')
  worksheet.getCell('A1').value = '原生二进制上传'
  worksheet.getCell('A1').fill = { type: 'gradient', gradient: 'angle', degree: 0,
    stops: [{ position: 0, color: { argb: 'FFFF0000' } }, { position: 1, color: { argb: 'FF0000FF' } }] }
  const xlsx = Buffer.from(await workbook.xlsx.writeBuffer())
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>宿主 Word 导入测试</w:t></w:r></w:p></w:body></w:document>')
  const docx = await zip.generateAsync({ type: 'nodebuffer' })
  for (const [type, bytes] of [['xlsx', xlsx], ['docx', docx]]) {
    await page.evaluate(() => { window.__openTimeline = [] })
    const opensBefore = await page.evaluate(() => window.__openCalls.length)
    let release
    importBarrier = new Promise(resolve => { release = resolve })
    const popup = context.waitForEvent('page')
    try {
      await page.locator(`input[type=file][accept^=".${type}"]`).setInputFiles({ name: `宿主导入 ${type}.${type}`, mimeType: 'application/octet-stream', buffer: bytes })
      await expect(page.locator('.host-office-home__actions .el-button.is-loading')).toBeDisabled()
      await expect(page.locator('.host-office-home__actions .el-button.is-loading')).toContainText('导入中…')
      await expect(page.getByRole('button', { name: '新建表格', exact: true })).toBeDisabled()
      assert.equal(await page.evaluate(() => window.__openCalls.length), opensBefore)
    } finally { importBarrier = null; release() }
    const handle = await popup
    await handle.waitForURL(new RegExp('/collaborative-' + (type === 'xlsx' ? 'sheet' : 'document') + '/'))
    assert.deepEqual(await page.evaluate(() => window.__openTimeline), ['fetch', 'open'])
    assertOpenCall(await page.evaluate(() => window.__openCalls.at(-1)), new URL(handle.url()).pathname)
    assert.deepEqual(await page.evaluate(() => window.__openLoading.at(-1)), { busy: false, loadingButtons: 0 })
    assert.equal(await page.evaluate(() => window.__openCalls.length), opensBefore + 1)
    await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
    await expect(page.getByText('已保存，已尝试在新窗口打开', { exact: false })).toHaveCount(0)
    if (type === 'xlsx') {
      await expect(page.locator('.el-alert--warning')).toContainText('文件已导入，请留意兼容性提示')
      await expect(page.locator('.el-alert--warning')).toContainText('渐变或图案填充')
      await page.screenshot({ path: path.join(root, 'test-results/host-office-home/import-warning.png'), fullPage: true })
    } else {
      await expect(page.locator('.el-alert--warning')).toHaveCount(0)
    }
    await handle.close()
    const request = requests.find(item => item.path === '/api/v1/imports/' + type)
    assert.equal(request.bytes.subarray(0, 2).toString(), 'PK')
    assert.ok(request.contentType.startsWith('application/vnd.openxmlformats-officedocument.'))
  }
  record('real XLSX/DOCX import shows Loading and does not open before completion; binary/MIME/cookie remain correct and each success auto-opens exactly once')
  record('real unsupported Excel gradient produces the retained yellow compatibility warning, not a save-success notice; the next clean DOCX clears old warnings')

  rejectCreate = true
  await page.getByRole('button', { name: '新建表格', exact: true }).click()
  await page.getByRole('textbox', { name: '新建名称' }).fill('不应创建')
  const opensBeforeFailure = await page.evaluate(() => window.__openCalls.length)
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await expect(page.locator('.el-message--error').last()).toContainText('测试创建失败')
  assert.ok(!(await documents.list(ownerId)).some(item => item.title === '不应创建'))
  assert.equal(await page.evaluate(() => window.__openCalls.length), opensBeforeFailure)
  await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
  await page.locator('.el-dialog__wrapper:visible').getByRole('button', { name: '取消', exact: true }).click()
  rejectCreate = false
  record('failed creation opens no window, shows no success controls and never retries the mutation')

  rejectImport = true
  await page.locator('input[type=file][accept^=".xlsx"]').setInputFiles({ name: '失败导入.xlsx', mimeType: 'application/octet-stream', buffer: xlsx })
  await expect(page.locator('.el-message--error').last()).toContainText('测试导入失败')
  assert.equal(await page.evaluate(() => window.__openCalls.length), opensBeforeFailure)
  await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
  assert.ok(!(await documents.list(ownerId)).some(item => item.title === '失败导入'))
  rejectImport = false
  record('failed import opens no window and exposes no stale open button or automatic retry')

  await page.evaluate(() => { window.__openMode = 'blocked' })
  await page.getByRole('button', { name: '新建表格', exact: true }).click()
  await page.getByRole('textbox', { name: '新建名称' }).fill('弹窗拦截仍保留成功文档')
  let releaseBlockedCreate
  createBarrier = new Promise(resolve => { releaseBlockedCreate = resolve })
  const beforeCreate = requests.filter(item => item.path === '/api/v1/documents' && item.method === 'POST').length
  const opensBeforeBlocked = await page.evaluate(() => window.__openCalls.length)
  try {
    await page.getByRole('button', { name: '创建', exact: true }).click()
    await page.evaluate(() => { window.hostOfficeVm.createDocument(); window.hostOfficeVm.createDocument() })
  } finally { createBarrier = null; releaseBlockedCreate() }
  await expect(page.getByRole('link', { name: '弹窗拦截仍保留成功文档', exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__openCalls.length)).toBe(opensBeforeBlocked + 1)
  assert.equal(requests.filter(item => item.path === '/api/v1/documents' && item.method === 'POST').length, beforeCreate + 1)
  const requestsAfterCreate = requests.length
  await page.getByRole('link', { name: '弹窗拦截仍保留成功文档', exact: true }).click()
  await page.getByRole('link', { name: '弹窗拦截仍保留成功文档', exact: true }).click()
  assert.equal(requests.length, requestsAfterCreate)
  await expect(page.getByRole('link', { name: '弹窗拦截仍保留成功文档', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
  await expect(page.locator('.el-message--warning')).toHaveCount(0)
  record('blocked auto-open is attempted only once and preserves the document in the list; clicking its title never repeats creation or displays false failure')

  await page.evaluate(() => { window.__openMode = 'native-null' })
  const nullHandlePopup = context.waitForEvent('page')
  await page.getByRole('link', { name: '弹窗拦截仍保留成功文档', exact: true }).click()
  const nullHandleWindow = await nullHandlePopup
  await nullHandleWindow.waitForURL(/\/collaborative-sheet\//)
  await expect(page.locator('.el-message--warning')).toHaveCount(0)
  assert.equal(requests.length, requestsAfterCreate)
  await nullHandleWindow.close()
  await create('spreadsheet', '宿主返回 null 自动打开')
  await expect(page.locator('.el-message--warning')).toHaveCount(0)
  record('simulated native client supports automatic and manual real-URL opening while returning null, without false failure or second automatic attempt')

  await page.evaluate(() => { window.__openMode = 'native-opaque' })
  const opaqueHandlePopup = context.waitForEvent('page')
  await page.getByRole('link', { name: '宿主新建 Word', exact: true }).click()
  const opaqueHandleWindow = await opaqueHandlePopup
  await opaqueHandleWindow.waitForURL(/\/collaborative-document\//)
  await create('document', '宿主不透明句柄自动打开')
  record('simulated native window handle forbids every property read/write, but existing and newly saved documents still open')

  await page.evaluate(() => { window.__openMode = 'throw' })
  await page.getByRole('button', { name: '新建表格', exact: true }).click()
  await page.getByRole('textbox', { name: '新建名称' }).fill('自动打开异常仍保存')
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await expect(page.locator('.el-message--error').last()).toContainText('无法打开文档窗口')
  await expect(page.getByRole('link', { name: '自动打开异常仍保存', exact: true })).toBeVisible()
  assert.equal(await page.evaluate(() => window.hostOfficeVm.operationBusy), false)
  const requestsAfterOpenError = requests.length
  await page.getByRole('link', { name: '自动打开异常仍保存', exact: true }).click()
  await expect(page.locator('.el-message--error').last()).toContainText('无法打开文档窗口')
  assert.equal(requests.length, requestsAfterOpenError)
  await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
  await page.evaluate(() => { window.__openMode = 'browser' })
  record('native automatic/manual opener exceptions give visible feedback, clear Loading, preserve saved content and never replay create/import')

  rejectList = true
  const loginsBefore = requests.filter(item => item.path.endsWith('/host-login')).length
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(page.getByRole('button', { name: '重新登录并加载' })).toBeVisible()
  await expect(page.locator('[data-testid=host-office-list]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '打开文档', exact: true })).toHaveCount(0)
  assert.equal(requests.filter(item => item.path.endsWith('/host-login')).length, loginsBefore)
  rejectList = false
  await page.getByRole('button', { name: '重新登录并加载' }).click()
  await expect(page.getByRole('link', { name: '宿主新建 Word', exact: true })).toBeVisible()
  record('401 fails closed without silent relogin or mutation replay; explicit reauthentication restores the list')

  await page.evaluate(() => { window.hostOfficeVm.$options.activated[0].call(window.hostOfficeVm) })
  assert.equal(requests.filter(item => item.path.endsWith('/host-login')).length, loginsBefore + 1)
  await page.evaluate(() => { window.hostOfficeVm.$options.deactivated[0].call(window.hostOfficeVm); window.hostOfficeVm.$options.activated[0].call(window.hostOfficeVm) })
  await expect.poll(() => requests.filter(item => item.path.endsWith('/host-login')).length).toBe(loginsBefore + 2)
  await expect(page.getByRole('link', { name: '宿主新建 Word', exact: true })).toBeVisible()
  await page.evaluate(() => window.hostOfficeVm.$destroy())
  assert.equal(await page.evaluate(() => window.hostOfficeVm._officeRuntime.controllers.size), 0)
  assert.equal(opaqueHandleWindow.isClosed(), false)
  await opaqueHandleWindow.close()
  const calls = await page.evaluate(() => window.__openCalls)
  assert.ok(calls.every(args => args.length === 3 && /^\/collaborative-(?:sheet|document)\/[^/]+$/.test(args[0])), 'Every open must receive the final relative URL, target and window features')
  for (const args of calls) assertOpenCall(args, args[0])
  assert.deepEqual(browserErrors, [])
  assert.deepEqual(await page.evaluate(() => window.__vueWarnings), [])
  record('keep-alive entry login, first activation deduplication, destroy cleanup and zero Vue/browser runtime errors')
  console.log(`Host homepage: ${passed.length} checks passed. Screenshot: test-results/host-office-home/home.png`)
} finally {
  await browser?.close()
  await api?.close()
  try { await cleanupDatabaseTestUsers(database, users) }
  finally { await database.close() }
}
