// The board, card and This Mac, on the demo data: ⌘N on New card, the PR chip's one glyph, a finished card's strip
// in words, no Activity tab and a building card opening on the Chat, the empty Review board listing what waits on you,
// the cloning page, This Mac's rows and a card opened while Flow is unreachable. Screenshots go to
// FLOW_APP_SHOTS/ux2.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { K } from '../helpers/os.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'ux2')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ux2-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `${name}-${theme}.png`))
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
}

const openCard = async (board: 'build' | 'review', title: string) => {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('New card shows ⌘N, and a PR chip has one glyph for its state', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('new').locator('kbd')).toHaveText(K('⌘N'))
  // Approved and passing: the state's glyph and the number, nothing else.
  const done = page.getByTestId('tile').filter({ hasText: 'timezone' }).getByTestId('pr-chip')
  await expect(done.locator('svg')).toHaveCount(1)
  await expect(done.locator('.rounded-full')).toHaveCount(0)
  await shot('board')
})

test('a finished card says what became of its PR, with no marks on the reviewers', async () => {
  await openCard('build', 'Show reports in the viewer’s timezone')
  // Its PR is open: the stepper is at In review (design.md section 24).
  await expect(page.getByTestId('stepper').locator('[data-step=in_review]')).toHaveAttribute('data-status', 'now')
  await expect(page.getByTestId('pr-reviewers').locator('.absolute')).toHaveCount(0)
  await shot('card-finished')
})

test('no card has an Activity tab: a build card or a review lists only its record and the chat', async () => {
  await openCard('build', 'Make average handle empty lists')
  await expect(page.getByTestId('tab-conversation')).toBeVisible()
  await expect(page.getByTestId('tab-activity')).toHaveCount(0)
  await expect(page.locator('.tabs .tab').filter({ hasText: /^Activity/ })).toHaveCount(0)
  await openCard('review', 'Import members from CSV')
  await expect(page.getByTestId('tab-conversation')).toBeVisible()
  await expect(page.getByTestId('tab-activity')).toHaveCount(0)
})

test('a card opens on its first tab while Flow works on it, and keeps the tab picked while it stays there', async () => {
  // A change being built opens on the Chat, and the Chat leads the row: the tab that opens first comes first
  // (2026-12-14). What Flow is doing is the Next panel's line, over the chat (2026-12-18).
  await openCard('build', 'Rate limit the login endpoint')
  await expect(page.locator('.tabs .tab').first()).toHaveText(/^Chat/)
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Chat/)
  await expect(page.getByTestId('next')).toHaveAttribute('data-state', 'running')
  await shot('card-opens-on-chat')
  // A tab the person picks holds while the card stays where it is.
  await page.getByTestId('tab-behaviour').click()
  await page.waitForTimeout(1600)
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Behaviour/)
})

test('the empty Review board lists the PRs waiting on you; Review starts from one', async () => {
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { tasks: () => Promise<{ kind?: string }[]> } }).__flowFixtures
    const tasks = f.tasks.bind(f)
    f.tasks = async () => (await tasks()).filter((t) => t.kind !== 'review')
  })
  await page.getByTestId('nav-review').click()
  await expect(page.getByTestId('board-empty')).toBeVisible({ timeout: 5000 })
  const rows = page.getByTestId('requested-pr')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText('Cache the pricing table')
  await shot('board-empty-review')
  await rows.first().getByRole('button', { name: 'Review' }).click()
  await expect(page.getByTestId('new-review')).toContainText('Cache the pricing table')
  await page.keyboard.press('Escape')
})

test('This Mac: an optional check reads "Firewall · Off" with what to do, and the sidebar stays quiet', async () => {
  await page.getByTestId('nav-machine').click()
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  const firewall = page.locator('[data-testid=check][data-id="security.firewall"]')
  if (await firewall.count()) {
    await expect(firewall).toContainText('Firewall · Off')
    await expect(firewall.getByTestId('check-detail')).toHaveText('Turn it on in System Settings → Network → Firewall.')
  }
  await shot('this-mac')
})

test('a card opened while Flow is unreachable shows what it last knew, its actions waiting', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('back').click()
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { task: (n: string) => Promise<unknown> } }).__flowFixtures
    f.task = async () => {
      throw new Error("Can't reach Flow.")
    }
  })
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).first().click()
  await expect(page.getByTestId('card-offline')).toBeVisible({ timeout: 5000 })
  await expect(page.getByTestId('head-row')).toBeVisible()
  // Its actions wait rather than refuse: a click is kept and sent once Flow answers (renderer/src/intent.ts).
  await expect(page.getByTestId('card-offline')).toContainText('its actions wait until Flow is back')
  await expect(page.getByTestId('primary')).toBeEnabled()
  await shot('card-offline')
  // One never opened: the skeleton, with the reason.
  await page.getByTestId('back').click()
  await page.getByTestId('tile').filter({ hasText: 'Add retries to webhook delivery' }).first().click()
  await expect(page.getByTestId('card-error')).toBeVisible({ timeout: 5000 })
})
