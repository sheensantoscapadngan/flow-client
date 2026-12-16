// The PR and the ticket everywhere (design.md section 15), on demo data: the tile's compact PR status, the card
// header's line (CI, review decision, reviewers, size), the Pull request tab, a review card leading with the PR while
// Flow's review runs, and the ticket on a card. Nothing opens for real: shell.openExternal is replaced.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'github')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-github-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string> })
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => {
      g.__opened.push(url)
    }
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const opened = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.splice(0))
const themes = ['light', 'dark'] as const
async function shot(name: string) {
  for (const t of themes) {
    await page.emulateMedia({ colorScheme: t })
    await page.screenshot({ path: join(shots, `${t}-${name}.png`) })
  }
}

test('a tile shows the PR compactly: state, CI and the review decision, in words on hover', async () => {
  await page.getByTestId('nav-review').click()
  const chip = page.getByTestId('tile').filter({ hasText: 'Fix average' }).getByTestId('pr-chip')
  await expect(chip).toHaveText('#7')
  await expect(chip).toHaveAttribute('data-ci', 'failing')
  await expect(chip).toHaveAttribute('title', 'Fix average · Open pull request · Checks failing · Review required')
  await page.getByTestId('nav-build').click()
  const done = page.getByTestId('tile').filter({ hasText: 'timezone' }).getByTestId('pr-chip')
  await expect(done).toHaveAttribute('data-ci', 'passing')
  await expect(done).toHaveAttribute('data-review', 'approved')
  await shot('1-board')
})

test('a build card with a PR: the head row and the PR tab', async () => {
  await page.getByText('Show reports in the viewer’s timezone').click()
  // The chip carries state and CI; the line after it the reviewers, with the decision in their tooltip
  // and in the strip's words. No diff size in the header.
  const head = page.getByTestId('head-row')
  await expect(head.getByTestId('pr-chip')).toHaveAttribute('data-ci', 'passing')
  const line = head.getByTestId('pr-line')
  await expect(line.getByTestId('pr-ci')).toHaveCount(0)
  await expect(line.getByTestId('pr-size')).toHaveCount(0)
  await expect(line.getByTestId('pr-decision')).toHaveCount(0)
  await expect(line.getByTestId('pr-reviewers')).toHaveAttribute('title', /· approved$/)
  // Each face says whose it is, in its tooltip and to a screen reader: initials alone say nothing (QA R9).
  const faces = line.getByTestId('reviewer-avatar')
  await expect(faces).toHaveCount(2)
  await expect(faces.first()).toHaveAttribute('aria-label', 'priya: Approved')
  await expect(faces.first()).toHaveAttribute('title', 'priya: Approved')
  await expect(faces.last()).toHaveAttribute('aria-label', 'sam: Commented')
  // And in words beside them, not only on hover (QA fresh P5).
  await expect(line.getByTestId('pr-reviewers-line')).toHaveText('Priya approved, Sam commented')
  await line.getByTestId('pr-reviewers').click()
  await expect.poll(opened).toEqual(['https://github.com/acme/app/pull/42'])
  // The chip opens the PR on GitHub, by click and by keyboard (issue #12); the PR tab is its tab.
  await head.getByTestId('pr-chip').click()
  await expect.poll(opened).toEqual(['https://github.com/acme/app/pull/42'])
  await head.getByTestId('pr-chip').press('Enter')
  await expect.poll(opened).toEqual(['https://github.com/acme/app/pull/42'])
  const panel = page.getByTestId('pr-panel')
  await page.getByTestId('tab-pr').click()
  await expect(panel.getByTestId('pr-description')).toContainText('Lets people archive projects')
  await expect(panel.getByTestId('pr-label')).toHaveText(['feature', 'web'])
  // The size, at most, as one quiet line here.
  await expect(panel.getByTestId('pr-size-line')).toHaveText('+212 −31 in 11 files')
  // All passing: one line, the checks behind a click.
  await expect(panel.getByTestId('pr-check')).toHaveCount(0)
  await panel.getByTestId('pr-checks-more').click()
  await expect(panel.getByTestId('pr-check')).toHaveCount(3)
  await expect(panel.getByTestId('pr-comment')).toContainText('Can archived projects be restored from search?')
  await shot('2-build-card-pr-tab')
  await page.getByTestId('back').click()
})

test('a review card: the pull request first, while Flow reviews too, failing checks first', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByText('Add filters to search').click()
  // The Pull request tab first (design.md section 32); Behaviour waits for the review (components/RunGate.tsx).
  await expect(page.getByTestId('tab-pr')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('pr-panel')).toBeVisible()
  await page.getByTestId('tab-read').click()
  await expect(page.getByTestId('run-gate')).toBeVisible()
  await expect(page.getByTestId('head-row').getByTestId('pr-chip')).toHaveAttribute('data-ci', 'failing')
  // The PR chip opens the PR on GitHub; the Pull request tab shows it as GitHub has it.
  await page.getByTestId('head-row').getByTestId('pr-chip').click()
  await expect.poll(opened).toHaveLength(1)
  await page.getByTestId('tab-pr').click()
  await expect(page.getByTestId('pr-panel')).toBeVisible()
  await expect(page.getByTestId('pr-author')).toContainText('devon')
  const checks = page.getByTestId('pr-check')
  // Failing and running first; the passing ones behind a click.
  await expect(checks).toHaveCount(2)
  await expect(checks.first()).toHaveAttribute('data-state', 'failing')
  await page.getByTestId('pr-checks-more').click()
  await expect(checks).toHaveCount(4)
  await shot('3-review-card-pr')
  await page.getByTestId('back').click()
})

test('a card from a ticket shows the ticket in its plan', async () => {
  await page.getByTestId('nav-machine').click()
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  const linear = page.locator('[data-testid=connection][data-source=linear]')
  await linear.getByTestId('connection-connect').click()
  await linear.getByTestId('connection-key').fill('stand-in-key-0123456789')
  await linear.getByTestId('connection-save').click()
  await expect(linear).toHaveAttribute('data-connected', 'true')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('new').click()
  await page.getByTestId('ticket-button').click()
  await page.getByTestId('ticket-search').fill('ENG-142')
  await page.locator('[data-testid=ticket-list] [data-title="From the link"]').getByTestId('ticket-option').click()
  await page.getByTestId('start').click()
  await expect(page.locator('[data-testid=turn][data-state=done]').last()).toBeVisible({ timeout: 15000 })
  await page.getByTestId('more').click()
  await page.getByTestId('read-plan').click()
  const card = page.getByTestId('plan-sheet').getByTestId('ticket-card')
  await expect(card).toContainText('Archive old projects from the sidebar')
  await expect(card.getByTestId('ticket-priority')).toHaveText('High')
  await expect(card.getByTestId('ticket-label')).toHaveText(['Feature', 'Web'])
  await expect(card.getByTestId('ticket-description')).toContainText('Projects nobody touches clutter the sidebar.')
  await shot('4-card-ticket')
})
