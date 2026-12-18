// No engine IDs in what people read: walks the main screens on the demo data and fails
// on finding keys (BUG-1, CDX-1@…), question and scenario IDs (Q1:, T1), `plan:` prefixes and commit hashes in
// visible text. Code (code, pre, kbd) is left out: a file:line or a snippet may carry anything. The surfaces other
// tracks own (Behaviour with its rows' proof, Decisions and Record) are checked at the end.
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

/** The main area's text, without code; what the person reads. */
async function visibleText(scope = 'main'): Promise<string> {
  await page.waitForTimeout(300)
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return ''
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('code, pre, kbd, script, style, [data-code]').forEach((n) => n.remove())
    return copy.textContent ?? ''
  }, scope)
}

async function clean(where: string, scope?: string) {
  const found = engineWords(await visibleText(scope))
  expect(found.map((f) => `${f.name}: ${f.match}`), `engine IDs on ${where}`).toEqual([])
}

const BUILD = ['Show an empty state on the invoices page', 'Add retries to webhook delivery', 'Rate limit the login endpoint',
  'Make average handle empty lists', 'Export members as CSV', 'Show reports in the viewer’s timezone']
const REVIEW = ['Fix average', 'Add filters to search', 'Rewrite the onboarding emails', 'Retry failed card payments',
  'Import members from CSV', 'Dark mode for the dashboard']

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

async function tab(id: string) {
  const t = page.getByTestId(`tab-${id}`)
  if (!(await t.count())) return false
  await t.click()
  return true
}

test('the boards and This Mac', async () => {
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('board')).toBeVisible()
  await clean('the Build board')
  await page.getByTestId('nav-review').click()
  await clean('the Review board')
  await page.getByTestId('nav-machine').click()
  await clean('Machines')
  await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
  await clean(THIS_MACHINE)
})

test('every build card: its head, stop cards and Chat', async () => {
  for (const title of BUILD) {
    await openCard('build', title)
    // Every card opens on a tab.
    await expect(page.locator('.tabs [aria-current=page]')).toHaveCount(1)
    await clean(`${title}: the head and stops`, '.card-head')
    if (await page.getByTestId('next').count()) await clean(`${title}: the Next panel`, '[data-testid=next]')
    for (const id of ['conversation']) if (await tab(id)) await clean(`${title}: ${id}`)
  }
})

test('every review card: its head and Comments', async () => {
  for (const title of REVIEW) {
    await openCard('review', title)
    await expect(page.locator('.tabs [aria-current=page]')).toHaveCount(1)
    await clean(`${title}: the head`, '.card-head')
    for (const id of ['comments']) if (await tab(id)) await clean(`${title}: ${id}`)
  }
})

/** Behaviour with every row open, as the Evidence tab showed each behaviour with its proof (it joined Behaviour,
 * 2026-12-18): the proven rows, "+N more", and each row. */
async function proofOpen() {
  const view = page.locator('[data-testid=behaviour]').first()
  await page.waitForTimeout(300)
  if (!(await view.count())) return
  for (let i = 0; i < 60; i++) {
    const closed = view.locator('[data-testid="proven-fold"][aria-expanded="false"], [data-testid="show-more"], [data-testid="behaviour-open"][aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
}

// The surfaces other tracks own. Each owner turns its line on when it passes.
test.describe('owned elsewhere', () => {
  test('Behaviour (both kinds of card), and the review Overview', async () => {
    for (const title of BUILD) {
      await openCard('build', title)
      if (await tab('behaviour')) await clean(`${title}: Behaviour`)
    }
    for (const title of REVIEW) {
      await openCard('review', title)
      if (await tab('read')) await clean(`${title}: Overview`)
    }
  })
  test('Decisions, and the proof on Behaviour (it was the Evidence tab’s)', async () => {
    for (const title of BUILD) {
      await openCard('build', title)
      if (await tab('decisions')) await clean(`${title}: decisions`)
      if (await tab('behaviour')) {
        await proofOpen()
        await clean(`${title}: Behaviour's proof`)
      }
    }
    for (const title of REVIEW) {
      await openCard('review', title)
      if (await tab('decisions')) await clean(`${title}: decisions`)
      if (await tab('read')) {
        await proofOpen()
        await clean(`${title}: Behaviour's proof`)
      }
    }
  })
})
