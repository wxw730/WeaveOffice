import { expect, test } from '@playwright/test'

test('Univer icons forward React 18 object/callback refs and release them without warnings', async ({ page }) => {
  const errors: string[] = []
  const refWarnings: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (/ref.*not a prop|Function components cannot be given refs/.test(message.text())) refWarnings.push(message.text())
  })
  // A real HTML module entry survives Vite's first dependency-optimizer
  // reload; don't await a dynamic import inside a disposable page context.
  await page.goto('/test/fixtures/univer-icon-ref.html', { waitUntil: 'networkidle' })
  const output = page.locator('#icon-ref-result')
  await expect(output).not.toBeEmpty()
  const result: unknown = JSON.parse((await output.textContent())!)
  expect(result).toEqual({
    objectRefMounted: true, callbackRefMounted: true, plainIconRendered: true,
    refStableAfterUpdate: true, refsReleased: true, hostEmptyAfterUnmount: true,
  })
  expect(refWarnings).toEqual([])
  expect(errors).toEqual([])
})
