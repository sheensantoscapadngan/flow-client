// What this card used (design.md section 33) on demo data: in a change's and a review's ⋯, it opens a small panel
// with what the AI tools used for the card, by kind of work, in plain words, then the whole; no stage ids, no paths,
// no tool names. Views go to docs/ux/card-usage-*.png in light and dark.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-usage-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `card-usage-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const sheet = () => page.getByTestId('usage-sheet')
const tile = (title: string) => page.getByTestId('tile').filter({ hasText: title })

async function open(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await tile(title).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function openUsage() {
  await page.getByTestId('more').click()
  await expect(page.getByTestId('menu-usage')).toHaveText('What this card used')
  await page.getByTestId('menu-usage').click()
  await expect(sheet()).toBeVisible()
}

test('a change: What this card used in ⋯ opens a panel, each kind of work in plain words, then the whole', async () => {
  await open('build', 'Export members as CSV')
  await openUsage()
  const rows = sheet().getByTestId('usage-row')
  await expect(rows.locator('span.font-medium')).toHaveText(['Chats and other work', 'Building', 'Testing', 'Plan review', 'Code review', 'In all'])
  await expect(sheet().locator('[data-testid=usage-row][data-role=testing]')).toContainText('Testing1.2M tokens, about $3.41')
  await expect(sheet().locator('[data-testid=usage-row][data-role=testing]')).toContainText('19 minutes of work')
  await expect(sheet().locator('[data-testid=usage-row][data-role=code_review]').getByTestId('usage-words')).toHaveText('1.5M tokens, at least $1.96')
  await expect(sheet().getByTestId('usage-note')).toHaveText('Some tools don’t say what a run cost, so the cost counts only the ones that do.')
  // Nothing raw: no stage ids, no file paths, no tool names.
  const text = await sheet().innerText()
  expect(text).not.toMatch(/review-|replay-setup|implement|usage\.jsonl|~\/|Claude|Codex|Gemini/)
  await shot('change')
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
})

test("a review: the same panel, with what reviewing it used", async () => {
  await open('review', 'Add filters to search')
  await openUsage()
  await expect(sheet().getByTestId('usage-row').locator('span.font-medium')).toHaveText(['Chats and other work', 'Code review', 'Write-ups', 'In all'])
  await expect(sheet().locator('[data-testid=usage-row][data-role=total]').getByTestId('usage-words')).toHaveText('2.5M tokens, at least $3.65')
  await page.keyboard.press('Escape')
  await expect(sheet()).toHaveCount(0)
})
