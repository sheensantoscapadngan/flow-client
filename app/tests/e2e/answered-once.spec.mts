// Answered once (design.md "Answered once"): nothing the person already answered comes back as new. A conflict they
// keep both of goes quiet, with one line saying so; a proposal from the chat that adds to a decision says what was
// decided beside it; a plan question the card already answered reads as answered, and one alike an answer offers it
// in one click. Demo data, laid over the demo cards as the engine shapes it. Saved to docs/ux/decision-kept-both-*.png,
// record-proposal-decided-*.png and plan-question-answered-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

type K = { kept: boolean; settled: unknown[]; drafted: boolean }

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-answered-once-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 860 })
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as { __flowFixtures?: unknown }).__flowFixtures))).toBe(true)
  await app.evaluate(() => {
    type F = { task: (n: string) => Promise<Record<string, unknown>>; recordDecision: (d: Record<string, unknown>) => Promise<unknown>; draftRecord: (n: string, a: Record<string, unknown>) => Promise<unknown> }
    const g = globalThis as unknown as { __k: K; __flowFixtures: F }
    g.__k = { kept: false, settled: [], drafted: false }
    const f = g.__flowFixtures
    const task = f.task.bind(f)
    const record = f.recordDecision.bind(f)
    f.recordDecision = async (d) => {
      // Keep both, as POST /api/decisions takes it (settle_conflict): kept, and the conflict no longer stands.
      if (d.settle_conflict) {
        g.__k.settled.push(d.settle_conflict)
        g.__k.kept = true
        return { recorded: true, decision: { pair: ['deviation:1', 'rec:21'], how: 'both' } }
      }
      return record(d)
    }
    const draft = f.draftRecord.bind(f)
    f.draftRecord = async (n, a) => {
      if (n !== 'members-csv' || !String(a.session).startsWith('chat:')) return draft(n, a)
      // After the turn: a proposal that adds to what the person decided before (lib/flowcarry.py draft_standing).
      if (a.pending || a.answered || !g.__k.drafted) return { proposals: [], fromTurn: 0, conversation: null }
      return { fromTurn: 99, conversation: 'discuss-demo', proposals: [{ id: '99-p1', kind: 'decision', question: 'Who may download a members export?',
        chosen: 'Admins and team owners may download a members export', why: 'owners run the team', alternatives: [], about: [], settles: null, supersedes: null,
        quote: 'owners should get it too', from: { conversation: 'discuss-demo', turn: 99, quote: 'owners should get it too' },
        decided: 'Only admins can download a members export' }] }
    }
    f.task = async (n: string) => {
      const s = await task(n)
      if (n === 'invoices-empty-state') {
        // The plan's Q1 was answered by a decision recorded in a chat; Q2 reads like an answer given elsewhere.
        const plan = structuredClone(s.plan) as Record<string, unknown>
        plan.open_decisions = [
          { id: 'Q1', question: 'Round?', recommended: 'round half up', options: [], answer: 'round half up',
            answered_by: { id: 'rec:1', kind: 'decision', question: 'How are totals rounded?', answer: 'round half up' } },
          { id: 'Q2', question: 'What does the empty invoices page say?', recommended: 'No invoices yet', options: [], answer: null,
            earlier: { id: 'rec:2', kind: 'decision', question: 'Empty state words', answer: 'Nothing billed yet' } }
        ]
        plan.unanswered = ['Q2']
        return { ...s, plan }
      }
      if (n !== 'members-csv') return s
      type Rec = { decisions: Record<string, unknown>[]; summary: Record<string, unknown> }
      const rec = structuredClone(s.record) as Rec
      const at = (d: number) => `2026-12-${d}T09:00:00`
      const deviation = { id: 'deviation:1', subject: 'deviation:1', question: 'Kept an empty export as a file with only the header row', chosen: 'deviated', why: '', who: 'claude',
        at: at(16), source: 'deviation', about: [], options: [], supersedes: null, conflicts: [], conflict_details: [], status: 'current' }
      const first = { id: 'rec:21', subject: 'rec:21', question: 'Should an empty export show an error?', chosen: 'Yes, an error that says there is nobody to export', why: 'an empty file looks broken',
        who: 'user', at: at(17), source: 'recorded', about: ['A5'], options: [], supersedes: null, superseded_by: null, status: 'current',
        conflicts: g.__k.kept ? [] : ['deviation:1'],
        conflict_details: [{ id: 'deviation:1', question: deviation.question, chosen: 'deviated', at: at(16), why: 'The build keeps an empty export as a file; this asks for an error instead.' }],
        ...(g.__k.kept ? { kept_conflicts: [{ with: 'deviation:1', how: 'both', winner: null, at: at(18) }] } : {}) }
      rec.decisions = [...rec.decisions, deviation, first]
      rec.summary = { ...rec.summary, conflicts: g.__k.kept ? 0 : 1 }
      const out: Record<string, unknown> = { ...s, record: rec }
      if (!g.__k.kept) out.needs_you = [{ code: 'decision_conflict', title: 'A decision conflicts with another', label: 'Settle it', detail: null, action: 'decisions',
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

async function set(k: Partial<K>) {
  await app.evaluate((_e, next) => Object.assign((globalThis as unknown as { __k: object }).__k, next), k)
}

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a conflict kept both goes quiet, says so once, and is not raised again`, async () => {
    await setTheme(theme)
    await set({ kept: false, settled: [] })
    await openCard('Export members as CSV')
    await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText('A decision goes against one made before.')
    await page.getByTestId('tab-decisions').click()
    const row = page.locator('[data-testid="decision"][data-entity="rec:21"]')
    await expect(row.getByTestId('decision-conflict')).toHaveText(/Conflicts with ‘Kept an empty export as a file with only the header row’/)
    // The other side is the build's own (this card's): it may win, or both stand.
    await expect(row.getByTestId('conflict-wins')).toBeVisible()
    await row.getByTestId('conflict-keep-both').click()
    await expect(row.getByTestId('decision-conflict')).toHaveCount(0)
    // Settled, it leaves what needs attention for the record, where it says what was kept (0.5.1).
    await expect(page.getByTestId('decisions-look').locator('[data-entity="rec:21"]')).toHaveCount(0)
    await page.getByTestId('decisions-record-line').click()
    await row.getByTestId('decision-fold').click()
    await expect(row.getByTestId('decision-kept')).toHaveText('You kept both: this and ‘Kept an empty export as a file with only the header row’ stand together.')
    expect(await app.evaluate(() => (globalThis as unknown as { __k: K }).__k.settled)).toEqual([{ decision: 'rec:21', with: 'deviation:1', how: 'both' }])
    await expect(page.getByTestId('next')).not.toContainText('goes against')
    await row.screenshot({ path: join(shots, `decision-kept-both-${theme}.png`), animations: 'disabled' })
    await page.getByTestId('back').click()
  })

  test(`${theme}: a plan question answered on the card reads as answered; one alike an answer offers it`, async () => {
    await setTheme(theme)
    await openCard('Show an empty state on the invoices page')
    await page.getByTestId('more').click()
    await page.getByTestId('read-plan').click()
    const sheet = page.getByTestId('plan-sheet')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByTestId('plan-question-answered')).toHaveText('Answered already: round? round half up (you decided it on this change).')
    const questions = sheet.getByTestId('plan-questions')
    await expect(questions).not.toContainText('Round?')
    await expect(questions.getByTestId('plan-question-earlier')).toContainText('You answered this already: Nothing billed yet.')
    await expect(questions.getByTestId('plan-question-use-earlier')).toHaveText('Use this answer')
    await sheet.screenshot({ path: join(shots, `plan-question-answered-${theme}.png`), animations: 'disabled' })
    await page.keyboard.press('Escape')
    await page.getByTestId('back').click()
  })
}

test('a proposal that adds to a decision says what was decided beside it', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-conversation').click()
  await set({ drafted: true })
  const box = page.getByTestId('composer-input')
  await box.fill('Owners should get it too')
  await box.press('Enter')
  await expect(page.getByTestId('stop-turn')).toHaveCount(0, { timeout: 20_000 })
  const card = page.getByTestId('record-proposal')
  await expect(card).toHaveCount(1, { timeout: 10_000 })
  await expect(card.getByTestId('record-proposal-main')).toHaveText('Admins and team owners may download a members export')
  await expect(card.getByTestId('record-proposal-decided')).toHaveText('You decided this already: Only admins can download a members export.')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(200)
    await card.screenshot({ path: join(shots, `record-proposal-decided-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')
})
