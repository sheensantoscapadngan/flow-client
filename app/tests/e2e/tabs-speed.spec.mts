// A tab switch shows its content within 50 ms with no placeholder (design.md section 43, "Performance targets"), on
// demo cards that are busy (two things running on each, their progress moving, FLOW_APP_DEMO_BUSY): every tab reads
// stores kept across unmounts, so a tab seen once shows at once after; a placeholder shows only for a store that has
// never had a value. Measured in the renderer (helpers/timing.mts), from the click to the first frame with the content.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { median, timeClick, type Timing } from '../helpers/timing.mts'

const root = join(import.meta.dirname, '..', '..')
const TARGET = 50
// One switch may land on a busy frame of the test machine.
const CEILING = 150
const SKELETON = '[data-testid="behaviour-loading"], [data-testid="how-built-loading"]'
// The cards, and each tab with what it shows.
const CARDS: [string, [string, string][]][] = [
  ['Export members as CSV', [['behaviour', 'evidence-page'], ['decisions', 'decision'], ['built', 'how-built-lead']]],
  ['Make average handle empty lists', [['decisions', 'finding'], ['behaviour', 'behaviour']]]
]
const ROUNDS = 5
let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-tabs-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_BUSY: '1', FLOW_APP_DEMO_FINDINGS: 'average-empty-lists' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1200, 900))
  await page.setViewportSize({ width: 1200, height: 900 })
})

test.afterEach(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

test('a tab seen once shows again within 50 ms, with no placeholder, while the card is busy', async () => {
  test.setTimeout(180_000)
  const warm: (Timing & { what: string })[] = []
  for (const [title, tabs] of CARDS) {
    await page.getByTestId('nav-build').click()
    await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
    await expect(page.getByTestId('head-row')).toBeVisible()
    const present = []
    // Each tab once, cold: its content arrives.
    for (const [id, until] of tabs) {
      if (!(await page.getByTestId(`tab-${id}`).isVisible())) continue
      await page.getByTestId(`tab-${id}`).click()
      await expect(page.getByTestId(until).first()).toBeVisible({ timeout: 10_000 })
      present.push([id, until] as const)
    }
    expect(present.length, `${title} has its tabs`).toBeGreaterThan(1)
    for (let n = 0; n < ROUNDS; n++)
      for (const [id, until] of present) {
        if ((await page.getByTestId(`tab-${id}`).getAttribute('aria-current')) === 'page') continue
        const t = await timeClick(page, () => page.getByTestId(`tab-${id}`).click(), `[data-testid="${until}"]`, { skeleton: SKELETON })
        warm.push({ ...t, what: `${title} · ${id}` })
      }
  }
  const fmt = (x: number | null) => (x == null ? 'never' : `${Math.round(x)} ms`)
  console.log(`\nTab switches, the card busy:\n${warm.map((t) => `  ${t.what}: ${fmt(t.ms)}${t.skeleton ? ' · placeholder' : ''}`).join('\n')}\n` +
    `  median ${fmt(median(warm.map((t) => t.ms)))}, target ${TARGET} ms\n`)
  for (const t of warm) {
    expect(t.ms, t.what).not.toBeNull()
    expect(t.ms!, t.what).toBeLessThanOrEqual(CEILING)
    expect(t.skeleton, `${t.what}: no placeholder`).toBe(false)
  }
  expect(median(warm.map((t) => t.ms))!).toBeLessThanOrEqual(TARGET)
})
