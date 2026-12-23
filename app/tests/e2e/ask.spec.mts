// Asking about anything on a card takes one step (design.md section 19): Ask on a decision or a proof row (the
// mouse, or `a` on the row in focus), a highlight anywhere on the card (the pill, or `a`), and a finding's thread that
// opens with the cursor in its box. The thread opens in line, under the block it is about, with its words quoted; it
// is the card's own agent (fake here); closing and coming back, the row or passage shows its replies and reopens with
// them. Minimized, it waits as a chip on the dock along the window's foot, on every page and across a restart, until
// closed; its chip goes back to its card and tab. Light and dark shots go to docs/ux/record-ask-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ask-'))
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
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 900))
  await page.setViewportSize({ width: 1100, height: 900 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const thread = () => page.getByTestId('inline-ask')

/** The element has the page's focus. Not toBeFocused, which also needs the window to have the Mac's focus: another
 *  e2e run launching its app on the same Mac takes that away mid-test, and the check then reads "inactive". */
async function expectFocused(el: Locator) {
  await expect.poll(() => el.evaluate((node) => node === document.activeElement)).toBe(true)
}

/** Lets the frames already asked for run. Minimizing or closing a thread gives focus back in the next frame, and a
 *  window another app covers gets frames late: one that lands after the next key takes the focus that key moved. */
async function settle() {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

/** Says something in the open thread and waits for the stand-in's answer. */
async function say(words: string, answer: string | RegExp) {
  const box = thread().locator('textarea')
  await expectFocused(box)
  await box.fill(words)
  await box.press('Enter')
  await expect(thread()).toContainText(answer, { timeout: 10_000 })
  // Done answering: Esc now closes the thread (while a turn runs, it stops the turn first).
  await expect(thread().getByTestId('chat')).toHaveAttribute('data-busy', 'false', { timeout: 10_000 })
}

/** Highlights an element's words, as a mouse drag would, and lets go. */
async function highlight(el: Locator) {
  await el.scrollIntoViewIfNeeded()
  await el.selectText()
  await el.dispatchEvent('mouseup')
}

/** The window as it is: the panel over the page. */
async function shot(name: string) {
  await page.waitForTimeout(200)
  await screenshot(page, join(shots, `${name}.png`))
}

test('a decision row: Ask opens a panel over the page; it answers, minimizes to the dock, and reopens from the chip, the replies, `a` and ⌘.', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('decision').first()
  const next = page.getByTestId('decision').nth(1)
  const id = await row.getAttribute('data-ask-row')
  const title = (await row.getByTestId('decision-title').first().innerText().catch(() => '')).trim()
  // The row at the top first, so neither the hover nor the click scrolls: what is measured is the panel opening.
  await row.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const before = await next.boundingBox()
  await row.hover()
  await row.getByTestId('ask-row').click()
  // A floating panel, anchored to the row, with the decision quoted and the box taking the first key: nothing moves.
  await expect(thread()).toBeVisible()
  await expect(thread()).toHaveAttribute('data-mode', 'float')
  await expect(thread()).toHaveAttribute('data-thread', new RegExp(`/${id}$`))
  if (title) await expect(thread().getByTestId('inline-quote')).toContainText(title.slice(0, 20))
  expect(await next.boundingBox()).toEqual(before)
  await expect(row).toHaveAttribute('data-asking', '')
  await expect(thread().getByRole('button', { name: 'Why this over the alternatives?' })).toBeVisible()
  // The conversation's end slot: the record's proposal goes here.
  await expect(thread().locator('[data-slot="conversation-end"]')).toBeVisible()
  await say('Why CSV and not XLSX?', 'This chose')
  await expect(thread().getByTestId('turn')).toHaveCount(1)
  expect(await next.boundingBox()).toEqual(before)
  // Esc minimizes: a chip on the dock at the window's foot with its words, focus back on the row.
  await page.keyboard.press('Escape')
  await expect(thread()).toHaveCount(0)
  await expect(row).not.toHaveAttribute('data-asking', '')
  const chip = page.getByTestId('ask-dock-chip')
  await expect(chip).toHaveCount(1)
  if (title) await expect(chip).toContainText(title.slice(0, 12))
  await expectFocused(row)
  // The row says it has a reply once flow's status counts it; that reopens it too.
  await expect(row.getByTestId('ask-replies')).toHaveText('1 reply', { timeout: 10_000 })
  await row.getByTestId('ask-replies').click()
  await expect(thread()).toContainText('Why CSV and not XLSX?')
  await expect(chip).toHaveCount(0)
  await page.keyboard.press('Escape')
  await settle()
  // `a` on the row in focus, the chip, and ⌘. each reopen it with what was said.
  await row.focus()
  await page.keyboard.press('a')
  await expect(thread()).toContainText('Why CSV and not XLSX?')
  await expectFocused(thread().locator('textarea'))
  await page.keyboard.press('Escape')
  await chip.locator('button').first().click()
  await expect(thread()).toContainText('Why CSV and not XLSX?')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+.')
  await expect(thread()).toContainText('Why CSV and not XLSX?')
  // Close takes it off the dock; the thread is kept, so the row still says so.
  await thread().getByTestId('inline-close').click()
  await expect(thread()).toHaveCount(0)
  await expect(page.getByTestId('ask-dock-chip')).toHaveCount(0)
  await expect(row.getByTestId('ask-replies')).toHaveText('1 reply')
  // j moves to the next row; ⌘K offers Ask about this for the row in focus.
  await settle()
  await row.focus()
  await page.keyboard.press('j')
  await expect.poll(() => page.evaluate((was) => {
    const now = (document.activeElement as HTMLElement | null)?.dataset.askRow
    return now !== undefined && now !== was
  }, id)).toBe(true)
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-item').filter({ hasText: 'Ask about this' }).click()
  await expect(thread()).toBeVisible()
  await thread().getByTestId('inline-close').click()
})

test('one panel at a time: opening another puts the first in the dock', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  const rows = page.getByTestId('decision')
  await rows.nth(0).focus()
  await page.keyboard.press('a')
  const first = await thread().getAttribute('data-thread')
  await rows.nth(1).hover()
  await rows.nth(1).getByTestId('ask-row').click()
  await expect(thread()).toHaveCount(1)
  await expect(thread()).not.toHaveAttribute('data-thread', first!)
  await expect(page.locator(`[data-testid=ask-dock-chip][data-thread="${first}"]`)).toHaveCount(1)
  // Pinned, it sits on the card's right edge and the page moves over: no row runs under it, and
  // its box is at its foot, as in every chat.
  await thread().getByTestId('ask-pin').click()
  await expect(thread()).toHaveAttribute('data-mode', 'pinned')
  await expect.poll(async () => {
    const panel = (await thread().boundingBox())!
    const row = (await rows.nth(1).boundingBox())!
    return row.x + row.width <= panel.x
  }).toBe(true)
  const panel = (await thread().boundingBox())!
  const box = (await thread().locator('textarea').boundingBox())!
  expect(panel.y + panel.height - (box.y + box.height)).toBeLessThan(80)
  await thread().getByTestId('ask-pin').click()
  await expect(thread()).toHaveAttribute('data-mode', 'float')
  await expect.poll(() => page.locator('.content').evaluate((el) => (el as HTMLElement).style.paddingRight)).toBe('')
  await thread().getByTestId('inline-close').click()
  await page.getByTestId('ask-dock-chip').getByTestId('ask-dock-close').click()
  await expect(page.getByTestId('ask-dock')).toHaveCount(0)
})

test('a reply that lands while the thread is minimized marks its chip', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  // A row no other test has asked about: the first on the record.
  await page.getByTestId('decisions-record-line').click()
  const row = page.getByTestId('decisions-record-rows').getByTestId('decision').first()
  await row.focus()
  await page.keyboard.press('a')
  // The stand-in answers slowly for this one, so the answer lands after the panel is minimized.
  await app.evaluate(() => ((globalThis as unknown as { __flowFixtures: { speed: number } }).__flowFixtures.speed = 0.05))
  const box = thread().locator('textarea')
  await box.fill('What did we weigh?')
  await box.press('Enter')
  await thread().getByTestId('ask-minimize').click()
  const chip = page.getByTestId('ask-dock-chip')
  await expect(chip.getByTestId('ask-unread')).toHaveCount(0)
  await expect(chip.getByTestId('ask-unread')).toHaveCount(1, { timeout: 15_000 })
  await app.evaluate(() => ((globalThis as unknown as { __flowFixtures: { speed: number } }).__flowFixtures.speed = 20))
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await screenshot(page, join(shots, `record-ask-dock-${theme}.png`))
  }
  await setTheme('light')
  await chip.locator('button').first().click()
  await expect(thread()).toContainText('What did we weigh?')
  await thread().getByTestId('inline-close').click()
})

test('a narrow card gets a bottom sheet, which still minimizes to the dock', async () => {
  await setTheme('light')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 900))
  await page.setViewportSize({ width: 860, height: 900 })
  try {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    await page.getByTestId('decision').first().focus()
    await page.keyboard.press('a')
    await expect(thread()).toHaveAttribute('data-mode', 'sheet')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('ask-dock-chip')).toHaveCount(1)
    await page.getByTestId('ask-dock-chip').getByTestId('ask-dock-close').click()
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 900))
    await page.setViewportSize({ width: 1100, height: 900 })
  }
})

/** The bottom of an element on the window. */
async function bottom(el: Locator) {
  const b = (await el.boundingBox())!
  return b.y + b.height
}

test('a minimized thread waits on the dock at the window’s foot, on every page and after a restart, and its chip takes you back to it', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-decisions').click()
  const row = page.getByTestId('decision').nth(1)
  const id = await row.getAttribute('data-ask-row')
  await row.focus()
  await page.keyboard.press('a')
  await say('What else was weighed?', 'This chose')
  await page.keyboard.press('Escape')
  // A chip on the dock along the window's foot; the page above makes room for it, so nothing is under it.
  const dock = page.getByTestId('ask-dock')
  const chip = page.locator(`[data-testid=ask-dock-chip][data-thread$="/${id}"]`)
  await expect(chip).toHaveCount(1)
  expect(await bottom(dock)).toBeCloseTo(900, 0)
  expect(await bottom(page.locator('.content'))).toBeLessThanOrEqual((await dock.boundingBox())!.y + 1)
  // On its own card it needs no card's name; anywhere else it names it.
  await expect(chip.getByTestId('ask-dock-where')).toHaveCount(0)
  await page.getByTestId('nav-review').click()
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(chip.getByTestId('ask-dock-where')).toHaveText('Export members as CSV')
  await expect(chip.getByRole('button', { name: /^Reopen the conversation about “.+”, on Export members as CSV$/ })).toBeVisible()
  // Kept across a restart of the window.
  await page.reload()
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(chip).toHaveCount(1)
  // The chip goes back to its card and tab and reopens it at its row, with what was said; the dock goes with it.
  await chip.locator('button').first().click()
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(thread()).toContainText('What else was weighed?')
  await expect(page.locator(`[data-testid=decision][data-ask-row="${id}"]`)).toHaveAttribute('data-asking', '')
  await expect(dock).toHaveCount(0)
  expect(await bottom(page.locator('.content'))).toBeCloseTo(900, 0)
  // Leaving the tab with the panel open minimizes it: the Chat tab has no panel, and the chip is there.
  await page.getByTestId('tab-conversation').click()
  await expect(thread()).toHaveCount(0)
  await expect(chip).toHaveCount(1)
  // ⌘. reopens it from there, back on Decisions.
  await page.keyboard.press('ControlOrMeta+.')
  await expect(page.getByTestId('tab-decisions')).toHaveAttribute('aria-current', 'page')
  await expect(thread()).toContainText('What else was weighed?')
  // Minimized again, × closes it: the dock goes, and the row still says it has a reply.
  await page.keyboard.press('Escape')
  await chip.getByTestId('ask-dock-close').click()
  await expect(dock).toHaveCount(0)
  await expect(page.locator(`[data-testid=decision][data-ask-row="${id}"]`).getByTestId('ask-replies')).toHaveText('1 reply')
})

test('one row of chips: what does not fit waits under “+n more”, and reopens from there', async () => {
  await setTheme('light')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(860, 900))
  await page.setViewportSize({ width: 860, height: 900 })
  try {
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    // The choices on record too, for a third row.
    const record = page.getByTestId('decisions-record-line')
    if ((await record.getAttribute('aria-expanded')) !== 'true') await record.click()
    const rows = page.getByTestId('decision')
    // Three threads: each opened minimizes the one before; Esc the last.
    for (const n of [0, 1, 2]) {
      await rows.nth(n).focus()
      await page.keyboard.press('a')
      await expect(thread()).toHaveAttribute('data-thread', new RegExp(`/${await rows.nth(n).getAttribute('data-ask-row')}$`))
    }
    await page.keyboard.press('Escape')
    const dock = page.getByTestId('ask-dock')
    // Two fit beside "+1 more" in a window this narrow, the newest first; the row never wraps.
    await expect(dock.getByTestId('ask-dock-chip').filter({ visible: true })).toHaveCount(2)
    await expect(dock.getByTestId('ask-dock-more')).toHaveText('+1 more')
    expect((await dock.boundingBox())!.height).toBeLessThanOrEqual(45)
    await dock.getByTestId('ask-dock-more').click()
    await expectWhole(dock.getByRole('menu'))
    const oldest = dock.getByRole('menu').getByTestId('ask-dock-chip')
    await expect(oldest).toHaveAttribute('data-thread', new RegExp(`/${await rows.nth(0).getAttribute('data-ask-row')}$`))
    await oldest.getByRole('menuitem').click()
    await expect(thread()).toHaveAttribute('data-thread', new RegExp(`/${await rows.nth(0).getAttribute('data-ask-row')}$`))
    // Its thread open, the other two fit: no more "+n more".
    await expect(dock.getByTestId('ask-dock-more')).toHaveCount(0)
    await thread().getByTestId('inline-close').click()
    for (let left = 2; left > 0; left--) await dock.getByTestId('ask-dock-close').first().click()
    await expect(dock).toHaveCount(0)
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 900))
    await page.setViewportSize({ width: 1100, height: 900 })
  }
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: the decision thread, over the page`, async () => {
    await setTheme(theme)
    await openCard('Export members as CSV')
    await page.getByTestId('tab-decisions').click()
    // The decision asked about in the first test: the one with a reply.
    const row = page.locator('[data-testid=decision]:has([data-testid=ask-replies])').first()
    await row.focus()
    await page.keyboard.press('a')
    await expect(thread()).toContainText('Why CSV and not XLSX?')
    await shot(`record-ask-decision-${theme}`)
    await thread().getByTestId('inline-close').click()
  })
}

test('any passage on the page: highlight, Ask, close, and its marker reopens it with the history', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // What the change does now, on the evidence page: not its headline, which the next test asks about.
  const passage = page.getByTestId('shift-now').first()
  await expect(passage).toBeVisible()
  await highlight(passage)
  // `a` with a highlight asks about it, as the pill does.
  await page.keyboard.press('a')
  await expect(thread()).toHaveAttribute('data-thread', /^ask:[0-9a-z]+$/)
  await expect(thread().getByTestId('inline-quote')).toContainText((await passage.innerText()).trim().slice(0, 12))
  // The highlight stays marked while the thread is open.
  expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('flow-ask'))).toBe(true)
  await say('What does proven mean here?', 'That passage says what the change does')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await shot(`record-ask-passage-${theme}`)
  }
  await setTheme('light')
  await page.keyboard.press('Escape')
  await expect(thread()).toHaveCount(0)
  expect(await page.evaluate(() => (CSS as unknown as { highlights: Map<string, unknown> }).highlights.has('flow-ask'))).toBe(false)
  const marker = page.getByTestId('passage-marker')
  await expect(marker).toHaveAttribute('aria-label', '1 reply', { timeout: 10_000 })
  await marker.click()
  await expect(thread()).toContainText('What does proven mean here?')
  await expect(thread()).toContainText('That passage says what the change does')
  await page.keyboard.press('Escape')
})

test('a finding: the first click lets you type, `a` opens it too, and once it has replies it opens by itself', async () => {
  await setTheme('light')
  await openCard('Make average handle empty lists')
  await page.getByTestId('tab-decisions').click()
  // The serious finding is decided here, not above, and as the one open finding it opens by itself: closed, the first
  // click opens it with the cursor in the box.
  const row = page.getByTestId('finding').first()
  // The row's own open/close, not its places in the code beside it.
  const head = (expanded: boolean) => row.getByRole('button', { expanded }).filter({ has: page.getByTestId('finding-title') })
  await head(true).click()
  await head(false).click()
  const box = row.getByTestId('finding-thread').locator('textarea')
  await expectFocused(box)
  await box.fill('Is this real?')
  await box.press('Enter')
  await expect(row.getByTestId('finding-thread').getByTestId('turn')).toHaveCount(1, { timeout: 10_000 })
  // Closed, `a` on its row opens it with the cursor in the box.
  await head(true).click()
  await expect(row.getByTestId('finding-thread')).toHaveCount(0)
  await head(false).focus()
  await page.keyboard.press('a')
  await expectFocused(box)
  // Back on the card later, the finding with replies is open.
  await page.getByTestId('tab-conversation').click()
  await expect.poll(async () => {
    await page.getByTestId('back').click()
    await openCard('Make average handle empty lists')
    await page.getByTestId('tab-decisions').click()
    return row.getByTestId('finding-thread').count()
  }, { timeout: 15_000 }).toBe(1)
})

test('a failed turn says Flow couldn’t answer, with Try again and Details, in an Ask thread and in the card chat', async () => {
  // The engine's words for a failed turn name the exit code and the log's path; the person never sees them.
  const log = '/Users/someone/.config/flow/tasks/members-csv/logs/discuss-turn-20261213-101500.log'
  await setTheme('light')
  await openCard('Export members as CSV')
  await app.evaluate((_e, path) => {
    const f = (globalThis as unknown as { __flowFixtures: Record<string, unknown> }).__flowFixtures
    f.turn = async (_n: unknown, _s: unknown, message: unknown, _a: unknown, onLine: (l: Record<string, unknown>) => void) => {
      onLine({ type: 'flow', event: 'turn_start', text: message })
      onLine({ type: 'flow', event: 'error', message: `Claude exited with code 1; see ${path}`, log: path })
      onLine({ type: 'flow', event: 'turn_end', code: 1 })
    }
  }, log)
  try {
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-testid=decision]').first().getByTestId('ask-row').click()
    await thread().locator('textarea').fill('Why this one?')
    await thread().locator('textarea').press('Enter')
    const error = thread().getByTestId('turn-error')
    await expect(error).toHaveText('Flow couldn’t answer.')
    await expect(thread().getByTestId('turn-retry')).toBeVisible()
    await expect(thread()).not.toContainText('exited with code')
    await thread().getByTestId('turn-log').click()
    await expect(thread().getByTestId('turn-error-reason')).toHaveText('Flow stopped before it finished.')
    await expect(thread().getByTestId('turn-log-view')).toContainText('API Error: 529')
    await shot('record-ask-turn-failed-light')
    await thread().getByTestId('inline-close').click()

    await page.getByTestId('tab-conversation').click()
    await page.getByTestId('composer-input').fill('Why does the export queue a job?')
    await page.getByTestId('composer-input').press('Enter')
    const turn = page.getByTestId('turn').last()
    await expect(turn.getByTestId('turn-error')).toHaveText('Flow couldn’t answer.')
    await turn.getByTestId('turn-log').click()
    await expect(turn.getByTestId('turn-log-view')).toContainText('--- stderr ---')
    await turn.getByTestId('turn-log').click()
    await expect(turn.getByTestId('turn-log-view')).toHaveCount(0)
  } finally {
    await app.evaluate(() => {
      // The demo's own turn again (the method on its class).
      delete (globalThis as unknown as { __flowFixtures: Record<string, unknown> }).__flowFixtures.turn
    })
  }
})

test('a turn Flow refused says why and what to do under the failure, in the app’s words, never flow’s', async () => {
  // What the thread was about went from the card's list: flow's own words name the key and a command; the person reads
  // the app's words for its reason code.
  await openCard('Export members as CSV')
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: Record<string, unknown> }).__flowFixtures
    f.turn = async (_n: unknown, _s: unknown, message: unknown, _a: unknown, onLine: (l: Record<string, unknown>) => void) => {
      onLine({ type: 'flow', event: 'turn_start', text: message })
      onLine({ type: 'flow', event: 'exit', code: 1, reason: { code: 'failed.gone', fields: {} },
        error: 'flow: no finding with key risk:4 on this review (`flow status --json` lists them under findings)\nflow-reason: {"code": "failed.gone", "fields": {}}',
        log: '/Users/someone/.config/flow/tasks/members-csv/logs/app-thread-turn-20261222-090000.log' })
    }
  })
  try {
    await page.getByTestId('tab-decisions').click()
    await page.locator('[data-testid=decision]').first().getByTestId('ask-row').click()
    await thread().locator('textarea').fill('Is this real?')
    await thread().locator('textarea').press('Enter')
    await expect(thread().getByTestId('turn-error').last()).toHaveText('Flow couldn’t answer.')
    await expect(thread().getByTestId('turn-error-why')).toHaveText('It isn’t on this card any more: the list changed since. Try again from the list as it is now.')
    for (const raw of ['risk:4', 'flow status', '--json', 'flow-reason']) await expect(thread()).not.toContainText(raw)
    await thread().getByTestId('inline-close').click()
  } finally {
    await app.evaluate(() => {
      delete (globalThis as unknown as { __flowFixtures: Record<string, unknown> }).__flowFixtures.turn
    })
  }
})
