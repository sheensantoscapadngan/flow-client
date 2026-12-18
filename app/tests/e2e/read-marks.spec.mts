// Read marks (design.md section 28), on demo data: Mark read on each behaviour and each decided decision folds it to
// its one dimmed line, with its status still in view; the tab's progress and its quiet count follow, Next unread (and
// `n`) goes through what is left, Show unread only hides what is read. The marks outlast the app starting again, and
// clear when what was read changes. The Next panel says how many are not read yet in a quiet line, never a gate: Open
// the pull request opens it at once. Behaviour's proven fold says how many of its rows are unread. The project's own checks and each row's proof are read on Behaviour too (the Evidence tab
// joined it, 2026-12-18). A review reads the same way, and posting never waits on it. Saved in light and dark to
// docs/ux/read-marks-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const { checksHash } = createRequire(import.meta.url)('../../src/shared/evidence.ts') as typeof import('../../src/shared/evidence')

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

async function launch() {
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The Fix average review's test pass also ran its code checks (fixtures-checks.ts): lint passes, the type check fails.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_CHECKS: 'review-fix-average' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 900)
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-read-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  // The reviewer read the Fix average review's code checks in the last round, when both passed.
  const lastRound = ['test:X1', 'test:X2'].map((id) => ({ id, result: 'holds' }) as Parameters<typeof checksHash>[0][number])
  writeFileSync(join(userData, 'demo-read-marks.json'), JSON.stringify({ 'review-fix-average': { 'e:checks': checksHash(lastRound) } }))
  await launch()
})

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

async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

const behaviour = (id: string) => page.locator(`[data-testid=behaviour-item][data-read-key="b:${id}"]`)
const decision = (id: string) => page.locator(`[data-testid=decision][data-read-key="d:${id}"]`)
/** The project's own checks' line on Behaviour, read on its own. */
const checksRow = () => page.locator('[data-read-key="e:checks"]')
const progress = (tab: string) => page.locator(`[data-testid=read-bar][data-tab=${tab}] [data-testid=read-progress]`)
const unreadOn = (tab: string) => page.getByTestId(`tab-${tab}`).getByTestId('unread-count')

/** Opens Behaviour's proven rows, folded after the rows that need the person. */
async function openProven() {
  const fold = page.locator('[data-testid=proven-fold][aria-expanded="false"]')
  if (await fold.count()) await fold.click()
}

/** "3 of 9 read" as numbers. */
async function counts(tab: string): Promise<{ read: number; total: number }> {
  const text = (await progress(tab).textContent()) ?? ''
  const all = /All (\d+) read/.exec(text)
  if (all) return { read: Number(all[1]), total: Number(all[1]) }
  const m = /(\d+) of (\d+) read/.exec(text)
  return { read: Number(m?.[1]), total: Number(m?.[2]) }
}

test('Behaviour: Mark read folds a row to its line, and the progress, the tab count and the Next panel follow', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // A1 to A5 are proven: they are folded after the rows that need the person.
  await expect(behaviour('A6')).toBeVisible()
  await openProven()
  await expect(behaviour('A1')).toBeVisible()
  const before = await counts('behaviour')
  expect(before.read).toBe(0)
  expect(before.total).toBeGreaterThan(3)
  await expect(unreadOn('behaviour')).toHaveText(String(before.total))
  // What is not read yet is a quiet line in the Next panel: grey, no needs-you dot, nothing about the pull request.
  const note = page.getByTestId('next-note').filter({ hasText: 'not read yet' })
  await expect(note).toHaveText(/^\d+ not read yet · Next unread$/)
  await expect(note).toHaveClass(/text-muted/)
  await expect(note.locator('xpath=..').locator('.bg-needs')).toHaveCount(0)
  const left = Number(/^(\d+)/.exec((await note.textContent()) ?? '')?.[1])
  // The proven fold says how many of its rows are unread, quietly.
  const fold = page.getByTestId('proven-fold')
  await expect(fold).toHaveText(/^(\d+) more, proven · \1 unread$/)
  const proven = Number(/^(\d+)/.exec((await fold.textContent()) ?? '')?.[1])

  // Open, then mark read: it folds to one line, its status chip still there. Opened, it shows its proof in place
  // (issue 29; the Evidence tab's, before it joined Behaviour): each piece with its result, a click opening the rest.
  await behaviour('A1').getByTestId('behaviour-open').click()
  await expect(behaviour('A1').getByTestId('behaviour-detail')).toBeVisible()
  const proof = behaviour('A1').getByTestId('row-proof').getByTestId('evidence-item')
  await expect(proof.first()).toBeVisible()
  // Its result only where it is news: A1's proof holds, so its line says no result, never the engine's "holds".
  await expect(proof.first().getByTestId('evidence-result')).toHaveCount(0)
  await expect(proof.first()).not.toContainText('holds')
  const mark = behaviour('A1').getByTestId('read-mark')
  await expect(mark).toHaveText('Mark read')
  await mark.getByRole('checkbox').check()
  await expect(behaviour('A1')).toHaveAttribute('data-read', 'read')
  await expect(behaviour('A1')).toHaveAttribute('data-read-collapsed', '')
  await expect(mark).toHaveText('Read')
  await expect(behaviour('A1').getByTestId('behaviour-detail')).toHaveCount(0)
  await expect(behaviour('A1').locator('[data-slot=trailing]')).toBeVisible()
  expect((await counts('behaviour')).read).toBe(1)
  await expect(unreadOn('behaviour')).toHaveText(String(before.total - 1))
  await expect(note).toHaveText(`${left - 1} not read yet · Next unread`)
  await expect(fold).toHaveText(`${proven} more, proven · ${proven - 1} unread`)

  // A click opens it again, still read; the checkbox is reachable by keyboard.
  await behaviour('A1').getByTestId('behaviour-open').click()
  await expect(behaviour('A1')).not.toHaveAttribute('data-read-collapsed', '')
  await expect(behaviour('A1')).toHaveAttribute('data-read', 'read')
  await expect(behaviour('A1').getByTestId('behaviour-detail')).toBeVisible()
  await behaviour('A1').getByTestId('behaviour-open').click()

  // Next unread goes to the first item not read, in the page's order: the project's own checks' line, at the top;
  // `n` to the one after, the first row that needs the person.
  await page.getByTestId('next-unread').first().click()
  await expect(checksRow()).toHaveAttribute('data-focused', 'true')
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('n')
  await expect(behaviour('A6')).toHaveAttribute('data-focused', 'true')
  await behaviour('A2').getByTestId('read-mark').getByRole('checkbox').focus()
  await page.keyboard.press('Space')
  await expect(behaviour('A2')).toHaveAttribute('data-read', 'read')
  // Closing a read row opened again folds it back to its line.
  await expect(behaviour('A1')).toHaveAttribute('data-read-collapsed', '')
  await page.waitForTimeout(1700)
  await shoot('read-marks-behaviour')

  // Show unread only: what is read leaves the list until it is turned off.
  await page.locator('[data-testid=read-bar][data-tab=behaviour] [data-testid=unread-only]').getByRole('checkbox').check()
  await expect(behaviour('A1')).toBeHidden()
  await expect(behaviour('A4')).toBeVisible()
  await page.locator('[data-testid=read-bar][data-tab=behaviour] [data-testid=unread-only]').getByRole('checkbox').uncheck()
  await expect(behaviour('A1')).toBeVisible()
})

test('Decisions: a decided one marked read folds to its answer, and the tab counts what is left', async () => {
  await page.getByTestId('tab-decisions').click()
  const d = decision('discuss:D1')
  await expect(d).toBeVisible()
  const total = (await counts('decisions')).total
  // Open decisions still need answers: the tab keeps that count, in amber, and says nothing of reading beside it.
  await expect(page.getByTestId('tab-decisions').locator('.badge')).toBeVisible()
  await expect(unreadOn('decisions')).toHaveCount(0)
  await d.getByTestId('read-mark').getByRole('checkbox').check()
  await expect(d).toHaveAttribute('data-read-collapsed', '')
  await expect(d.getByTestId('decision-chosen')).toBeVisible()
  await expect(progress('decisions')).toHaveText(`1 of ${total} read`)
  const box = await d.boundingBox()
  expect(box!.height).toBeLessThan(48)
  await shoot('read-marks-decisions')
  // A click on its line opens it again.
  await d.click({ position: { x: 40, y: 12 } })
  await expect(d).not.toHaveAttribute('data-read-collapsed', '')
})

test('The code checks and each row’s proof read on Behaviour too, with the tab’s progress and Next unread', async () => {
  // What the Evidence tab read (each behaviour with its proof, and the project's own checks) is Behaviour's now
  // (2026-12-18): one tab, one count.
  await page.getByTestId('tab-behaviour').click()
  await openProven()
  await expect(behaviour('A1')).toBeVisible()
  // The code checks' line is the first item, read like the rows.
  const first = await page.locator('[data-testid=behaviour] [data-read-key]').first().getAttribute('data-read-key')
  expect(first).toBe('e:checks')
  // A1 and A2, read with their proof shown in their rows, stay read (issue 29).
  for (const id of ['A1', 'A2']) {
    await expect(behaviour(id)).toHaveAttribute('data-read', 'read')
    await expect(behaviour(id)).toHaveAttribute('data-read-collapsed', '')
  }
  const before = await counts('behaviour')
  expect(before.read).toBe(2)
  await expect(unreadOn('behaviour')).toHaveText(String(before.total - 2))
  // Marked read, a behaviour folds to its title, its status still in view, and its proof hides.
  await behaviour('A4').getByTestId('read-mark').getByRole('checkbox').check()
  await expect(behaviour('A4')).toHaveAttribute('data-read', 'read')
  await expect(behaviour('A4')).toHaveAttribute('data-read-collapsed', '')
  await expect(behaviour('A4').getByTestId('evidence-chip')).toBeVisible()
  await expect(behaviour('A4').getByTestId('evidence-item')).toHaveCount(0)
  await expect(behaviour('A4').getByTestId('read-mark')).toHaveText('Read')
  await expect(progress('behaviour')).toHaveText(`3 of ${before.total} read`)
  await expect(unreadOn('behaviour')).toHaveText(String(before.total - 3))
  await checksRow().getByTestId('read-mark').getByRole('checkbox').check()
  await expect(checksRow()).toHaveAttribute('data-read-collapsed', '')
  await expect(progress('behaviour')).toHaveText(`4 of ${before.total} read`)
  // A click on a folded row opens it again, still read.
  await behaviour('A1').click({ position: { x: 40, y: 12 } })
  await expect(behaviour('A1')).not.toHaveAttribute('data-read-collapsed', '')
  await expect(behaviour('A1')).toHaveAttribute('data-read', 'read')
  // Next unread goes past what is read.
  await page.locator('[data-testid=read-bar][data-tab=behaviour] [data-testid=next-unread]').click()
  const at = page.locator('[data-testid=behaviour] [data-read-key][data-focused=true]')
  await expect(at).toHaveAttribute('data-read', 'unread')
  await page.waitForTimeout(1700)
  await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
  await shoot('read-marks-proof')
})

test('The Next panel’s quiet line goes to the next unread', async () => {
  await page.getByTestId('next-note').filter({ hasText: 'not read yet' }).click()
  await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('[data-testid=behaviour-item][data-focused=true]')).toHaveAttribute('data-read', 'unread')
})

test('The marks outlast the app starting again, and a mark clears when what was read changes', async () => {
  await closeApp(app)
  await launch()
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  await openProven()
  await expect(behaviour('A1')).toHaveAttribute('data-read', 'read')
  await expect(behaviour('A2')).toHaveAttribute('data-read', 'read')

  // The test that proves A2 now fails: its status changes, so the mark no longer holds. A1's passing test is swapped
  // for another that passes too: only a result changing counts, so A1 stays read.
  await app.evaluate(() => {
    type Ev = { id: string; uid: string; scenario: string; name: string; result: string; proves: string[] }
    const f = (globalThis as unknown as { __flowFixtures: { records: Map<string, { evidence: Ev[]; behaviours: { id: string; evidence: string[] }[]; decisions: { id: string; why: string }[] }> } }).__flowFixtures
    const rec = f.records.get('members-csv')!
    rec.evidence.find((e) => e.id === 'test:T2')!.result = 'fails'
    rec.decisions.find((d) => d.id === 'discuss:D1')!.why = 'Two at once would double the load on the database.'
    const t1 = rec.evidence.find((e) => e.id === 'test:T1')!
    rec.evidence.push({ ...t1, id: 'test:T9', uid: 'members-csv/test:T9', scenario: 'T9', name: 'An owner exports the members and the link arrives', proves: ['A1'] })
    t1.proves = t1.proves.filter((p) => p !== 'A1')
    rec.behaviours.find((b) => b.id === 'A1')!.evidence = ['test:T9']
  })
  await expect(behaviour('A2')).toHaveAttribute('data-read', 'changed', { timeout: 10_000 })
  await expect(behaviour('A2').getByTestId('read-mark')).toHaveText('Mark read again')
  await expect(behaviour('A2').getByTestId('read-changes-lead')).toHaveText('Changed since you read it:')
  // And says what changed, from what the person saw when they marked it.
  await expect(behaviour('A2').getByTestId('read-changes')).toHaveAttribute('data-kept', 'true')
  await expect(behaviour('A2').getByTestId('read-changes')).toContainText(/ passed then, failed now/)
  await shoot('read-marks-what-changed')
  await expect(behaviour('A1')).toHaveAttribute('data-read', 'read')
  await expect(page.locator('[data-testid=read-bar][data-tab=behaviour]')).toContainText('1 changed')
  await page.getByTestId('tab-decisions').click()
  await expect(decision('discuss:D1')).toHaveAttribute('data-read', 'changed')
  // Its reason was rewritten: the meaning check (the demo's stand-in for it) says what changed in one phrase.
  await expect(decision('discuss:D1').getByTestId('read-changes')).toContainText('A new reason: “Two at once would double the load on the database”')
  await expect(decision('discuss:D1').getByTestId('read-changes')).not.toContainText('Why was')
  // Back on Behaviour, only the rows whose proof's results changed are unread again; the code checks did not change.
  await page.getByTestId('tab-behaviour').click()
  await openProven()
  await expect(behaviour('A2')).toHaveAttribute('data-read', 'changed')
  await expect(behaviour('A2').getByTestId('read-changes')).toContainText(/ passed then, failed now/)
  await expect(behaviour('A1')).toHaveAttribute('data-read', 'read')
  await expect(checksRow()).toHaveAttribute('data-read', 'read')
})

test('A review’s next round: only the rows whose results changed are unread again, and the code checks say which check changed', async () => {
  await openCard('review', 'Fix average')
  // Its proof is on Behaviour (the Evidence tab joined it, 2026-12-18), in each row and the code checks' line.
  await page.getByTestId('tab-read').click()
  await openProven()
  // Read in the last round when both passed: the type check fails now, so the line is unread again and says so.
  const checks = page.getByTestId('code-checks')
  await expect(checks).toHaveAttribute('data-state', 'failed')
  await expect(checks.getByTestId('code-checks-line')).toHaveText(' · types fail · lint passes')
  await expect(checksRow()).toHaveAttribute('data-read', 'changed')
  await expect(checks.getByTestId('code-checks-changed')).toHaveText('Changed since your last round: types now fail (they passed then).')
  // A failure is open at first, each check with what it printed.
  await expect(checks.getByTestId('code-checks-toggle')).toHaveAttribute('aria-expanded', 'true')
  await expect(checks.getByTestId('evidence-item').filter({ hasText: 'tsc type check' })).toContainText('not assignable')
  // The same one list as on a change: no section about the whole change or across it, one fold closed at the end.
  for (const gone of ['About the whole change', 'Across the change']) await expect(page.getByText(gone)).toHaveCount(0)
  await expect(page.getByTestId('evidence-captured').getByTestId('captured-toggle')).toHaveAttribute('aria-expanded', 'false')
  await shoot('read-marks-proof-review')
  // Read now, then the author pushes and the tests run again: only the row whose result changed is unread again.
  await checksRow().getByTestId('read-mark').getByRole('checkbox').check()
  await expect(checks.getByTestId('code-checks-changed')).toHaveCount(0)
  for (const id of ['T1', 'T2']) {
    await behaviour(id).getByTestId('read-mark').getByRole('checkbox').check()
    await expect(behaviour(id)).toHaveAttribute('data-read', 'read')
  }
  await expect(unreadOn('read')).toHaveCount(0)
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { reviewSnapshots: { test?: { scenarios?: { id: string; result?: string; actual?: string }[] } }[] } }).__flowFixtures
    for (const s of f.reviewSnapshots) for (const sc of s.test?.scenarios ?? []) {
      // Every test ran again, with new words; only the empty list's result changed.
      sc.actual = `${sc.actual ?? ''} (round 2)`
      if (sc.id === 'T2') sc.result = 'fail'
    }
  })
  await expect(behaviour('T2')).toHaveAttribute('data-read', 'changed', { timeout: 10_000 })
  await expect(behaviour('T1')).toHaveAttribute('data-read', 'read')
  await expect(checksRow()).toHaveAttribute('data-read', 'read')
  await expect(unreadOn('read')).toHaveText('1')
})

test('A review reads the same way, and says how far the reading is, quietly', async () => {
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-read').click()
  const first = page.locator('[data-testid=behaviour-item][data-read-key]').first()
  await expect(first).toBeVisible()
  // Going through the findings comes first; how far the reading is stays a quiet line with the way to the next unread
  // (design.md section 28), never a step before posting.
  const progress = page.getByTestId('next-note').filter({ hasText: / read · Next unread$/ })
  await expect(progress).toHaveText(/^\d+ of \d+ read · Next unread$/)
  await expect(progress).toHaveClass(/text-muted/)
  const [read, total] = (await progress.innerText()).match(/\d+/g)!.map(Number)
  const n = Number(await unreadOn('read').textContent())
  await first.getByTestId('read-mark').getByRole('checkbox').check()
  await expect(first).toHaveAttribute('data-read', 'read')
  await expect(unreadOn('read')).toHaveText(String(n - 1))
  await expect(progress).toHaveText(`${read + 1} of ${total} read · Next unread`)
})

// Last: it moves the demo card on to its pull request.
test('Open the pull request opens it at once while some are unread: no question', async () => {
  await openCard('build', 'Export members as CSV')
  await expect(page.getByTestId('next-note').filter({ hasText: 'not read yet' })).toBeVisible()
  const says = page.getByTestId('next').getByTestId('next-says')
  await expect(says).toHaveText(/^Built and tested by Flow\./)
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  await page.getByTestId('primary').click()
  // The final checks start and the card moves on; nothing asked first.
  await expect(says).not.toHaveText(/^Built and tested by Flow\./, { timeout: 10_000 })
  await expect(page.getByTestId('confirm-unread')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
