// A build card's Decisions tab shows only what needs the person (0.5.1, shared/attention.ts): Needs your answer (the
// open question, the conflict to settle, a fault no test showed), Worth a second look (each choice there for one
// reason, said on its chip, with the way to answer it), and one line for the rest, "2 choices on record", which opens
// in place with search and filters. The tab counts exactly the rows that need an answer. Keep it moves a choice into
// the record at the click, before Flow has answered, and so does a fault's answer, its row folding to the answer with
// Change (a failed save opens it again); Applies to opens the Behaviour row it is about, whose pane says who chose it
// and why. A decision the running app breaks says so on its Doesn't work row
// ("Goes against: …") and nowhere on Decisions. On a review, a fault is answered Comment on it or Drop it, and drafting
// a comment on the author's choice takes it off Worth a second look. The demo cards' records are
// fixtures/record/members-csv.json and the engine's shop-orders-decisions.json, all invented. Saved in light and dark
// to docs/ux/decisions-attention-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-attention-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      // And the review the engine's decisions fixture is about: "Search your orders".
      FLOW_APP_DEMO_SHOP: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 900)
  await expect(page.getByTestId('nav-build')).toBeVisible()
  // The demo card as the running app left it: its answer on deactivated members not followed, which the export test's
  // row goes against (lib/flowpage.py `row.against`). Keep it and a fault's answer held until the test lets Flow answer,
  // so what shows before that is the click's own result. The review is the engine's own shop-orders review record
  // (tests/attention_test.py --write-app-fixture), with its open list.
  const shop = JSON.parse(readFileSync(join(root, 'fixtures', 'record', 'shop-orders-decisions.json'), 'utf8')).review
  await app.evaluate((_e, shop) => {
    type F = { task: (n: string) => Promise<Record<string, unknown>>; keepChoice: (n: string, id: string, key: string | null) => Promise<void>
      recordDecision: (d: Record<string, unknown>) => Promise<unknown> }
    const g = globalThis as unknown as { __flowFixtures: F; __keepGate: Promise<void>; __keepRelease: () => void; __kept: string[]
      __recordGate: Promise<void>; __recordRelease: () => void; __recordFails: boolean; __recorded: Record<string, unknown>[] }
    const f = g.__flowFixtures
    g.__kept = []
    g.__recorded = []
    g.__keepGate = new Promise((r) => (g.__keepRelease = r))
    g.__recordGate = new Promise((r) => (g.__recordRelease = r))
    const keep = f.keepChoice.bind(f)
    f.keepChoice = async (n, id, key) => {
      await g.__keepGate
      g.__kept.push(id)
      return keep(n, id, key)
    }
    const record = f.recordDecision.bind(f)
    f.recordDecision = async (d) => {
      if (String(d.question).startsWith('Fault: ')) {
        await g.__recordGate
        if (g.__recordFails) throw new Error('Flow could not save that answer.')
      }
      g.__recorded.push(d)
      return record(d)
    }
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
      if (n === 'review-shop-orders') {
        // What the fixture's Flow recorded is on the record, as the engine would keep it; its open list drops a fault
        // answered under its key (bin/flow open_from_record).
        const mine = ((s.record as { decisions?: Record<string, unknown>[] } | undefined)?.decisions ?? []).filter((d) => d.source === 'recorded')
        const answered = new Set(mine.map((d) => d.subject))
        const kept = new Set(g.__kept)
        const items = (shop.open.items as { key: string; needs: boolean; tab: string; kind: string }[]).filter((i) => !answered.has(i.key))
        const kinds: Record<string, { needs: number; look: number }> = {}
        for (const i of items) (kinds[i.kind] ??= { needs: 0, look: 0 }).needs++
        const att = shop.record.attention as { look: { id: string }[]; rest: { ids: string[] }; off_page: { key: string }[] }
        // The walkthrough says the fault again in other words: the engine folded that one under it.
        const twin = { id: 'fault:R14', kind: 'fault', title: 'Older keeps the search that was typed before' }
        const offPage = [...att.off_page.map((o) => (o.key === 'fault:DC2' ? { ...o, choices: [twin] } : o)),
          { key: twin.id, item: 'R14', title: twin.title, detail: null, refs: [], fault_of: 'fault:DC2' }]
        return { ...s, open: { items, counts: { tabs: { decisions: items.length }, needs: items.length, look: 0, kinds, blocks: {} }, choices_listed: true },
          record: { ...shop.record, decisions: [...(shop.record.decisions as { id: string }[]).map((d) => (kept.has(d.id) ? { ...d, accepted: { at: null, key: null } } : d)), ...mine],
            attention: { ...att, off_page: offPage, look: att.look.filter((x) => !kept.has(x.id)), rest: { ...att.rest, ids: [...att.rest.ids, ...[...kept]] } } } }
      }
      if (n !== 'members-csv') return s
      const rec = s.record as { decisions: Record<string, unknown>[]; page: { working: Record<string, unknown>[]; broken: Record<string, unknown>[] } }
      const t1 = rec.page.working.find((r) => r.key === 'scenario:T5')!
      return {
        ...s,
        record: {
          ...rec,
          decisions: rec.decisions.map((d) => (d.id === 'plan:Q1' ? {
            ...d, expect: [{ id: 'E1', what: 'An export leaves deactivated members out unless the admin asks for them', via: 'test', state: 'not_followed', refs: ['test:T5'] }],
            followed: { state: 'not_followed', why: 'The export test saw deactivated members in the file.', refs: ['test:T5'], basis: 'stated' }
          } : d)),
          page: {
            ...rec.page,
            working: rec.page.working.filter((r) => r !== t1),
            broken: [...rec.page.broken, { ...t1, key: 'scenario:T5', title: 'An export without asking leaves deactivated members out', seen: 'The file listed 3 deactivated members.',
              expected: 'Only people who can sign in.', items: ['A7', 'R3', 'R7'], decisions: ['plan:Q1'], against: ['plan:Q1'] }]
          }
        }
      }
    }
  }, shop)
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

/** The whole tab, however long: the window grows to hold it for the shot. */
async function shoot(name: string) {
  const height = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 6000)
  })
  await size(1100, Math.max(height, 900))
  await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
  await page.waitForTimeout(150)
  await screenshot(page, join(shots, `${name}.png`))
  await size(1100, 900)
}

const view = () => page.getByTestId('decisions-view')
const needs = () => view().getByTestId('decisions-open')
const look = () => view().getByTestId('decisions-look')
const lookRow = (id: string) => look().locator(`[data-testid=decision][data-entity="${id}"]`)
const record = () => view().getByTestId('decisions-record')
const fault = (key: string) => view().locator(`[data-testid=fault-row][data-entity="${key}"]`)
const answeredFaults = () => view().getByTestId('decisions-answered')
const tabCount = (tab: string) => page.getByTestId(`tab-${tab}`).locator('.badge')
/** The rows under Needs your answer that wait on the person: open questions, conflicts, faults not yet answered (an
 * answered one stays, folded to its answer) and the walkthrough's choices with a stake (the demo card has no finding to
 * decide). */
const needRows = () => needs().locator('[data-testid=decision-open], [data-testid=decisions-conflicts] [data-testid=decision], [data-testid=fault-row]:not([data-answered]), [data-testid=change-choice][data-needs]')

async function openCard(board: 'build' | 'review' = 'build', title = 'Export members as CSV') {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('the default view shows only what needs attention, each choice in one place', async () => {
  await setTheme('light')
  await openCard()
  await page.getByTestId('tab-decisions').click()
  // In page order: what needs an answer, what is worth a second look, the one line; no grouping by who decided.
  const order = await view().locator('[data-testid=decisions-open], [data-testid=decisions-look], [data-testid=decisions-record]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.testid))
  expect(order).toEqual(['decisions-open', 'decisions-look', 'decisions-record'])
  await expect(view().getByText('Flow decided')).toHaveCount(0)
  await expect(view().getByText('You decided')).toHaveCount(0)
  await expect(view().getByTestId('read-mark')).toHaveCount(0)
  await expect(needs().getByRole('heading').first()).toHaveText('Needs your answer')
  await expect(view().getByTestId('decision-open')).toHaveCount(1)
  // The conflict with an earlier card waits on the person's answer: under Needs your answer, and only there.
  const conflict = needs().getByTestId('decisions-conflicts').locator('[data-testid=decision][data-entity="plan:Q2#2"]')
  await expect(conflict.getByTestId('decision-reason')).toHaveText('Conflicts with another decision')
  await expect(conflict.getByTestId('conflict-settle')).toBeVisible()
  await expect(look().locator('[data-entity="plan:Q2#2"]')).toHaveCount(0)
  // A fault no test showed, said plainly, to raise or drop; where it is in the code one click away.
  await expect(fault('fault:R6').getByTestId('fault-title')).toHaveText('A team with no members gets a file with no header row')
  await expect(fault('fault:R6').getByTestId('fault-detail')).toHaveText('Read in the code; no test has shown it yet.')
  const faultCode = fault('fault:R6').getByTestId('code-places-toggle')
  await expect(faultCode).toHaveAttribute('aria-expanded', 'false')
  await expect(fault('fault:R6').getByTestId('code-place')).toHaveCount(0)
  await faultCode.click()
  await expect(fault('fault:R6').getByTestId('code-place')).toHaveText('export.js:41')
  await faultCode.click()
  await expect(fault('fault:R6').getByTestId('code-place')).toHaveCount(0)
  await expect(fault('fault:R6').getByTestId('fault-act')).toHaveText('Raise it')
  await expect(fault('fault:R6').getByTestId('fault-drop')).toHaveText('Drop it')
  // The tab counts exactly the rows that wait on an answer.
  await expect(tabCount('decisions')).toHaveText(String(await needRows().count()))
  await expect(tabCount('decisions')).toHaveText('6')

  // One to look at again, for its one reason: a choice Flow made alone that changes what people see, with what a
  // different answer would change.
  await expect(look().getByRole('heading')).toHaveText('Worth a second look · 1')
  await expect(look().getByTestId('decision')).toHaveCount(1)
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-reason')).toHaveText('Flow chose this')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-effect')).toContainText('keep the page waiting')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-keep')).toHaveText('Keep it')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-change')).toHaveText('Change it')
  // The person's own answers are on the line, closed; the one the running app breaks is said on its row, not here.
  await expect(record().getByTestId('decisions-record-line')).toHaveText('2 choices on record · 1 not seen running yet')
  await expect(record().getByTestId('decisions-record-line')).toHaveAttribute('aria-expanded', 'false')
  await expect(record().getByTestId('decision')).toHaveCount(0)

  await page.mouse.move(0, 0)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await shoot(`decisions-attention-${theme}`)
  }
  await setTheme('light')

  // The answer the running app breaks is said on its Doesn't work row, and nowhere on Decisions.
  await record().getByTestId('decisions-record-line').click()
  await expect(view().locator('[data-entity="plan:Q1"]')).toHaveCount(0)
  await record().getByTestId('decisions-record-line').click()
  const shown = await view().locator('[data-testid=decisions-open] [data-entity], [data-testid=decisions-look] [data-entity]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.entity))
  await page.getByTestId('tab-behaviour').click()
  const against = page.getByTestId('broken-list').getByTestId('item-against')
  await expect(against).toHaveText('Goes against: Only when the admin asks')
  const onBehaviour = await against.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.entity))
  expect(onBehaviour.filter((id) => shown.includes(id))).toEqual([])
  // Its pane leads with it, worded the same, with who chose it and why.
  await page.getByTestId('broken-list').locator('[data-testid=page-item][data-key="scenario:T5"]').click()
  const decided = page.getByTestId('item-pane').getByTestId('pane-decisions')
  await expect(decided.getByTestId('choice-why').first()).toHaveAttribute('data-entity', 'plan:Q1')
  await expect(decided.getByTestId('choice-against')).toHaveText('Goes against: Only when the admin asks')
  await expect(decided.getByTestId('choice-who').first()).toContainText('You chose this: Most admins want the people who can sign in')
  await page.keyboard.press('Escape')
})

test('Applies to opens the row the choice is about, whose pane says who chose it', async () => {
  await page.getByTestId('tab-decisions').click()
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-applies')).toContainText('An admin exports 2,400 members and gets the link')
  await lookRow('walkthrough:DC1').getByTestId('decision-applies').click()
  await expect(page.getByTestId('item-pane').getByTestId('item-pane-body')).toHaveAttribute('data-item', 'scenario:T1')
  const choice = page.getByTestId('item-pane').locator('[data-testid=choice-why][data-entity="walkthrough:DC1"]')
  await expect(choice.getByTestId('choice-chosen')).toHaveText('A background job')
  await expect(choice.getByTestId('choice-who')).toContainText('Flow chose this: 2,400 rows take about 4 seconds')
  await page.keyboard.press('Escape')
})

test('Keep it moves the choice into the record at the click, before Flow answers', async () => {
  await page.getByTestId('tab-decisions').click()
  await expect(lookRow('walkthrough:DC1')).toHaveCount(1)
  // Clicked and looked at in the frame after, while Flow has not answered yet (its answer is held).
  const gone = await page.evaluate(() => new Promise<boolean>((done) => {
    ;(document.querySelector('[data-testid=decisions-look] [data-entity="walkthrough:DC1"] [data-testid=decision-keep]') as HTMLElement).click()
    requestAnimationFrame(() => done(!document.querySelector('[data-testid=decisions-look] [data-entity="walkthrough:DC1"]')))
  }))
  expect(gone).toBe(true)
  expect(await app.evaluate(() => (globalThis as unknown as { __kept: string[] }).__kept)).toEqual([])
  await expect(look()).toHaveCount(0)
  await expect(record().getByTestId('decisions-record-line')).toHaveText('3 choices on record · 1 not seen running yet')
  // Flow keeps it, and it stays kept.
  await app.evaluate(() => (globalThis as unknown as { __keepRelease: () => void }).__keepRelease())
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __kept: string[] }).__kept)).toEqual(['walkthrough:DC1'])
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('tab-decisions').click()
  await expect(lookRow('walkthrough:DC1')).toHaveCount(0)
  await expect(record().getByTestId('decisions-record-line')).toHaveText('3 choices on record · 1 not seen running yet')
})

test('a fault’s answer folds it at the click to what was answered, with its count, Change answers it again, and a failed save opens it again', async () => {
  await page.getByTestId('tab-decisions').click()
  await expect(fault('fault:R6')).toHaveCount(1)
  await expect(tabCount('decisions')).toHaveText('6')
  // Clicked and looked at in the frame after, while Flow has not recorded it yet (its answer is held): the row is still
  // there, folded to its answer with Change, and the count has dropped.
  const folded = await page.evaluate(() => new Promise<{ answered: string | null; change: boolean; count: string | null }>((done) => {
    ;(document.querySelector('[data-testid=fault-row][data-entity="fault:R6"] [data-testid=fault-act]') as HTMLElement).click()
    requestAnimationFrame(() => {
      const row = document.querySelector('[data-testid=fault-row][data-entity="fault:R6"]')
      done({ answered: row?.getAttribute('data-answered') ?? null, change: !!row?.querySelector('[data-testid=fault-change]'),
        count: document.querySelector('[data-testid=tab-decisions] .badge')?.textContent ?? null })
    })
  }))
  expect(folded).toEqual({ answered: 'Raise it', change: true, count: '5' })
  expect(await app.evaluate(() => (globalThis as unknown as { __recorded: unknown[] }).__recorded)).toEqual([])
  await expect(fault('fault:R6').getByTestId('fault-answered')).toHaveText('Raised')
  await expect(fault('fault:R6').getByTestId('fault-act')).toHaveCount(0)
  // Others still need an answer: it stays among them, where it was, under their heading.
  await expect(needs().locator('[data-testid=fault-row][data-entity="fault:R6"]')).toHaveCount(1)
  await expect(needs().getByRole('heading').first()).toHaveText('Needs your answer')
  await expect(answeredFaults()).toHaveCount(0)
  await expect(tabCount('decisions')).toHaveText(String(await needRows().count()))
  // Flow records it as the engine reads a fault's answer, under its key, and it stays answered, where it was.
  await app.evaluate(() => (globalThis as unknown as { __recordRelease: () => void }).__recordRelease())
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __recorded: Record<string, unknown>[] }).__recorded.map((d) =>
    [d.question, d.options, d.chosen, d.subject]))).toEqual([['Fault: A team with no members gets a file with no header row', ['Raise it', 'Drop it'], 'Raise it', 'fault:R6']])
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('tab-decisions').click()
  await expect(fault('fault:R6').getByTestId('fault-answered')).toHaveText('Raised')
  await expect(tabCount('decisions')).toHaveText('5')
  await expect(tabCount('decisions')).toHaveText(String(await needRows().count()))

  // Change opens its answers again; Cancel leaves it as it was.
  await fault('fault:R6').getByTestId('fault-change').click()
  await expect(fault('fault:R6').getByTestId('fault-title')).toHaveText('A team with no members gets a file with no header row')
  await fault('fault:R6').getByTestId('fault-cancel').click()
  await expect(fault('fault:R6').getByTestId('fault-answered')).toHaveText('Raised')
  // Answered again, the newest answer is the one that counts, and nothing new needs the person.
  await fault('fault:R6').getByTestId('fault-change').click()
  await fault('fault:R6').getByTestId('fault-drop').click()
  await expect(fault('fault:R6').getByTestId('fault-answered')).toHaveText('Dropped')
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __recorded: Record<string, unknown>[] }).__recorded.map((d) => d.chosen)))
    .toEqual(['Raise it', 'Drop it'])
  await expect(tabCount('decisions')).toHaveText('5')
  // A save that fails opens the row again, on the answer it had, saying so with Try again; Try again folds it.
  await app.evaluate(() => ((globalThis as unknown as { __recordFails: boolean }).__recordFails = true))
  await fault('fault:R6').getByTestId('fault-change').click()
  await fault('fault:R6').getByTestId('fault-act').click()
  await expect(fault('fault:R6').getByTestId('fault-failed')).toContainText('Try again')
  await expect(fault('fault:R6')).toHaveAttribute('data-answered', 'Drop it')
  await expect(fault('fault:R6').getByTestId('fault-act')).toBeVisible()
  await app.evaluate(() => ((globalThis as unknown as { __recordFails: boolean }).__recordFails = false))
  await fault('fault:R6').getByTestId('fault-failed').getByText('Try again').click()
  await expect(fault('fault:R6').getByTestId('fault-answered')).toHaveText('Raised')
  await expect(fault('fault:R6').getByTestId('fault-failed')).toHaveCount(0)
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __recorded: Record<string, unknown>[] }).__recorded.map((d) => d.chosen)))
    .toEqual(['Raise it', 'Drop it', 'Raise it'])
  await expect(tabCount('decisions')).toHaveText('5')
  await expect(tabCount('decisions')).toHaveText(String(await needRows().count()))
  // Its answer is the folded row's, never the record's line's as well.
  await expect(fault('fault:R6')).toHaveAttribute('data-decision', /.+/)
  await expectShownOnce(page)
})

test('the record line opens in place, with search and filters', async () => {
  await page.getByTestId('tab-decisions').click()
  await record().getByTestId('decisions-record-line').click()
  await expect(record().getByTestId('decisions-record-line')).toHaveAttribute('aria-expanded', 'true')
  const rows = record().getByTestId('decisions-record-rows').getByTestId('decision')
  // Newest first: the kept choice, Flow's, with its status. The fault's answer is its folded row's, so it is not here
  // too: each shows once.
  await expect(rows).toHaveCount(3)
  await expect(rows.filter({ hasText: 'A team with no members' })).toHaveCount(0)
  await expect(record().getByTestId('decisions-record-line')).toContainText('3 choices on record')
  await expect(rows.nth(0)).toHaveAttribute('data-entity', 'walkthrough:DC1')
  await expect(rows.nth(0)).toContainText('Flow')
  const search = record().getByTestId('decisions-record-search')
  await expect(search).toBeFocused()
  await search.fill('button')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute('data-entity', 'plan:Q4')
  await search.fill('nothing says this')
  await expect(record().getByTestId('decisions-record-none')).toHaveText('Nothing on the record says that.')
  await search.fill('')
  await record().locator('[data-testid=decisions-record-filter][data-filter=unseen]').click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute('data-entity', 'discuss:D1')
  await record().locator('[data-testid=decisions-record-filter][data-filter=flow]').click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toHaveAttribute('data-entity', 'walkthrough:DC1')
  await record().locator('[data-testid=decisions-record-filter][data-filter=notes]').click()
  await expect(record().getByTestId('decisions-record-none')).toHaveText('No notes.')
  await record().getByTestId('decisions-record-line').click()
  await expect(record().getByTestId('decisions-record-open')).toHaveCount(0)
})

test('on a review, a fault is commented on or dropped, and a comment drafted on the author’s choice is its answer', async () => {
  await openCard('review', 'Search your orders')
  await page.getByTestId('tab-decisions').click()
  const f = fault('fault:DC2')
  await expect(f.getByTestId('fault-title')).toHaveText('Clear the search when Older is pressed')
  await expect(f.getByTestId('fault-detail')).toHaveText('The code does this instead of keeping the search across pages. Read in the code; no test has shown it yet.')
  await expect(f.getByTestId('fault-act')).toHaveText('Comment on it')
  await expect(f.getByTestId('fault-drop')).toHaveText('Drop it')
  await expect(needs().getByRole('heading').first()).toHaveText('Needs your answer')
  // The same problem said twice is one row, which says so, and one answer settles both.
  await expect(f.getByTestId('fault-restated')).toHaveText('The walkthrough also raises this as a fault: Older keeps the search that was typed before.')
  await expect(fault('fault:R14')).toHaveCount(0)
  await f.getByTestId('fault-drop').click()
  await expect(f.getByTestId('fault-answered')).toHaveText('Dropped')
  await expect(fault('fault:R14')).toHaveCount(0)
  await expect(f.getByTestId('fault-drop')).toHaveCount(0)
  // Nothing else here needs an answer: it is under a heading that says it was answered, still first, and no heading
  // says anything needs one.
  await expect(answeredFaults().getByRole('heading')).toHaveText('Answered')
  await expect(answeredFaults().locator('[data-testid=fault-row][data-entity="fault:DC2"]')).toHaveCount(1)
  await expect(view().getByRole('heading', { name: 'Needs your answer', exact: true })).toHaveCount(0)
  await expectShownOnce(page)
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __recorded: Record<string, unknown>[] }).__recorded.map((d) => d.subject)))
    .toContain('fault:DC2')
  expect(await app.evaluate(() => (globalThis as unknown as { __recorded: Record<string, unknown>[] }).__recorded.find((d) => d.subject === 'fault:DC2')?.covers))
    .toEqual([{ id: 'fault:R14', kind: 'fault', title: 'Older keeps the search that was typed before' }])
  await page.getByTestId('tab-read').click()
  await page.getByTestId('tab-decisions').click()
  await expect(answeredFaults().locator('[data-testid=fault-row][data-entity="fault:DC2"]').getByTestId('fault-answered')).toHaveText('Dropped')

  // The author's choice worth a second look: Comment on it drafts the comment, and that is the person's answer.
  const row = lookRow('walkthrough:DC4')
  await expect(row.getByTestId('decision-reason')).toHaveText('The author chose this')
  await expect(row.getByTestId('decision-keep')).toHaveText('Fine as is')
  await row.getByTestId('decision-comment').click()
  const sheet = page.getByTestId('comment-sheet')
  await sheet.getByTestId('comment-text').fill('Keep the search in memory too, so a reload does not lose it')
  await sheet.getByTestId('comment-send').click()
  await expect(sheet.getByTestId('comment-done')).toBeVisible({ timeout: 10_000 })
  await expect(lookRow('walkthrough:DC4')).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Done' }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __kept: string[] }).__kept)).toContain('walkthrough:DC4')
  await expect(lookRow('walkthrough:DC4')).toHaveCount(0)
  await expect(lookRow('walkthrough:DC5')).toHaveCount(1)
})
