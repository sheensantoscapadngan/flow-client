// Asking about anything on a card takes one step (design.md section 19): Ask on a decision or a proof row (the
// mouse, or `a` on the row in focus), a highlight anywhere on the card (the pill, or `a`), and a finding's thread that
// opens with the cursor in its box. The thread opens in line, under the block it is about, with its words quoted; it
// is the card's own agent (fake here); closing and coming back, the row or passage shows its replies and reopens with
// them. Light and dark shots go to docs/ux/record-ask-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-ask-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // Passages in the old Behaviour view's rows and their proof, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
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
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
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
  // Esc minimizes: a chip in the dock with its words, focus back on the row.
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
  await page.getByTestId('ask-dock-button').click()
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
  await page.getByTestId('ask-dock-button').click()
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
  await expect(page.getByTestId('ask-dock-unread')).toHaveCount(1)
  await page.getByTestId('ask-dock-button').click()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(shots, `record-ask-dock-${theme}.png`), animations: 'disabled' })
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
    await page.getByTestId('ask-dock-button').click()
    await page.getByTestId('ask-dock-chip').getByTestId('ask-dock-close').click()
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

/** Opens Behaviour's rows one by one (and its proven rows, and "+N more"; with `lines`, each line of their proof too)
 * until `target` shows. */
async function openRowsUntil(target: Locator, lines = false) {
  const closed = page.getByTestId('behaviour').locator(`[data-testid="proven-fold"][aria-expanded="false"], [data-testid="show-more"], [data-testid="behaviour-open"][aria-expanded="false"]${lines ? ', [data-testid="evidence-item-toggle"][aria-expanded="false"]' : ''}`)
  for (let i = 0; i < 80 && !(await target.first().isVisible()); i++) {
    if (!(await closed.count())) break
    await closed.first().click()
  }
  await expect(target).toBeVisible()
}

test('a highlight on a piece of proof asks about that proof, in line', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  // The proof is in its behaviour's row on Behaviour (the Evidence tab joined it, 2026-12-18): a row opened, and its
  // first line of proof opened to what it saw.
  await page.getByTestId('tab-behaviour').click()
  const row = page.getByTestId('row-proof').locator('[data-testid=evidence-item][data-open=true]').first()
  await openRowsUntil(row, true)
  const id = await row.getAttribute('data-ask-row')
  await highlight(row.getByTestId('evidence-item-body').locator('span, p, div').filter({ hasText: /\w{3}/ }).last())
  await expect(page.getByTestId('selection-ask')).toBeVisible()
  await page.getByTestId('selection-ask').getByRole('button', { name: 'Ask' }).click()
  await expect(thread()).toHaveAttribute('data-thread', new RegExp(`/${id}$`))
  await expect(thread().getByRole('button', { name: 'What exactly does this show?' })).toBeVisible()
  await say('Does this cover an empty file?', 'It shows')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await shot(`record-ask-proof-${theme}`)
  }
  await setTheme('light')
  await page.keyboard.press('Escape')
  await expect(row.getByTestId('ask-replies')).toHaveText('1 reply', { timeout: 10_000 })
})

test('any passage in a row’s proof: highlight, Ask, close, and its marker reopens it with the history', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // A line of a row's proof (it was the Evidence tab's), not the behaviour's words, which the next test asks about.
  const passage = page.getByTestId('prove-stays').first().locator('span').first()
  await openRowsUntil(passage)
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

test('a passage on the Behaviour tab: highlight, Ask, close, reopen from its marker', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  await page.getByTestId('behaviour').getByTestId('as-written-toggle').click()
  const story = page.getByTestId('behaviour').getByTestId('as-written').locator('.bmd p').first()
  await highlight(story)
  await page.getByTestId('selection-ask').getByRole('button', { name: 'Ask' }).click()
  await expect(thread()).toHaveAttribute('data-thread', /^ask:/)
  await say('Is this what the ticket asked for?', 'That passage says what the change does')
  await page.keyboard.press('Escape')
  const marker = page.getByTestId('passage-marker')
  await expect(marker).toHaveAttribute('aria-label', '1 reply', { timeout: 10_000 })
  await marker.click()
  await expect(thread()).toContainText('Is this what the ticket asked for?')
  await page.keyboard.press('Escape')
})

test('a highlight in a behaviour’s proof asks about it, in line', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // One of the test's checks, shown under its line in the row's proof (opened): the line's own Ask is the one there, but
  // a highlight still asks, about that piece of proof (each line of a row's proof has its own thread, as Evidence's
  // pieces had, 2026-12-18), quoting the line.
  const check = page.locator('[data-testid=row-proof] [data-testid=evidence-item][data-entity="test:T1"] [data-testid=test-check]').first()
  await openRowsUntil(check, true)
  await highlight(check)
  await page.getByTestId('selection-ask').getByRole('button', { name: 'Ask' }).click()
  await expect(thread()).toHaveAttribute('data-thread', /\/test:T1$/)
  await expect(thread().getByTestId('inline-quote')).toContainText('An admin exports 2,400 members')
  await thread().getByTestId('inline-close').click()
  await expect(thread()).toHaveCount(0)
})

test('the proof kind icons read as labels, not buttons', async () => {
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  const scenario = page.locator('[data-testid=row-proof] [data-testid=evidence-item][data-kind=scenario]').first()
  await openRowsUntil(scenario)
  // The kind is a label beside the row (the video's own ▷ plays, and stays).
  const kind = scenario.locator('span[aria-label][title]').first()
  await expect(kind.locator('svg.lucide-flask-conical')).toHaveCount(1)
  await expect(kind.locator('svg.lucide-play')).toHaveCount(0)
})

test('a finding: the first click lets you type, `a` opens it too, and once it has replies it opens by itself', async () => {
  await setTheme('light')
  await openCard('Make average handle empty lists')
  await page.getByTestId('tab-decisions').click()
  // The serious finding is decided here, not above, and as the one open finding it opens by itself: closed, the first
  // click opens it with the cursor in the box.
  const row = page.getByTestId('finding').first()
  await row.getByRole('button', { expanded: true }).click()
  await row.getByRole('button', { expanded: false }).click()
  const box = row.getByTestId('finding-thread').locator('textarea')
  await expectFocused(box)
  await box.fill('Is this real?')
  await box.press('Enter')
  await expect(row.getByTestId('finding-thread').getByTestId('turn')).toHaveCount(1, { timeout: 10_000 })
  // Closed, `a` on its row opens it with the cursor in the box.
  await row.getByRole('button', { expanded: true }).click()
  await expect(row.getByTestId('finding-thread')).toHaveCount(0)
  await row.getByRole('button', { expanded: false }).focus()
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
