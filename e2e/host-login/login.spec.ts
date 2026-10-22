import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { loadEnvFile } from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  createMySqlAuthenticationService, createMySqlHostLoginService, hashSessionToken,
  SESSION_COOKIE_NAME, type AuthenticationMode,
} from '@weaveoffice/auth'
import { createMySqlDatabase, readDatabaseConfig } from '@weaveoffice/database'
import { createMySqlDocumentService } from '@weaveoffice/documents'
import { createApiServer, type ApiServer } from '../../apps/api/src/routes/index.js'
import { cleanupDatabaseTestUsers } from '../../scripts/test-database-fixtures.js'

loadEnvFile(fileURLToPath(new URL('../../.env', import.meta.url)))
const database = createMySqlDatabase(readDatabaseConfig())
const authentication = createMySqlAuthenticationService(database)
const hostLogin = createMySqlHostLoginService(database)
const documents = createMySqlDocumentService(database)
const suffix = randomUUID().slice(0, 8)
const userA = `HostUI_A_${suffix}`, userB = `HostUI_B_${suffix}`, registeredId = `RegisterUI_${suffix}`
const password = 'host-ui-fixture-password'
let api: ApiServer | undefined

test.beforeAll(async () => {
  await authentication.register({ userId: userA, userName: '宿主UI测试 A', password })
  await authentication.register({ userId: userB, userName: '宿主UI测试 B', password })
})
test.afterEach(async () => { await api?.close(); api = undefined })
test.afterAll(async () => {
  try { await cleanupDatabaseTestUsers(database, [userA, userB, registeredId]) }
  finally { await database.close() }
})

/** Real API, cookies and MySQL; only transport is bridged into an isolated server.
 * No production API/Collaboration process or local env file is changed. */
async function openLogin(page: Page, mode: AuthenticationMode, delayHost = false) {
  api = createApiServer({ authenticationMode: mode, authentication, hostLogin, documents })
  const server = api
  const requests: Array<{ path: string; body: unknown }> = []
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url())
    const payload: unknown = request.postData() ? request.postDataJSON() : undefined
    if (request.method() === 'POST') requests.push({ path: url.pathname, body: payload })
    if (delayHost && url.pathname.endsWith('/host-login')) await new Promise(resolve => setTimeout(resolve, 400))
    const response = await server.inject({ method: request.method(), url: url.pathname + url.search,
      payload, headers: await request.allHeaders() })
    await route.fulfill({ status: response.statusCode, headers: response.headers, body: response.body })
  })
  await page.goto('/login?redirect=%2F')
  await expect(page.getByLabel('工号')).toBeVisible()
  await expect.poll(() => page.locator('.login-card').innerText()).not.toContain('无法读取登录方式配置')
  return requests
}

test('local mode hides host login and preserves password login validation', async ({ page }) => {
  const requests = await openLogin(page, 'local')
  await expect(page.getByTestId('host-login-button')).toHaveCount(0)
  await page.getByLabel('工号').fill(userA)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.locator('.el-message--error')).toContainText('请输入密码')
  expect(requests).toHaveLength(0)
  await page.getByLabel('密码').fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('.account-row__identity')).toContainText('宿主UI测试 A')
  expect(requests.map(request => request.path)).toEqual(['/api/v1/auth/login'])
})

test('hybrid host button logs in without a password, persists cookie and reuses session', async ({ page, context }) => {
  const requests = await openLogin(page, 'hybrid')
  await expect(page.getByTestId('host-login-button')).toBeVisible()
  await expect(page.getByLabel('密码')).toBeVisible()
  await page.getByLabel('工号').fill(userA)
  await page.getByTestId('host-login-button').click()
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('.account-row__identity')).toContainText('宿主UI测试 A')
  expect(requests).toEqual([{ path: '/api/v1/auth/host-login', body: { userId: userA } }])
  const cookie = (await context.cookies()).find(cookie => cookie.name === SESSION_COOKIE_NAME)
  expect(cookie?.httpOnly).toBe(true)
  const readSession = () => database.queryRows<{ id: string; expires_at: Date }>(
    'select id, expires_at from sessions where token_hash = ?', [hashSessionToken(cookie!.value)],
  )
  const before = await readSession()
  await page.reload()
  await expect(page.locator('.account-row__identity')).toContainText('宿主UI测试 A')
  await page.goto('/login')
  await expect(page.getByTestId('host-login-button')).toBeVisible()
  await page.getByLabel('工号').fill(userA)
  await page.getByTestId('host-login-button').click()
  await expect(page).toHaveURL(/\/$/)
  expect((await context.cookies()).find(value => value.name === SESSION_COOKIE_NAME)?.value).toBe(cookie!.value)
  expect(await readSession()).toEqual(before)
})

test('host validation and unknown/disabled users stay on login with clear errors', async ({ page }) => {
  const requests = await openLogin(page, 'hybrid')
  const button = page.getByTestId('host-login-button')
  await button.click()
  await expect(page.locator('.el-message--error')).toContainText('请输入工号')
  await page.getByLabel('工号').fill('invalid user')
  await button.click()
  await expect(page.locator('.el-message--error').last()).toContainText('工号格式不正确')
  expect(requests).toHaveLength(0)
  await page.getByLabel('工号').fill(`missing_${suffix}`)
  await button.click()
  await expect(page.locator('.el-message--error').last()).toContainText('该工号不存在或账号已停用')
  await expect(page).toHaveURL(/\/login/)
  await database.execute('update sys_user set status = 0 where user_name = ?', [userB])
  try {
    await page.getByLabel('工号').fill(userB)
    await button.click()
    await expect(page.locator('.el-message--error').last()).toContainText('该工号不存在或账号已停用')
    await expect(page).toHaveURL(/\/login/)
  } finally { await database.execute('update sys_user set status = 1 where user_name = ?', [userB]) }
})

test('pending host login disables repeated clicks and input changes', async ({ page }) => {
  const requests = await openLogin(page, 'hybrid', true)
  await page.getByLabel('工号').fill(userA)
  const button = page.getByTestId('host-login-button')
  await button.click()
  await expect(button).toBeDisabled()
  await expect(page.getByLabel('工号')).toBeDisabled()
  await button.evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click() })
  await expect(page).toHaveURL(/\/$/)
  expect(requests.filter(request => request.path.endsWith('/host-login'))).toHaveLength(1)
})

test('host-only mode hides password/register and Enter submits the host identity', async ({ page }) => {
  const requests = await openLogin(page, 'host')
  await expect(page.getByTestId('host-login-button')).toBeVisible()
  await expect(page.getByLabel('密码')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '没有账号？创建一个' })).toHaveCount(0)
  await page.getByLabel('工号').fill(userA)
  await page.getByLabel('工号').press('Enter')
  await expect(page).toHaveURL(/\/$/)
  expect(requests).toEqual([{ path: '/api/v1/auth/host-login', body: { userId: userA } }])
})

test('switching host user replaces browser identity and revokes old session', async ({ page, context }) => {
  await openLogin(page, 'hybrid')
  await page.getByLabel('工号').fill(userA)
  await page.getByTestId('host-login-button').click()
  await expect(page).toHaveURL(/\/$/)
  const oldToken = (await context.cookies()).find(cookie => cookie.name === SESSION_COOKIE_NAME)!.value
  await page.goto('/login')
  await expect(page.getByTestId('host-login-button')).toBeVisible()
  await page.getByLabel('工号').fill(userB)
  await page.getByTestId('host-login-button').click()
  await expect(page.locator('.account-row__identity')).toContainText('宿主UI测试 B')
  expect(await authentication.authenticate(oldToken)).toBeNull()
})

test('normal registration remains available and does not display a host action', async ({ page }) => {
  await openLogin(page, 'hybrid')
  await expect(page.getByTestId('host-login-button')).toBeVisible()
  await page.getByRole('button', { name: '没有账号？创建一个' }).click()
  await expect(page.getByTestId('host-login-button')).toHaveCount(0)
  await page.getByLabel('用户名').fill('普通注册测试')
  await page.getByLabel('工号').fill(registeredId)
  await page.getByLabel('密码').fill(password)
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect(page.locator('.account-row__identity')).toContainText('普通注册测试')
})

test('configuration failure does not open host login or block ordinary login', async ({ page }) => {
  // Install the specific override after the generic real-API bridge.
  await openLogin(page, 'local')
  await page.route('**/api/v1/auth/config', route => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }))
  await page.reload()
  await expect(page.getByRole('status')).toContainText('无法读取登录方式配置')
  await expect(page.getByTestId('host-login-button')).toHaveCount(0)
  await page.getByLabel('工号').fill(userA)
  await page.getByLabel('密码').fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.locator('.account-row__identity')).toContainText('宿主UI测试 A')
})
