// One count of what is left, open questions, no way to run the app and failing checks, on the demo data. Screenshots go to FLOW_APP_SHOTS/ux4.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'ux4')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ux4-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Its Behaviour checks are the old view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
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

/**
 * Adds the no-stack stop flow gives a card with no way to run its app (bin/flow no_stack_stop) to a card's status,
 * or, once it is set aside (the fixtures' dismissStop, as POST .../stops/no_stack/dismiss), lists it as dismissed.
 */
const noStack = (title: string) => app.evaluate((_e, t) => {
  type S = { task?: { title: string }; needs_you?: { code: string }[]; dismissed_stops?: string[] } | null
  const f = (globalThis as unknown as { __flowFixtures: { status: (c: unknown) => S; __status?: (c: unknown) => S } }).__flowFixtures
  f.__status ??= f.status.bind(f)
  f.status = (c: unknown) => {
    const s = f.__status!(c)
    if (s?.task?.title !== t) return s
    if ((c as { dismissed?: Set<string> }).dismissed?.has('no_stack')) s.dismissed_stops = ['no_stack']
    else s.needs_you = [...(s.needs_you ?? []), { code: 'no_stack', title: "Flow can't run this yet, so nothing was tested in a browser",
      detail: 'This repository has no stack: how to start its app in a slot on this Mac.', action: 'stack_init', blocks: false } as { code: string }]
    return s
  }
}, title)

/** The no-stack choice this app keeps for itself, for an engine older than the dismiss route. */
const keptHere = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('flow.noStackNotNeeded.')))

const restore = () => app.evaluate(() => {
  const f = (globalThis as unknown as { __flowFixtures: { status: unknown; __status?: unknown; dismissStop: unknown; __dismissStop?: unknown } }).__flowFixtures
  if (f.__status) f.status = f.__status
  if (f.__dismissStop) f.dismissStop = f.__dismissStop
})

test('a review has one count of what is left, the same in the Next panel, the tab and the tally', async () => {
  await openCard('review', 'Fix average')
  await page.getByTestId('tab-decisions').click()
  // The rows not decided yet (design.md section 32): the tab's count, the tally and the Next panel say the same.
  const left = Number((await page.getByTestId('next-says').innerText()).match(/(\d+) to go/)![1])
  await expect(page.getByTestId('tab-decisions')).toContainText(new RegExp(`Findings\\s*${left}$`))
  await expect(page.getByTestId('findings-tally')).toHaveText(`Your review so far: 1 comment · ${left} to go`)
  await expect(page.getByTestId('summary-decisions')).toHaveCount(0)
  await page.getByTestId('next').scrollIntoViewIfNeeded()
  await shot('review-one-count')
  // Deciding one counts it at once, everywhere.
  const first = page.locator(`[data-testid=finding-row][data-entity="${await page.getByTestId('finding-row').filter({ has: page.getByTestId('finding-act') }).first().getAttribute('data-entity')}"]`)
  await first.getByTestId('finding-drop').click()
  await first.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('next-says')).toHaveText(`Your review so far: 1 comment · 1 dropped · ${left - 1} to go.`)
  await expect(page.getByTestId('tab-decisions')).toContainText(new RegExp(`Findings\\s*${left - 1}$`))
})

test('a planning change asks its open question once, in Decisions; the Next panel points there, with the earlier answer', async () => {
  await openCard('build', 'Show an empty state on the invoices page')
  // The Next panel says a question waits, without asking it a second time (design.md section 24).
  await page.getByTestId('tab-behaviour').click()
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText(/^Flow needs your answer to 1 question/)
  await expect(next).not.toContainText('Round?')
  await expect(next.getByTestId('primary')).toHaveText('Answer it')
  await next.getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const open = page.getByTestId('decision-open')
  await expect(open).toContainText('Round?')
  await expect(page.getByText('Round?', { exact: true })).toHaveCount(1)
  // The Decisions copy carries the earlier card's answer and Use this.
  await expect(open.getByTestId('decided-before-line')).toContainText('Decided before on')
  await expect(open.getByTestId('decided-before-use')).toBeVisible()
  await expect(open).toBeInViewport()
  await shot('planning-question-once')
  // Decide again shows the question's own answers; Use this answers it in the plan's conversation.
  await open.getByTestId('decided-before-again').click()
  await expect(open.getByTestId('decision-recommends')).toContainText('round half up')
  await expect(open.getByTestId('decision-use-recommended')).toBeVisible()
})

test('with no way to run the app, a review offers setup or Not needed, and its count says not tested', async () => {
  await noStack('Fix average')
  await openCard('review', 'Fix average')
  // A line in the Next panel: it does not hold the review (design.md section 24).
  const stop = page.getByTestId('next').locator('[data-testid=stop][data-code=no_stack]')
  await expect(stop).toBeVisible({ timeout: 10_000 })
  await expect(stop.getByTestId('stop-action')).toHaveText('Set up how to run it')
  await expect(stop.getByTestId('stop-not-needed')).toHaveText('Not needed for this review')
  await shot('review-no-stack')
  // Set up opens the setup in the pane, and the stop points there.
  await stop.getByTestId('stop-action').click()
  await expect(page.getByTestId('setup-underway')).toBeVisible()
  await restore()
})

test('Not needed for this review sets the stop aside in the engine, and it stays hidden', async () => {
  await noStack('Add filters to search')
  await openCard('review', 'Add filters to search')
  const stop = page.locator('[data-testid=stop][data-code=no_stack]')
  await expect(stop).toBeVisible({ timeout: 10_000 })
  await stop.getByTestId('stop-not-needed').click()
  await expect(stop).toHaveCount(0)
  // The engine keeps it (POST .../stops/no_stack/dismiss), so this app keeps nothing of its own.
  const dismissed = await app.evaluate((_e, t) => {
    const f = (globalThis as unknown as { __flowFixtures: { cards: Map<string, { title: string; dismissed?: Set<string> }> } }).__flowFixtures
    return [...([...f.cards.values()].find((c) => c.title === t)?.dismissed ?? [])]
  }, 'Add filters to search')
  expect(dismissed).toEqual(['no_stack'])
  expect(await keptHere()).toEqual([])
  await page.getByTestId('nav-review').click()
  await openCard('review', 'Add filters to search')
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(stop).toHaveCount(0)
  await restore()
})

test('with an engine older than the dismiss route, Not needed is kept in this app', async () => {
  await noStack('Rewrite the onboarding emails')
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { dismissStop: unknown; __dismissStop?: unknown } }).__flowFixtures
    f.__dismissStop ??= f.dismissStop
    f.dismissStop = async () => false
  })
  await openCard('review', 'Rewrite the onboarding emails')
  const stop = page.locator('[data-testid=stop][data-code=no_stack]')
  await expect(stop).toBeVisible({ timeout: 10_000 })
  await stop.getByTestId('stop-not-needed').click()
  await expect(stop).toHaveCount(0)
  expect(await keptHere()).toHaveLength(1)
  await page.getByTestId('nav-review').click()
  await openCard('review', 'Rewrite the onboarding emails')
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(stop).toHaveCount(0)
  await restore()
})

test('a build card with no way to run the app counts what has no proof as not tested by Flow', async () => {
  await noStack('Export members as CSV')
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // On Behaviour (where Evidence's rows are now), each row opened: its proof's state says it.
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
  if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
  for (let i = 0; i < 40; i++) {
    const closed = list.locator('[data-testid="behaviour-open"][aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
  const state = list.getByTestId('row-proof-head').getByTestId('evidence-state').filter({ hasText: 'Not tested by Flow' }).first()
  await expect(state).toBeVisible({ timeout: 10_000 })
  // And no proof calls it "Not proven" (what Evidence's view held: each row's state and its proof).
  for (const proof of await list.getByTestId('row-proof').all()) await expect(proof).not.toContainText('Not proven')
  await state.scrollIntoViewIfNeeded()
  await shot('build-not-tested')
  await restore()
})

test('a PR chip names failing checks in words, not a red dot', async () => {
  await openCard('review', 'Fix average')
  const chip = page.getByTestId('head-row').getByTestId('pr-chip')
  await expect(chip).toHaveAttribute('data-ci', 'failing')
  await expect(chip.getByTestId('pr-ci-failing')).toHaveText('· checks failing')
  await shot('review-pr-chip')
  await page.getByTestId('nav-review').click()
  // A board tile, short of room, keeps the dot, with its name.
  const tile = page.getByTestId('tile').filter({ hasText: 'Fix average' }).first()
  await expect(tile.getByRole('img', { name: 'Checks failing' })).toBeVisible()
  await expect(tile.getByTestId('pr-ci-failing')).toHaveCount(0)
})
