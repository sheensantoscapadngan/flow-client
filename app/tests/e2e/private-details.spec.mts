// Private details stay out of what Flow posts (design.md section 54): a comment whose draft names a person and their
// email address goes up with a made-up address, the card then shows the comment as it was posted and says how many
// details Flow replaced, and when the check cannot run nothing is posted, the draft stays and Post tries again. On the
// demo review whose comments are drafted (to the stand-in of GitHub only). Saved in light and dark to
// docs/ux/private-details-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const ADDRESS = 'zelda@northwind.test-mail.com'
let app: ElectronApplication
let page: Page
let userData: string

type G = { __flowCommentBodies?: string[][]; __flowPrivateFail?: boolean }

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-private-details-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1134, 860))
  await page.setViewportSize({ width: 1134, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(200)
    await screenshot(page, join(shots, `private-details-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const sent = () => app.evaluate(() => (globalThis as unknown as G).__flowCommentBodies ?? [])

test('a comment goes up with private details replaced, and the card shows it as posted', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Retry failed card payments' }).locator('.tile-title').click()
  await page.getByTestId('tab-comments').click()
  const drafts = page.getByTestId('comments').getByTestId('draft')
  await expect(drafts.first().getByTestId('draft-post')).toBeEnabled({ timeout: 10_000 })
  const first = drafts.first()

  // The person names who reported it, with their address, in the draft.
  await first.hover()
  await first.getByTestId('draft-edit').click()
  await first.getByTestId('draft-body').fill(`Zelda (${ADDRESS}) hit this with an empty list. Could it return 0 then?`)
  await first.getByTestId('draft-save').click()
  await expect(first).toContainText(ADDRESS)

  // The check can't run: nothing goes to GitHub, the draft is as it was, and the comment says so with Try again.
  await app.evaluate(() => {
    ;(globalThis as unknown as G).__flowPrivateFail = true
  })
  await first.getByTestId('draft-post').click()
  await expect(first.getByTestId('draft-post-why')).toHaveText(
    'Couldn\'t post it: The check for private details couldn’t run, so nothing was posted. Your draft is kept. Try again.')
  await expect(first).toHaveAttribute('data-posted', 'false')
  await expect(first).toContainText(ADDRESS)
  expect(await sent()).toEqual([])
  await shoot('not-checked')

  // Trying again posts it: GitHub gets the made-up address, and the card shows the comment as it went up.
  await first.getByTestId('draft-post-retry').click()
  await expect(first).toHaveAttribute('data-posted', 'true')
  expect(await sent()).toEqual([['Zelda (user@example.com) hit this with an empty list. Could it return 0 then?']])
  await expect(first).toContainText('Zelda (user@example.com) hit this with an empty list.')
  await expect(first).not.toContainText(ADDRESS)
  await expect(first.getByTestId('draft-private')).toHaveText('Flow replaced 1 private detail before posting.')
  await shoot('posted')

  // A comment with nothing private in it goes up as written, and says nothing about it.
  const second = drafts.nth(1)
  const words = (await second.locator('.min-w-0.text-\\[13px\\]').first().innerText()).trim()
  await second.getByTestId('draft-post').click()
  await expect(second).toHaveAttribute('data-posted', 'true')
  await expect(second.getByTestId('draft-private')).toHaveCount(0)
  expect((await sent()).length).toBe(2)
  expect(words.length).toBeGreaterThan(0)
})
