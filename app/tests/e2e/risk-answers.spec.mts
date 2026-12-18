// The walkthrough's risk cards keep their answers when a later pass rewords and reorders the risks (design.md section
// 18, "Earlier answers to the walkthrough's choices"): on the demo build card, a risk answered under its key counts as
// answered, a risk answered before in other words offers that answer in one click, a risk the page asked since is
// marked New, an answer no risk matches any more is listed, and changing an earlier answer says so. Saved in light and
// dark to docs/ux/risk-answers-*.png.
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

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-risk-answers-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 900)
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

/**
 * The demo card after a later pass: its walkthrough asks a new risk first (RK3, first asked after the person's
 * answers), and the record holds the answers the person gave the page before, in its words of the time: the export
 * risk in other words (no key, from before keys), the table risk under its key, a risk the page no longer asks, and a
 * point worth raising in other words.
 */
async function laterPass() {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await app.evaluate(() => {
    type Card = { recorded?: { decisions: Record<string, unknown>[]; evidence: unknown[] } }
    type F = { cards: Map<string, Card>; file: (n: string, p: string, range: string | null) => Promise<Response> }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    const at = '2026-12-13T09:00:00'
    const answer = (id: string, question: string, chosen: string, options: string[], subject: string | null = null) => ({
      id, uid: `members-csv/${id}`, subject, question, chosen, options, why: '', who: 'user', at, source: 'recorded', kind: 'process', status: 'current',
      supersedes: null, superseded_by: null, conflicts: [], conflict_details: [], check: { at, verdict: 'clear' }, pending: false, about: [],
      from: { conversation: 'discuss', turn: null, quote: null }, settles: null
    })
    const risk = ['Fix it first', 'Accept it']
    f.cards.get('members-csv')!.recorded = {
      decisions: [
        answer('rec:91', 'Risk: Members’ names and emails leave the product', 'Accept it', risk),
        answer('rec:92', 'Risk: A new exports table', 'Accept it', risk, 'risk:RK2'),
        answer('rec:93', 'Risk: Export files are kept forever', 'Fix it first', risk),
        answer('rec:94', 'Raise: The link lasts a day, not the week invoices give', 'Drop it', ['Raise it', 'Drop it'])
      ],
      evidence: []
    }
    const file = f.file.bind(f)
    f.file = async (n: string, p: string, range: string | null) => {
      const r = await file(n, p, range)
      if (n !== 'members-csv' || p !== 'walkthrough.json') return r
      const w = (await r.json()) as { sections: { id: string; md: string; data: { decide: Record<string, string>[] } | null }[] }
      const sec = w.sections.find((s) => s.id === 'risk')!
      const row = '| A large export holds up the other jobs of its organisation | Needs attention | Other jobs wait until the file is written. |'
      sec.md = sec.md.replace('|---|---|---|\n', `|---|---|---|\n${row}\n`)
      sec.data!.decide.unshift({ id: 'RK3', risk: 'A large export holds up the other jobs of its organisation', level: 'Needs attention',
        what: 'Other jobs wait until the file is written.', since: '2026-12-14T09:00:00' })
      return new Response(JSON.stringify(w), { headers: { 'Content-Type': 'application/json' } })
    }
  })
}

test('a later pass that rewords and reorders the risks keeps the answers given, marks the new one, and lists the rest', async () => {
  await laterPass()
  await setTheme('light')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  const choices = page.getByTestId('change-choice')
  const reworded = page.locator('[data-testid="change-choice"][data-entity="risk:RK1"]')
  const added = page.locator('[data-testid="change-choice"][data-entity="risk:RK3"]')
  const point = page.locator('[data-testid="change-choice"][data-entity="raise:3"]')
  await expect(reworded).toBeVisible()
  // Answered under its key, in other words: nothing to answer again.
  await expect(page.locator('[data-testid="change-choice"][data-entity="risk:RK2"]')).toHaveCount(0)
  // Answered before in other words: that answer, kept in one click or changed.
  await expect(reworded.getByTestId('choice-earlier')).toContainText('You answered this before as: Accept it')
  await expect(reworded.getByTestId('choice-earlier-words')).toHaveText('It read then: Members’ names and emails leave the product')
  await expect(reworded.getByTestId('choice-keep')).toHaveText('Keep “Accept it”')
  await expect(reworded.getByTestId('choice-act')).toHaveText('Fix it first')
  await expect(reworded.getByTestId('choice-drop')).toHaveCount(0)
  await expect(reworded.getByTestId('choice-new')).toHaveCount(0)
  // Asked since the answers, and none of them is about it: new.
  await expect(added.getByTestId('choice-new')).toHaveText('New')
  await expect(added.getByTestId('choice-earlier')).toHaveCount(0)
  // The answer no risk on the page matches any more, in a line that opens to it.
  const orphans = page.getByTestId('choice-orphans')
  await expect(orphans.getByTestId('show-row')).toContainText('1 earlier answer no longer matches a risk on the page')
  await orphans.getByTestId('show-row').click()
  await expect(orphans.getByTestId('choice-orphan')).toHaveText(['Export files are kept forever · Fix it first'])
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await reworded.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, `risk-answers-${theme}.png`) })
    await orphans.scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(shots, `risk-answers-earlier-${theme}.png`) })
  }
  await setTheme('light')
  // A narrow window: nothing crosses the page's edge.
  await size(720, 900)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await size(1100, 900)

  // Keeping the earlier answer takes the card off what is open, here and in the tab's count.
  const badge = page.getByTestId('tab-decisions').locator('.badge')
  const before = Number(await badge.innerText())
  await reworded.getByTestId('choice-keep').click()
  await expect(reworded.getByTestId('choice-made')).toContainText('Recorded: Accept it')
  await expect(reworded.getByTestId('choice-changed')).toHaveCount(0)
  await expect(badge).toHaveText(String(before - 1))
  await expect(page.getByTestId('choice-orphans').getByTestId('show-row')).toContainText('1 earlier answer no longer matches')

  // An answer that goes against the earlier one on the same point says so, and replaces it.
  await expect(point.getByTestId('choice-earlier')).toContainText('You answered this before as: Drop it')
  await point.getByTestId('choice-act').click()
  await expect(point.getByTestId('choice-made')).toContainText('Recorded: Raise it')
  await expect(point.getByTestId('choice-changed')).toHaveText('This changes your earlier answer, Drop it.')
  await page.keyboard.press('Escape')
  await expect(choices.filter({ has: page.getByTestId('choice-new') })).toHaveCount(1)
})
