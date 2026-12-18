// A build card's Decisions tab grouped by who decided (design.md section 19, 2026-12-18): Open on top, then Flow
// decided (the choices Flow made with nobody asking), You decided (picking Flow's recommendation included, said "as
// Flow recommended"), Reviewers, then any whose maker the record does not say, never shown as yours; About the work
// stays folded last. No Keep button on any row; each group's heading says how many of it are read, from the read
// marks. The line pointing to How it's built says how many of the code choices Flow made. Saved in light and dark to
// docs/ux/decisions-by-who-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-decided-by-'))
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
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await size(1100, 900)
  await expect(page.getByTestId('nav-build')).toBeVisible()
  // The demo card's record, with one decision of each kind: the plan question the person answered with Flow's
  // recommendation, a choice Flow made while fixing review findings, one from the plan's review, one the record does
  // not say who made (an older engine's), and one about the work.
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { task: (n: string) => Promise<Record<string, unknown>> } }).__flowFixtures
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
      if (n !== 'members-csv') return s
      const rec = s.record as { decisions: Record<string, unknown>[] }
      const base = { status: 'current', options: [], about: [], conflicts: [], from: null, kind: 'behaviour' }
      return {
        ...s,
        record: {
          ...rec,
          decisions: [
            ...rec.decisions.map((d) => (d.id === 'plan:Q4' ? { ...d, who: 'claude-recommended', recommended: d.chosen } : d)),
            { ...base, id: 'review_fix_loop:F2', subject: 'F2', source: 'review_fix_loop', who: 'claude', question: 'Should an export of an empty team send an email?',
              chosen: 'No: say there is no one to export instead', why: 'An email with an empty file reads as a broken export.', at: '2026-12-12T10:20:00' },
            { ...base, id: 'plan-review:R1', subject: 'plan-review:R1', source: 'plan_review', who: 'reviewer', question: 'Should the file name carry the date?',
              chosen: 'Yes, as members-2026-12-12.csv', why: 'Two exports a day apart would otherwise overwrite each other in Downloads.', at: '2026-12-12T08:40:00' },
            { ...base, id: 'followup:T1', subject: 'followup:T1', source: 'followup', who: 'reviewer', question: 'Should the export include people who were removed?',
              chosen: 'No, only current members', why: 'A removed person showing up in the file reads as a bug.', at: '2026-12-12T12:10:00' },
            { ...base, id: 'note:1', subject: 'note:1', source: 'imported', question: 'Which columns does the file have?',
              chosen: 'Name, email, role and when they joined', why: '', at: '2026-12-11T16:00:00' },
            { ...base, id: 'rec:1', subject: 'rec:1', source: 'recorded', who: 'user', kind: 'process', question: 'Which change does the test pass build?',
              chosen: 'This branch with main merged in', why: 'So the tests run on what will be merged.', at: '2026-12-12T11:00:00' }
          ]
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

const row = (id: string) => page.locator(`[data-testid=decision][data-entity="${id}"]`)
const group = (by: string) => page.locator(`[data-testid=decisions-group][data-by="${by}"]`)

test('decided decisions grouped by who decided: Flow’s first, then yours, reviewers’, and any not known', async () => {
  await setTheme('light')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  // The tab's amber count is what needs the person (the engine's open, with the walkthrough's choices left), as before:
  // the decided ones added above, whoever made them, change nothing in it.
  const tab = page.getByTestId('tab-decisions')
  await expect(tab.locator('.badge')).toHaveText('4')
  await tab.click()
  const view = page.getByTestId('decisions-view')

  // In page order: Open, the groups by who decided, the line pointing to How it's built, About the work.
  const order = await view.locator('[data-testid=decisions-open], [data-testid=decisions-group], [data-testid=decisions-build], [data-testid=decisions-work]')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.by ?? (el as HTMLElement).dataset.testid))
  expect(order.filter((x) => x !== 'decisions-build')).toEqual(['decisions-open', 'claude', 'user', 'reviewer', 'unknown', 'decisions-work'])
  await expect(view.getByTestId('decision-open')).toHaveCount(1)

  await expect(group('claude').getByRole('heading')).toHaveText('Flow decided · 2')
  await expect(group('claude').getByTestId('decision')).toHaveCount(2)
  await expect(group('claude').locator('[data-entity="review_fix_loop:F2"]')).toHaveCount(1)
  await expect(group('claude').locator('[data-entity="walkthrough:DC1"]')).toHaveCount(1)
  // The person's answers, and the plan question they answered with Flow's recommendation, said so. Their answer to the
  // plan's review is theirs too, though the engine stamps it `reviewer`.
  await expect(group('user').getByRole('heading')).toHaveText('You decided · 5')
  await expect(group('user').locator('[data-entity="plan-review:R1"]')).toHaveCount(1)
  await expect(row('plan:Q4').getByText('You, as Flow recommended')).toBeVisible()
  await expect(group('reviewer').getByRole('heading')).toHaveText('Reviewers · 1')
  await expect(group('reviewer').locator('[data-entity="followup:T1"]')).toHaveCount(1)
  // The record does not say who made it: never "You".
  await expect(group('unknown').getByRole('heading')).toHaveText('Who decided isn’t recorded · 1')
  await expect(row('note:1').getByText('Who decided isn’t recorded')).toBeVisible()
  await expect(row('note:1').getByText(/^You\b/)).toHaveCount(0)

  // No Keep on any decided row: Flow's decisions count as accepted when the person approves.
  await expect(view.getByTestId('decisions-current').getByRole('button', { name: /^Keep$/ })).toHaveCount(0)

  // Each heading counts what is read in it, from the read marks.
  await row('walkthrough:DC1').getByTestId('read-mark').getByRole('checkbox').check()
  await expect(group('claude').getByRole('heading')).toHaveText('Flow decided · 2, 1 read')
  await row('review_fix_loop:F2').getByTestId('read-mark').getByRole('checkbox').check()
  await expect(group('claude').getByRole('heading')).toHaveText('Flow decided · 2, all read')
  await row('plan:Q1').getByTestId('read-mark').getByRole('checkbox').check()
  await expect(group('user').getByRole('heading')).toHaveText('You decided · 5, 1 read')
  await expect(group('reviewer').getByTestId('decisions-group-read')).toHaveCount(0)
  // The tab's own progress counts the same rows, in the same order.
  await expect(page.locator('[data-testid=read-bar][data-tab=decisions] [data-testid=read-progress]')).toHaveText(/^3 of \d+ read$/)

  // The code choices stay on How it's built; the line pointing there says how many of them Flow made.
  await expect(view.getByTestId('decisions-build')).toHaveText('Flow made both choices about the code, which change nothing people see. They are on How it’s built.')

  // About the work stays folded, last.
  await expect(view.getByTestId('decisions-work-toggle')).toHaveAttribute('aria-expanded', 'false')

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await shoot(`decisions-by-who-${theme}`)
  }
})
