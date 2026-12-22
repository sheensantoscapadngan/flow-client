// The walkthrough's risk cards keep their answers when a later pass rewords and reorders the risks (design.md section
// 18, "Earlier answers to the walkthrough's choices"): on the demo build card, a risk answered under its key counts as
// answered, a risk answered before in other words goes to the meaning check (the demo's stand-in): the same meaning
// carries the answer silently, a changed one offers that answer in one click with what changed, and one that is about
// another risk leaves the risk new and the answer listed. A risk the page asked since is marked New, an answer no risk
// matches any more is listed, and changing an earlier answer says so. Each open item says when it starts to matter and
// what each answer does (section 19, "Decisions"). Saved in light and dark to docs/ux/risk-answers-*.png and
// docs/ux/decision-context-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { expectShownOnce } from '../helpers/shown-once.mts'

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
 * The demo card after a later pass: its walkthrough asks two more risks (RK3, first asked after the person's answers,
 * and RK4), and the record holds the answers the person gave the page before, in its words of the time: the export
 * risk in other words that mean the same (no key, from before keys), the table risk under its key, a risk the page no
 * longer asks, a point worth raising and the link risk in other words whose numbers changed, and a risk about the disk
 * whose words only look like RK3's. The demo's meaning check (fixtures-read.ts) judges the pairs in other words.
 */
async function laterPass() {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await app.evaluate(() => {
    type Card = { recorded?: { decisions: Record<string, unknown>[]; evidence: unknown[] } }
    type F = { cards: Map<string, Card>; walkthrough: (n: string) => Promise<unknown> }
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
        answer('rec:94', 'Raise: The link lasts a day, not the week invoices give', 'Drop it', ['Raise it', 'Drop it']),
        answer('rec:95', 'Risk: A large export file fills the disk', 'Accept it', risk),
        answer('rec:96', 'Risk: An export link works for 48 hours after it is sent', 'Accept it', risk),
        { ...answer('rec:97', 'Should the export include members who have left?', '', ['Only current members', 'Everyone, marked as left']),
          status: 'open', chosen: null, source: 'plan',
          when: 'The first time an admin exports an organisation that has had members leave.',
          outcomes: [
            { option: 'Only current members', then: 'The file matches the members page; people who left are not in it.' },
            { option: 'Everyone, marked as left', then: 'The file adds a Left column, and the plan grows by one test.' }
          ] }
      ],
      evidence: []
    }
    const read = f.walkthrough.bind(f)
    f.walkthrough = async (n: string) => {
      const data = await read(n)
      if (n !== 'members-csv') return data
      const w = data as { sections: { id: string; md: string; data: { decide: Record<string, string>[] } | null }[] }
      const sec = w.sections.find((s) => s.id === 'risk')!
      const rows: Record<string, string>[] = [
        { id: 'RK3', risk: 'A large export holds up the other jobs of its organisation', level: 'Needs attention', what: 'Other jobs wait until the file is written.', since: '2026-12-14T09:00:00',
          when: 'Once an organisation has more than a few thousand members, on the first export after release.',
          if_fix: 'Exports run in their own queue; the change grows by a worker and a day.',
          if_accept: 'Ships as is; a large export can delay that organisation’s emails by a few minutes.' },
        { id: 'RK4', risk: 'An export link works for 24 hours after it is sent', level: 'Needs attention', what: 'Anyone holding the link can download the file until then.', since: '2026-12-12T10:40:00' }
      ]
      sec.md = sec.md.replace('|---|---|---|\n', `|---|---|---|\n${rows.map((x) => `| ${x.risk} | ${x.level} | ${x.what} |`).join('\n')}\n`)
      sec.data!.decide.unshift(...rows)
      return w
    }
  })
}

test('a later pass keeps the answers that still mean the same, asks again what changed, and lists the rest', async () => {
  await laterPass()
  await setTheme('light')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-decisions').click()
  const choices = page.getByTestId('change-choice')
  const entity = (id: string) => page.locator(`[data-testid="change-choice"][data-entity="${id}"]`)
  const changed = entity('risk:RK4')
  const added = entity('risk:RK3')
  const point = entity('raise:3')
  await expect(changed).toBeVisible()
  // In other words that mean the same, and under its key: nothing to answer again.
  await expect(entity('risk:RK1')).toHaveCount(0)
  await expect(entity('risk:RK2')).toHaveCount(0)
  // In other words whose meaning changed: that answer, what changed, kept in one click or changed.
  await expect(changed.getByTestId('choice-asked-again')).toBeVisible()
  await expect(changed.getByTestId('choice-earlier')).toContainText('You answered this before as: Accept it')
  await expect(changed.getByTestId('choice-what-changed')).toHaveText('What changed: Now reads “An export link works for 24 hours after it is sent”')
  await expect(changed.getByTestId('choice-earlier-words')).toHaveCount(0)
  await expect(changed.getByTestId('choice-checking')).toHaveCount(0)
  await expect(changed.getByTestId('choice-keep')).toHaveText('Keep “Accept it”')
  await expect(changed.getByTestId('choice-act')).toHaveText('Fix it first')
  await expect(changed.getByTestId('choice-drop')).toHaveCount(0)
  await expect(changed.getByTestId('choice-new')).toHaveCount(0)
  // Asked since the answers, and the one alike in words is about another risk: new, that answer listed apart.
  await expect(added.getByTestId('choice-new')).toHaveText('New')
  await expect(added.getByTestId('choice-earlier')).toHaveCount(0)
  // The answers no risk on the page is about any more, in a line that opens to them.
  const orphans = page.getByTestId('choice-orphans')
  await expect(orphans.getByTestId('show-row')).toContainText('2 earlier answers no longer match a risk on the page')
  await orphans.getByTestId('show-row').click()
  await expect(orphans.getByTestId('choice-orphan')).toHaveText(['Export files are kept forever · Fix it first', 'A large export file fills the disk · Accept it'])
  // What lets the person answer from the card alone: when it starts to matter, and what each answer does. A risk
  // written before the walkthrough said those shows neither.
  await expect(added.getByTestId('choice-when')).toHaveText('Matters when: Once an organisation has more than a few thousand members, on the first export after release.')
  await expect(added.getByTestId('choice-outcome')).toHaveText([
    'If you fix it first: Exports run in their own queue; the change grows by a worker and a day.',
    'If you accept it: Ships as is; a large export can delay that organisation’s emails by a few minutes.'
  ])
  await expect(changed.getByTestId('choice-context')).toHaveCount(0)
  const open = page.locator('[data-testid="decision-open"][data-entity="rec:97"]')
  await expect(open.getByTestId('decision-when')).toHaveText('Matters when: The first time an admin exports an organisation that has had members leave.')
  await expect(open.getByTestId('decision-outcome')).toHaveText([
    'Only current members: The file matches the members page; people who left are not in it.',
    'Everyone, marked as left: The file adds a Left column, and the plan grows by one test.'
  ])
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await added.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `decision-context-${theme}.png`))
    await changed.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `risk-answers-${theme}.png`))
    await orphans.scrollIntoViewIfNeeded()
    await screenshot(page, join(shots, `risk-answers-earlier-${theme}.png`))
  }
  await setTheme('light')
  // A narrow window: nothing crosses the page's edge.
  await size(720, 900)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  await size(1100, 900)

  // Keeping the earlier answer takes the card off what is open, here and in the tab's count.
  const badge = page.getByTestId('tab-decisions').locator('.badge')
  const before = Number(await badge.innerText())
  await changed.getByTestId('choice-keep').click()
  await expect(changed.getByTestId('choice-made')).toContainText('Recorded: Accept it')
  await expect(changed.getByTestId('choice-changed')).toHaveCount(0)
  await expect(badge).toHaveText(String(before - 1))
  await expect(page.getByTestId('choice-orphans').getByTestId('show-row')).toContainText('2 earlier answers no longer match')

  // An answer that goes against the earlier one on the same point says so, and replaces it.
  await expect(point.getByTestId('choice-earlier')).toContainText('You answered this before as: Drop it')
  await expect(point.getByTestId('choice-what-changed')).toContainText('What changed: Now reads')
  await point.getByTestId('choice-act').click()
  await expect(point.getByTestId('choice-made')).toContainText('Recorded: Raise it')
  await expect(point.getByTestId('choice-changed')).toHaveText('This changes your earlier answer, Drop it.')
  await page.keyboard.press('Escape')
  // Both answers stay on their cards while the list is up, and so are not in the record's line as well.
  await expect(changed).toHaveAttribute('data-decision', /.+/)
  await expect(point).toHaveAttribute('data-decision', /.+/)
  await expectShownOnce(page)
  await expect(choices.filter({ has: page.getByTestId('choice-new') })).toHaveCount(1)
})
