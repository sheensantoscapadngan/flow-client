// A build card's Decisions tab shows only what needs the person (0.5.1, shared/attention.ts): Needs your answer, Worth
// a second look (each choice there for one reason, said on its chip, with the way to answer it), and one line for the
// rest, "3 choices on record", which opens in place with search and filters. Keep it moves a choice into the record
// at the click, before Flow has answered; Applies to opens the Behaviour row it is about, whose pane says who chose it
// and why. A decision the running app breaks says so on its Doesn't work row ("Goes against: …") and nowhere on
// Decisions. The demo card's record is fixtures/record/members-csv.json, all invented. Saved in light and dark to
// docs/ux/decisions-attention-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-attention-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      // This Mac's Flow keeps choices (API level 25).
      FLOW_APP_DEMO_API: '25' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 900)
  await expect(page.getByTestId('nav-build')).toBeVisible()
  // The demo card as the running app left it: its answer on deactivated members not followed, which the export test's
  // row goes against (lib/flowpage.py `row.against`). And Keep it held until the test lets Flow answer, so what shows
  // before that is the click's own result.
  await app.evaluate(() => {
    type F = { task: (n: string) => Promise<Record<string, unknown>>; keepChoice: (n: string, id: string, key: string | null) => Promise<void> }
    const g = globalThis as unknown as { __flowFixtures: F; __keepGate: Promise<void>; __keepRelease: () => void; __kept: string[] }
    const f = g.__flowFixtures
    g.__kept = []
    g.__keepGate = new Promise((r) => (g.__keepRelease = r))
    const keep = f.keepChoice.bind(f)
    f.keepChoice = async (n, id, key) => {
      await g.__keepGate
      g.__kept.push(id)
      return keep(n, id, key)
    }
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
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
  })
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
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 900)
}

const view = () => page.getByTestId('decisions-view')
const look = () => view().getByTestId('decisions-look')
const lookRow = (id: string) => look().locator(`[data-testid=decision][data-entity="${id}"]`)
const record = () => view().getByTestId('decisions-record')

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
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
  await expect(view().getByTestId('decision-open')).toHaveCount(1)

  // Two to look at again, each for its one reason: a conflict with an earlier card, and a choice Flow made alone that
  // changes what people see, with what a different answer would change.
  await expect(look().getByRole('heading')).toHaveText('Worth a second look · 2')
  await expect(look().getByTestId('decision')).toHaveCount(2)
  await expect(lookRow('plan:Q2#2').getByTestId('decision-reason')).toHaveText('Conflicts with another decision')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-reason')).toHaveText('Flow chose this')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-effect')).toContainText('keep the page waiting')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-keep')).toHaveText('Keep it')
  await expect(lookRow('walkthrough:DC1').getByTestId('decision-change')).toHaveText('Change it')
  // The person's own answers are on the line, closed: the one the running app breaks among them, said on its row.
  await expect(record().getByTestId('decisions-record-line')).toHaveText('3 choices on record · 1 not seen running yet')
  await expect(record().getByTestId('decisions-record-line')).toHaveAttribute('aria-expanded', 'false')
  await expect(record().getByTestId('decision')).toHaveCount(0)

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await shoot(`decisions-attention-${theme}`)
  }
  await setTheme('light')

  // The answer the running app breaks is said on its Doesn't work row, and nowhere on Decisions.
  await expect(view().locator('[data-entity="plan:Q1"]')).toHaveCount(0)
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
  await expect(look().getByRole('heading')).toHaveText('Worth a second look · 1')
  await expect(record().getByTestId('decisions-record-line')).toHaveText('4 choices on record · 1 not seen running yet')
  // Flow keeps it, and it stays kept.
  await app.evaluate(() => (globalThis as unknown as { __keepRelease: () => void }).__keepRelease())
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __kept: string[] }).__kept)).toEqual(['walkthrough:DC1'])
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('tab-decisions').click()
  await expect(lookRow('walkthrough:DC1')).toHaveCount(0)
  await expect(record().getByTestId('decisions-record-line')).toHaveText('4 choices on record · 1 not seen running yet')
})

test('the record line opens in place, with search and filters', async () => {
  await page.getByTestId('tab-decisions').click()
  await record().getByTestId('decisions-record-line').click()
  await expect(record().getByTestId('decisions-record-line')).toHaveAttribute('aria-expanded', 'true')
  const rows = record().getByTestId('decisions-record-rows').getByTestId('decision')
  // Newest first: the kept choice is there, Flow's, with its status.
  await expect(rows).toHaveCount(4)
  await expect(rows.first()).toHaveAttribute('data-entity', 'walkthrough:DC1')
  await expect(rows.first()).toContainText('Flow')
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
