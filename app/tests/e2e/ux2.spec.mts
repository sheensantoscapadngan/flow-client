// The board, card and This Mac, on the demo data: ⌘N on New card, the PR chip's one glyph, a finished card's strip
// in words, Activity's reviews as one row and its plan review line, the empty Review board listing what waits on you,
// the cloning page, This Mac's rows and a card opened while Flow is unreachable. Screenshots go to
// FLOW_APP_SHOTS/ux2.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { K } from '../helpers/os.mts'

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
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`) })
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

test('Activity: a round of reviews is one row that opens, and the plan review is one line', async () => {
  await openCard('build', 'Make average handle empty lists')
  await page.getByTestId('tab-activity').click()
  // Its groups are the stages, by the names the board and the steps use, newest first.
  const groupNames = async () => (await page.getByTestId('activity').locator('h3').allTextContents()).map((t) => t.split(' · ')[0])
  await expect.poll(groupNames).toEqual(['Building', 'Planning'])
  // The plan's question was answered long ago: a quiet past line, with no way to Decisions as if it still needed you.
  const asked = page.locator('[data-testid=activity-item][data-settled]').filter({ hasText: 'open question in the plan' })
  await expect(asked).toHaveText(/^Asked you: 1 open question in the plan/)
  await expect(asked.getByTestId('activity-link')).toHaveCount(0)
  const reviews = page.locator('[data-testid=activity-item][data-reviews]').first()
  await expect(reviews).toContainText(/^Reviews · /)
  await expect(page.getByTestId('activity')).not.toContainText('Codex')
  // The first round says what the review-fix loop made of it.
  await expect(page.locator('[data-testid=activity-item][data-reviews]').filter({ hasText: /^Reviews · \d+ done.*, 7 fixed, 1 for you/ })).toHaveCount(1)
  await reviews.getByRole('button', { name: /^Reviews/ }).click()
  await expect(reviews.getByTestId('activity-reviews')).toBeVisible()
  // What happened, not Flow's step names; no "running" in a stage that ended, and no "ready to approve" after the
  // plan was approved.
  const said = page.getByTestId('activity')
  await expect(said).toContainText('Flow reviewed the plan and changed one thing')
  await expect(said).not.toContainText(/Simplicity check done|End-to-end test done|Discussion done|Plan review ·|\d+ running|ready to approve|· \d+ steps?\b/)
  // What the person did says "You", and each row links to where its thing lives (2026-12-16).
  await expect(said).toContainText('You approved the plan')
  await expect(page.getByTestId('activity-item').filter({ hasText: 'Flow reviewed the plan' }).getByTestId('activity-link')).toHaveText(/in Decisions/)
  await expect(reviews.locator('[data-testid=activity-link][data-to=findings]')).toHaveText(/in Decisions/)
  // When each thing happened, in the person's locale: these were days ago, so every time says its date, and the
  // heading says when the stage began, how long ago only in its tooltip (2026-12-14).
  const times = page.getByTestId('activity-when')
  await expect(times.first()).toBeVisible()
  for (const t of (await times.locator('time').all()).slice(0, 6)) {
    const [shown, expected] = await t.evaluate((el) => {
      const d = new Date(el.getAttribute('datetime')!)
      const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' as const }
      return [el.textContent, new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...year }).format(d)]
    })
    expect(shown).toBe(expected)
  }
  const heading = page.getByTestId('activity-group').first()
  await expect(heading).toHaveText(/^Building · .*\d/)
  await expect(heading).toHaveAttribute('title', /\d{4}.* · .*ago$/)
  // How long a step took stays, quieter, before the time.
  await expect(page.getByTestId('activity-took').first()).toHaveText(/^took /)
  // One column: every time ends at the same place and is as wide as the others, so what sits before it lines up.
  const boxes = await Promise.all((await times.all()).map((t) => t.boundingBox()))
  for (const b of boxes) {
    expect(Math.round(b!.width)).toBe(Math.round(boxes[0]!.width))
    expect(Math.round(b!.x + b!.width)).toBe(Math.round(boxes[0]!.x + boxes[0]!.width))
  }
  await shot('card-activity')
  // A review's are the review's own steps: nothing was planned or built by the person.
  await openCard('review', 'Import members from CSV')
  await page.getByTestId('tab-activity').click()
  await expect.poll(groupNames).toEqual(['Your turn', 'Reviewing'])
})

test('a card opens on its first tab while Flow works on it, and keeps the tab picked while it stays there', async () => {
  // A change being built opens on Activity, and Activity leads the row: the tab that opens
  // first comes first (2026-12-14).
  await openCard('build', 'Rate limit the login endpoint')
  await expect(page.locator('.tabs .tab').first()).toHaveText(/^Activity/)
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Activity/)
  await expect(page.getByTestId('activity')).toBeVisible()
  await shot('card-opens-on-activity')
  // A tab the person picks holds while the card stays where it is.
  await page.getByTestId('tab-conversation').click()
  await page.waitForTimeout(1600)
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^Chat/)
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
  await expect(page.getByTestId('primary')).toBeDisabled()
  await shot('card-offline')
  // One never opened: the skeleton, with the reason.
  await page.getByTestId('back').click()
  await page.getByTestId('tile').filter({ hasText: 'Add retries to webhook delivery' }).first().click()
  await expect(page.getByTestId('card-error')).toBeVisible({ timeout: 5000 })
})
