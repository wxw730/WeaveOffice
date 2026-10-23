// Real Vue 2 / Element UI browser test. Office HTTP responses and the unavailable
// host legacy component are fixtures; no database/storage or production services.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { Script } from 'node:vm'
import { parse } from '@vue/compiler-sfc'
import { chromium, expect } from '@playwright/test'
import { loadHostVue2Runtime } from './lib/host-vue2-runtime.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const readComponent = async name => {
  const { descriptor, errors } = parse(await readFile(path.join(root, name), 'utf8'))
  assert.deepEqual(errors, [])
  assert.ok(descriptor.template && descriptor.script && descriptor.styles.length === 1)
  assert.equal(descriptor.script.lang, undefined)
  return { script: descriptor.script.content, template: descriptor.template.content, css: descriptor.styles[0].content }
}
const shell = await readComponent('HostOfficeRoot.txt')
const office = await readComponent('HostOfficeHome.txt')
assert.match(shell.script, /^import HostOfficeHome from '\.\/HostOfficeHome\.vue'$/mu)
assert.match(shell.script, /^const HostLegacyList = null$/mu)
assert.doesNotMatch(shell.template, /iframe|router-view|keep-alive/u)
assert.doesNotMatch(shell.script, /fetch\(|window\.open|document\.cookie/u)
shell.script = shell.script.replace(/^import HostOfficeHome from '\.\/HostOfficeHome\.vue'$/mu, '')
new Script(shell.script.replace('export default', 'globalThis.component ='))
const runtime = await loadHostVue2Runtime(root)
const origin = 'http://127.0.0.1:4391'
const requests = []
const browserErrors = []
const gates = new Set()
const passed = []
const record = text => { passed.push(text); console.log('PASS ' + text) }
let createGate, listGate, rejectLogin = false
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  const gate = { promise, resolve }
  gates.add(gate)
  return gate
}
const documents = Array.from({ length: 90 }, (_, index) => ({
  id: `root-fixture-${index}`, collaborationKey: `root-room-${index}`,
  title: `协作文档 ${index + 1}`, type: index % 2 ? 'document' : 'spreadsheet', role: 'owner',
  createdAt: '2026-10-22T00:00:00.000Z', updatedAt: '2026-10-22T00:00:00.000Z',
}))
const browser = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  context.setDefaultTimeout(10000)
  page.on('pageerror', error => browserErrors.push(error.message))
  await context.route(origin + '/**', async route => {
    const request = route.request(), url = new URL(request.url()), method = request.method()
    if (url.pathname.endsWith('element-icons.woff')) {
      return route.fulfill({ contentType: 'font/woff', body: runtime['element-icons.woff'] })
    }
    if (url.pathname.startsWith('/api/v1/') || url.pathname === '/host-legacy-list') {
      requests.push({ method, path: url.pathname, query: url.search })
      if (url.pathname === '/api/v1/auth/host-login') return route.fulfill(rejectLogin
        ? { status: 503, json: { error: { message: '测试：协作服务暂不可用' } } }
        : { json: { user: { userId: 'HostRootFixture', userName: '根页面测试' } } })
      if (url.pathname === '/api/v1/documents' && method === 'POST') {
        const body = request.postDataJSON()
        if (createGate) await createGate.promise
        return route.fulfill({ status: 201, json: { document: {
          ...documents[0], id: 'created-fixture', collaborationKey: 'created-room', title: body.title, type: body.type,
        } } }).catch(() => {}) // A deliberately destroyed page may already have aborted.
      }
      if (url.pathname === '/api/v1/documents') {
        if (listGate) await listGate.promise
        return route.fulfill({ json: { documents } }).catch(() => {})
      }
      if (url.pathname === '/host-legacy-list') return route.fulfill({ json: { items: ['宿主列表测试条目'] } })
      throw new Error(`Unexpected test request: ${method} ${url.pathname}`)
    }
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;height:100vh"><div id="frame" style="height:100%"><div id="app"></div></div></body></html>' })
  })
  async function mount(configured) {
    await page.goto(origin + '/host-root')
    await page.addScriptTag({ content: runtime['vue.js'].toString() })
    await page.addScriptTag({ content: runtime['element.js'].toString() })
    await page.addStyleTag({ content: runtime['element.css'].toString() + '\n' + office.css + '\n' + shell.css })
    await page.evaluate(({ shell, office, configured }) => {
      if (window.Vue.version !== '2.6.14' || window.ELEMENT.version !== '2.15.14') throw new Error('Unexpected runtime version')
      window.__vueWarnings = []
      window.Vue.config.warnHandler = message => window.__vueWarnings.push(message)
      window.__life = { officeMounted: 0, officeDestroyed: 0, legacyMounted: 0, legacyDestroyed: 0 }
      window.__openCalls = []
      window.open = (...args) => { window.__openCalls.push(args); return null }
      const Home = new Function(office.script.replace('export default', 'return'))()
      Home.template = office.template
      Home.methods.getHostUserId = () => 'HostRootFixture'
      const mounted = Home.mounted, destroyed = Home.beforeDestroy
      Home.mounted = [mounted, function () { window.__life.officeMounted++ }]
      Home.beforeDestroy = [destroyed, function () {
        window.__life.officeDestroyed++
        window.__destroyedOffice = this
      }]
      const Legacy = {
        name: 'HostLegacyListFixture',
        props: { group: { type: String, default: 'default' } },
        data: () => ({ rows: Array.from({ length: 90 }, (_, index) => index + 1), tab: 'list' }),
        template: '<section class="legacy-fixture"><h2>宿主旧列表 {{ group }}</h2><el-tabs v-model="tab"><el-tab-pane label="旧列表内的标签" name="list" /></el-tabs><div v-for="row in rows" :key="row" style="height:40px">旧列表记录 {{ row }}</div></section>',
        mounted() { window.__life.legacyMounted++; fetch('/host-legacy-list?group=' + encodeURIComponent(this.group)) },
        beforeDestroy() { window.__life.legacyDestroyed++ },
      }
      const component = new Function('HostOfficeHome', 'InjectedLegacyList', shell.script
        .replace(/^const HostLegacyList = null$/mu, 'const HostLegacyList = InjectedLegacyList')
        .replace('export default', 'return'))(Home, configured ? Legacy : null)
      component.template = shell.template
      window.rootVm = new window.Vue({ ...component, propsData: { height: '100%' } }).$mount('#app')
    }, { shell, office, configured })
  }
  const officeTab = () => page.getByRole('tab', { name: '协作文档', exact: true })
  const legacyTab = () => page.getByRole('tab', { name: '原文档列表', exact: true })
  const ready = async () => { await expect(page.getByRole('link', { name: '协作文档 1', exact: true })).toBeVisible() }
  const loginCount = () => requests.filter(request => request.path === '/api/v1/auth/host-login').length

  await mount(false)
  await ready()
  await expect(officeTab()).toHaveAttribute('aria-selected', 'true')
  await expect(legacyTab()).toBeVisible()
  assert.equal(loginCount(), 1)
  assert.equal(await page.evaluate(() => window.__life.legacyMounted), 0)
  record('actual Vue 2.6.14 + Element UI 2.15.14; default Office tab mounts existing Home once, legacy stays unloaded')

  await legacyTab().click()
  await expect(page.getByText('请先配置宿主旧列表组件', { exact: true })).toBeVisible()
  await expect(page.locator('.host-office-home')).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__life.officeDestroyed), 1)
  assert.equal(requests.filter(request => request.path === '/host-legacy-list').length, 0)
  record('unconfigured legacy tab displays an explicit setup message, destroys Home and does not invent legacy data or requests')

  await officeTab().click()
  await ready()
  assert.equal(loginCount(), 2)
  assert.equal(await page.evaluate(() => window.__life.officeMounted), 2)
  record('switching back creates a fresh Home and follows its existing host-login/list lifecycle')
  assert.deepEqual(await page.evaluate(() => window.__vueWarnings), [])

  await mount(true)
  await ready()
  await page.evaluate(() => { window.rootVm.legacyListProps = { group: 'archive' } })
  await legacyTab().click()
  await expect(page.getByRole('heading', { name: '宿主旧列表 archive' })).toBeVisible()
  await expect.poll(() => requests.filter(request => request.path === '/host-legacy-list').length).toBe(1)
  assert.equal(await page.evaluate(() => window.__life.legacyMounted), 1)
  assert.equal(requests.at(-1).query, '?group=archive')
  assert.equal(await page.locator('.legacy-fixture .el-tabs__item').evaluate(element => element.getBoundingClientRect().height), 40)
  record('configured Vue legacy fixture mounts lazily with explicit props; root tab styling does not alter nested legacy tabs')

  const legacyScroll = await page.locator('.host-office-root__legacy-pane').evaluate(element => {
    const header = document.querySelector('.host-office-root__tabs > .el-tabs__header')
    const top = header.getBoundingClientRect().top
    element.scrollTop = 600
    return { scrollTop: element.scrollTop, headerTopUnchanged: header.getBoundingClientRect().top === top,
      pageOverflow: document.documentElement.scrollHeight > innerHeight + 1 }
  })
  assert.ok(legacyScroll.scrollTop > 0)
  assert.equal(legacyScroll.headerTopUnchanged, true)
  assert.equal(legacyScroll.pageOverflow, false)
  record('legacy content scrolls inside its pane while top-level tabs and the outer page stay fixed')

  await officeTab().click()
  await ready()
  assert.equal(await page.evaluate(() => window.__life.legacyDestroyed), 1)
  const officeScroll = await page.locator('.host-office-home__panel').evaluate(element => {
    const sidebar = document.querySelector('.host-office-home__sidebar')
    const top = sidebar.getBoundingClientRect().top
    element.scrollTop = 600
    return { scrollTop: element.scrollTop, sidebarTopUnchanged: sidebar.getBoundingClientRect().top === top,
      pageOverflow: document.documentElement.scrollHeight > innerHeight + 1 }
  })
  assert.ok(officeScroll.scrollTop > 0)
  assert.equal(officeScroll.sidebarTopUnchanged, true)
  assert.equal(officeScroll.pageOverflow, false)
  record('switch destroys legacy instance; Office list-only scrolling keeps sidebar, tabs and page fixed')

  await page.setViewportSize({ width: 1100, height: 520 })
  assert.equal(await page.locator('.host-office-root').evaluate(element => Math.round(element.getBoundingClientRect().height)), 520)
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true)
  await page.evaluate(() => { document.getElementById('frame').style.height = 'calc(100vh - 100px)' })
  assert.equal(await page.locator('.host-office-root').evaluate(element => Math.round(element.getBoundingClientRect().height)), 420)
  await page.evaluate(() => { document.getElementById('frame').style.height = '100%' })
  await page.setViewportSize({ width: 1440, height: 900 })
  record('short viewports and a reduced-height host container do not trigger the old Home minimum-height overflow')

  for (const [field, busy, clear] of [
    ['importingType', 'xlsx', ''], ['savingDocumentId', 'rename-fixture', ''], ['memberBusy', true, false],
  ]) {
    await page.evaluate(({ field, busy }) => { window.rootVm.$refs.officeHome[field] = busy }, { field, busy })
    await legacyTab().click()
    await expect(officeTab()).toHaveAttribute('aria-selected', 'true')
    assert.equal(await page.evaluate(() => window.rootVm.activeTab), 'office')
    await page.evaluate(({ field, clear }) => { window.rootVm.$refs.officeHome[field] = clear }, { field, clear })
  }
  await expect(page.locator('.el-message--warning').first()).toContainText('正在提交操作')
  record('import, rename and member mutation busy states reject tab switches with visible feedback')

  createGate = deferred()
  await page.getByRole('button', { name: '新建文档', exact: true }).click()
  await page.getByRole('textbox', { name: '新建名称' }).fill('根页面创建测试')
  const postsBefore = requests.filter(request => request.method === 'POST' && request.path === '/api/v1/documents').length
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => requests.filter(request => request.method === 'POST' && request.path === '/api/v1/documents').length).toBe(postsBefore + 1)
  // Programmatic/keyboard-driven changes must be guarded even while a dialog covers the nav.
  await legacyTab().evaluate(element => element.click())
  assert.equal(await page.evaluate(() => window.rootVm.activeTab), 'office')
  createGate.resolve(); createGate = undefined
  await expect.poll(() => page.evaluate(() => window.__openCalls.length)).toBe(1)
  assert.equal(await page.evaluate(() => window.__openCalls[0][0]), '/collaborative-document/created-room')
  await legacyTab().click()
  await expect(legacyTab()).toHaveAttribute('aria-selected', 'true')
  record('real Home create flow cannot be interrupted by tab switching, opens its final URL once, and unlocks tabs after completion')

  await officeTab().click()
  await ready()
  listGate = deferred()
  const getsBefore = requests.filter(request => request.method === 'GET' && request.path === '/api/v1/documents').length
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect.poll(() => requests.filter(request => request.method === 'GET' && request.path === '/api/v1/documents').length).toBe(getsBefore + 1)
  await legacyTab().click()
  await expect.poll(() => page.evaluate(() => window.__destroyedOffice._officeRuntime.controllers.size)).toBe(0)
  listGate.resolve(); listGate = undefined
  await expect(page.locator('.host-office-home')).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.__openCalls.length), 1)
  record('tab switch during a read cancels Home requests; late results do not remount Office or open windows')

  const loginsBefore = loginCount()
  for (let round = 0; round < 3; round++) {
    await officeTab().click(); await ready()
    await legacyTab().click()
  }
  assert.equal(loginCount(), loginsBefore + 3)
  const life = await page.evaluate(() => window.__life)
  assert.equal(life.officeMounted, life.officeDestroyed)
  assert.equal(life.legacyMounted, life.legacyDestroyed + 1)
  record('repeated switches retain only one active component and issue one host login per Office mount')

  rejectLogin = true
  await officeTab().click()
  await expect(page.getByText('协作系统登录未完成', { exact: true })).toBeVisible()
  await legacyTab().click()
  await expect(legacyTab()).toHaveAttribute('aria-selected', 'true')
  rejectLogin = false
  record('Office authentication/network failure does not prevent switching to the independent host legacy list')

  await officeTab().click()
  await ready()
  await page.evaluate(() => window.rootVm.$message.closeAll())
  await expect(page.locator('.el-message')).toHaveCount(0)
  await mkdir(path.join(root, 'test-results/host-office-root'), { recursive: true })
  await page.screenshot({ path: path.join(root, 'test-results/host-office-root/office.png'), fullPage: true })
  createGate = deferred()
  await page.getByRole('button', { name: '新建文档', exact: true }).click()
  await page.getByRole('textbox', { name: '新建名称' }).fill('销毁后不得弹窗')
  const postsNow = requests.filter(request => request.method === 'POST' && request.path === '/api/v1/documents').length
  await page.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => requests.filter(request => request.method === 'POST' && request.path === '/api/v1/documents').length).toBe(postsNow + 1)
  await page.evaluate(() => window.rootVm.$destroy())
  createGate.resolve(); createGate = undefined
  await expect.poll(() => page.evaluate(() => window.__destroyedOffice._officeRuntime.controllers.size)).toBe(0)
  assert.equal(await page.evaluate(() => window.__openCalls.length), 1)
  assert.deepEqual(await page.evaluate(() => window.__vueWarnings), [])
  assert.deepEqual(browserErrors, [])
  record('root teardown disposes Home during pending work, suppresses late auto-open, and produces no Vue/browser errors')
  console.log(`Host root: ${passed.length} checks passed; Office APIs and the legacy list are test fixtures, no database/storage changes.`)
} finally {
  for (const gate of gates) gate.resolve()
  await browser.close()
}
