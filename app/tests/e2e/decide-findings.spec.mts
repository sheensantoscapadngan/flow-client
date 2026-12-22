// Deciding a build card's serious findings never blocks (design.md section 19, "Deciding never blocks"), on the demo
// card that waits on three (FLOW_APP_DEMO_FINDINGS): Fix it opens its line on how (Enter with it empty is the plain
// fix), records the choice only and the row says "Fix pending"; Drop takes an optional note, Later a reason;
// a decided row folds where it is to a line that says what was decided, and the next one opens ("Deciding folds the
// row"); the stop says the fixes start once the rest are decided and offers them now; a decision made while Flow is
// busy is saved and applied when it is free; a save that fails opens the row again, saying why, with what was typed;
// once the last one is decided the fixes start by themselves, one pass for all of them. A finding on a Behaviour
// row's detail is one row of one list, its thread's box there to type in (docs/ux/decide-behaviour-*.png). Views go to
// docs/ux/decide-*.png, light and dark, and narrow.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CARD = 'Make average handle empty lists'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-decide-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_FINDINGS: 'average-empty-lists' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 860 })
  mkdirSync(shots, { recursive: true })
})

test.afterEach(async () => {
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

const setFlag = (name: '__flowDemoBusy' | '__flowDemoDecideFails', on: boolean) =>
  app.evaluate((_e, [n, v]) => { (globalThis as Record<string, unknown>)[n as string] = v }, [name, on] as const)

const row = (title: string) => page.getByTestId('finding').filter({ hasText: title })
/** A box a finding's row would draw itself, inside the list that draws its own: its sides and the gap under it. The
 * list's lines between rows are top and bottom only, so a row with neither side nor gap draws no box. */
const ownBox = (r: ReturnType<typeof row>) => r.evaluate((el) => {
  const cs = getComputedStyle(el)
  return [cs.borderLeftWidth, cs.borderRightWidth, cs.marginBottom].join(' ')
})
/** Whether a finding's row is open: its title is the button that opens it. */
const expanded = (r: ReturnType<typeof row>) => r.locator('button[aria-expanded]').first()

/** Every Make the fixes now on the screen, wherever it is: there is never more than one. */
const fixNow = () => page.getByRole('button', { name: /^Make the (\d+ )?fix(es)? now$/ })
async function oneFixNow(where: 'notice' | 'none') {
  await expect(fixNow()).toHaveCount(where === 'none' ? 0 : 1)
  await expect(page.getByTestId('fix-now')).toHaveCount(0)
  if (where === 'notice') await expect(page.getByTestId('next').getByTestId('next-secondary')).toHaveText('Make the fixes now')
}

/** The demo card's Decisions tab, with its three serious findings. */
async function decisions() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(page.getByTestId('next')).toContainText('3 serious findings need your decision.')
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('finding')).toHaveCount(3)
}

async function open(title: string) {
  const r = row(title)
  if (!(await r.getByTestId('finding-thread').isVisible())) await r.locator('button[aria-expanded]').first().click()
  return r
}

test('Fix it records the choice, the rest are decided at once even while Flow is busy, and the fixes start once all are decided', async () => {
  await decisions()
  // Fix it on the first: recorded, nothing started, the row says so and the others can be decided straight away.
  const first = await open('Off by one in average()')
  await expect(page.getByTestId('finding').first()).toContainText('Off by one in average()')
  // One Fix it, then Drop and Later: no Say how, no Note (0.5.10).
  await expect(first.getByTestId('decide').getByRole('button')).toHaveText(['Fix it', 'Drop', 'Later'])
  // Its row draws no box of its own: the list's one border and the lines between rows are all there is.
  expect(await ownBox(first)).toBe('0px 0px 0px')
  // Fix it opens its line on how, empty; Enter with nothing in it is the plain fix.
  await first.getByTestId('decide-fix').click()
  await expect(first.getByLabel('How to fix it')).toHaveValue('')
  await expect(first.getByLabel('How to fix it')).toBeFocused()
  await expect(first.getByTestId('decide-save')).toHaveText('Fix it')
  await first.getByLabel('How to fix it').press('Enter')
  // Decided, it folds where it is to its line, which says so with Change beside it, and the next one opens.
  await expect(first.getByTestId('finding-fix-pending')).toBeVisible()
  await expect(expanded(first)).toHaveAttribute('aria-expanded', 'false')
  await expect(first.getByTestId('finding-change')).toBeVisible()
  await expect(page.getByTestId('finding').first()).toHaveAttribute('data-decided', 'fix')
  await expect(expanded(row('Rounding drops the last digit'))).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByTestId('next')).toContainText('2 serious findings need your decision. Flow makes the fix you chose once they are decided.')
  // The tab's count and the list's label say the same two.
  await expect(page.getByTestId('findings')).toContainText('Reviews · 2 need you')
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText('2')
  // Offered once: on the notice, so not again over the list.
  await oneFixNow('notice')
  await shot('decide-pending')

  // The thread settled how to fix the second: the row shows it over its Fix it, whose line starts empty for anything
  // more (left empty, the fix follows what the thread settled).
  const second = await open('Rounding drops the last digit')
  await expect(second.getByTestId('fix-note')).toContainText('How it would be fixed')
  await expect(second.getByTestId('fix-how-text')).toHaveText('Keep two decimals and round half up')
  await expect(second.getByTestId('fix-note')).toContainText('As agreed in the thread below.')
  await second.getByTestId('decide-fix').click()
  await expect(second.getByLabel('How to fix it')).toHaveValue('')
  await second.getByLabel('How to fix it').press('Escape')

  // Flow busy on the change: the decision is recorded at once all the same (a record waits on nothing), no toast,
  // nothing said to wait.
  await setFlag('__flowDemoBusy', true)
  await second.getByTestId('decide-drop').click()
  await second.getByLabel('Note').fill('The report rounds it again anyway')
  await second.getByTestId('decide-save').click()
  // Dropped: still there, folded, saying so; opened, its reason, and Change opens its choices again.
  await expect(second.getByTestId('finding-decided')).toHaveText('Won’t fix')
  await expect(expanded(second)).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByTestId('finding')).toHaveCount(3)
  await expect(page.getByTestId('toast')).toHaveCount(0)
  await expect(page.getByText(/current work ends|already running|once it (ends|finishes)/i)).toHaveCount(0)
  await expect(page.getByTestId('next')).toContainText('A serious finding needs your decision.')
  await setFlag('__flowDemoBusy', false)
  await expanded(second).click()
  await expect(second.getByTestId('finding-decided-why')).toContainText('The report rounds it again anyway')
  await expect(second.getByTestId('decide-drop')).toHaveCount(0)
  await second.getByTestId('finding-change').click()
  await expect(second.getByTestId('decide-drop')).toBeVisible()
  await second.getByTestId('decide-cancel').click()
  await expect(second.getByTestId('decide-drop')).toHaveCount(0)
  await expanded(second).click()
  // Nothing starts while the third waits.
  await oneFixNow('notice')

  // The last one decided: the fixes start by themselves, one pass, and the run goes on.
  const third = await open('The averages page skips the sign-in check')
  await third.getByTestId('decide-defer').click()
  await third.getByLabel('Reason').fill('A separate change covers the sign-in check')
  await third.getByTestId('decide-save').click()
  await expect(page.getByTestId('finding').filter({ hasText: 'Off by one in average()' })).toHaveCount(0, { timeout: 10_000 })
  // Settled, the person's call on it is on the record (0.5.1), opened from its one line.
  await page.getByTestId('decisions-record-line').click()
  await expect(page.getByTestId('decision').filter({ has: page.locator('[data-outcome=change]') })).toContainText('Off by one in average()')
})

test('a save that fails opens the row again, saying why, with what was typed', async () => {
  await decisions()
  const r = await open('The averages page skips the sign-in check')
  await setFlag('__flowDemoDecideFails', true)
  await r.getByTestId('decide-drop').click()
  await r.getByLabel('Note').fill('Covered by the gateway')
  await r.getByTestId('decide-save').click()
  // Shown decided at once; not saved, it opens again on the field with what was typed, and says why on the row with
  // Try again.
  await expect(r.getByTestId('finding-line')).toContainText('Flow could not reach the change to save it.')
  await expect(r.getByTestId('finding-line')).toContainText('Try again')
  await expect(page.getByTestId('toast')).toHaveCount(0)
  await expect(expanded(r)).toHaveAttribute('aria-expanded', 'true')
  await expect(r.getByLabel('Note')).toHaveValue('Covered by the gateway')
  await expect(r.getByTestId('finding-decided')).toHaveCount(0)
  await setFlag('__flowDemoDecideFails', false)
  await r.getByTestId('decide-save').click()
  await expect(r.getByTestId('finding-decided')).toHaveText('Won’t fix')
  await expect(expanded(r)).toHaveAttribute('aria-expanded', 'false')
  await expect(r.getByTestId('finding-line')).toHaveCount(0)
})

test('Make the fixes now makes the fixes chosen so far, and the rest still wait for a decision', async () => {
  await decisions()
  const first = await open('Off by one in average()')
  await first.getByTestId('decide-fix').click()
  await first.getByTestId('decide-save').click()
  await expect(first.getByTestId('finding-fix-pending')).toBeVisible()
  await oneFixNow('notice')
  await page.getByTestId('next').getByTestId('next-secondary').click()
  await expect(row('Off by one in average()')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('finding')).toHaveCount(2)
  await expect(page.getByTestId('next')).toContainText('2 serious findings need your decision.')
  // Made: nothing left to offer, anywhere.
  await oneFixNow('none')
})

/** The demo card's page, as the engine would build it with a failing test that shows a serious finding. */
async function claim(p: unknown) {
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as { __flowFixtures?: unknown }).__flowFixtures))).toBe(true)
  await app.evaluate((_e, x) => {
    (globalThis as unknown as { __flowFixtures: { pages: Map<string, unknown> } }).__flowFixtures.pages.set('average-empty-lists', x)
  }, p)
}

test('a serious finding a failing test shows is decided on its Doesn’t work row, counted there, and Decide goes to it', async () => {
  // The demo card's page with a failing test that shows its first serious finding (as lib/flowpage.py claims it).
  const demo = JSON.parse(readFileSync(join(root, 'fixtures', 'record', 'pages', 'average-empty-lists.json'), 'utf8'))
  const BUG = 'BUG-1@8bcf29'
  const row = 'problem:T1/c1'
  const claimed = { ...demo, counts: { ...demo.counts, broken: 1 }, claimed_findings: [BUG],
    observations: { ...demo.observations, 'T1/c1': { ...demo.observations['T1/c1'], result: 'broken', expected: 'the mean, 2.5' } },
    working: demo.working.filter((r: { obs: string[] }) => !r.obs.includes('T1/c1')),
    broken: [{ key: row, group: 'broken', title: 'The average page showed 2 for 2 and 3', seen: 'The page showed 2', expected: 'the mean, 2.5',
      obs: ['T1/c1'], frames: [], items: ['T1', 'S1'], findings: [BUG], decisions: [], fresh: true, parts: [], against: [], cause: [], shifts: [] }] }
  await page.getByTestId('nav-build').click()
  await claim(claimed)
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('next')).toContainText('3 serious findings need your decision.')
  // Two are on Decisions and one on Behaviour, each counted where it is decided.
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toHaveText('2')
  await expect(page.getByTestId('tab-behaviour').locator('.badge')).toHaveText('1')
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('finding')).toHaveCount(2)
  await expect(page.locator(`[data-testid="finding"][data-key="${BUG}"]`)).toHaveCount(0)
  // Its row says what it waits on; its detail decides it with the choices Decisions has.
  await page.getByTestId('tab-behaviour').click()
  const item = page.locator(`[data-testid="page-item"][data-key="${row}"]`)
  await expect(item.getByTestId('item-waits')).toHaveText('1 finding to decide')
  await item.click()
  const finding = page.getByTestId('item-pane').locator(`[data-testid="pane-finding"][data-key="${BUG}"]`)
  // Opened by itself, its thread's box is there to type in, the suggestions over it as shortcuts, and it decides with
  // the same one Fix it, Drop and Later as on Decisions.
  await expect(finding.getByTestId('finding-thread').getByRole('textbox')).toBeVisible()
  await expect(finding.getByTestId('finding-thread').getByTestId('chat-suggestions')).toContainText('Is this real?')
  await expect(finding.getByTestId('decide').getByRole('button')).toHaveText(['Fix it', 'Drop', 'Later'])
  // One list, as on Decisions: the row draws no box of its own inside the list's (a second border, before 0.5.10).
  expect(await ownBox(finding.getByTestId('finding'))).toBe('0px 0px 0px')
  await finding.scrollIntoViewIfNeeded()
  await shot('decide-behaviour')
  // A save that fails opens it again on its line, saying why on the row.
  await setFlag('__flowDemoDecideFails', true)
  await finding.getByTestId('decide-fix').click()
  await finding.getByLabel('How to fix it').press('Enter')
  await expect(finding.getByTestId('finding-line')).toContainText('Flow could not reach the change to save it.')
  await expect(finding.locator('button[aria-expanded]').first()).toHaveAttribute('aria-expanded', 'true')
  await expect(finding.getByTestId('decide-reason')).toHaveAttribute('data-choice', 'fix')
  await setFlag('__flowDemoDecideFails', false)
  // Decided, it folds where it is to its line, which says so: the label over it never stands alone.
  await finding.getByTestId('decide-save').click()
  await expect(finding.getByTestId('finding-fix-pending')).toBeVisible()
  await expect(finding.locator('button[aria-expanded]').first()).toHaveAttribute('aria-expanded', 'false')
  await expect(finding.getByTestId('finding-line')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(item.getByTestId('item-waits')).toHaveCount(0)
  await expect(page.getByTestId('tab-behaviour').locator('.badge')).toHaveCount(0)
  await expect(page.getByTestId('next')).toContainText('2 serious findings need your decision.')
  // The fix made: the failure that showed it still says what became of its finding, folded, nothing left to choose,
  // its heading over it.
  await fixNow().click()
  await item.click()
  await expect(finding.getByTestId('finding-decided')).toHaveText('Changed in the code', { timeout: 10_000 })
  await expect(finding.locator('button[aria-expanded]').first()).toHaveAttribute('aria-expanded', 'false')
  await expect(finding.getByTestId('finding-change')).toHaveCount(0)
  await expect(page.getByTestId('item-pane').getByText('The finding it shows')).toBeVisible()
  await finding.locator('button[aria-expanded]').first().click()
  await expect(finding).toContainText('What goes wrong')
  await expect(finding.getByTestId('decide-fix')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('a Doesn’t work row whose finding the card no longer has draws no heading for it', async () => {
  const demo = JSON.parse(readFileSync(join(root, 'fixtures', 'record', 'pages', 'average-empty-lists.json'), 'utf8'))
  const row = 'problem:T1/c1'
  const GONE = 'OLD-9@000000'
  await page.getByTestId('nav-build').click()
  await claim({ ...demo, claimed_findings: [GONE], counts: { ...demo.counts, broken: 1 },
    observations: { ...demo.observations, 'T1/c1': { ...demo.observations['T1/c1'], result: 'broken', expected: 'the mean, 2.5' } },
    working: demo.working.filter((r: { obs: string[] }) => !r.obs.includes('T1/c1')),
    broken: [{ key: row, group: 'broken', title: 'The average page showed 2 for 2 and 3', seen: 'The page showed 2', expected: 'the mean, 2.5',
      obs: ['T1/c1'], frames: [], items: ['T1', 'S1'], findings: [GONE], decisions: [], fresh: true, parts: [], against: [], cause: [], shifts: [] }] })
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await page.getByTestId('tab-behaviour').click()
  await page.locator(`[data-testid="page-item"][data-key="${row}"]`).click()
  const pane = page.getByTestId('item-pane')
  await expect(pane.getByText('What was checked')).toBeVisible()
  await expect(pane.getByText('The finding it shows')).toHaveCount(0)
  await expect(pane.getByTestId('pane-finding')).toHaveCount(0)
})

test('with only the one a failing test shows left, Decide opens its Doesn’t work row', async () => {
  const demo = JSON.parse(readFileSync(join(root, 'fixtures', 'record', 'pages', 'average-empty-lists.json'), 'utf8'))
  const row = 'problem:T1/c1'
  // The one serious finding of the plain demo card, shown by a failing test.
  await app.close()
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1240, height: 860 })
  const BUG = 'BUG-1@8bcf29'
  await page.getByTestId('nav-build').click()
  await claim({ ...demo, claimed_findings: [BUG], counts: { ...demo.counts, broken: 1 },
    broken: [{ key: row, group: 'broken', title: 'The average page showed 2 for 2 and 3', seen: 'The page showed 2', expected: 'the mean, 2.5',
      obs: ['T1/c1'], frames: [], items: ['T1', 'S1'], findings: [BUG], decisions: [], fresh: true, parts: [], against: [], cause: [], shifts: [] }] })
  await page.getByTestId('tile').filter({ hasText: CARD }).first().click()
  await expect(page.getByTestId('next')).toContainText('A serious finding needs your decision.')
  await page.getByTestId('next').getByTestId('primary').click()
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('item-pane').locator(`[data-testid="pane-finding"][data-key="${BUG}"]`)).toBeVisible()
})
