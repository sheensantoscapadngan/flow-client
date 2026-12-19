// The living record (design.md section 19): a card's header summary, its Decisions view, each Behaviour row's proof (the
// Evidence tab's, before it joined Behaviour on 2026-12-18), the chips in Behaviour rows, "Record a decision" closing a conversation, and the Record page. Each view is saved in light and dark
// to docs/ux/record-*.png, and nothing may cross its box.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-record-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The old Behaviour view's rows, proof and history, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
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

/** A behaviour's row on Behaviour, and its proof once it is open. */
const itemOf = (id: string) => page.getByTestId('behaviour-item').filter({ has: page.locator(`[data-testid="criterion"][data-behaviour-id="${id}"]`) })
const proofOf = (id: string) => page.locator(`[data-testid="row-proof"][data-entity-proof="${id}"]`)

/** Behaviour's folds over its rows: "+N more" among the rows that need the person, and the proven rows. */
async function openFolds() {
  const list = page.getByTestId('what-it-does')
  await expect(list.locator('[data-testid=behaviour-item], [data-testid=proven-fold]').first()).toBeVisible()
  if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
  const proven = list.locator('[data-testid="proven-fold"][aria-expanded="false"]')
  if (await proven.count()) await proven.click()
}

/** Opens a behaviour's row at its proof. */
async function openRow(id: string) {
  if (!(await itemOf(id).count())) await openFolds()
  const open = itemOf(id).getByTestId('behaviour-open')
  if ((await open.getAttribute('aria-expanded')) !== 'true') await open.click()
  await expect(proofOf(id)).toBeVisible()
  return proofOf(id)
}

/** Every row open, each with its proof: what the Evidence tab listed. */
async function openAllRows() {
  await openFolds()
  const closed = page.getByTestId('what-it-does').locator('[data-testid="behaviour-open"][aria-expanded="false"]')
  while (await closed.count()) await closed.first().click()
}

/** A line of proof opened to what it saw, its media and what it sent. */
async function openLine(item: Locator) {
  if ((await item.getAttribute('data-open')) === 'false') await item.getByTestId('evidence-item-toggle').click()
  await expect(item.getByTestId('evidence-item-body')).toBeVisible()
}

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
  await page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 860)
}

// One tab holds the behaviours and their proof since the Evidence tab joined Behaviour (2026-12-18): there is no second
// list to agree with. What is left to agree is the count: the tab's progress counts each row once, the project's own
// checks once and each piece of proof tied to no behaviour once, and nothing else.
test('every change counts its behaviours one way: Behaviour’s progress counts each row, the code checks and each untied proof once', async () => {
  await setTheme('light')
  let checked = 0
  for (const board of ['build', 'review'] as const) {
    await page.getByTestId(`nav-${board}`).click()
    const n = await page.getByTestId('tile').count()
    for (let i = 0; i < n; i++) {
      await page.getByTestId(`nav-${board}`).click()
      const tile = page.getByTestId('tile').nth(i)
      const title = (await tile.locator('.tile-title').textContent())?.trim()
      await tile.locator('.tile-title').click()
      await expect(page.getByTestId('head-row')).toBeVisible()
      const id = board === 'build' ? 'behaviour' : 'read'
      if (!(await tab(id).count())) continue
      await tab(id).click()
      const list = page.getByTestId('what-it-does')
      await expect(list.or(page.getByTestId('intended')).or(page.getByTestId('run-gate')).first()).toBeVisible({ timeout: 10_000 })
      if (!(await list.count())) continue
      const progress = page.locator('[data-testid=read-bar][data-tab=behaviour] [data-testid=read-progress]')
      if (!(await progress.count())) continue
      if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
      if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
      const untied = page.getByTestId('evidence-untied')
      if ((await untied.count()) && (await untied.getAttribute('data-open')) === null) await untied.getByTestId('evidence-untied-toggle').click()
      const keys = await page.getByTestId('behaviour').locator('[data-read-key]').evaluateAll((els) => els.map((e) => e.getAttribute('data-read-key')!))
      const text = (await progress.textContent()) ?? ''
      const total = Number((/All (\d+) read/.exec(text) ?? /\d+ of (\d+) read/.exec(text))?.[1])
      // Each read item shows once, and they are all the progress counts.
      expect(new Set(keys).size, `${board}: ${title}`).toBe(keys.length)
      expect(keys.length, `${board}: ${title}`).toBe(total)
      // One row per behaviour, each read once (`b:`), whether the record holds it or only the walkthrough gives it.
      await expect(page.getByTestId('behaviour-item'), `${board}: ${title}`).toHaveCount(keys.filter((k) => k.startsWith('b:')).length)
      checked++
    }
  }
  expect(checked).toBeGreaterThan(0)
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a build change's header counts nothing; what needs the person opens its view from the Next panel`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // No count line (design.md section 24): the tabs in their order, a count only where something needs the person.
    // The Chat first, the tab a card opens on while Flow works on it; How it's built last (2026-12-14); no Activity tab
    // and no Evidence tab, its proof on Behaviour (2026-12-18).
    await expect(page.getByTestId('record-summary')).toHaveCount(0)
    await expect(page.locator('.tabs .tab')).toHaveText([/^Chat/, /^Behaviour/, /^Decisions/, /^How it’s built/])
    const notes = page.getByTestId('next').getByTestId('next-note')
    // Only what was seen running proves: A8 (no proof) and R2 (only a code check) are not proven.
    await notes.filter({ hasText: "2 behaviours aren't proven yet" }).click()
    // Behaviour, at the first row that is not proven.
    await expect(tab('behaviour')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('behaviour')).toBeVisible()
    await expect(page.locator('[data-testid=behaviour] [data-entity="A8"][data-focused="true"]').first()).toBeVisible()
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

  test(`${theme}: each Behaviour row holds its proof, marks what is stale and leads with the gaps`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // The Evidence tab's view is each row's own proof on Behaviour (2026-12-18), every row open here.
    await tab('behaviour').click()
    const view = page.getByTestId('behaviours')
    // The rows that need the person lead (the gaps); the proven ones follow, folded.
    await expect(view.getByTestId('behaviour-item').first().getByTestId('evidence-chip')).not.toHaveText('Proven')
    await expect(view.getByTestId('proven-fold')).toHaveText('8 more, proven · 8 unread')
    await openAllRows()
    // No count line and no headings by question (QA 2026-12-13): each behaviour says where it stands.
    await expect(page.getByTestId('evidence-summary')).toHaveCount(0)
    await expect(view.locator('h3')).toHaveCount(0)
    // A test current and holding proves a row, whatever code check beside it the code outran (A6, R5); one only read
    // in the code (R2) is never proven, nor out of date: it was never seen running.
    await expect(view.locator('[data-testid=row-proof][data-state=proven]')).toHaveCount(7)
    await expect(view.locator('[data-testid=row-proof][data-state=stale]')).toHaveCount(1)
    await expect(proofOf('R2')).toHaveAttribute('data-state', 'unproven')
    const rules = proofOf('A8')
    await expect(rules).toHaveAttribute('data-state', 'unproven')
    // The state chip says it is not proven; the title does not say it again.
    await expect(itemOf('A8').getByTestId('criterion')).toContainText('stop working after 24 hours.')
    await expect(itemOf('A8')).not.toContainText('Not proven:')
    await expect(rules.getByTestId('prove-it')).toBeVisible()
    // What it changes underneath is in its row, by what it is (the API's endpoint, the table): never a count by kind,
    // and never the engine's "route" (QA fresh P7).
    await expect(itemOf('A1').getByTestId('behaviour-detail')).toContainText('POST /api/members/export')
    await expect(page.getByTestId('behaviour').getByText(/schema change|change underneath|\broute\b/)).toHaveCount(0)
    // Each piece of proof opened to what it showed.
    const closedLines = view.locator('[data-testid=evidence-item-toggle][aria-expanded="false"]')
    while (await closedLines.count()) await closedLines.first().click()
    // Each piece of proof shows once, under the first behaviour it proves; the others name it on one line.
    const ids = await view.getByTestId('evidence-item').evaluateAll((els) => els.map((e) => e.textContent))
    expect(new Set(ids).size).toBe(ids.length)
    await expect(view.getByTestId('evidence-also-line').first()).toContainText('Also shown by:')
    // One freshness state: out of date proof does not also say it holds.
    const stale = view.getByTestId('evidence-item').filter({ has: page.getByTestId('stale') })
    await expect(stale.first()).toBeVisible()
    for (const t of await stale.allTextContents()) expect(t).not.toMatch(/holds/i)
    // A video shows its first frame.
    // Decoding the first frame is the browser's own media work: under a full suite's load it takes longer than a click.
    await expect(view.getByTestId('evidence-video').first()).toHaveAttribute('data-frame', 'true', { timeout: 15_000 })
    // A screenshot of one colour shows nothing and is left out; "Also shown by" names only what you can watch, a test
    // or what you saw.
    await expect(view.getByTestId('shot').first()).toBeVisible()
    await expect(view.getByTestId('evidence-item').filter({ hasText: 'A second export while one runs is refused' }).getByTestId('shot')).toHaveCount(0)
    for (const k of await view.getByTestId('evidence-also-name').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind'))))
      expect(['scenario', 'observation']).toContain(k)
    // A check of the code is a line under the behaviour, not a row named after a walkthrough part.
    await expect(view.locator('[data-testid=evidence-item][data-kind=codex]')).toHaveCount(0)
    // Never by the walkthrough part it read; out of date, it is the row's one line instead.
    for (const t of await view.getByTestId('also-checked').allTextContents()) expect(t).not.toContain('‘Rules’')
    await expect(view.getByTestId('prove-stays').first()).toHaveText(/^The code changed after it was checked\./)
    await shoot(`record-proof-${theme}`)
  })

  // An API test has no screen to picture: what Flow sent and what came back is its proof, in the row of the behaviour
  // it proves on Behaviour (where the Evidence tab's was, 2026-12-18), never nothing.
  test(`${theme}: an API test shows what Flow sent and what came back, where a UI test shows screenshots`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await tab('behaviour').click()
    const a7proof = await openRow('A7')
    const item = a7proof.getByTestId('evidence-item').filter({ hasText: 'A second export while one runs is refused' })
    await openLine(item)
    const sent = item.getByTestId('evidence-item-body').locator(':scope > [data-testid=exchanges] [data-testid=exchange]')
    // The first two, the method and path on each head and its status at the end; the rest when asked.
    await expect(sent.getByTestId('exchange-status')).toHaveText(['202', '409'])
    await expect(sent.getByTestId('exchange-line')).toHaveText(['/api/members/export', '/api/members/export'])
    await expect(sent.nth(1)).toContainText('POST')
    await expect(sent.nth(1)).toContainText('Request')
    await expect(sent.nth(1)).toContainText('{ "include_deactivated": false }')
    await expect(sent.nth(1)).toContainText('HTTP/1.1 409 Conflict')
    await expect(sent.nth(1)).toContainText('An export is already running for this organisation')
    const more = item.getByTestId('evidence-item-body').locator(':scope > [data-testid=exchanges] [data-testid=exchanges-more]')
    await expect(more).toHaveText('Show 1 more request')
    await more.click()
    await expect(sent.getByTestId('exchange-status')).toHaveText(['202', '409', '200'])
    await expect(sent.nth(2).getByTestId('exchange-line')).toHaveText('/api/exports/exp_8f2k')
    await expect(sent.nth(2)).toContainText('"status": "ready"')
    // Credentials never show.
    await expect(item).not.toContainText(/Bearer (?!<hidden>)/)
    // Narrow, the request stacks over its response and the code scrolls inside its box, never the page.
    await size(720, 860)
    await item.scrollIntoViewIfNeeded()
    expect(await overflow(page)).toEqual([])
    await size(1100, 1600)
    await item.scrollIntoViewIfNeeded()
    expect(await overflow(page)).toEqual([])
    await item.screenshot({ path: join(shots, `record-exchanges-${theme}.png`), animations: 'disabled' })
    await size(1100, 860)

    // The row it proves: its proof right under its before and now (issue 29), the test with its result and what it sent;
    // nothing said twice up front.
    const a7 = itemOf('A7')
    const detail = a7.getByTestId('behaviour-detail')
    await expect(detail.locator(':scope > [data-testid="exchanges"]')).toHaveCount(0)
    // It holds: its line names its kind alone, its result only where that is news (never the engine's "holds").
    await expect(item.getByTestId('evidence-meta')).toHaveText('Test')
    await expect(item.getByTestId('evidence-result')).toHaveCount(0)
    await expect(item).toContainText('An export is already running for this organisation')
    await size(1100, 2400)
    await a7.scrollIntoViewIfNeeded()
    await a7.screenshot({ path: join(shots, `behaviour-exchanges-${theme}.png`), animations: 'disabled' })
    await size(1100, 860)

    // On a review too, a command shows what it printed, with its exit code.
    await openCard('review', 'Rewrite the onboarding emails')
    await tab('read').click()
    const t2 = (await openRow('T2')).getByTestId('evidence-item').filter({ hasText: 'already invited their team' })
    await openLine(t2)
    const t2sent = t2.getByTestId('evidence-item-body').locator(':scope > [data-testid=exchanges]')
    await expect(t2sent.getByTestId('exchange-status')).toHaveText(['201', '0'])
    const ran = t2sent.locator('[data-testid="exchange"][data-kind="cli"]')
    await expect(ran.getByTestId('exchange-line')).toHaveText('npm run jobs:run -- onboarding-day-1 --user flow-test-owner@example.com')
    await expect(ran).toContainText('Output')
    await expect(ran).toContainText('skipped "Invite your team"')
    await expect(t2sent.getByTestId('exchanges-more')).toHaveText('Show 2 more requests')
  })

  test(`${theme}: each behaviour row carries its evidence chip, and no decision chip`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await tab('behaviour').click()
    const view = page.getByTestId('behaviour')
    await expect(view).toBeVisible()
    const chips = view.getByTestId('row-chips')
    await expect(chips.first()).toBeVisible()
    await view.getByTestId('what-it-does').getByTestId('show-more').click()
    await expect(view.locator('[data-state="unproven"]').first().getByTestId('evidence-chip')).toHaveText('Not proven')
    // Decisions live on Decisions (QA fresh P4).
    await expect(view.getByTestId('decision-chip')).toHaveCount(0)
    const rules = view.getByTestId('what-it-does')
    await rules.scrollIntoViewIfNeeded()
    await page.waitForTimeout(300)
    expect(await overflow(page)).toEqual([])
    await rules.screenshot({ path: join(shots, `record-chips-${theme}.png`), animations: 'disabled' })
    // A chip opens its row at what proves it, in place: never another tab (issue 29).
    const item = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-testid="row-chips"][data-state="unproven"]') }).first()
    await item.getByTestId('evidence-chip').first().click()
    await expect(page.getByTestId('tab-behaviour')).toHaveAttribute('aria-current', 'page')
    await expect(item).toHaveAttribute('data-open', '')
    await expect(item.getByTestId('behaviour-detail')).toBeVisible()
    await item.getByTestId('behaviour-open').click()
  })


  test(`${theme}: a behaviour's history runs across cards, oldest first, with how each card took it on`, async () => {
    await setTheme(theme)
    // From the behaviour that changed it (no Record page since design.md section 24).
    await openCard('build', 'Export members as CSV')
    await tab('behaviour').click()
    await page.getByTestId('what-it-does').getByTestId('show-more').click()
    await page.locator('[data-testid=lineage-chip][aria-label="Changes an earlier behaviour"]').first().click()
    const hit = page.getByTestId('history-sheet')
    const steps = hit.getByTestId('history-step')
    await expect(steps).toHaveCount(2)
    await expect(steps.nth(0)).toContainText('Org invites')
    await expect(steps.nth(0).getByTestId('history-pr')).toHaveText('#3')
    await expect(steps.nth(0).getByTestId('history-change')).toContainText('Invite links never expired.')
    await expect(hit.getByTestId('history-link')).toContainText('Changed by ‘Export members as CSV’ · Member lists are personal data')
    await expect(steps.nth(1)).toContainText('A download link stops working after 24 hours.')
    await expect(steps.nth(0).getByTestId('history-decision').first()).toContainText('Should invites expire?')
    // One question line per answer: what it says now, and what it said before.
    await expect(steps.nth(0).getByTestId('history-decision').first()).toContainText('Before: invites never expire. Changed because people open emails late')
    const later = steps.nth(1).getByTestId('history-decision')
    await expect(later).toHaveCount(1)
    await expect(later.getByTestId('history-answer')).toHaveText(['Now: 24 hours, because member lists hold personal data', 'Was: 7 days, as for invoices'])
    await shoot(`record-history-${theme}`)
    await page.keyboard.press('Escape')
  })

  test(`${theme}: a behaviour that changes an earlier card's says so on its row, and opens its history`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await tab('behaviour').click()
    await page.getByTestId('what-it-does').getByTestId('show-more').click()
    const chip = page.locator('[data-testid=lineage-chip][aria-label="Changes an earlier behaviour"]').first()
    // In words on the row, never a clock alone (QA fresh P5).
    await expect(chip).toHaveText('History')
    await chip.scrollIntoViewIfNeeded()
    await chip.click()
    const sheet = page.getByTestId('history-sheet')
    await expect(sheet.getByTestId('history-step')).toHaveCount(2)
    await expect(sheet.locator('[data-testid=history-step][data-current=true]')).toContainText('24 hours')
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, `record-lineage-${theme}.png`), animations: 'disabled' })
    // A layer opened to read: Esc closes it and focus is back on the chip; so does a click on the page beside it.
    await expect(sheet).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(chip).toBeFocused()
    await chip.click()
    await expect(sheet).toBeVisible()
    await page.getByTestId('head-row').click({ position: { x: 4, y: 4 } })
    await expect(sheet).toHaveCount(0)
  })

  test(`${theme}: the history plays a step's video, as a row's proof does`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await tab('behaviour').click()
    // It continues an earlier behaviour on a proven row: those are folded after the rows that need the person.
    await openFolds()
    const chip = page.locator('[data-testid=lineage-chip][aria-label="Continues an earlier behaviour"]').first()
    await chip.scrollIntoViewIfNeeded()
    await chip.click()
    const sheet = page.getByTestId('history-sheet')
    // The video's first frame, with its length, beside the screenshots.
    const video = sheet.getByTestId('history-media').getByTestId('evidence-video').first()
    await expect(video).toHaveAttribute('data-frame', 'true', { timeout: 15_000 })
    await expect(sheet.getByTestId('history-shot').first()).toBeVisible()
    await video.scrollIntoViewIfNeeded()
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(shots, `record-history-video-${theme}.png`), animations: 'disabled' })
    // A click plays it over the window; Esc closes that first, then the history.
    await video.click()
    const playing = page.getByTestId('media-viewer').getByTestId('viewer-video')
    await expect(playing).toBeVisible()
    await expect.poll(() => playing.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('media-viewer')).toHaveCount(0)
    await expect(sheet).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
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
    await page.screenshot({ path: join(shots, `record-new-card-from-record-${theme}.png`), animations: 'disabled' })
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
    await expect(page.locator('.tabs .tab')).toHaveText([/^Chat/, /^Behaviour/, /^Findings/, /^How it’s built/])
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
    // Its proof is on Behaviour (the Evidence tab joined it, 2026-12-18).
    await tab('read').click()
    await expect(page.getByTestId('read').getByTestId('behaviour')).toBeVisible()
    await expect(page.getByTestId('read').getByTestId('tests-fold')).toBeVisible()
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
  await page.screenshot({ path: join(shots, 'record-thread-decide-light.png'), animations: 'disabled' })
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

test('Add what you saw records an observation for a behaviour', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  await tab('behaviour').click()
  await page.getByTestId('add-observation').click()
  const form = page.getByTestId('observation-form')
  // Picked by hand here (Edit fields); agentic-record.spec has flow working it out.
  await form.getByTestId('observation-edit').click()
  await form.getByTestId('observation-behaviour').selectOption({ label: 'A download link stops working after 24 hours.' })
  await form.getByTestId('observation-text').fill('Opened a day-old link: it said the link had expired.')
  await form.getByTestId('observation-save').click()
  await expect(form).toHaveCount(0)
  const a8 = await openRow('A8')
  await expect(a8).toHaveAttribute('data-state', 'proven')
  const saw = a8.getByTestId('evidence-item').filter({ hasText: 'You saw' })
  await openLine(saw)
  await expect(saw).toContainText('Opened a day-old link')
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
  // ⋯ Read the plan opens the plan document beside the card.
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByTestId('read-plan').click()
  await expect(page.getByTestId('plan-sheet')).toBeVisible()
  await page.keyboard.press('Escape')
})

test('Prove it says plainly when the rerun cannot start', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  // The engine's error when every slot is taken, for the next test run.
  await app.evaluate(() => {
    const f = (globalThis as unknown as { __flowFixtures: { action: (...a: unknown[]) => Promise<unknown> } }).__flowFixtures
    const action = f.action.bind(f)
    f.action = async (...a: unknown[]) => {
      if (a[1] === 'test') {
        f.action = action
        throw new Error('cannot rerun T1: flow stack could not start a slot. If every slot is in use, free one')
      }
      return action(...a)
    }
  })
  await tab('behaviour').click()
  const row = await openRow('A7')
  await row.getByTestId('prove-it').click()
  // Said in plain words, with Try again beside it (a failed click always offers it).
  await expect(page.getByTestId('toast')).toContainText("Couldn't test it again: every app slot is in use. Stop another change's app, then try again.")
  await expect(page.getByTestId('toast')).toContainText('Try again')
  await expect(page.getByTestId('proving')).toHaveCount(0)
  await expect(row.getByTestId('prove-it')).toBeEnabled()
})

test('Prove it says what it reruns, runs on its row, and the row says once what is still out of date', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  await tab('behaviour').click()
  const a7 = await openRow('A7')
  await expect(a7).toHaveAttribute('data-state', 'stale')
  // The button says what it reruns; the row says once, plainly, what went out of date, with Check again beside it:
  // no walkthrough part named, nothing said twice.
  await expect(a7.getByTestId('prove-it')).toHaveText('Test again')
  await expect(a7.getByTestId('prove-stays')).toHaveText('The code changed after it was checked.Check again')
  await expect(a7.getByTestId('also-checked')).toHaveCount(0)
  // Only a code check stands behind R2: nothing to test again, and Check again redoes the check.
  const r2 = await openRow('R2')
  await expect(r2.getByTestId('prove-it')).toHaveCount(0)
  await expect(r2.getByTestId('prove-stays')).toHaveText('The code changed after it was checked.Check again')
  await expect(r2.getByTestId('check-again')).toBeVisible()
  await a7.getByTestId('prove-it').click()
  // Running on that row only; the other Prove it buttons can still be asked, and would wait their turn.
  await expect(a7.getByTestId('proving')).toHaveText('Testing it again…')
  await expect(page.getByTestId('proving')).toHaveCount(1)
  for (const b of await page.getByTestId('prove-it').all()) await expect(b).toBeEnabled()
  await expect(a7.getByTestId('proving')).toHaveCount(0, { timeout: 10_000 })
  // Its test is current again, so it is proven: only what was seen running proves, and a code check the code outran
  // casts no doubt. The row still names the code check that is out of date.
  await expect(a7.locator('[data-testid=evidence-item][data-fresh=true]').filter({ hasText: 'A second export while one runs is refused' })).toBeVisible()
  await expect(a7).toHaveAttribute('data-state', 'proven')
  await expect(a7.getByTestId('prove-stays')).toHaveText(/^The code changed after it was checked\./)
  // A8 was proven by what you saw, above.
  await openAllRows()
  await expect(page.locator('[data-testid=row-proof][data-state=proven]')).toHaveCount(9)
})

test('a long answer wraps inside its card at any width, light and dark; an answer in your own words goes to the plan', async () => {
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
  // Your own answer opens a small field: Shift+Enter starts a new line, Enter sends it to the plan's conversation.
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
  await expect(page.getByTestId('user-message').last()).toContainText('A link that expires after a day')
})

test('Use this answers the plan question with the earlier choice, citing it', async () => {
  await setTheme('light')
  await openCard('build', 'Show an empty state on the invoices page')
  await page.getByTestId('decisions-open').getByTestId('decided-before-use').click()
  // The answer goes to the plan's conversation, naming where it was decided before.
  await expect(page.getByTestId('user-message').last()).toContainText(/^Answered: Round\?round half up, as decided before on ‘Round totals on the invoices page’ because accountants check/)
})
