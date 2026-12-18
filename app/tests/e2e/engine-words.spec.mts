// No internal names in what people read (the person, 2026-12-18: "T2 means nothing to me as a user … we really
// shouldn't be showing any sort of internal name to the user"): walks the demo's main views and fails on any of
// ENGINE_PATTERNS (shared/display.ts) in visible text or in the tooltips and labels people hover or hear: finding keys
// (BUG-1, CDX-1@…), question, scenario and item IDs (Q1:, T1, RP1, F2), decision subjects (plan:Q4, rec:1), stage
// keys, Flow's own files, skill and model names, `flow` commands, environment variables and commit hashes. Code
// (code, pre, kbd) is left out: a file:line or a snippet may carry anything. Every card on both boards, every tab,
// with the Next panel, the progress steps and Behaviour's rows open.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { closeApp } from '../helpers/close-app.mts'
import { THIS_MACHINE } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
// The renderer's own helper, through require: Playwright compiles TypeScript it requires, not what an .mts imports.
const { engineWords } = createRequire(import.meta.url)('../../src/shared/display.ts') as typeof import('../../src/shared/display')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-words-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** What the person reads in a part of the window: its text without code, and its tooltips and labels. */
async function visibleText(scope = 'main'): Promise<string> {
  await page.waitForTimeout(300)
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return ''
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('code, pre, kbd, script, style, [data-code], .xterm').forEach((n) => n.remove())
    const said = [...copy.querySelectorAll('[title], [aria-label], img[alt]')].map((n) => ['title', 'aria-label', 'alt'].map((a) => n.getAttribute(a) ?? '').join('\n'))
    // Block elements apart, so the text of two rows never runs together into something that looks like an ID.
    copy.querySelectorAll('div, p, li, span, button, td, th, h1, h2, h3, h4, label, summary').forEach((n) => n.append(' '))
    return [copy.textContent ?? '', ...said].join('\n')
  }, scope)
}

/** Every internal name seen, with where: the test fails once, with the whole list. */
const seen: string[] = []
test.beforeEach(() => void seen.splice(0))
async function clean(where: string, scope?: string) {
  for (const f of engineWords(await visibleText(scope))) seen.push(`${where} · ${f.name}: ${f.match}`)
}
function report(what: string) {
  const all = [...new Set(seen.splice(0))]
  expect(all, `internal names on ${what}`).toEqual([])
}

async function tiles(board: 'build' | 'review'): Promise<string[]> {
  await page.getByTestId(`nav-${board}`).click()
  await expect(page.getByTestId('board')).toBeVisible()
  await page.waitForTimeout(300)
  const titles = await page.getByTestId('tile').locator('.tile-title').allTextContents()
  return [...new Set(titles.map((t) => t.trim()).filter(Boolean))]
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ has: page.locator('.tile-title', { hasText: title }) }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function tab(id: string) {
  const t = page.getByTestId(`tab-${id}`)
  if (!(await t.count())) return false
  await t.click()
  return true
}

/** Opens what is folded: the progress steps, the Next panel's notes, Behaviour's rows and folds. */
async function openAll() {
  await page.waitForTimeout(200)
  for (let i = 0; i < 80; i++) {
    const closed = page.locator('main').locator([
      '[data-testid=progress] [aria-expanded=false]', '[data-testid="proven-fold"][aria-expanded="false"]',
      '[data-testid="show-more"]', '[data-testid="behaviour-open"][aria-expanded="false"]'
    ].join(', '))
    if (!(await closed.count())) break
    await closed.first().click().catch(() => {})
  }
}

const BUILD_TABS = ['conversation', 'behaviour', 'decisions', 'built']
const REVIEW_TABS = ['conversation', 'read', 'decisions', 'built', 'comments']

test('the boards, the Chat list, Machines and Settings', async () => {
  for (const board of ['build', 'review'] as const) {
    await tiles(board)
    await clean(`the ${board} board`)
  }
  await page.getByTestId('nav-chat').click()
  await clean('the Chat list')
  await page.getByTestId('nav-machine').click()
  await clean('Machines')
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  await clean(THIS_MACHINE)
  await page.getByTestId('nav-settings').click()
  await clean('Settings')
  report('the boards and pages')
})

for (const [board, tabs] of [['build', BUILD_TABS], ['review', REVIEW_TABS]] as const) {
  test(`every ${board} card, every tab, with everything open`, async () => {
    test.setTimeout(600_000)
    for (const title of await tiles(board)) {
      await openCard(board, title)
      await expect(page.locator('.tabs [aria-current=page]')).toHaveCount(1)
      for (const id of tabs) {
        if (!(await tab(id))) continue
        await openAll()
        await clean(`${title}: ${id}`)
      }
    }
    report(`the ${board} cards`)
  })
}
