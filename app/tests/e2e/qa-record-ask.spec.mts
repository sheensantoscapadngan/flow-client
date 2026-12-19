// A QA capture: the Record page, Decisions on a card, recording from a conversation, Ask
// everywhere, ⌘K and conversation errors, each shot in light and dark at 1440×900 and 1100×800, as a new user meets
// them. Runs only with FLOW_QA_SHOTS set (the folder the shots go to); it asserts little, the shots are the output.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const out = process.env.FLOW_QA_SHOTS ?? ''
test.skip(!out, 'QA capture: set FLOW_QA_SHOTS')
const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string

const SIZES = [[1440, 900], [1100, 800]] as const
const THEMES = ['light', 'dark'] as const

test.beforeAll(async () => {
  mkdirSync(out, { recursive: true })
  userData = mkdtempSync(join(tmpdir(), 'flow-app-qa-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_PROOF: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setContentSize(a, b), [w, h])
  await page.setViewportSize({ width: w, height: h })
}

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard(title: string) {
  await page.keyboard.press('Escape')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).first().locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** Each scene in every size and theme: `set` puts the window in that state, then the window is shot as it is. */
async function scene(name: string, set: () => Promise<void>, after?: () => Promise<void>) {
  for (const [w, h] of SIZES)
    for (const t of THEMES) {
      await size(w, h)
      await setTheme(t)
      await set()
      await page.waitForTimeout(250)
      await page.screenshot({ path: join(out, `${name}-${w}-${t}.png`), animations: 'disabled' })
      await after?.()
    }
}

async function highlight(el: Locator) {
  await el.scrollIntoViewIfNeeded()
  await el.selectText()
  await el.dispatchEvent('mouseup')
}

test('Decisions on a card: followed chips, Show it, settling a conflict, the record', async () => {
  await scene('decisions', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
  })
  await scene('decisions-settle', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-entity="plan:Q2#2"]').getByTestId('conflict-settle').click()
  })
  await scene('decisions-proof', async () => {
    await openCard('Organization name is required')
    await page.getByTestId('tab-decisions').click()
    const line = page.getByTestId('decisions-record-line')
    if ((await line.getAttribute('aria-expanded')) !== 'true') await line.click()
    await line.scrollIntoViewIfNeeded()
  })
})

test('Ask: a row, a highlight, pinned, the narrow sheet, minimized, ⌘.', async () => {
  await scene('ask-row', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    const row = page.locator('[data-testid=decision][data-entity="plan:Q2#2"]')
    await row.hover()
    await row.getByTestId('ask-row').click()
    await expect(page.getByTestId('inline-ask')).toBeVisible()
  }, async () => void (await page.getByTestId('inline-close').click()))
  await scene('ask-highlight', async () => {
    await openCard('Export members as CSV')
    // A piece of proof, in its behaviour's row on Behaviour (the Evidence tab joined it, 2026-12-18): a row and its
    // first line of proof opened.
    await page.getByTestId('tab-behaviour').click()
    const body = page.getByTestId('row-proof').locator('[data-testid=evidence-item][data-open=true]').first().getByTestId('evidence-item-body')
    for (let i = 0; i < 40 && !(await body.isVisible()); i++) {
      const closed = page.getByTestId('behaviour').locator('[data-testid="behaviour-open"][aria-expanded="false"], [data-testid="evidence-item-toggle"][aria-expanded="false"]')
      if (!(await closed.count())) break
      await closed.first().click()
    }
    await highlight(body.locator('p').first())
    await expect(page.getByTestId('selection-ask')).toBeVisible()
  })
  await scene('ask-pinned', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-testid=decision][data-entity="plan:Q2#2"]').getByTestId('ask-row').click()
    await page.getByTestId('ask-pin').click()
  }, async () => {
    await page.getByTestId('ask-pin').click()
    await page.getByTestId('inline-close').click()
  })
  await scene('ask-minimized', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-testid=decision][data-entity="plan:Q2#2"]').getByTestId('ask-row').click()
    await page.getByTestId('ask-minimize').click()
    await page.getByTestId('ask-dock-button').click()
  }, async () => void (await page.keyboard.press('Escape')))
  for (const t of THEMES) {
    await size(700, 800)
    await setTheme(t)
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-testid=decision][data-entity="plan:Q2#2"]').getByTestId('ask-row').click()
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(out, `ask-sheet-700-${t}.png`), animations: 'disabled' })
    await page.getByTestId('inline-close').click()
  }
})

test('Recording from a conversation: the proposal after a turn, and ⌘K Record a decision', async () => {
  await scene('record-proposal', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-conversation').click()
    await expect(page.getByTestId('composer-input')).toBeVisible()
    await page.waitForTimeout(500)
    if (!(await page.getByTestId('record-proposal').count())) {
      const box = page.getByTestId('composer-input')
      await box.fill("Let's make download links expire after 7 days, because downloads are shared outside the org")
      await box.press('Enter')
      await expect(page.getByTestId('record-proposal')).toHaveCount(1, { timeout: 20_000 })
    }
  })
  await scene('palette-card', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-conversation').click()
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('palette')).toBeVisible()
  }, async () => void (await page.keyboard.press('Escape')))
  await scene('palette-keys', async () => {
    await openCard('Export members as CSV')
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByTestId('palette').locator('input').fill('keys')
  }, async () => void (await page.keyboard.press('Escape')))
})

test('Conversation errors: a failed turn in the card chat and in an Ask thread', async () => {
  // The demo's data source exists once a card has been opened (after a failed test, this runs in a fresh app).
  await openCard('Export members as CSV')
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { turn: (...a: unknown[]) => Promise<void> } }).__flowFixtures
    f.turn = async (_n: unknown, _s: unknown, message: unknown, _a: unknown, onLine: unknown) => {
      const put = onLine as (l: Record<string, unknown>) => void
      put({ type: 'flow', event: 'turn_start', text: message })
      put({ type: 'flow', event: 'error', message: 'Claude exited with code 1; see /Users/someone/.config/flow/tasks/members-csv/logs/discuss-turn-20261213-101500.log',
        log: '/Users/someone/.config/flow/tasks/members-csv/logs/discuss-turn-20261213-101500.log' })
      put({ type: 'flow', event: 'turn_end', code: 1 })
    }
  })
  await openCard('Export members as CSV')
  await page.getByTestId('tab-conversation').click()
  await page.getByTestId('composer-input').fill('Why does the export queue a job?')
  await page.getByTestId('composer-input').press('Enter')
  await scene('chat-error', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-conversation').click()
  })
  await scene('chat-error-log', async () => {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-conversation').click()
    const log = page.getByTestId('turn-log').last()
    if ((await log.getAttribute('aria-expanded')) !== 'true') await log.click()
    await expect(page.getByTestId('turn-log-view')).toBeVisible()
  })
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  await page.locator('[data-testid=decision][data-entity="plan:Q1"]').getByTestId('ask-row').click()
  await page.getByTestId('inline-ask').locator('textarea').fill('Why only when asked?')
  await page.getByTestId('inline-ask').locator('textarea').press('Enter')
  await scene('ask-error', async () => {
    await expect(page.getByTestId('inline-ask')).toBeVisible()
  })
  await page.getByTestId('inline-ask').getByTestId('turn-log').click()
  await scene('ask-error-log', async () => {
    await expect(page.getByTestId('inline-ask').getByTestId('turn-log-view')).toBeVisible()
  })
})
