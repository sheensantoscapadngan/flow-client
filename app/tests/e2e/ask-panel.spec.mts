// The floating Ask panel at 1100×800: wherever its source is on the window, near the top or near the
// bottom, its box shows whole; the thread is the panel's one scroll area, which the wheel scrolls and which opens on
// the newest message; and a failed reply says "Flow couldn’t answer." with Try again (the same message again) and
// Details (why, and the log), and is not shown once a later turn on the thread has answered.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const [W, H] = [1100, 800]
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ask-panel-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [W, H])
  await page.setViewportSize({ width: W, height: H })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const thread = () => page.getByTestId('inline-ask')
/**
 * The tabs' own Ask host. The Next panel has a host of its own now (Fix it with Flow's panel, Repair.tsx FixHost),
 * with no card and so no highlighting to ask about: its words are not the tab's passages.
 */
const tabHost = () => page.locator('.content').getByTestId('inline-asks').filter({ hasNot: page.getByTestId('next') })

async function openCard(title: string) {
  await page.keyboard.press('Escape')
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

/** Puts `el` at the top or the bottom of the card's scroll area, highlights its words and asks about them. */
async function askAt(el: Locator, where: 'top' | 'bottom') {
  await el.evaluate((e, w) => {
    const area = e.closest('.content')!
    const a = area.getBoundingClientRect()
    const b = e.getBoundingClientRect()
    area.scrollTop += w === 'top' ? b.top - a.top - 4 : b.bottom - a.bottom + 4
  }, where)
  await el.selectText()
  await el.dispatchEvent('mouseup')
  // The words at the very top of the scroll area too: its buttons come up whole.
  await expectWhole(page.getByTestId('selection-ask'))
  await page.getByTestId('selection-ask').getByRole('button', { name: 'Ask' }).click()
  await expect(thread()).toBeVisible()
  await page.waitForTimeout(100)
}

/** The box and its send button are whole: inside the panel (which clips), on the window, and not a sliver. */
async function composerWhole(why: string) {
  const panel = (await thread().boundingBox())!
  expect(panel.y, `${why}: the panel starts under the top bar`).toBeGreaterThanOrEqual(40)
  expect(panel.y + panel.height, `${why}: the panel ends on the window`).toBeLessThanOrEqual(H)
  for (const el of [thread().getByTestId('composer'), thread().getByTestId('send')]) {
    const b = (await el.boundingBox())!
    expect(b.y, why).toBeGreaterThanOrEqual(panel.y)
    expect(b.y + b.height, why).toBeLessThanOrEqual(panel.y + panel.height + 0.5)
  }
  expect((await thread().getByTestId('composer').boundingBox())!.height, why).toBeGreaterThanOrEqual(60)
  // What a click on the box reaches is the box.
  const box = (await thread().getByTestId('composer-input').boundingBox())!
  const hit = await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('[data-testid=composer]')), [box.x + box.width / 2, box.y + box.height / 2])
  expect(hit, why).toBe(true)
}

/** The card's agent, standing in: a long answer, or a failure the first `fail` times a message is sent. */
async function standIn(opts: { paragraphs?: number; fail?: number }) {
  await app.evaluate((_e, o) => {
    const g = globalThis as unknown as { __flowFixtures: Record<string, unknown>; __sent: string[] }
    g.__sent = []
    let fails = o.fail ?? 0
    g.__flowFixtures.turn = async (_n: unknown, _s: unknown, message: string, _a: unknown, onLine: (l: Record<string, unknown>) => void) => {
      g.__sent.push(message)
      const id = `msg_${g.__sent.length}`
      onLine({ type: 'flow', event: 'turn_start', at: new Date().toISOString(), text: message })
      if (fails-- > 0) {
        onLine({ type: 'flow', event: 'error', message: 'Claude exited with code 1; see /Users/someone/.config/flow/tasks/members-csv/logs/thread-turn-1.log',
          log: '/Users/someone/.config/flow/tasks/members-csv/logs/thread-turn-1.log' })
        onLine({ type: 'flow', event: 'turn_end', code: 1 })
        return
      }
      const text = Array.from({ length: o.paragraphs ?? 1 }, (_, i) => `Paragraph ${i + 1} of answer ${g.__sent.length}.`).join('\n\n')
      onLine({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } })
      onLine({ type: 'flow', event: 'turn_end', code: 0, at: new Date().toISOString() })
    }
  }, opts)
}

async function standInOff() {
  await app.evaluate(() => void delete (globalThis as unknown as { __flowFixtures: Record<string, unknown> }).__flowFixtures.turn)
}

test('near the top and near the bottom of the window, the box shows whole', async () => {
  await openCard('Export members as CSV')
  // Behaviour is the evidence page: its headline, the change and its rows are passages to ask about.
  for (const tab of ['tab-behaviour', 'tab-decisions'] as const) {
    await page.getByTestId(tab).click()
    // Passages along the tab: its first lines, and its last.
    // The tab's own passages: the header above the tabs and the Next panel are not asked about.
    const passages = tabHost().locator(':is(h2, h3, p, li, dd, td):visible').filter({ hasText: /\w{4,}/ })
    const n = await passages.count()
    expect(n, tab).toBeGreaterThan(1)
    for (const i of [...new Set([0, 1, n - 2, n - 1])])
      for (const where of ['top', 'bottom'] as const) {
        await askAt(passages.nth(i), where)
        await composerWhole(`${tab} passage ${i} at the ${where}`)
        await thread().getByTestId('inline-close').click()
      }
  }
  // A tall source: the change the page leads with, its top at the top of the window, with little room above or below it.
  await page.getByTestId('tab-behaviour').click()
  const words = page.getByTestId('the-change').locator('p:visible, span:visible, div:visible').filter({ hasText: /\w{4,}/ }).first()
  await askAt(words, 'top')
  await composerWhole('the change at the top')
  await thread().getByTestId('inline-close').click()
})

test('a passage longer than the page shows keeps its buttons in sight, over the part that shows', async () => {
  await page.getByTestId('tab-behaviour').click()
  const area = page.locator('.content').first()
  const all = page.getByTestId('evidence-page')
  await expect(all).toBeVisible()
  await expect.poll(() => all.evaluate((el, h) => el.getBoundingClientRect().height > h, 900)).toBe(true)
  await all.selectText()
  await area.evaluate((el) => (el.scrollTop = 600))
  expect(await all.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(await area.evaluate((el) => el.getBoundingClientRect().top))
  await all.dispatchEvent('mouseup')
  await expectWhole(page.getByTestId('selection-ask'))
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await expect(page.getByTestId('selection-ask')).toHaveCount(0)
})

test('a long thread scrolls in the panel, opens on its newest message, and the wheel moves it', async () => {
  await openCard('Export members as CSV')
  await standIn({ paragraphs: 30 })
  try {
    // Behaviour: the evidence page's first passage is asked about.
    await page.getByTestId('tab-behaviour').click()
    await askAt(tabHost().locator(':is(h2, h3, p, li, dd, td):visible').filter({ hasText: /\w{4,}/ }).first(), 'top')
    const box = thread().getByTestId('composer-input')
    for (const [n, words] of ['First question about this', 'Second question about this'].entries()) {
      await box.fill(words)
      await box.press('Enter')
      await expect(thread()).toContainText(`Paragraph 30 of answer ${n + 1}.`, { timeout: 10_000 })
    }
    await composerWhole('a long thread')
    const log = thread().locator('[role=log] > div.grid > div').first()
    const at = () => log.evaluate((e) => ({ top: e.scrollTop, max: e.scrollHeight - e.clientHeight }))
    // It scrolls, and it is at its newest message.
    await expect.poll(async () => (await at()).max).toBeGreaterThan(200)
    await expect.poll(async () => { const s = await at(); return s.max - s.top }).toBeLessThan(4)
    // The wheel over the thread moves the thread, not the page under the panel.
    const page0 = await page.locator('.content').evaluate((e) => e.scrollTop)
    const b = (await log.boundingBox())!
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -400)
    await expect.poll(async () => (await at()).top).toBe(0)
    await expect(thread().getByTestId('user-message').first()).toBeInViewport()
    for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 400)
    await expect.poll(async () => { const s = await at(); return s.max - s.top }).toBeLessThan(4)
    expect(await page.locator('.content').evaluate((e) => e.scrollTop)).toBe(page0)
    // Minimized and opened again, it is on the newest message.
    await page.keyboard.press('Escape')
    await page.getByTestId('ask-dock-chip').first().locator('button').first().click()
    await expect.poll(async () => { const s = await at(); return s.max - s.top }, { timeout: 5_000 }).toBeLessThan(4)
    await composerWhole('a long thread, opened again')
    await thread().getByTestId('inline-close').click()
  } finally {
    await standInOff()
  }
})

test('a failed reply says Flow couldn’t answer, Try again sends it again, and the failure goes once it answers', async () => {
  await openCard('Export members as CSV')
  await standIn({ fail: 1 })
  try {
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-testid=decision]').nth(1).getByTestId('ask-row').click()
    await thread().getByTestId('composer-input').fill('Why only when asked?')
    await thread().getByTestId('composer-input').press('Enter')
    const failed = thread().getByTestId('turn-failed')
    await expect(failed.getByTestId('turn-error')).toHaveText('Flow couldn’t answer.')
    // Never flow's words, its exit code or the log's path, until Details.
    await expect(thread()).not.toContainText('exited with code')
    await expect(thread()).not.toContainText('/Users/someone')
    await failed.getByTestId('turn-log').click()
    await expect(failed.getByTestId('turn-log-view')).toContainText('thread-turn-1.log')
    await composerWhole('a failed reply')
    await failed.getByTestId('turn-retry').click()
    await expect(thread()).toContainText('Paragraph 1 of answer 2.', { timeout: 10_000 })
    expect(await app.evaluate(() => (globalThis as unknown as { __sent: string[] }).__sent)).toEqual(['Why only when asked?', 'Why only when asked?'])
    // A later turn answered: the failure before it is not shown as current.
    await expect(thread().getByTestId('turn-failed')).toHaveCount(0)
    await thread().getByTestId('inline-close').click()
  } finally {
    await standInOff()
  }
})
