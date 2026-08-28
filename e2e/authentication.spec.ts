import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { loadEnvFile } from 'node:process'

import {
  createPostgresAuthenticationService,
  SESSION_COOKIE_NAME,
} from '../server/auth/index.js'
import { readDatabaseConfig } from '../server/config/database-config.js'
import { createPostgresDatabase } from '../server/database/index.js'

test.skip(
  process.env.WEAVE_AUTH_E2E !== 'true',
  'Product authentication stack is verified by verify:browser:auth.',
)

test('login cookie protects the document route and authenticates WebSocket access', async ({
  context,
  page,
}) => {
  await page.goto('/collaborative-sheet/demo')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await expect(page.getByRole('heading', { name: '登录' })).toBeVisible()

  await page.getByLabel('密码').fill('wrong-password')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('登录失败')
  await expect(page.getByRole('alert')).toContainText(
    '邮箱或密码不正确，请重新输入。',
  )
  await page.getByLabel('密码').fill('weaveoffice-local')
  await page.getByRole('button', { name: '登录', exact: true }).click()

  await expect(page).toHaveURL(/\/collaborative-sheet\/demo$/)
  await expect(page.getByText('Local Developer')).toBeVisible()
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )

  const secondPage = await context.newPage()
  const thirdPage = await context.newPage()
  await Promise.all([
    secondPage.goto('/collaborative-sheet/demo'),
    thirdPage.goto('/collaborative-sheet/demo'),
  ])
  await Promise.all(
    [secondPage, thirdPage].map(async (currentPage) => {
      await expect(
        currentPage.getByTestId('collaboration-connection'),
      ).toHaveAttribute('data-status', 'connected')
    }),
  )

  for (const currentPage of [page, secondPage, thirdPage]) {
    await expect(
      currentPage.getByTestId('collaboration-user-count'),
    ).toHaveText('1 人在线')
    await expect(
      currentPage.locator('.presence-bar__avatar').first(),
    ).toHaveAttribute('title', /3 个窗口/)
  }

  await secondPage.close()
  await thirdPage.close()

  await page.getByRole('link', { name: '首页' }).click()
  await expect(page.getByRole('heading', { name: '我的文档' })).toBeVisible()
  const demoDocument = page
    .locator('.document-card')
    .filter({ has: page.getByRole('link', { name: 'WeaveOffice Demo' }) })
  await expect(demoDocument).toBeVisible()
  const demoDocumentId = await demoDocument.getAttribute('data-document-id')
  expect(demoDocumentId).toBeTruthy()
  const stableDemoDocument = page.locator(
    `[data-document-id="${demoDocumentId}"]`,
  )
  await stableDemoDocument.getByRole('button', { name: '重命名' }).click()
  await stableDemoDocument
    .getByLabel('文档名称')
    .fill('WeaveOffice Browser Rename')
  await stableDemoDocument.getByRole('button', { name: '保存' }).click()
  await expect(
    stableDemoDocument.getByRole('link', {
      name: 'WeaveOffice Browser Rename',
    }),
  ).toBeVisible()
  await stableDemoDocument.getByRole('button', { name: '重命名' }).click()
  await stableDemoDocument.getByLabel('文档名称').fill('WeaveOffice Demo')
  await stableDemoDocument.getByRole('button', { name: '保存' }).click()
  await expect(
    stableDemoDocument.getByRole('link', { name: 'WeaveOffice Demo' }),
  ).toBeVisible()

  const lifecycleTitle = `Browser Lifecycle ${randomUUID()}`
  await page.getByLabel('新建协作表格').fill(lifecycleTitle)
  await page.getByRole('button', { name: '新建并打开' }).click()
  await expect(page).toHaveURL(/\/collaborative-sheet\/[0-9a-f-]{36}$/)
  const lifecyclePath = new URL(page.url()).pathname
  await expect(page.getByTestId('collaboration-connection')).toHaveAttribute(
    'data-status',
    'connected',
  )
  await page.getByRole('link', { name: '首页' }).click()

  const lifecycleDocument = page
    .locator('.document-card')
    .filter({ has: page.getByRole('link', { name: lifecycleTitle, exact: true }) })
  await expect(lifecycleDocument).toBeVisible()
  const lifecycleDocumentId = await lifecycleDocument.getAttribute(
    'data-document-id',
  )
  expect(lifecycleDocumentId).toBeTruthy()
  const stableLifecycleDocument = page.locator(
    `[data-document-id="${lifecycleDocumentId}"]`,
  )

  loadEnvFile('.env')
  const memberDatabase = createPostgresDatabase(readDatabaseConfig())
  const memberAuthentication = createPostgresAuthenticationService(memberDatabase)
  const memberGrant = await memberAuthentication.register({
    displayName: 'Browser Member',
    email: `browser-member-${randomUUID()}@example.test`,
    password: 'browser-member-password',
  })
  const browser = context.browser()

  if (!browser) {
    throw new Error('The member permission test requires a browser instance.')
  }

  const memberContext = await browser.newContext()

  try {
    await stableLifecycleDocument.getByRole('button', { name: '成员' }).click()
    const memberDialog = page.getByRole('dialog', { name: lifecycleTitle })
    await expect(memberDialog).toBeVisible()
    await memberDialog
      .getByLabel('通过已注册邮箱添加成员')
      .fill(memberGrant.user.email)
    await memberDialog.getByLabel('新成员权限').selectOption('viewer')
    await memberDialog.getByRole('button', { name: '添加成员' }).click()

    const memberRow = memberDialog
      .locator('.member-row')
      .filter({ hasText: memberGrant.user.email })
    await expect(memberRow).toContainText('Browser Member')
    await expect(
      memberRow.getByLabel('Browser Member的权限'),
    ).toHaveValue('viewer')

    await memberContext.addCookies([
      {
        name: SESSION_COOKIE_NAME,
        value: memberGrant.token,
        url: 'http://127.0.0.1:4273',
      },
    ])
    const memberPage = await memberContext.newPage()
    await memberPage.goto('/')
    const memberDocument = memberPage
      .locator(`[data-document-id="${lifecycleDocumentId}"]`)
    await expect(memberDocument).toContainText(lifecycleTitle)
    await expect(memberDocument).toContainText('只读')

    await memberDocument.getByRole('button', { name: '成员' }).click()
    const readonlyMemberDialog = memberPage.getByRole('dialog', {
      name: lifecycleTitle,
    })
    await expect(readonlyMemberDialog).toContainText(
      '只有文档所有者可以调整权限',
    )
    await expect(
      readonlyMemberDialog.getByRole('button', { name: '添加成员' }),
    ).toHaveCount(0)
    await readonlyMemberDialog
      .getByRole('button', { name: '关闭成员管理' })
      .click()

    await memberDocument
      .getByRole('link', { name: lifecycleTitle, exact: true })
      .click()
    await expect(
      memberPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(memberPage.getByText('只读查看')).toBeVisible()

    await memberRow
      .getByLabel('Browser Member的权限')
      .selectOption('editor')
    await expect(memberDialog.getByRole('status')).toContainText(
      '设置为可编辑',
    )
    await memberPage.reload()
    await expect(
      memberPage.getByTestId('collaboration-connection'),
    ).toHaveAttribute('data-status', 'connected')
    await expect(memberPage.getByText('只读查看')).toHaveCount(0)

    page.once('dialog', (dialog) => dialog.accept())
    await memberRow.getByRole('button', { name: '移除' }).click()
    await expect(memberRow).toHaveCount(0)
    await memberPage.reload()
    await expect(memberPage.getByRole('alert')).toContainText('无法打开文档')
    await expect(memberPage.getByRole('alert')).toContainText(
      '文档已被删除、移入回收站，或你没有访问权限。',
    )
    await memberDialog
      .getByRole('button', { name: '关闭成员管理' })
      .click()
    await expect(memberDialog).toHaveCount(0)
  } finally {
    await memberContext.close()
    await memberDatabase.pool.query('delete from users where id = $1', [
      memberGrant.user.id,
    ])
    await memberDatabase.close()
  }

  page.once('dialog', (dialog) => dialog.accept())
  await stableLifecycleDocument
    .getByRole('button', { name: '移到回收站' })
    .click()
  await expect(stableLifecycleDocument).toHaveCount(0)

  await page.goto(lifecyclePath)
  const accessError = page.getByRole('alert')
  await expect(accessError).toContainText('无法打开文档')
  await expect(accessError).toContainText(
    '文档已被删除、移入回收站，或你没有访问权限。',
  )
  await expect(accessError).not.toContainText(
    'You do not have access to this document.',
  )
  await accessError.getByRole('link', { name: '返回文档列表' }).click()
  await page.getByRole('button', { name: '回收站', exact: true }).click()
  await expect(page.getByRole('heading', { name: '回收站' })).toBeVisible()
  await expect(stableLifecycleDocument).toContainText(lifecycleTitle)
  await stableLifecycleDocument.getByRole('button', { name: '恢复' }).click()
  await expect(stableLifecycleDocument).toHaveCount(0)

  await page.getByRole('button', { name: '我的文档', exact: true }).click()
  await expect(stableLifecycleDocument).toContainText(lifecycleTitle)
  page.once('dialog', (dialog) => dialog.accept())
  await stableLifecycleDocument
    .getByRole('button', { name: '移到回收站' })
    .click()
  await page.getByRole('button', { name: '回收站', exact: true }).click()
  await expect(stableLifecycleDocument).toContainText(lifecycleTitle)
  page.once('dialog', (dialog) => dialog.accept())
  await stableLifecycleDocument
    .getByRole('button', { name: '永久删除' })
    .click()
  await expect(stableLifecycleDocument).toHaveCount(0)

  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/collaborative-sheet/demo')
  await expect(page).toHaveURL(/\/login\?redirect=/)
})
