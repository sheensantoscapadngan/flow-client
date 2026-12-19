// A card opens from saved data within 200 ms (design.md section 43, "Performance targets"), on demo cards that are
// busy (FLOW_APP_DEMO_BUSY): the board's summaries seed the card's header and Next panel, so a card opened from the
// board shows them at once, and a card opened before shows what it last showed while it is read again. Measured in
// the renderer (helpers/timing.mts), from the tile's click to the first frame with the card's header.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { median, timeClick, type Timing } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const TARGET = 200
// The first open of a card reads its status: never past half a second, even on a busy test machine.
const CEILING = 500
const CARDS = ['Export members as CSV', 'Make average handle empty lists', 'Show reports in the viewer’s timezone']
const ROUNDS = 4
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-open-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_REVIEWERS: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('a card opens from the board within 200 ms while it is busy', async () => {
  test.setTimeout(180_000)
  const opens: (Timing & { what: string; cold: boolean })[] = []
  for (let n = 0; n < ROUNDS; n++)
    for (const title of CARDS) {
      await page.getByTestId('nav-build').click()
      await expect(page.getByTestId('board')).toBeVisible()
      const tile = page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title')
      await expect(tile).toBeVisible()
      const t = await timeClick(page, () => tile.click(), '[data-testid="head-row"] ~ *, [data-testid="next"]')
      opens.push({ ...t, what: title, cold: n === 0 })
      await expect(page.getByTestId('next')).toBeVisible()
    }
  const fmt = (x: number | null) => (x == null ? 'never' : `${Math.round(x)} ms`)
  console.log(`\nCard opens, the cards busy:\n${opens.map((t) => `  ${t.what}${t.cold ? ' (first)' : ''}: ${fmt(t.ms)}`).join('\n')}\n` +
    `  median ${fmt(median(opens.map((t) => t.ms)))}, target ${TARGET} ms\n`)
  for (const t of opens) {
    expect(t.ms, t.what).not.toBeNull()
    expect(t.ms!, t.what).toBeLessThanOrEqual(CEILING)
  }
  expect(median(opens.filter((t) => !t.cold).map((t) => t.ms))!).toBeLessThanOrEqual(TARGET)
})
