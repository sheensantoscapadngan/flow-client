// The living record (design.md section 19): a card's header summary, its Decisions view, a test's requests on the
// evidence page, earlier thinking from the record, Findings, and "Record a decision" closing a conversation. Each view is saved in light and dark
// to docs/ux/record-*.png, and nothing may cross its box.
import { _electron as electron, expect, test, type ElectronApplication,  type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { openItem } from '../helpers/item.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-record-'))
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
  await size(1100, 860)
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function size(width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const tab = (id: string) => page.getByTestId(`tab-${id}`)

/** Elements that stick out of the record's boxes, and the page scrolling sideways. */
async function overflow(p: Page) {
  return p.evaluate(() => {
    const bad: string[] = []
    const scrolls = (el: Element) => ['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(el).overflowX)
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 3).join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`
    const boxes = '[data-testid="decisions-view"], [data-testid="decision-open"], [data-testid="row-proof"], [data-testid="record-page"], [data-testid="record-summary"], [data-testid="decision"], [data-testid="evidence-behaviour"], [data-testid="record-hit"]'
    for (const box of document.querySelectorAll(boxes)) {
      const r = box.getBoundingClientRect()
      if (!r.width) continue
      for (const el of box.querySelectorAll('*')) {
        const e = el.getBoundingClientRect()
        if (!e.width || !e.height || ['fixed', 'absolute'].includes(getComputedStyle(el).position)) continue
        let clipped = false
        for (let a = el.parentElement; a && a !== box; a = a.parentElement) if (scrolls(a)) clipped = true
        if (!clipped && (e.right > r.right + 1 || e.left < r.left - 1)) bad.push(`${label(el)} crosses ${label(box)} by ${Math.round(e.right - r.right)}px`)
      }
    }
    const content = document.querySelector('.content')
    if (content && content.scrollWidth > content.clientWidth + 1) bad.push(`the page scrolls sideways: ${content.scrollWidth} > ${content.clientWidth}`)
    return [...new Set(bad)].slice(0, 12)
  })
}

/** The whole page, however long: the window grows to hold it for the shot. */
async function shoot(name: string) {
  expect(await overflow(page), name).toEqual([])
  await page.evaluate(async () => {
    for (const img of document.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
  const height = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 6000)
  })
  await size(1100, Math.max(height, 860))
  await page.evaluate(() => (document.querySelector('.content')!.scrollTop = 0))
  await page.waitForTimeout(150)
  await screenshot(page, join(shots, `${name}.png`))
  await size(1100, 860)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a build change's header counts nothing; what needs the person opens its view from the Next panel`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // No count line (design.md section 24): the tabs in their order, a count only where something needs the person.
    // The Chat first, the tab a card opens on while Flow works on it; How it's built last (2026-12-14); no Activity tab
    // and no Evidence tab, its proof on Behaviour (2026-12-18).
    await expect(page.getByTestId('record-summary')).toHaveCount(0)
    await expect(page.locator('.tabs .tab')).toHaveText([/^Chat/, /^Behavior/, /^Decisions/, /^How it’s built/])
    const notes = page.getByTestId('next').getByTestId('next-note')
    // Only what was seen running proves: A8 (no proof) and R2 (only a code check) are not proven.
    await notes.filter({ hasText: "2 behaviors aren't proven yet" }).click()
    // Behaviour, its evidence page.
    await expect(tab('behaviour')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('evidence-page')).toBeVisible()
    await notes.filter({ hasText: /(is|are) open$/ }).click()
    await expect(page.getByTestId('decisions-view')).toBeVisible()
  })

  test(`${theme}: Decisions shows open ones first, then each decision with its why, what it replaced, and conflicts`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await tab('decisions').click()
    const view = page.getByTestId('decisions-view')
    const open = view.getByTestId('decision-open')
    await expect(open).toHaveCount(1)
    await expect(open).toContainText('Should the email carry the file, or only a link?')
    await expect(open).toContainText('Flow recommends Only a link')
    await expect(open.getByTestId('decision-options').getByRole('button')).toHaveText([/Only a link\s*Flow recommends/, 'Attach the file under 5 MB', /^Attach the file when it is under 5 MB, and for anything larger/])
    await expect(open.getByTestId('decision-own')).toHaveText('Your own answer')
    // Then, still under Needs your answer and only there (0.5.1): the person's newest choice, in conflict with another
    // card's.
    const first = view.getByTestId('decisions-open').getByTestId('decisions-conflicts').locator('[data-testid=decision][data-entity="plan:Q2#2"]')
    await expect(view.getByTestId('decisions-look').locator('[data-testid=decision][data-entity="plan:Q2#2"]')).toHaveCount(0)
    await expect(first.getByTestId('decision-reason')).toHaveText('Conflicts with another decision')
    await expect(first.getByTestId('decision-chosen')).toHaveText('24 hours')
    await expect(first.getByTestId('decision-quote')).toContainText('Member lists are personal data')
    await expect(first.getByTestId('decision-from')).toHaveText('While planning')
    await expect(first.getByTestId('decision-conflict')).toHaveText(/Conflicts with ‘7 days, for every emailed link’ \(decided 3 Dec on ‘Org invites’\)/)
    await expect(first.getByTestId('decision-was')).toHaveText('Was 7 days, as for invoices, changed because member lists hold personal data')
    await first.getByTestId('decision-was').click()
    await expect(first.getByTestId('decision-history')).toContainText('Invoices already use 7-day links')
    await shoot(`record-decisions-${theme}`)
  })

  // An API test has no screen to picture: what Flow sent and what came back is its proof, in the row of the behaviour
  // it proves on Behaviour (where the Evidence tab's was, 2026-12-18), never nothing.
  test(`${theme}: an API test shows what Flow sent and what came back, where a UI test shows screenshots`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await tab('behaviour').click()
    // The test opened in its pane on the evidence page: each request one line with its status, in the order made,
    // opening to what was sent beside what came back, the body pretty-printed. A test with no checks of its own shows
    // every call it made, so the one that proves the behaviour (the second, refused) is there.
    await page.getByTestId('evidence-page').locator('[data-testid="page-item"][data-key="scenario:T5"]').click()
    const pane = page.getByTestId('item-pane')
    const sent = pane.locator('[data-testid=frame][data-kind=exchange]')
    await expect(sent).toHaveCount(3)
    // The test's line says its first call and how many more, the count never cut; every call on hover.
    const ran = pane.getByTestId('check-line-ran')
    await expect(ran.getByTestId('check-line-first')).toHaveText('POST /api/members/export')
    await expect(ran.getByTestId('check-line-more')).toHaveText('+2')
    await expect(ran).toHaveAttribute('title', 'POST /api/members/export → 202 Accepted\nPOST /api/members/export → 409 Conflict\nGET /api/exports/exp_8f2k → 200 OK')
    await expect(sent.getByTestId('exchange-path')).toHaveText(['/api/members/export', '/api/members/export', '/api/exports/exp_8f2k'])
    await expect(sent.getByTestId('exchange-status')).toHaveText(['202 Accepted', '409 Conflict', '200 OK'])
    await expect(sent.getByTestId('exchange-request')).toHaveCount(0)
    await screenshot(pane, join(shots, `evidence-exchange-closed-${theme}.png`))
    const refused = sent.nth(1)
    await refused.getByTestId('exchange-open').click()
    await expect(refused.getByTestId('exchange-method')).toHaveText('POST')
    await expect(refused.getByTestId('exchange-status')).toHaveAttribute('data-status', '409')
    await expect(refused.getByTestId('exchange-request')).toContainText('"include_deactivated": false')
    await expect(refused.getByTestId('exchange-response')).toContainText('"error": "export_running"')
    await expect(refused.getByTestId('exchange-panes')).toBeVisible()
    await screenshot(pane, join(shots, `evidence-exchange-open-${theme}.png`))
    // Credentials never show, headers opened or not.
    for (const h of await refused.getByTestId('exchange-headers-toggle').all()) await h.click()
    await expect(pane).not.toContainText(/Bearer (?!<hidden>)/)
    // Narrow, nothing runs off the page.
    await size(720, 860)
    expect(await overflow(page)).toEqual([])
    // Narrow, the first call gives way and the count stays whole, inside the line.
    await expect(ran.getByTestId('check-line-more')).toBeVisible()
    const [col, count] = [(await ran.boundingBox())!, (await ran.getByTestId('check-line-more').boundingBox())!]
    expect(count.x + count.width).toBeLessThanOrEqual(col.x + col.width + 1)
    expect(await ran.getByTestId('check-line-more').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await screenshot(pane, join(shots, `record-exchanges-${theme}.png`))
    await size(1100, 860)
    // A UI test shows its screenshots instead.
    await openItem(page, 'scenario:T1')
    await expect(pane.locator('[data-testid=frame][data-kind=exchange]')).toHaveCount(0)
    await expect(pane.getByTestId('pane-frame').first()).toBeVisible()
    await page.keyboard.press('Escape')
  })

}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: earlier thinking comes up where new thinking happens: a card while it plans, and New card`, async () => {
    await setTheme(theme)
    await openCard('build', 'Show an empty state on the invoices page')
    // From the record: an earlier card's decision and behaviour about the same thing, each one sentence with its card.
    const strip = page.getByTestId('from-record')
    const items = strip.getByTestId('from-record-item')
    await expect(items.first()).toHaveAttribute('data-kind', 'decision')
    expect(await items.count()).toBeLessThanOrEqual(3)
    await expect(items.first().getByTestId('from-record-text')).toHaveText('Chose ‘A line and the first action’ over ‘Nothing’ because an empty table reads as broken; people need the next step')
    await expect(items.first().getByTestId('from-record-meta')).toHaveText('Empty states for lists · 1 Dec')
    await expect(items.filter({ hasText: 'An empty list page says what goes there and offers the first step.' })).toHaveAttribute('data-kind', 'behaviour')
    // No filler: nothing undated, nothing twice.
    await expect(items.getByTestId('from-record-meta')).toHaveText(Array(await items.count()).fill(/ · \d{1,2} [A-Z][a-z]{2}$/))
    // A plan question an earlier card already answered says so, with Use this and Decide again: in Decisions, where
    // the question is asked once.
    const open = page.getByTestId('decisions-open')
    const before = open.getByTestId('decided-before')
    await expect(before.getByTestId('decided-before-line')).toHaveText(/^Decided before on ‘.+’: round half up/)
    await page.waitForTimeout(200)
    await shoot(`record-from-record-${theme}`)
    await before.getByTestId('decided-before-again').click()
    await expect(open.getByTestId('decided-before')).toHaveCount(0)
    // A plan written without options: its recommendation is said once, with one short button to use it.
    await expect(open.getByTestId('decision-recommends')).toContainText('Flow recommends round half up')
    await expect(open.getByTestId('decision-options').getByRole('button')).toHaveText(['Use Flow’s recommendation'])
    // One click opens the history.
    await items.first().click()
    await expect(page.getByTestId('history-sheet').getByTestId('history-step')).toContainText('Empty states for lists')
    await page.keyboard.press('Escape')

    // New card, once there is a description.
    await page.getByTestId('nav-build').click()
    await page.getByTestId('new').click()
    const dialog = page.getByTestId('new-card')
    await expect(dialog.getByTestId('from-record')).toHaveCount(0)
    await dialog.locator('textarea').fill('Show an empty state on the invoices page')
    await expect(dialog.getByTestId('from-record-item').first()).toContainText('Chose ‘A line and the first action’')
    await page.waitForTimeout(200)
    await screenshot(page, join(shots, `record-new-card-from-record-${theme}.png`))
    // Nothing when nothing fits: no filler.
    await dialog.locator('textarea').fill('Rate limit the login endpoint')
    await page.waitForTimeout(900)
    await expect(dialog.getByTestId('from-record')).toHaveCount(0)
    await dialog.locator('textarea').fill('')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a review card's Findings: one row per problem, the tidy-ups folded at the end`, async () => {
    await setTheme(theme)
    await openCard('review', 'Fix average')
    // Comments is there while the comment you decided waits for the rest, saying so.
    await expect(page.locator('.tabs .tab')).toHaveText([/^Chat/, /^Behavior/, /^Findings/, /^How it’s built/, /^Comments/])
    // No count line here either: the Next panel says what is left and the tab counts it.
    await expect(page.getByTestId('record-summary')).toHaveCount(0)
    await expect(page.getByTestId('next-says')).toHaveText(/^Your review so far: 1 comment · \d+ to go\.$/)
    await tab('decisions').click()
    const view = page.getByTestId('decisions-view')
    // Never headed by the question a finding threatens (QA 2026-12-13): what needs you first, then what you decided,
    // folded; the tidy-ups are a fold at the end.
    await expect(view.getByTestId('findings-list')).toBeVisible()
    await expect(view.locator('h2')).toHaveCount(0)
    await expect(view.getByTestId('findings-needs-label')).toHaveText(/^Needs you · \d+$/)
    await expect(view.getByTestId('findings-comments-toggle')).toHaveText('Your comments · 1')
    await expect(view.getByTestId('findings-comments').getByTestId('finding-row')).toHaveCount(0)
    await expect(view.getByTestId('tidy-toggle')).toContainText('Tidy-ups · 2')
    await page.waitForTimeout(300)
    expect(await overflow(page)).toEqual([])
    await shoot(`record-review-decisions-${theme}`)
    // Its proof is on Behaviour, the evidence page.
    await tab('read').click()
    await expect(page.getByTestId('read').getByTestId('evidence-page')).toBeVisible()
    await shoot(`record-review-proof-${theme}`)
  })
}

test('a finding’s thread opens from Ask; Comment on it records its one decision, and Edit or Undo replaces it', async () => {
  await setTheme('light')
  await openCard('review', 'Fix average')
  await tab('decisions').click()
  const key = await page.getByTestId('finding-row').filter({ has: page.getByTestId('finding-act') }).first().getAttribute('data-entity')
  const row = page.locator(`[data-testid=finding-row][data-entity="${key}"]`)
  await row.getByTestId('finding-ask').click()
  const thread = row.getByTestId('thread')
  await thread.getByRole('button', { name: 'Is this real?' }).click()
  await expect(thread.getByTestId('answer').last()).not.toBeEmpty({ timeout: 10_000 })
  // Its one decision is the row's: Comment on it, then Comment in the short field it opens (nothing more to say); the
  // row moves to Your comments, where it opens with Flow's suggested words to edit.
  await row.getByTestId('finding-comment').click()
  await row.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('findings-comments-toggle')).toHaveText(/^Your comments · \d+$/)
  await page.getByTestId('findings-comments-toggle').click()
  await expect(row).toHaveAttribute('data-state', 'comment')
  await row.getByTestId('finding-open').click()
  await row.getByTestId('finding-edit').click()
  await row.locator('[data-testid=finding-decided] textarea').fill('Worth asking whether empty lists ever reach it')
  await row.getByTestId('finding-keep').click()
  await expect(row.getByTestId('finding-your-comment')).toHaveText('Worth asking whether empty lists ever reach it')
  await page.waitForTimeout(200)
  await screenshot(page, join(shots, 'record-thread-decide-light.png'))
  // Undo puts it back in Needs you; then Drop it: still one decision for the finding, folded away under Dropped.
  await row.getByTestId('finding-undo').click()
  await expect(row).toHaveAttribute('data-state', 'open')
  await expect(page.getByTestId('findings-needs').locator(`[data-entity="${key}"]`)).toHaveCount(1)
  await row.getByTestId('finding-drop').click()
  await row.getByTestId('finding-choose-go').click()
  await expect(page.getByTestId('findings-dropped-toggle')).toHaveText('Dropped · 1')
  await page.getByTestId('findings-dropped-toggle').click()
  await expect(row).toHaveAttribute('data-state', 'drop')
})

/** The Decisions view's record, opened from its one line (already open when the view was sent to one of its rows). */
async function openRecord() {
  const line = page.getByTestId('decisions-record-line')
  await expect(line).toBeVisible()
  if ((await line.getAttribute('aria-expanded')) !== 'true') await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
}

test('Record a decision closes the chat and keeps the quote; it shows in Decisions', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  await tab('conversation').click()
  // Nothing settled in the chat yet: the decision in the person's own words, which flow structures to confirm.
  // No standing button under the chat: on demand, Record a decision is in ⌘K.
  await expect(page.getByTestId('record-decision-open')).toBeHidden()
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-item').filter({ hasText: 'Record a decision' }).click()
  await page.getByTestId('record-say').fill('Only the admin who asked gets the export email, because other admins did not ask for the data')
  await page.getByTestId('record-say-submit').click()
  const proposal = page.getByTestId('record-proposal')
  await expect(proposal.getByTestId('record-proposal-main')).toHaveText('Only the admin who asked gets the export email')
  await proposal.getByTestId('record-proposal-accept').click()
  // Flow checks it against earlier decisions before keeping it, which takes a moment.
  await expect(proposal.getByTestId('decision-checking')).toHaveText('Checking it against earlier decisions…')
  await expect(page.getByTestId('record-decision-done')).toHaveText('Recorded: Only the admin who asked gets the export email')
  await tab('decisions').click()
  // Nothing wrong with it, it is on the record, its one line opened (0.5.1).
  await openRecord()
  await expect(page.getByTestId('decision').filter({ hasText: 'Only the admin who asked' })).toBeVisible()
})

test('a decision that conflicts with an earlier card stops this one, and is settled by accepting the change', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  // The engine's needs-you item for a conflict (docs/shapes-record.md), laid over the demo card.
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { task: (n: string) => Promise<Record<string, unknown>> } }).__flowFixtures
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
      const rec = s.record as { decisions?: { id: string; supersedes?: string }[] } | undefined
      const settled = rec?.decisions?.some((d) => d.supersedes === 'plan:Q2#2' || d.supersedes === 'org-invites/discuss:D1')
      if (n !== 'members-csv' || settled) return s
      return { ...s, needs_you: [{ code: 'decision_conflict', title: 'A decision conflicts with an earlier one', label: 'Settle it', detail: null, action: 'decisions',
        items: [{ key: 'plan:Q2#2', label: "24 hours conflicts with '7 days, for every emailed link' (decided 2026-12-03, card 'Org invites')", with: 'org-invites/discuss:D1',
          why: 'Both set how long an emailed link works.' }], decisions: ['plan:Q2#2'] }] }
    }
  })
  await page.getByTestId('back').click()
  await openCard('build', 'Export members as CSV')
  // The Next panel says it and opens Decisions at that decision (design.md section 24).
  const next = page.getByTestId('next')
  await expect(next.getByTestId('next-says')).toHaveText('A decision goes against one made before.')
  await next.getByTestId('primary').click()
  await expect(page.getByTestId('decisions-view')).toBeVisible()
  const d = page.locator('[data-entity="plan:Q2#2"]')
  await expect(d).toBeInViewport()
  await d.getByTestId('conflict-settle').click()
  // The earlier decision is another card's: accept this card's change, or record what holds now instead.
  const accept = d.getByTestId('accept-change')
  await expect(accept).toContainText('This change replaces what ‘Org invites’ decided: 24 hours instead of 7 days, for every emailed link.')
  await accept.getByTestId('conflict-record').click()
  // What holds now, in the person's own words; Edit fields opens the fields, filled from the decision it settles.
  await expect(d.getByTestId('record-say-form')).toContainText('Settle it: say what holds now instead of “24 hours”')
  await d.getByTestId('record-say-fields').click()
  const form = d.getByTestId('record-decision-form')
  await expect(form.getByTestId('decision-question')).toHaveValue('How long should a download link last?')
  await expect(form.getByTestId('decision-chosen')).toHaveValue('24 hours')
  await form.getByRole('button', { name: 'Cancel' }).click()
  await d.getByTestId('conflict-settle').click()
  await d.getByTestId('accept-change-go').click()
  await expect(page.getByTestId('next')).not.toHaveAttribute('data-state', 'needs_you', { timeout: 5000 })
  // The card stays on Decisions, where the conflict was settled.
  await expect(page.getByTestId('decisions-view')).toBeVisible()
  await expect(page.getByTestId('decision-conflict')).toHaveCount(0)
  await expect(page.getByTestId('next')).not.toContainText('conflict')
})

test('a card still planning derives its record: open plan questions are decisions, criteria are behaviours', async () => {
  await setTheme('light')
  await openCard('build', 'Add retries to webhook delivery')
  await expect(tab('decisions')).toBeVisible()
  // Its criteria are the behaviours Behaviour lists; nothing is built to prove yet, so it shows no proof at all.
  await expect(tab('evidence')).toHaveCount(0)
  await tab('behaviour').click()
  await expect(page.getByTestId('intended')).toBeVisible()
  for (const none of ['row-proof', 'evidence-item', 'closing-folds', 'tests-fold']) await expect(page.getByTestId(none), none).toHaveCount(0)
  // The head row's Plan opens the plan document beside the card.
  await page.getByTestId('head-row').getByTestId('read-plan').click()
  await expect(page.getByTestId('plan-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('a long answer wraps inside its card at any width, light and dark; an answer in your own words, on a built change, is the decision', async () => {
  await openCard('build', 'Export members as CSV')
  await tab('decisions').click()
  const open = page.getByTestId('decision-open')
  const long = open.getByTestId('decision-option').filter({ hasText: /for anything larger/ })
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    for (const width of [1100, 720]) {
      await size(width, 860)
      await long.scrollIntoViewIfNeeded()
      // It wraps onto more lines inside the card instead of running past its right edge.
      const [b, card] = [await long.boundingBox(), await open.boundingBox()]
      expect(b!.height, `${theme} at ${width}`).toBeGreaterThan(36)
      expect(b!.x + b!.width, `${theme} at ${width}`).toBeLessThanOrEqual(card!.x + card!.width)
      expect(await overflow(page), `${theme} at ${width}`).toEqual([])
    }
  }
  await size(1100, 860)
  await setTheme('light')
  // Your own answer opens a small field: Shift+Enter starts a new line, Enter gives it. The plan is
  // approved and its chat closed, so the answer is recorded and the card stays on Decisions.
  await open.getByTestId('decision-own').click()
  const field = open.getByTestId('decision-own-text')
  await expect(field).toBeFocused()
  await expect(open.getByTestId('decision-own-send')).toBeDisabled()
  await field.pressSequentially('A link that expires after a day')
  await field.press('Shift+Enter')
  await field.pressSequentially('and nothing attached')
  await expect(field).toHaveValue('A link that expires after a day\nand nothing attached')
  expect(await overflow(page)).toEqual([])
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  await expect(page.getByTestId('decisions-view')).toBeVisible()
  await expect(page.getByTestId('user-message')).toHaveCount(0)
  await openRecord()
  await expect(page.getByTestId('decision').filter({ hasText: 'A link that expires after a day' })).toBeVisible()
})

test('Use this answers the plan question with the earlier choice, citing it', async () => {
  await setTheme('light')
  await openCard('build', 'Show an empty state on the invoices page')
  await page.getByTestId('decisions-open').getByTestId('decided-before-use').click()
  // The answer goes to the plan's conversation, naming where it was decided before.
  await expect(page.getByTestId('user-message').last()).toContainText(/^Answered: Round\?round half up, as decided before on ‘Round totals on the invoices page’ because accountants check/)
})
