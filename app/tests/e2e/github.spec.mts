// The PR and the ticket everywhere (design.md section 15), on demo data: the tile's compact PR status, the card
// header's line (reviewers, labels, a size that opens View changes), the PR's description and checks in ⋯ (never on
// Behaviour, 0.4.3) and others' comments on Decisions (there is no Pull request tab, 2026-12-18), a review card opening on
// Behaviour with the author's words above Flow's wait, and the ticket on a card. Nothing opens for real: shell.openExternal is replaced.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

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
    await screenshot(page, join(shots, `${t}-${name}.png`))
  }
}
/** The views where the PR's parts live since its tab went (2026-12-18), kept in docs/ux in both themes. */
async function docShot(name: string) {
  for (const t of themes) {
    await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
    await page.emulateMedia({ colorScheme: t })
    await page.waitForTimeout(250)
    await screenshot(page, join(root, 'docs', 'ux', `pr-parts-${name}-${t}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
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

test('a build card with a PR: the head row, the description and checks in ⋯, none on Behaviour, the comments on Decisions', async () => {
  await page.getByText('Show reports in the viewer’s timezone').click()
  // The chip carries state and CI; the line after it the reviewers, with the decision in their tooltip and in the
  // strip's words, the labels, and the size.
  const head = page.getByTestId('head-row')
  await expect(head.getByTestId('pr-chip')).toHaveAttribute('data-ci', 'passing')
  const line = head.getByTestId('pr-line')
  await expect(line.getByTestId('pr-ci')).toHaveCount(0)
  await expect(line.getByTestId('pr-decision')).toHaveCount(0)
  await expect(line.getByTestId('pr-label')).toHaveText(['feature', 'web'])
  await expect(line.getByTestId('pr-size')).toHaveText(/^\+212\s*−31\s*· 11 files$/)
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
  // The chip opens the PR on GitHub, by click and by keyboard (issue #12).
  await head.getByTestId('pr-chip').click()
  await expect.poll(opened).toEqual(['https://github.com/acme/app/pull/42'])
  await head.getByTestId('pr-chip').press('Enter')
  await expect.poll(opened).toEqual(['https://github.com/acme/app/pull/42'])
  // There is no Pull request tab (2026-12-18).
  await expect(page.getByTestId('tab-pr')).toHaveCount(0)
  // The size opens View changes, not GitHub.
  await line.getByTestId('pr-size').click()
  await expect(page.getByTestId('changes')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)
  expect(await opened()).toEqual([])
  // The description Flow wrote, PR details in the head row, with its labels and checks.
  await expect(head.getByTestId('repo-prs-open')).toHaveAttribute('data-palette', 'Read the PR description')
  await head.getByTestId('repo-prs-open').click()
  const sheet = page.getByTestId('pr-sheet')
  await expect(sheet.getByTestId('pr-description')).toContainText('Lets people archive projects')
  await expect(sheet.getByTestId('pr-label')).toHaveText(['feature', 'web'])
  // GitHub's checks are here, and only here (0.4.3): all passing, one line, the checks behind a click.
  const ci = sheet.getByTestId('ci-checks')
  await expect(ci.getByTestId('ci-checks-line')).toHaveText(' · 3 checks passed')
  await expect(ci.getByTestId('pr-check')).toHaveCount(0)
  await ci.getByTestId('ci-checks-toggle').click()
  await expect(ci.getByTestId('pr-check')).toHaveCount(3)
  await shot('2-build-card-pr-description')
  await docShot('build-description')
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  // Behaviour shows behaviours only: no checks there.
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('behaviour')).toBeVisible()
  await expect(page.getByTestId('ci-checks')).toHaveCount(0)
  // What others said on the PR: no raw feed on Decisions, only the comments that ask something (none here), and every
  // comment a click away on GitHub.
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('reviewers-section')).toContainText(/All \d+ on GitHub/)
  await expect(page.getByTestId('pr-comments')).toHaveCount(0)
  await shot('2-build-card-pr-comments')
  await page.getByTestId('back').click()
})

test('a review card: Behaviour first, the author\'s words above Flow\'s wait, no checks list', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByText('Add filters to search').click()
  // Behaviour first (design.md section 32, 2026-12-18): the author's words, the size and View changes above the wait
  // for the review (components/RunGate.tsx).
  await expect(page.getByTestId('tab-read')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('tab-pr')).toHaveCount(0)
  const says = page.getByTestId('author-says')
  await expect(says).toContainText('The author says')
  await expect(says.getByTestId('author-words')).toBeVisible()
  // Collapsed until the person opens it, also before Flow has read the PR: a few lines, with Read all.
  await expect(says.locator('[data-folded]')).toHaveAttribute('data-folded', 'true')
  await expect(says.getByTestId('author-words-toggle')).toHaveText('Read all')
  await expect(says.getByTestId('pr-size-line')).toContainText('View changes')
  await expect(page.getByTestId('run-gate')).toBeVisible()
  expect((await says.boundingBox())!.y).toBeLessThan((await page.getByTestId('run-gate').boundingBox())!.y)
  await expect(page.getByTestId('head-row').getByTestId('pr-chip')).toHaveAttribute('data-ci', 'failing')
  await expect(page.getByTestId('head-row').getByTestId('author')).toContainText('devon')
  // The PR chip opens the PR on GitHub.
  await page.getByTestId('head-row').getByTestId('pr-chip').click()
  await expect.poll(opened).toHaveLength(1)
  // GitHub's checks are not listed on Behaviour (0.4.3): the PR chip's mark says they fail, and the PR has them.
  await expect(page.getByTestId('ci-checks')).toHaveCount(0)
  await shot('3-review-card-behaviour-top')
  await docShot('review-behaviour-top')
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
  await page.getByTestId('read-plan').click()
  const card = page.getByTestId('plan-sheet').getByTestId('ticket-card')
  await expect(card).toContainText('Archive old projects from the sidebar')
  await expect(card.getByTestId('ticket-priority')).toHaveText('High')
  await expect(card.getByTestId('ticket-label')).toHaveText(['Feature', 'Web'])
  await expect(card.getByTestId('ticket-description')).toContainText('Projects nobody touches clutter the sidebar.')
  await shot('4-card-ticket')
})
