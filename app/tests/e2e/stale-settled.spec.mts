// A Behaviour row whose proof ran on older code says so in one line ("6 checks ran on older code"), with "Retesting
// now." while a run tests it again, never a sentence per stale piece; and a decision conflict a newer decision answered
// is settled: no banner, and the newer decision says what it settled (design.md section 19). Demo data, laid over the
// demo card as the engine shapes it. Saved to docs/ux/behaviour-older-code-*.png and decision-settled-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-stale-settled-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // Proof on older code on the old Behaviour view's rows, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 860 })
  // The demo source is there once the board is.
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as { __flowFixtures?: unknown }).__flowFixtures))).toBe(true)
  // The demo card, with what this spec sets on it (`__k`): A7's proof out of date as an older engine words it, a test
  // run going on, and a conflict before or after a newer decision settled it.
  await app.evaluate(() => {
    const g = globalThis as unknown as { __k: { retest: boolean; conflict: 'none' | 'standing' | 'settled' }; __flowFixtures: { task: (n: string) => Promise<Record<string, unknown>> } }
    g.__k = { retest: false, conflict: 'none' }
    const f = g.__flowFixtures
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
      if (n !== 'members-csv') return s
      type Rec = { behaviours: Record<string, unknown>[]; decisions: Record<string, unknown>[]; evidence: Record<string, unknown>[]; summary: Record<string, unknown> }
      const rec = structuredClone(s.record) as Rec
      const stale = ['One export at a time', 'A second export is refused', 'One export at a time', 'The queue holds the second',
        'Rules', 'A second export is refused', 'Two admins at once', 'The lock is let go', 'One export at a time']
      rec.behaviours = rec.behaviours.map((b) => (b.id === 'A7' ? { ...b,
        why_not: stale.map((x) => `The test \u201c${x}\u201d is out of date: the code changed after it ran.`).join(' '), why_not_refs: ['test:T5', 'codex:rules'] } : b))
      const at = (d: number) => `2026-12-${d}T09:00:00`
      const deviation = { id: 'deviation:1', subject: 'deviation:1', question: 'Kept an empty export as a file with only the header row', chosen: 'deviated', why: '', who: 'claude',
        at: at(16), source: 'deviation', about: [], options: [], supersedes: null, conflicts: [], conflict_details: [], status: 'current' }
      const first = { id: 'rec:21', subject: 'rec:21', question: 'Should an empty export show an error?', chosen: 'Yes, an error that says there is nobody to export', why: 'an empty file looks broken',
        who: 'user', at: at(17), source: 'recorded', about: ['A5'], options: [], supersedes: null, conflicts: ['deviation:1'],
        conflict_details: [{ id: 'deviation:1', question: deviation.question, chosen: 'deviated', at: at(16), why: 'The build keeps an empty export as a file; this asks for an error instead.' }] }
      const newer = { id: 'rec:22', subject: 'rec:22', question: 'What does an empty export give the admin?', chosen: 'A file with only the header row', why: 'spreadsheets open it fine',
        who: 'user', at: at(18), source: 'recorded', about: ['A5'], options: [], supersedes: 'rec:21', conflicts: [], conflict_details: [], status: 'current',
        settled: [{ decision: 'rec:21', with: 'deviation:1' }] }
      const k = g.__k
      if (k.conflict === 'standing') rec.decisions = [...rec.decisions, deviation, { ...first, status: 'current', superseded_by: null }]
      if (k.conflict === 'settled') rec.decisions = [...rec.decisions, deviation, { ...first, status: 'superseded', superseded_by: 'rec:22' }, newer]
      rec.summary = { ...rec.summary, conflicts: k.conflict === 'standing' ? 1 : 0 }
      const out: Record<string, unknown> = { ...s, record: rec }
      if (k.retest) out.test = { ...(s.test as object), running: { only: ['T5'], progress: {} } }
      if (k.conflict === 'standing') out.needs_you = [{ code: 'decision_conflict', title: 'A decision conflicts with another', label: 'Settle it', detail: null, action: 'decisions',
        items: [{ key: 'rec:21', label: "Yes, an error conflicts with 'Kept an empty export as a file with only the header row'", with: 'deviation:1', why: null }], decisions: ['rec:21'] }]
      return out
    }
  })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function set(k: { retest?: boolean; conflict?: 'none' | 'standing' | 'settled' }) {
  await app.evaluate((_e, next) => Object.assign((globalThis as unknown as { __k: object }).__k, next), k)
}

/** Opens the demo card afresh, so it reads what `set` laid over it. */
async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function a7Row(): Promise<Locator> {
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  const more = view.getByTestId('what-it-does').getByTestId('show-more')
  if (await more.isVisible()) await more.click()
  return view.getByTestId('behaviour-item').filter({ has: page.locator('[data-testid="criterion"][data-behaviour-id="A7"]') })
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a row whose proof ran on older code says it once, and that it is retested now`, async () => {
    await setTheme(theme)
    await set({ retest: false, conflict: 'none' })
    await openCard()
    const row = await a7Row()
    const why = row.getByTestId('why-not')
    await expect(why).toHaveText('6 checks ran on older code.')
    await expect(why).not.toContainText('is out of date')
    await set({ retest: true })
    await page.getByTestId('back').click()
    await openCard()
    const again = (await a7Row()).getByTestId('why-not')
    await expect(again.getByTestId('why-not-retesting')).toHaveText('Retesting now.')
    await (await a7Row()).screenshot({ path: join(shots, `behaviour-older-code-${theme}.png`), animations: 'disabled' })
    // Opened, it names each piece once.
    await (await a7Row()).getByTestId('behaviour-open').click()
    const chips = again.getByTestId('why-not-ref')
    await expect(chips).toHaveText(['A second export while one runs is refused', 'Rules'])
    await set({ retest: false })
    await page.getByTestId('back').click()
  })

  test(`${theme}: a newer decision that answers a conflict settles it, and says so`, async () => {
    await setTheme(theme)
    await set({ retest: false, conflict: 'standing' })
    await openCard()
    const next = page.getByTestId('next')
    await expect(next.getByTestId('next-says')).toHaveText('A decision goes against one made before.')
    await page.getByTestId('tab-decisions').click()
    await expect(page.locator('[data-entity="rec:21"]').getByTestId('decision-conflict')).toHaveText(/Conflicts with ‘Kept an empty export as a file with only the header row’/)
    // The person decides the same question again, the other way; the engine's check says it answers rec:21 again.
    await set({ conflict: 'settled' })
    await page.getByTestId('back').click()
    await openCard()
    await expect(page.getByTestId('next')).not.toContainText('conflict')
    await page.getByTestId('tab-decisions').click()
    // The demo card's other conflict, with an earlier card, stays; this one is gone, and its first answer is no row.
    await expect(page.getByTestId('decision-conflict').filter({ hasText: 'Kept an empty export' })).toHaveCount(0)
    await expect(page.locator('[data-testid="decision"][data-entity="rec:21"]')).toHaveCount(0)
    // Settled, it is on the record (0.5.1): its one line opened, then the row.
    await page.getByTestId('decisions-record-line').click()
    const newer = page.locator('[data-testid="decision"][data-entity="rec:22"]')
    await newer.getByTestId('decision-fold').click()
    await expect(newer.getByTestId('decision-settles')).toHaveText('Settles a conflict: it replaces ‘Yes, an error that says there is nobody to export’, which went against ‘Kept an empty export as a file with only the header row’.')
    // What it replaced folds under it.
    await expect(newer.getByTestId('decision-was')).toBeVisible()
    await newer.screenshot({ path: join(shots, `decision-settled-${theme}.png`), animations: 'disabled' })
    // A narrow window wraps the line and crosses nothing.
    await page.setViewportSize({ width: 560, height: 860 })
    const box = await newer.boundingBox()
    const line = await newer.getByTestId('decision-settles').boundingBox()
    expect(line && box && line.x + line.width <= box.x + box.width + 1).toBeTruthy()
    await page.setViewportSize({ width: 1100, height: 860 })
    await set({ conflict: 'none' })
    await page.getByTestId('back').click()
  })
}
