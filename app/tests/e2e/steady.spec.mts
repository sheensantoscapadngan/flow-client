// Nothing pops in late, vanishes or flickers (design.md "Never blank"), on demo data with the PR comments of "Show
// reports in the viewer's timezone" (FLOW_APP_DEMO_REVIEWERS). Calls to the data source are made slow, made to fail or
// given a partial answer from here (main/fixtures-net.ts: `__flowNet`, counted in `__flowNetCalls`), and the page is
// watched over the whole stretch (helpers/steady.mts) rather than at one moment: what was shown stays shown on a tab
// switch while a read is slow, through a failed or partial read, and through a card's first open on its stored tab.
// Failures are said in a quiet line, in plain words.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { steadySeen, watchSteady } from '../helpers/steady.mts'
import { timeClick } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const TITLE = 'Show reports in the viewer’s timezone'
// A card with the engine's own record (fixtures/record/members-csv.json) and a walkthrough.
const RECORDED = 'Export members as CSV'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-steady-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REVIEWERS: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

type Hook = { delay?: number; fail?: string; times?: number; change?: string }
/** Sets the main process's hook for one data source method; `change` is a function's source, made there. */
async function net(method: string, hook: Hook | null) {
  await app.evaluate((_e, [m, h]) => {
    const g = globalThis as { __flowNet?: Record<string, unknown> }
    g.__flowNet ??= {}
    if (!h) return void delete g.__flowNet[m as string]
    const { change, ...rest } = h as Hook
    g.__flowNet[m as string] = { ...rest, ...(change ? { change: new Function(`return (${change})`)() } : {}) }
  }, [method, hook] as const)
}
const calls = (method: string) => app.evaluate((_e, m) => (globalThis as { __flowNetCalls?: Record<string, number> }).__flowNetCalls?.[m] ?? 0, method)

async function openCard(title = TITLE, board: 'build' | 'review' = 'build') {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function decisions() {
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('reviewer-thread')).toBeVisible()
}

/** A tab other than Decisions to step away to. */
async function away() {
  const other = page.locator('[data-testid^="tab-"]:not([data-testid="tab-decisions"])').first()
  await other.click()
  await expect(page.getByTestId('reviewers-section')).toHaveCount(0)
}

test('the comments on your pull request stay across tabs while their read is slow', async () => {
  await openCard()
  await decisions()
  const at = await page.getByTestId('thread-at').textContent()
  await net('address', { delay: 5000 })
  await away()
  // Back on Decisions: shown in the first frames, from what was read before; not after the slow read lands.
  const t = await timeClick(page, () => page.getByTestId('tab-decisions').click(), '[data-testid="reviewers-section"]')
  expect(t.ms).not.toBeNull()
  expect(t.ms!).toBeLessThan(2500)
  await expect(page.getByTestId('thread-at')).toHaveText(at!)
})

test('GitHub out of reach keeps the threads, and says so quietly in plain words', async () => {
  await openCard()
  await decisions()
  const at = await page.getByTestId('thread-at').textContent()
  await net('address', { fail: 'gh: error connecting to api.github.com' })
  const before = await calls('address')
  // Each return to the tab reads them again: two failed reads in a row are said; one is not.
  await away()
  await page.getByTestId('tab-decisions').click()
  await expect.poll(() => calls('address')).toBeGreaterThan(before)
  await expect(page.getByTestId('reviewer-thread')).toBeVisible()
  await away()
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('freshness')).toHaveText(/^Couldn't check for new comments just now/)
  await expect(page.getByTestId('thread-at')).toHaveText(at!)
  const text = await page.locator('body').innerText()
  expect(text).not.toContain('gh:')
  expect(text).not.toContain('api.github.com')
  await expect(page.getByTestId('reviewers-error')).toHaveCount(0)
})

const RECORD_FAILED = `(s) => ({ ...s, record: { behaviours: [], decisions: [], evidence: [], summary: null, error: 'x' } })`
const FINDINGS_FAILED = `(s) => ({ ...s, findings: { open: [], error: 'x' } })`

for (const [what, change] of [['the record', RECORD_FAILED], ['the findings', FINDINGS_FAILED]] as const) {
  test(`a status that could not build ${what} this time shrinks nothing`, async () => {
    await openCard(RECORDED)
    await page.getByTestId('tab-decisions').click()
    const rows = '[data-testid="decision"]'
    await expect(page.locator(rows).first()).toBeVisible()
    const start = await page.locator(rows).count()
    expect(start).toBeGreaterThan(0)
    await watchSteady(page, { count: [rows], present: ['[data-testid="tab-decisions"]', '[data-testid="tab-behaviour"]'] })
    const before = await calls('task')
    await net('task', { change, times: 3 })
    await expect.poll(() => calls('task'), { timeout: 20_000 }).toBeGreaterThanOrEqual(before + 4)
    const seen = await steadySeen(page)
    expect(seen.min[rows]).toBe(start)
    expect(seen.absent).toEqual({ '[data-testid="tab-decisions"]': false, '[data-testid="tab-behaviour"]': false })
  })
}

test('one failed read of the card says nothing; reads that keep failing say so, and the card stays', async () => {
  await openCard()
  await decisions()
  const rows = '[data-testid="reviewer-thread"]'
  await watchSteady(page, { count: [rows], never: ['[data-testid="card-offline"]'] })
  let before = await calls('task')
  await net('task', { fail: "Can't reach Flow.", times: 1 })
  await expect.poll(() => calls('task'), { timeout: 20_000 }).toBeGreaterThanOrEqual(before + 3)
  let seen = await steadySeen(page)
  expect(seen.seen['[data-testid="card-offline"]']).toBe(false)
  expect(seen.min[rows]).toBe(1)

  await watchSteady(page, { count: [rows] })
  before = await calls('task')
  await net('task', { fail: "Can't reach Flow.", times: 6 })
  await expect(page.getByTestId('card-offline')).toBeVisible({ timeout: 30_000 })
  seen = await steadySeen(page)
  expect(seen.min[rows]).toBe(1)
  expect(await calls('task')).toBeGreaterThanOrEqual(before + 2)
})

test('no placeholder on Behaviour when a run moves on while its walkthrough is read again', async () => {
  await openCard(RECORDED)
  await page.getByTestId('tab-behaviour').click()
  // Behaviour is the card's evidence page (0.5.0), read from its status.
  await expect(page.getByTestId('evidence-page')).toBeVisible()
  await net('file', { delay: 3000 })
  // Each status says a stage finished just now: what the walkthrough is read again for.
  await net('task', { change: `(s) => ({ ...s, stages: (s.stages || []).map((x, i) => i === 0 ? { ...x, finished: new Date().toISOString() } : x) })` })
  const before = await calls('task')
  await expect.poll(() => calls('task')).toBeGreaterThan(before)
  await watchSteady(page, { never: ['[data-testid="behaviour-loading"]'] })
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('evidence-page')).toHaveCount(0)
  const t = await timeClick(page, () => page.getByTestId('tab-behaviour').click(), '[data-testid="evidence-page"]',
    { skeleton: '[data-testid="behaviour-loading"]' })
  expect(t.ms).not.toBeNull()
  expect(t.ms!).toBeLessThan(2500)
  expect(t.skeleton).toBe(false)
  const seen = await steadySeen(page)
  expect(seen.seen['[data-testid="behaviour-loading"]']).toBe(false)
})

test('board tiles stay through failed listings', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('tile').filter({ hasText: TITLE })).toBeVisible()
  const start = await page.getByTestId('tile').count()
  await watchSteady(page, { count: ['[data-testid="tile"]'] })
  const before = await calls('tasks')
  await net('tasks', { fail: "Can't reach Flow.", times: 2 })
  await expect.poll(() => calls('tasks'), { timeout: 30_000 }).toBeGreaterThanOrEqual(before + 3)
  const seen = await steadySeen(page)
  expect(seen.min['[data-testid="tile"]']).toBe(start)
})

test('a review card opens on its stored tab, never on another on the way', async () => {
  const REVIEW = 'Fix average'
  // How it's built was the tab last open on the card; this session has not read its walkthrough yet, and the read is
  // slow.
  await page.evaluate(() => localStorage.setItem('flow.reviewTab.review-fix-average', 'built'))
  await net('file', { delay: 2000 })
  await page.getByTestId('nav-review').click()
  await expect(page.getByTestId('tile').filter({ hasText: REVIEW })).toBeVisible()
  await watchSteady(page, { never: ['[aria-current="page"][data-testid^="tab-"]:not([data-testid="tab-built"])'] })
  await page.getByTestId('tile').filter({ hasText: REVIEW }).locator('.tile-title').click()
  await expect(page.getByTestId('tab-built')).toHaveAttribute('aria-current', 'page')
  // The slow read lands: the tab shows what it read, still the one open.
  await expect(page.getByTestId('how-built-loading')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByTestId('how-built-lead').or(page.getByTestId('build-choices')).first()).toBeVisible()
  await expect(page.getByTestId('tab-built')).toHaveAttribute('aria-current', 'page')
  const seen = await steadySeen(page)
  expect(seen.seen).toEqual({ '[aria-current="page"][data-testid^="tab-"]:not([data-testid="tab-built"])': false })
})
