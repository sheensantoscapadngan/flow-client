// How snappy the app is, measured in the renderer (helpers/timing.mts: from the input event to the first frame that
// shows the answer), on demo data with the PR comments of "Show reports in the viewer's timezone"
// (FLOW_APP_DEMO_REVIEWERS). Reported against the targets, never failed on a number: a click answers within 100 ms, a
// tab switch shows its content within 50 ms with no placeholder, a card opened from saved data shows within 200 ms.
// Cold is the first time in the session (nothing read yet), warm every time after. The numbers go to the run's log and
// to timing.json beside the run's results (and to FLOW_APP_TIMING_OUT when set).
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { median, timeClick, type Timing } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const CARDS = ['Show reports in the viewer’s timezone', 'Export members as CSV', 'Make average handle empty lists']
// The tabs switched to on a card, and what each shows: the comments on the PR; the evidence page and a record.
const TABS: Record<string, [string, string][]> = {
  [CARDS[0]]: [['decisions', 'reviewers-section']],
  [CARDS[1]]: [['behaviour', 'evidence-page'], ['decisions', 'decision']]
}
const WARM = 5
const TARGET = { click: 100, tab: 50, open: 200 }
const SKELETON = '[aria-busy="true"], [data-testid="behaviour-loading"], [data-testid="how-built-loading"], .animate-pulse'
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-timing-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REVIEWERS: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

type Row = { what: string; target: number; cold: Timing[]; warm: Timing[] }
const rows: Row[] = []
const row = (what: string, target: number): Row => {
  const r = { what, target, cold: [], warm: [] }
  rows.push(r)
  return r
}

const tile = (title: string) => page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title')
async function toBoard() {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('board')).toBeVisible()
}

test('timings on demo data', async ({}, info) => {
  test.setTimeout(240_000)
  const open = row('Card open to its content (tile click to the card, no placeholder)', TARGET.open)
  const tabs = row('Tab switch to its content (no placeholder)', TARGET.tab)
  const click = row('Click to first visible response (the tab marked open)', TARGET.click)
  const nav = row('Click to first visible response (a board from the sidebar)', TARGET.click)

  await toBoard()
  for (const [i, title] of CARDS.entries()) {
    for (let n = 0; n <= WARM; n++) {
      await toBoard()
      const t = await timeClick(page, () => tile(title).click(), '[data-testid="head-row"]', { skeleton: SKELETON })
      ;(n === 0 ? open.cold : open.warm).push(t)
      // Its tabs, the first visit of each cold. The first card's tab marked open, for a click's own answer.
      for (const [id, until] of TABS[title] ?? []) {
        await expect(page.getByTestId(`tab-${id}`)).toBeVisible()
        // From another tab, when the card opened on this one.
        if ((await page.getByTestId(`tab-${id}`).getAttribute('aria-current')) === 'page') {
          await page.locator('[data-testid^="tab-"]:not([aria-current="page"])').first().click()
          await expect(page.getByTestId(`tab-${id}`)).not.toHaveAttribute('aria-current', 'page')
        }
        const shown = await timeClick(page, () => page.getByTestId(`tab-${id}`).click(), `[data-testid="${until}"]`, { skeleton: SKELETON })
        ;(n === 0 ? tabs.cold : tabs.warm).push(shown)
      }
      if (i > 0) continue
      const other = page.locator('[data-testid^="tab-"]:not([aria-current="page"])').first()
      const id = await other.getAttribute('data-testid')
      const marked = await timeClick(page, () => other.click(), `[data-testid="${id}"][aria-current="page"]`)
      ;(n === 0 ? click.cold : click.warm).push(marked)
    }
  }
  for (let n = 0; n <= WARM; n++) {
    await toBoard()
    const t = await timeClick(page, () => page.getByTestId('nav-review').click(), '[data-testid="board"]')
    ;(n === 0 ? nav.cold : nav.warm).push(t)
  }

  const fmt = (x: number | null) => (x == null ? '—' : `${Math.round(x)} ms`)
  const lines = rows.map((r) => {
    const cold = median(r.cold.map((t) => t.ms))
    const warm = median(r.warm.map((t) => t.ms))
    const placeholder = [...r.cold, ...r.warm].some((t) => t.skeleton)
    return `${r.what}\n    cold ${fmt(cold)} (n=${r.cold.length})  warm median ${fmt(warm)} (n=${r.warm.length})  target ${r.target} ms` +
      `${warm != null && warm <= r.target ? '  ok' : '  over'}${placeholder ? '  · a placeholder showed' : ''}` +
      `\n    each (ms): cold ${r.cold.map((t) => fmt(t.ms)).join(', ')}; warm ${r.warm.map((t) => fmt(t.ms)).join(', ')}`
  })
  console.log(`\nTimings, measured in the renderer:\n${lines.join('\n')}\n`)
  writeFileSync(info.outputPath('timing.json'), JSON.stringify(rows, null, 1))
  if (process.env.FLOW_APP_TIMING_OUT) writeFileSync(process.env.FLOW_APP_TIMING_OUT, JSON.stringify(rows, null, 1))
  // Reported, not judged: every measurement came back.
  for (const r of rows) for (const t of [...r.cold, ...r.warm]) expect(t.ms).not.toBeNull()
})
