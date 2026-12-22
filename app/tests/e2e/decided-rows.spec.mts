// A decided row on Decisions (design.md section 19) on a finding (issue #11): the answer says what happens ("Won’t
// fix", "Changed in the code") as a chip, not the engine's bare "Drop" or "Change"; the reason shows only when it says
// more than the title; "Not seen yet" with nothing named to look for adds no filler line, only Show it; and what it
// replaced reads "Before: Left for later", without the reason again. Saved in light and dark to
// docs/ux/decisions-findings-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

const SILENT = 'Silent switch to the active project is accepted: the linked page is gone everywhere and Applications only works in the active project; no handoff screen.'
const TOAST = 'Show a notice explaining the move when an old link falls back to the dashboard.'
const SUMMARY = 'The fallback now calls showNotice before it returns the dashboard, in both handlers.'
const FILLER = 'Nothing says yet what you would see if this is followed.'

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-decided-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await size(1100, 900)
})

/** The engine's record (lib/flowrecord.py) of findings the review-fix loop left for later and the discussion then
 * settled, laid over the demo card: one dropped, one changed in the code, one kept as a note. */
async function addFindingDecisions() {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await app.evaluate((_e, [silent, toast, summary, filler]) => {
    const f = (globalThis as unknown as { __flowFixtures: { task: (n: string) => Promise<Record<string, unknown>> } }).__flowFixtures
    const task = f.task.bind(f)
    const unchecked = { state: 'unchecked', why: filler, refs: [], checked_at: null }
    const base = { options: ['change', 'drop', 'note'], recommended: null, who: 'user', at: '2026-12-12T10:00:00', about: [], conflicts: [], conflict_details: [], check: null, pending: false, expect: [] }
    const loop = (id: string, title: string, next: string) => ({ ...base, id, subject: id, question: title, options: ['applied', 'deferred', 'out_of_scope', 'rejected'],
      chosen: 'deferred', why: 'It needs a product call.', who: 'claude', source: 'review_fix_loop', supersedes: null, superseded_by: next, status: 'superseded', followed: null })
    const added = [
      loop('review-impact/IMP-1', silent, 'review-impact/IMP-1#2'),
      { ...base, id: 'review-impact/IMP-1#2', subject: 'review-impact/IMP-1', question: silent, chosen: 'drop', why: silent, source: 'discuss',
        supersedes: 'review-impact/IMP-1', superseded_by: null, status: 'current', followed: unchecked },
      loop('review-ux/UX-2', toast, 'review-ux/UX-2#2'),
      { ...base, id: 'review-ux/UX-2#2', subject: 'review-ux/UX-2', question: toast, chosen: 'change', why: summary, source: 'discuss',
        supersedes: 'review-ux/UX-2', superseded_by: null, status: 'current', followed: unchecked },
      { ...base, id: 'review-ux/UX-3', subject: 'review-ux/UX-3', question: 'noted: The empty state keeps its old wording until the copy review.', chosen: 'note',
        why: 'noted: The empty state keeps its old wording until the copy review.', source: 'discuss', supersedes: null, superseded_by: null, status: 'current', followed: unchecked }
    ]
    f.task = async (n: string) => {
      const s = await task(n)
      if (n !== 'members-csv') return s
      const rec = s.record as { decisions: unknown[] }
      return { ...s, record: { ...rec, decisions: [...rec.decisions, ...added] } }
    }
  }, [SILENT, TOAST, SUMMARY, FILLER])
}

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

const row = (id: string) => page.locator(`[data-testid=decision][data-entity="${id}"]`)
const times = (text: string, part: string) => text.split(part).length - 1

test('a decided finding says what happens, and says each thing once', async () => {
  await addFindingDecisions()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.getByTestId('nav-build').click()
    await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
    await page.getByTestId('tab-decisions').click()
    const view = page.getByTestId('decisions-view')
    await expect(view).toBeVisible()
    // Settled, the calls are on the record (0.5.1): its one line opened, each row opened in place.
    await view.getByTestId('decisions-record-line').click()
    for (const id of ['review-impact/IMP-1#2', 'review-ux/UX-2#2']) await row(id).getByTestId('decision-fold').click()
    // No filler line on any row: the chip says Not seen yet, and Show it is beside the row's footer.
    await expect(view.getByText(FILLER)).toHaveCount(0)

    // Dropped: "Won’t fix", the title once (the reason only said it again), and the history without it.
    const dropped = row('review-impact/IMP-1#2')
    await expect(dropped.getByTestId('decision-chosen')).toHaveText('Won’t fix')
    await expect(dropped.getByTestId('decision-chosen')).toHaveAttribute('data-outcome', 'drop')
    expect(times(await dropped.innerText(), 'Silent switch to the active project')).toBe(1)
    await expect(dropped.getByTestId('decision-followed')).toHaveText('Not seen yet')
    await expect(dropped.getByTestId('decision-followed-why')).toHaveCount(0)
    await expect(dropped.getByTestId('decision-show')).toBeVisible()
    await expect(dropped.getByTestId('ask-row')).toBeVisible()
    await expect(dropped.getByTestId('decision-was')).toHaveText('Before: Left for later')

    // Changed in the code: its reason says what changed, so it shows, and only there.
    const changed = row('review-ux/UX-2#2')
    await expect(changed.getByTestId('decision-chosen')).toHaveText('Changed in the code')
    await expect(changed).toContainText(TOAST)
    expect(times(await changed.innerText(), SUMMARY)).toBe(1)
    await expect(changed.getByTestId('decision-was')).toHaveText('Before: Left for later')

    // Kept as a note: under Notes, and the words `flow decide` put first are the chip's.
    await view.locator('[data-testid=decisions-record-filter][data-filter=notes]').click()
    const noted = row('review-ux/UX-3')
    await noted.getByTestId('decision-fold').click()
    await expect(noted.getByTestId('decision-chosen')).toHaveText('Noted, no change')
    await expect(noted).toContainText('The empty state keeps its old wording until the copy review.')
    await expect(noted).not.toContainText('noted:')
    await view.locator('[data-testid=decisions-record-filter][data-filter=all]').click()

    // A plan answer is still its own words, with its why and what it replaced.
    const plan = row('plan:Q2#2')
    await expect(plan.getByTestId('decision-chosen')).toHaveText('24 hours')
    await expect(plan.getByTestId('decision-followed-why')).toHaveText('No test has opened a link after 24 hours yet.')
    await expect(plan.getByTestId('decision-was')).toHaveText('Was 7 days, as for invoices, changed because member lists hold personal data')

    await dropped.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `decisions-findings-${theme}.png`))
    await page.getByTestId('back').click()
  }

  // The history opens to what it replaced, said as what happened, with that answer's own reason.
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('decisions-record-line').click()
  const dropped = row('review-impact/IMP-1#2')
  await dropped.getByTestId('decision-fold').click()
  await dropped.getByTestId('decision-was').click()
  const history = dropped.getByTestId('decision-history')
  await expect(history).toContainText('Left for later')
  await expect(history).toContainText('It needs a product call.')
  await expect(history).not.toContainText('deferred')
})
