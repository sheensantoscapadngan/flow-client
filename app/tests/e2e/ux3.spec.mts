// Findings, decisions, the review board and renaming a change, on the demo data. Screenshots go to FLOW_APP_SHOTS/ux3.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'ux3')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ux3-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Its Behaviour checks are the old view's (proof lines, the stale mark), which a record from before 0.5.0 still gets.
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

test('the serious finding is said once in the Next panel and decided in Decisions, in its one row', async () => {
  await openCard('build', 'Make average handle empty lists')
  // The Next panel says it in a sentence and takes you there (design.md section 24); nothing above repeats the finding.
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText('A serious finding needs your decision.')
  await expect(next).not.toContainText('Off by one in average()')
  await next.getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  const row = page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })
  await expect(row).toHaveCount(1)
  // The one open finding opens by itself: what goes wrong, its thread's questions, and the choices under them.
  await expect(row.getByRole('button', { expanded: true })).toContainText('Off by one in average()')
  await expect(row).toContainText('What goes wrong')
  await expect(row.getByTestId('finding-thread').getByTestId('chat-suggestions')).toContainText('Is this real?')
  // And one for "I don't get it" (issue 24): Flow says it again in plain words.
  await expect(row.getByTestId('finding-thread').getByTestId('chat-suggestions')).toContainText('Can you explain it simply?')
  await expect(row.getByTestId('decide-fix')).toBeVisible()
  await shot('needs-you-decisions')
  // Closed and opened by a click, the box takes the cursor at once, so the first key types (design.md section 19).
  await row.getByRole('button', { expanded: true }).click()
  await row.getByRole('button', { expanded: false }).click()
  await expect(row.getByTestId('finding-thread').locator('textarea')).toBeFocused()
  await shot('needs-you-thread')
})

test('a planning card lists its open question first in Decisions, with the answers', async () => {
  await openCard('build', 'Show an empty state on the invoices page')
  await page.getByTestId('tab-decisions').click()
  // The Next panel only points here (design.md section 24).
  await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText(/^Flow needs your answer to 1 question/)
  await expect(page.getByTestId('decisions-empty')).toHaveCount(0)
  const open = page.getByTestId('decisions-open')
  // The tab counts it; the group's heading does not count it again.
  await expect(open.getByText('Needs your answer', { exact: true })).toBeVisible()
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText('1')
  await expect(open.getByTestId('decision-open')).toContainText('Round?')
  await expect(open.getByTestId('decision-open').getByRole('button').first()).toBeVisible()
  // What earlier changes decided is reference: it comes after the question, never above it.
  const earlier = page.getByTestId('from-record')
  await expect(earlier).toContainText('From earlier changes')
  expect(await open.evaluate((el) => Boolean(el.compareDocumentPosition(document.querySelector('[data-testid=from-record]')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
  await shot('planning-decisions')
})

test('a change still being planned says once that the proof comes after the build', async () => {
  await openCard('build', 'Show an empty state on the invoices page')
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('intended-lead')).toContainText('Once it is built and tested, the proof ticks these off.')
  await expect(page.getByTestId('planned-scenarios')).toBeVisible()
  // Not a "Not proven" on every row as well.
  await expect(page.getByTestId('intended').getByTestId('evidence-chip').filter({ visible: true })).toHaveCount(0)
  // Nothing proves anything yet, and the tab says so once (the lead above) instead of under every row: no row has
  // "What proves it" or a line of proof, and none of the closing folds (All N tests, Not tied to a behaviour,
  // Everything the tests captured) shows; the tests it will run are listed (where Evidence's By test listed them).
  const view = page.getByTestId('behaviour')
  await expect(view.getByTestId('row-proof')).toHaveCount(0)
  await expect(view.getByTestId('evidence-item')).toHaveCount(0)
  await expect(view.getByTestId('closing-folds')).toHaveCount(0)
  await expect(view.getByTestId('tests-fold')).toHaveCount(0)
})

test('a line of proof says what it is and its result; "You saw" says who, not a kind', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // Every row opened, its proof in place (where Evidence listed it).
  const list = page.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
  if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
  for (let i = 0; i < 40; i++) {
    const closed = list.locator('[data-testid="behaviour-open"][aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
  const items = list.getByTestId('evidence-item')
  await expect(items.first()).toBeVisible()
  // Never the engine's "holds": a proven behaviour's chip says it once.
  await expect(list.getByTestId('evidence-chip').filter({ hasText: 'holds' })).toHaveCount(0)
  await expect(list.getByTestId('evidence-meta').filter({ hasText: 'holds' })).toHaveCount(0)
  await expect(items.filter({ hasText: 'An admin exports 2,400 members' }).first().getByTestId('evidence-meta')).toHaveText('Test')
  await expect(items.filter({ hasText: 'You saw' }).first().getByTestId('evidence-meta')).toHaveCount(0)
})

test('a built change counts the risks and points to raise that need you, the same on the tab and in the Next panel', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  const open = page.getByTestId('decisions-open')
  // An open decision, and the choices the walkthrough leaves that need the person (each with its amber dot).
  await expect(open.getByTestId('decision-open')).toHaveCount(1)
  const needing = open.getByTestId('change-choice').filter({ has: page.locator('.bg-needs') })
  await expect.poll(() => needing.count()).toBeGreaterThan(0)
  // And a fault no test showed, to raise or drop: a decision too.
  const n = 1 + (await needing.count()) + (await open.getByTestId('fault-row').count())
  // A conflict is a row of its own, which the Next panel says on its own line.
  const conflicts = await open.getByTestId('decisions-conflicts').getByTestId('decision').count()
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText(String(n + conflicts))
  await expect(page.getByTestId('next').getByTestId('next-note').filter({ hasText: /decisions? (is|are) open/ })).toHaveText(`${n} decisions are open`)
  await expect(page.getByTestId('next').getByTestId('next-note').filter({ hasText: /conflicts? with earlier ones/ }))
    .toHaveText(`${conflicts} decision${conflicts === 1 ? '' : 's'} conflict${conflicts === 1 ? 's' : ''} with earlier ones`)
})

// Findings (design.md section 32) replace the judgment, its note and Apply: each row is Comment on it or Drop it, at once.
test('a finding shows Comment on it and Drop it, with no note box or thread until asked; tidy-ups fold', async () => {
  await openCard('review', 'Fix average')
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('finding-row').filter({ has: page.getByTestId('finding-act') }).first()
  await expect(row.getByTestId('finding-comment')).toHaveText('Comment on it')
  await expect(row.getByTestId('finding-drop')).toHaveText('Drop it')
  await expect(row.locator('textarea')).toHaveCount(0)
  await expect(row.getByTestId('thread')).toHaveCount(0)
  // The tidy-ups are one line until opened.
  const tidy = page.getByTestId('tidy')
  await expect(tidy.getByTestId('tidy-toggle')).toHaveText('Tidy-ups · 2 · 2 to go')
  await expect(tidy.getByTestId('finding-row')).toHaveCount(0)
  await shot('review-triage')
  // Ask opens the row's thread, with questions to start it.
  await row.getByTestId('finding-ask').click()
  await expect(row.getByTestId('thread').getByRole('button', { name: 'Is it worth a comment?' })).toBeVisible()
  // "I don't get it", built in: the finding again in plain words.
  await expect(row.getByTestId('thread').getByRole('button', { name: 'Can you explain it simply?' })).toBeVisible()
  await shot('review-triage-note')
  await row.getByTestId('finding-ask').click()
  await expect(row.getByTestId('thread')).toHaveCount(0)
  await tidy.getByTestId('tidy-toggle').click()
  await expect(tidy.getByTestId('finding-row')).toHaveCount(2)
})

test('a review going through its findings says where it stands; the stale mark says when in words, in its tooltip', async () => {
  await openCard('review', 'Fix average')
  // The one count is the Findings tab's rows left (ux4.spec checks it everywhere).
  await expect(page.getByTestId('next-says')).toHaveText(/^Your review so far: 1 comment · \d+ to go\.$/)
  await expect(page.getByTestId('summary-open')).toHaveCount(0)
  await page.getByTestId('tab-read').click()
  // A quiet mark (design.md section 30): "May be out of date", with when in its tooltip, never a date.
  const stale = page.getByTestId('read').getByTestId('stale-mark')
  await expect(stale).toContainText(/^May be out of date/)
  await expect(stale).toHaveAttribute('title', /^Written before the latest changes \(\d+[mhd] ago\)\.$/)
  await expect(stale).not.toHaveAttribute('title', /\d{4}-\d\d-\d\d/)
  await shot('review-overview')
  // When status counts the commits made since the walkthrough, the tooltip says how many.
  await app.evaluate(() => {
    type S = { task?: { title: string }; walkthrough?: unknown } | null
    const f = (globalThis as unknown as { __flowFixtures: { status: (c: unknown) => S; __status?: (c: unknown) => S } }).__flowFixtures
    f.__status = f.status.bind(f)
    f.status = (c: unknown) => {
      const s = f.__status!(c)
      if (s?.task?.title === 'Fix average') s.walkthrough = { ...(s.walkthrough as object), fresh: false, commits_since: 2 }
      return s
    }
  })
  await expect(stale).toHaveAttribute('title', /^Written before the 2 newest commits \(\d+[mhd] ago\)\./, { timeout: 10_000 })
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { status: unknown; __status?: unknown } }).__flowFixtures
    f.status = f.__status
  })
})

test('the Review board marks only failing checks; its sidebar count is Your turn', async () => {
  await page.getByTestId('nav-review').click()
  const yours = await page.getByTestId('column-your_turn').getByTestId('tile').count()
  await expect(page.getByTestId('nav-review')).toContainText(String(yours))
  await expect(page.locator('[data-testid=pr-chip][data-ci=failing]')).toHaveCount(2)
  await expect(page.locator('[data-testid=pr-chip][data-review=review_required] .rounded-full')).toHaveCount(2)
  await shot('board-review')
})

test('while Flow reviews, Behaviour says what it is doing in plain words, not a count of its stages', async () => {
  await openCard('review', 'Add filters to search')
  await page.getByTestId('tab-read').click()
  // The review's one waiting state (components/RunGate.tsx) stands in for the old reading banner and its stage bar.
  const waiting = page.getByTestId('run-gate')
  await expect(waiting).toBeVisible()
  await expect(page.getByTestId('reading')).toHaveCount(0)
  await expect(waiting).toContainText('Flow is reviewing the change')
  await expect(waiting).not.toContainText(/review-|steps done/)
  await shot('review-reading')
})

test('a change whose title is its request shows a short name on the board and its full name on its page', async () => {
  const long = 'On a fresh instance, the admin sign-up’s second step ("Create your organization") shows an error when the name is empty. It should say what is wrong.'
  await app.evaluate((_e, t) => {
    // Both the board and the card read a card's status here.
    type S = { task?: { title: string } } | null
    const f = (globalThis as unknown as { __flowFixtures: { status: (c: unknown) => S } }).__flowFixtures
    const status = f.status.bind(f)
    f.status = (c: unknown) => {
      const s = status(c)
      if (s?.task && s.task.title === 'Export members as CSV') s.task.title = t
      return s
    }
  }, long)
  await page.getByTestId('nav-build').click()
  const short = 'On a fresh instance, the admin sign-up’s second…'
  await expect(page.getByTestId('tile').filter({ hasText: short })).toHaveCount(1, { timeout: 10_000 })
  await page.getByTestId('tile').filter({ hasText: short }).click()
  // The page never cuts it (design.md section 24): the heading wraps; the top bar's crumb is the one that cuts.
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(long)
})

test('the heading renames the change: the pencil, Enter saves, Esc puts it back, a refusal shows under the field', async () => {
  await openCard('build', 'Add retries to webhook delivery')
  const heading = page.locator('.card-head')
  // Esc: nothing changes.
  await heading.getByTestId('title-edit').click()
  const field = heading.getByTestId('title-input')
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Add retries to webhook delivery')
  await field.fill('Something else')
  await page.keyboard.press('Escape')
  await expect(heading.getByTestId('change-title')).toHaveText('Add retries to webhook delivery')
  // The page stays: Esc in the field closes nothing else.
  await expect(page.getByTestId('head-row')).toBeVisible()
  // A refusal keeps the field, with why. (The field takes 120 characters, as Flow does.)
  await expect(field).toHaveCount(0)
  await heading.getByTestId('title-edit').click()
  await expect(field).toHaveAttribute('maxlength', '120')
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { rename: (n: string, t: string) => Promise<void>; __rename?: unknown } }).__flowFixtures
    const rename = f.rename.bind(f)
    f.rename = async (n: string, t: string) => {
      f.rename = rename
      throw new Error('the card is being saved; try again')
    }
  })
  await field.fill('Retry webhooks that fail')
  await page.keyboard.press('Enter')
  await expect(heading.getByTestId('title-error')).toContainText('the card is being saved')
  await expect(field).toBeVisible()
  await shot('rename-error')
  // Enter saves; the board and the head follow.
  await field.fill('Retry webhooks   that fail')
  await page.keyboard.press('Enter')
  await expect(heading.getByTestId('change-title')).toHaveText('Retry webhooks that fail')
  await expect(heading.getByTestId('title-error')).toHaveCount(0)
  await page.getByTestId('back').click()
  await expect(page.getByTestId('tile').filter({ hasText: 'Retry webhooks that fail' })).toHaveCount(1)
})
