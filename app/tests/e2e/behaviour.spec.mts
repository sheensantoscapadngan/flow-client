// The Behaviour view (design.md sections 17 and 18, A14): a build card before and after the build (the first screen,
// a behaviour opened, the reference), a review card's Overview before and after Flow's reading, the contract
// components, and asking about any row. Each state is saved in
// light and dark to docs/ux/behaviour-*.png, and nothing may cross its box.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { facetsWithinTwoClicks } from '../helpers/facets.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-behaviour-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    // The old Behaviour view, which records from an engine before 0.5.0 (no evidence page) still get.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_OLD_VIEW: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  if (process.env.DEBUG_CONSOLE) page.on('console', (m) => m.type() === 'error' && console.log('console:', m.text().slice(0, 400)))
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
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
  // The title, not the head row: over the chat the head row is not there.
  await expect(page.getByTestId('change-title')).toBeVisible()
}

/** Elements that stick out of the view's boxes, and the page scrolling sideways. Measured once the transitions in
 * flight end: a row's chevron turning as it opens (rotate-90 over 150 ms) is a 12 px square whose box grows to 17 px
 * mid-turn, so a chevron flush with the view's edge pokes 2.5 px past it until it settles. */
async function overflow(p: Page) {
  await p.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => null))))
  return p.evaluate(() => {
    const bad: string[] = []
    const scrolls = (el: Element) => ['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(el).overflowX)
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 3).join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`
    for (const box of document.querySelectorAll('[data-testid="behaviour"], [data-testid="how-built"], .contract, .rule, .point, .scenario, .screen')) {
      const r = box.getBoundingClientRect()
      if (!r.width) continue
      for (const el of box.querySelectorAll('*')) {
        const e = el.getBoundingClientRect()
        if (!e.width || !e.height || getComputedStyle(el).position === 'fixed' || getComputedStyle(el).position === 'absolute') continue
        let clipped = false
        for (let a = el.parentElement; a && a !== box; a = a.parentElement) if (scrolls(a)) clipped = true
        if (!clipped && (e.right > r.right + 1 || e.left < r.left - 1)) bad.push(`${label(el)} crosses ${label(box)} by ${Math.round(e.right - r.right)}px`)
      }
    }
    // A row's words keep their room: chips wrap under them rather than squeezing them to a word a line.
    for (const st of document.querySelectorAll('[data-testid="behaviour"] [data-statement]')) {
      const w = st.getBoundingClientRect().width
      const row = st.parentElement!.getBoundingClientRect().width
      if (w && row >= 320 && w < 236) bad.push(`${label(st)} is squeezed to ${Math.round(w)}px in a ${Math.round(row)}px row`)
    }
    const content = document.querySelector('.content')
    if (content && content.scrollWidth > content.clientWidth + 1) bad.push(`the page scrolls sideways: ${content.scrollWidth} > ${content.clientWidth}`)
    return [...new Set(bad)].slice(0, 12)
  })
}

/** Every diagram in view drawn, every image loaded. */
async function settled(scope: Locator) {
  await expect(scope.locator('[data-testid="diagram"][aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
  await scope.evaluate(async (el) => {
    for (const img of el.querySelectorAll('img')) {
      img.loading = 'eager'
      if (!img.complete) await new Promise((r) => ((img.onload = r), (img.onerror = r)))
    }
  })
  await page.waitForTimeout(200)
}

/** Opens every fold in scope: each "Show …" row, each behaviour, "+N more" and the proven rows, and the ones they
 * reveal. */
async function openAll(scope: Locator) {
  // The view renders its rows after it reads the walkthrough: wait for them, or there is nothing yet to open.
  await expect(scope.locator('[data-testid="show-row"], [data-testid="behaviour-open"], [data-testid="proven-fold"]').first()).toBeVisible()
  for (let i = 0; i < 120; i++) {
    const closed = scope.locator('[data-testid="show-row"][aria-expanded="false"], [data-testid="behaviour-open"][aria-expanded="false"], [data-testid="show-more"], [data-testid="proven-fold"][aria-expanded="false"]')
    if (!(await closed.count())) return
    await closed.first().click()
  }
}

/** Behaviour's last fold, "Everything the tests captured", opened at one kind (Screens, Videos, Timings …): its panel. */
async function captured(kind: string): Promise<Locator> {
  await page.getByTestId('tab-behaviour').click()
  const fold = page.getByTestId('evidence-captured')
  if ((await fold.getAttribute('data-open')) === null) await fold.getByTestId('captured-toggle').click()
  await fold.getByTestId(`captured-${kind}`).click()
  const panel = fold.getByTestId('captured-panel')
  await expect(panel).toHaveAttribute('data-kind', kind)
  return panel
}

/** The rows folded away, "+N more" and the proven ones, shown: one click each. */
async function openFolds(view: Locator) {
  const list = view.getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
  if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
}

/** The first screen at 1440 x 900, unscrolled: what it is and what it does both end inside it. */
async function firstScreen(view: Locator) {
  await size(1440, 900)
  await page.evaluate(() => {
    for (let a = document.querySelector('[data-testid="behaviour"]')?.parentElement; a; a = a.parentElement) a.scrollTop = 0
  })
  const bottom = await page.evaluate(() => window.innerHeight)
  for (const id of ['headline', 'what-it-does']) {
    const box = (await view.getByTestId(id).boundingBox())!
    expect(box.y + box.height, `${id} ends inside the first screen`).toBeLessThanOrEqual(bottom)
  }
}

/** How it's built, or a part of it, however long: the window grows to hold it for the shot. */
async function shootBuilt(name: string, target?: Locator) {
  const view = page.getByTestId('how-built')
  await settled(view)
  expect(await overflow(page), name).toEqual([])
  const height = await page.evaluate(() => {
    const c = document.querySelector('.content')!
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 16000)
  })
  await size(1100, Math.max(height, 860))
  await settled(view)
  await (target ?? page).screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 860)
}

/** The whole view, however long: the window grows to hold it for the shot. */
async function shoot(name: string, target?: Locator) {
  const view = page.getByTestId('behaviour')
  await settled(view)
  expect(await overflow(page), name).toEqual([])
  const height = await page.evaluate(() => {
    let c = document.querySelector('[data-testid="behaviour"]')!.parentElement!
    while (c.parentElement && c.scrollHeight <= c.clientHeight + 1) c = c.parentElement
    return Math.min(Math.ceil(c.scrollHeight + (window.innerHeight - c.clientHeight)), 16000)
  })
  await size(1100, Math.max(height, 860))
  await settled(view)
  if (!target)
    await page.evaluate(() => {
      for (let a = document.querySelector('[data-testid="behaviour"]')?.parentElement; a; a = a.parentElement) a.scrollTop = 0
    })
  await (target ?? page).screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' })
  await size(1100, 860)
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a build card before the build shows the plan's intended behaviour as one list`, async () => {
    await setTheme(theme)
    await openCard('build', 'Add retries to webhook delivery')
    await page.locator('.tabs .tab').filter({ hasText: /^Behaviour/ }).click()
    const view = page.getByTestId('intended')
    await expect(view).toBeVisible()
    // One list, never headed by the question each criterion answers (QA 2026-12-13); its decisions are Decisions'.
    await expect(view.locator('section > h2')).toHaveText(['What will be true'])
    await expect(view.getByTestId('planned-decisions')).toHaveCount(0)
    await expect(view.getByTestId('criterion').first()).toHaveAttribute('data-status', 'planned')
    await shoot(`behaviour-build-before-${theme}`)
  })

  test(`${theme}: a build card after the build says what it is and what it does, and nothing below it`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // Ready to test: the card opens on Behaviour.
    await expect(page.locator('.tabs .tab.active')).toHaveText(/^Behaviour/)
    const view = page.getByTestId('behaviour')
    await expect(view.getByTestId('headline')).toBeVisible()
    // The first screen: what it is and what it does, in view at 1440 x 900.
    await firstScreen(view)
    await page.screenshot({ path: join(shots, `behaviour-first-screen-${theme}.png`), animations: 'disabled' })
    await size(1100, 860)
    // One job (QA 2026-12-13): what it does is one list and nothing below it (2026-12-14). No How it works, no
    // rules, contracts or cases for existing users of their own, nothing underneath: those are folded into the rows,
    // and what the code touches is How it's built's. Nothing asks the person for anything here either: no approve
    // strip, no Needs you, no proof by kind, no points to raise.
    for (const gone of ['reference', 'ref-works', 'rule-folds', 'rules-in-full', 'kept-rules', 'contracts', 'existing', 'underneath-fold', 'underneath'])
      await expect(view.getByTestId(gone), gone).toHaveCount(0)
    await expect(view.getByText(/^(How it works|The rules|Contracts|What changes for existing users|What changed underneath)$/)).toHaveCount(0)
    await expect(view.getByTestId('section-nav')).toHaveCount(0)
    for (const gone of ['approve-strip', 'can-approve', 'needs-item', 'ref-proof', 'ref-review', 'risks-fold', 'discuss-point'])
      await expect(view.getByTestId(gone), gone).toHaveCount(0)
    // A row is one sentence and one status: no "Seen in", no "Proven · test", no "No test shows this".
    await expect(view.getByText(/^Seen in /)).toHaveCount(0)
    await expect(view.getByText('No test shows this')).toHaveCount(0)
    for (const t of await view.getByTestId('what-it-does').getByTestId('evidence-chip').allInnerTexts()) expect(t).toMatch(/^(Proven|Not proven|Out of date|Fails)$/)
    // The rows that need the person first (2026-12-18): this one is out of date.
    await expect(view.getByTestId('criterion').first()).toHaveAttribute('data-status', /stale|partly|failed|untested/)
    // Folded, a finished card reads in about two screens of 760 (it was 12,400 px, then 3,400).
    const height = (await view.boundingBox())!.height
    expect(height, `folded height ${height}`).toBeLessThan(2.5 * 760)
    await shoot(`behaviour-build-after-${theme}`)
    // One Try it, the top bar's, on every tab (QA fresh P1): none inside Behaviour. It opens the change beside the page.
    await expect(view.getByTestId('try-it')).toHaveCount(0)
    await page.getByTestId('try-it-header').click()
    await expect(page.getByTestId('browser-pane')).toBeVisible()
    // ⌘B, as Try it pressed again, closes it.
    await page.keyboard.press('ControlOrMeta+b')
    await expect(page.getByTestId('browser-split')).toHaveCount(0)
    // Opened, everything is there. File names only in Details by area, on How it's built.
    await openAll(view)
    await expect(view.getByTestId('code-ref').first()).toHaveText('code')
    await expect(view.getByText('The page against the code')).toHaveCount(0)
    // Who can do what is in the row of the rule it is (A6, which R1 restates); a contract's row names it and says who
    // calls it, its request and response a click away on How it's built.
    await expect(view.getByTestId('behaviour-permissions').getByTestId('permissions')).toBeVisible()
    await expect(view.locator('[data-behaviour-id^="permission:"]').first()).toBeAttached()
    await expect(view.getByTestId('behaviour-contract').first()).toContainText('POST /api/members/export')
    await expect(view.getByTestId('contract')).toHaveCount(0)
    // Every behaviour row carries its id (design.md section 19): D2's where it gives one.
    for (const id of ['A1', 'S1', 'U1', 'R1', 'ST1'])
      await expect(view.locator(`[data-behaviour-id="${id}"]`).first(), id).toBeAttached()
    // A test is a line of the proof of the rows it proves, by its record id.
    await expect(view.locator('[data-entity="test:T1"]').first(), 'T1').toBeAttached()
    // The choices made while building are How it's built's, not here; there, DC1 is left out, as the record holds it
    // as a decision about what users see (Decisions').
    await expect(view.locator('[data-decision-id]')).toHaveCount(0)
    await page.getByTestId('tab-built').click()
    const built = page.getByTestId('how-built')
    // How it's built starts with What it touches; the contracts are there: an endpoint beside its sibling, a changed
    // one before and after.
    await expect(built.locator('section > h3').first()).toHaveText('What it touches')
    await openAll(built.getByTestId('what-it-touches'))
    await expect(built.getByTestId('contract')).toHaveCount(2)
    await expect(built.getByTestId('sibling').getByTestId('difference')).not.toHaveCount(0)
    await expect(built.getByTestId('contract-diff').first()).toBeVisible()
    await expect(built.getByTestId('touches-inventory')).toBeVisible()
    for (const id of ['C1', 'I1']) await expect(built.locator(`[data-behaviour-id="${id}"]`).first(), id).toBeAttached()
    await shootBuilt(`behaviour-contract-${theme}`, built.getByTestId('what-it-touches'))
    await expect(built.locator('[data-decision-id="DC2"]')).toBeAttached()
    await expect(built.locator('[data-decision-id="DC1"]')).toHaveCount(0)
    await expect(built.getByTestId('flow')).toHaveText([/An export, from the click to the file/, /Where an export starts/, /^Data/])
    await page.getByTestId('tab-behaviour').click()
    // The screens before and after, across the change, are in Behaviour's last fold, with the rest of the proof.
    const screens = await captured('screens')
    await expect(screens.getByTestId('before-after').first()).toBeVisible()
    await expect(screens.getByTestId('open-in-app').first()).toBeEnabled()
    await screens.screenshot({ path: join(shots, `behaviour-looks-${theme}.png`), animations: 'disabled' })
    await page.getByTestId('tab-behaviour').click()
  })
}

// Behaviour answers "what does it do for people?" (2026-12-14): one list, each row opening in place to everything
// about it: its before and now, who it affects and what proves it, with the rule it changes folded in, never a section
// of its own below. The tab's whole text is the list's.
test('a behaviour opens to its before and now, who it affects and its proof, and nothing is below the list', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  await expect(view.getByTestId('behaviour-item').first()).toBeVisible()
  // Nothing below What it does: the first screen is the whole tab.
  expect(await view.evaluate((el) => [...el.querySelectorAll(':scope > *')].filter((c) => c.getAttribute('data-testid') !== 'first-screen' && (c.textContent ?? '').trim()).length)).toBe(0)
  await openFolds(view)
  // R5, a default the change adds that stands alone: its before and now, the organisations it affects, its proof.
  const item = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-testid="criterion"][data-behaviour-id="R5"]') })
  await item.getByTestId('behaviour-open').click()
  const detail = item.getByTestId('behaviour-detail')
  await expect(detail.getByTestId('before-after')).toContainText('Included only when the admin ticks the box.')
  await expect(detail.getByTestId('behaviour-affects')).toContainText('Organisations with deactivated members')
  await expect(detail.getByTestId('behaviour-proof')).toBeVisible()
  await expect(detail.getByTestId('behaviour-code').getByTestId('code-ref')).toHaveText(['code'])
  // In the order a reader takes them in: before and now, its proof right under it (issue 29), then who.
  const order = await detail.evaluate((el) => [...el.children].map((c) => c.getAttribute('data-testid')).filter((t) => ['before-after', 'behaviour-affects', 'behaviour-proof'].includes(t ?? '')))
  expect(order).toEqual(['before-after', 'behaviour-proof', 'behaviour-affects'])
  // A8: the rule that restates it (R4, a link that lasts 24 hours) is not said again under it; its proof is the row's.
  const a8 = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-testid="criterion"][data-behaviour-id="A8"]') })
  await a8.getByTestId('behaviour-open').click()
  await expect(a8.getByTestId('before-after')).toContainText('7 days, as for invoices.')
  await expect(a8.locator('[data-behaviour-id="R4"]')).toHaveCount(0)
  await expect(a8.getByTestId('behaviour-code')).toContainText('not confirmed in the code')
  // Each line reads alone (issue 46): a rule the change adds has no "Before: Nothing", only what it does now.
  await expect(detail.getByTestId('before-after')).not.toContainText('Nothing')
  await expect(detail.getByTestId('before-after')).not.toContainText('Before')
  await expect(detail.getByTestId('before-after')).toContainText('Now')
  // A7: its test said what it saw in shorthand; the plain words lead, and the shorthand stays under Details.
  const a7 = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-testid="criterion"][data-behaviour-id="A7"]') })
  await a7.getByTestId('behaviour-open').click()
  // Its proof is one line per piece; a test that passed opens to what it saw with a click.
  const lines = a7.getByTestId('behaviour-proof').locator('[data-testid="evidence-item"][data-open="false"]')
  await expect(a7.getByTestId('behaviour-proof').getByTestId('evidence-item').first()).toBeVisible()
  while (await lines.count()) await lines.first().getByTestId('evidence-item-toggle').click()
  const seen = a7.getByTestId('behaviour-proof').getByTestId('evidence-seen').first()
  await expect(seen).toContainText('The second was refused with the message; one file and one email went out.')
  await expect(seen).not.toContainText('0.5s')
  await seen.getByTestId('evidence-details').click()
  await expect(seen.getByTestId('evidence-raw')).toContainText('2nd start within 0.5s refused')
  await a7.getByTestId('behaviour-open').click()
  await item.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await item.screenshot({ path: join(shots, `behaviour-opened-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')
  // One Ask for the row, opened or not: none on its before and now, which the row's Ask quotes instead.
  await expect(detail.getByTestId('before-after').getByTestId('ask-this')).toHaveCount(0)
  const own = item.getByTestId('criterion')
  await expect(own.getByTestId('ask-this')).toHaveCount(1)
  await own.hover()
  await own.getByTestId('ask-this').click()
  await expect(page.getByTestId('inline-ask').getByTestId('inline-quote')).toContainText('Before:')
  await expect(page.getByTestId('inline-ask').getByTestId('inline-quote')).toContainText('Included only when the admin ticks the box.')
  await page.keyboard.press('Escape')
})

// Nothing is out of reach: every facet in the record is under its behaviour within two clicks, and a rule that
// is a behaviour of its own (R5, which a case for existing users shows) is a row, that case under Affects.
test('every facet is within two clicks, and a rule standing alone shows its own', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  expect(await facetsWithinTwoClicks(view, join(root, 'fixtures', 'record', 'members-csv.json'))).toBeGreaterThanOrEqual(12)
  // The helper opened the folds when anything was under them.
  await openFolds(view)
  const rule = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-testid="criterion"][data-behaviour-id="R5"]') })
  await rule.getByTestId('behaviour-open').click()
  const facet = rule.getByTestId('behaviour-affects').locator('[data-testid="facet"][data-behaviour-id="U4"]')
  await expect(facet).toContainText('Organisations with deactivated members')
  await expect(facet).toContainText('no export')
  // Under Affects it says who, then before and now; its title, which says what changes for them, is the row's elsewhere.
  await expect(facet).not.toContainText('now get an export without them')
  await rule.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await rule.screenshot({ path: join(shots, `behaviour-rule-facets-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')
  await facet.hover()
  await facet.getByTestId('ask-this').click()
  await expect(page.getByTestId('inline-ask').getByTestId('inline-quote')).toContainText('Organisations with deactivated members')
  await page.keyboard.press('Escape')
})

// Each behaviour's own proof opens from its row (QA 2026-12-13), and the rest of the change's proof is in the folds at
// the end of the same tab (2026-12-18): every proof item the walkthrough lists (each test, screen, output, wait, state
// and line of copy) opens from a behaviour row, from "Everything the tests captured" or from "All N tests Flow ran".
// None is only in a place that is gone.
test('every proof item opens from a behaviour row or from the folds at the end of Behaviour', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const w = JSON.parse(readFileSync(join(root, 'fixtures', 'behaviour', 'members-csv', 'walkthrough.json'), 'utf8'))
  const proof = new Map<string, string>()
  for (const t of w.tests) proof.set(t.id, t.name)
  // What users touch (screens, what it sends) and how it feels (waits, states, words), as the test pass saw them; the
  // flows' journeys and the rules' states are how it works, Behaviour's own reference.
  const parts: Record<string, string[]> = { surface: ['screens', 'outputs'], feel: ['waits', 'copy'] } // no states: "Everything the tests captured" dropped them (2026-12-14)
  for (const sec of w.sections) for (const k of parts[sec.id] ?? [])
    for (const x of sec.data?.[k] ?? []) proof.set(x.id, '')
  expect(proof.size).toBeGreaterThanOrEqual(15)
  const ids = (scope: Locator) => scope.evaluate((el) => [...el.querySelectorAll('[data-behaviour-id]')].map((e) => e.getAttribute('data-behaviour-id')!))
  // Behaviour: every row opened, and the rows under "+N more" and the proven ones.
  const list = page.getByTestId('behaviour').getByTestId('what-it-does')
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  for (let i = 0; i < 60; i++) {
    const closed = list.locator('[data-testid="behaviour-open"][aria-expanded="false"], [data-testid="show-more"], [data-testid="proven-fold"][aria-expanded="false"]')
    if (!(await closed.count())) break
    await closed.first().click()
  }
  const onRows = new Set(await ids(list))
  // Everything the tests captured, each kind in its switch, every fold in it opened.
  const onEvidence = new Set<string>()
  await page.getByTestId('captured-toggle').click()
  const kinds = await page.getByTestId('captured-switch').getByRole('radio').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!.replace('captured-', '')))
  expect(kinds.length).toBeGreaterThan(2)
  for (const kind of kinds) {
    const panel = await captured(kind)
    for (let i = 0; i < 60; i++) {
      const closed = panel.locator('[data-testid="show-row"][aria-expanded="false"], [data-testid="show-more"]')
      if (!(await closed.count())) break
      await closed.first().click()
    }
    for (const id of await ids(panel)) onEvidence.add(id)
  }
  // All N tests Flow ran: each test by its name.
  await page.getByTestId('tests-fold-toggle').click()
  const byTest = await page.getByTestId('tests-fold').innerText()
  const missing = [...proof].filter(([id, name]) => !onRows.has(id) && !onEvidence.has(id) && !(id.startsWith('T') && name && byTest.includes(name)))
  expect(missing.map(([id]) => id), 'proof items reachable from nowhere').toEqual([])
  await page.getByTestId('tests-fold-toggle').click()
})

// Behaviour is where you judge (2026-12-18): an opened row carries everything that proves it, one line per piece with
// what the person can do about it, and the change's proof that belongs to no one row is in the folds at the end.
test('an opened row carries its proof line by line, and the tab ends with the tests and the rest of the proof', async () => {
  await openCard('build', 'Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  const list = view.getByTestId('what-it-does')
  // The header line: the heading, the tab's progress, Test everything again and Add what you saw, the stale line.
  const header = list.getByTestId('proof-header')
  await expect(header).toContainText('What it does')
  await expect(header.getByTestId('read-progress')).toBeVisible()
  await expect(header.getByTestId('add-observation')).toBeVisible()
  // The rows that need the person come first: none of them is proven, and the proven ones are folded.
  const first = list.getByTestId('behaviour-item').first()
  await expect(first.getByTestId('criterion')).not.toHaveAttribute('data-status', 'proven')
  // A closed row offers no test action; opened, its proof is there, one line per piece, each with its own Ask.
  await expect(first.getByTestId('row-proof')).toHaveCount(0)
  await first.getByTestId('behaviour-open').click()
  const proof = first.getByTestId('row-proof')
  await expect(proof).toBeVisible()
  // A test shows in full under the first row it proves, as the tab lists them: here, the first row.
  const lines = proof.getByTestId('row-proof-list').getByTestId('evidence-item')
  await expect(lines.first()).toBeVisible()
  await expect(lines.first().getByTestId('ask-row')).toHaveCount(1)
  // Out of date is the row's own chip; the proof's head says it no second time.
  await expect(proof.getByTestId('row-proof-head').getByTestId('evidence-state')).toHaveCount(0)
  // A test's line opens to its full run.
  const test = proof.locator('[data-testid="evidence-item"][data-kind="scenario"]').first()
  if ((await test.getAttribute('data-open')) === 'false') await test.getByTestId('evidence-item-toggle').click()
  await expect(test.getByTestId('evidence-item-body')).toBeVisible()
  await first.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await first.screenshot({ path: join(shots, `behaviour-row-proof-${theme}.png`), animations: 'disabled' })
  }
  await first.getByTestId('behaviour-open').click()
  // The closing folds, in order: All N tests Flow ran, Not tied to a behaviour (when anything is), Everything the
  // tests captured, then + a behaviour to check.
  const folds = view.getByTestId('closing-folds')
  const order = await folds.evaluate((el) => [...el.querySelectorAll('[data-testid=tests-fold], [data-testid=evidence-untied], [data-testid=evidence-captured], [data-testid=add-behaviour]')].map((c) => c.getAttribute('data-testid')))
  expect(order.filter((t) => ['tests-fold', 'evidence-untied', 'evidence-captured', 'add-behaviour'].includes(t ?? ''))
    .filter((t) => t !== 'evidence-untied')).toEqual(['tests-fold', 'evidence-captured', 'add-behaviour'])
  if (order.includes('evidence-untied')) expect(order.indexOf('evidence-untied')).toBe(1)
  await expect(folds.getByTestId('tests-fold-toggle')).toContainText(/^All \d+ tests Flow ran/)
  await folds.getByTestId('tests-fold-toggle').click()
  await expect(folds.getByTestId('tests-fold').getByTestId('test-row').first()).toBeVisible()
  // No read marks in the tests or the captures: they are other views of proof read on the rows.
  await expect(folds.getByTestId('tests-fold').getByTestId('read-mark')).toHaveCount(0)
  await expect(folds.getByTestId('add-behaviour-open')).toHaveText(/^a behaviour to check$/)
  await folds.scrollIntoViewIfNeeded()
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await folds.screenshot({ path: join(shots, `behaviour-closing-folds-${theme}.png`), animations: 'disabled' })
  }
  await folds.getByTestId('tests-fold-toggle').click()
  await setTheme('light')
})

// Ask works on every row: a behaviour, a facet, a behaviour's proof, and on Decisions a risk.
test('a timing from a staged test says so and names what it stood in for; the others read as before', async () => {
  await openCard('build', 'Export members as CSV')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    const panel = await captured('timings')
    const waits = panel.getByTestId('waits')
    // The demo's failed export was staged (file storage made to refuse the write): never a step that just worked.
    await expect(waits.getByTestId('captured-lead')).toHaveText('3 steps, the slowest 3.6 s, 1 staged')
    const staged = waits.locator('[data-outcome]')
    await expect(staged).toHaveCount(1)
    await expect(staged).toHaveAttribute('data-outcome', 'staged')
    await expect(staged).toContainText('See a failed export')
    await expect(staged.getByTestId('feel-outcome')).toHaveText('Staged')
    await expect(staged.getByTestId('feel-stands-in')).toHaveText('Set up to stand in for the file store being down')
    // The steps from tests that passed under real conditions carry no mark.
    await expect(waits.getByTestId('feel-outcome')).toHaveCount(1)
    await waits.screenshot({ path: join(shots, `feel-staged-${theme}.png`), animations: 'disabled' })
  }
  // Narrow, beside the browser pane: the mark stays inside its row, and the row does not scroll sideways.
  const fold = page.getByTestId('evidence-captured')
  await fold.evaluate((el) => (el.style.maxWidth = '380px'))
  const row = fold.locator('[data-outcome="staged"]')
  const [box, mark] = [await row.boundingBox(), await row.getByTestId('feel-outcome').boundingBox()]
  expect(mark!.x + mark!.width).toBeLessThanOrEqual(box!.x + box!.width + 1)
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await fold.evaluate((el) => (el.style.maxWidth = ''))
})

test('every kind of row can be asked about', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  const thread = page.getByTestId('inline-ask')
  const ask = async (row: Locator) => {
    await row.scrollIntoViewIfNeeded()
    // In words, never a speech bubble alone (QA fresh P5).
    await expect(row.getByTestId('ask-this').first()).toHaveText('Ask')
    await row.hover()
    await row.getByTestId('ask-this').first().click()
    await expect(thread).toBeVisible()
    await expect(thread.getByTestId('inline-quote')).not.toBeEmpty()
    await page.keyboard.press('Escape')
    await expect(thread).toBeHidden()
  }
  await ask(view.getByTestId('criterion').first())
  await view.getByTestId('behaviour-item').first().getByTestId('behaviour-open').click()
  await ask(view.getByTestId('facet').first())
  await ask(view.getByTestId('behaviour-detail').first().locator('.askable >> visible=true').first())
  await page.getByTestId('tab-decisions').click()
  // A risk to decide is asked about from its choice; Risks checked never lists it again (ToDecide.tsx).
  const choice = page.getByTestId('change-choice').and(page.locator('[data-kind="risk"]')).first()
  await choice.scrollIntoViewIfNeeded()
  await choice.getByTestId('choice-ask-flow').click()
  await expect(thread).toBeVisible()
  await expect(thread.getByTestId('inline-quote')).not.toBeEmpty()
  await page.keyboard.press('Escape')
  await expect(thread).toBeHidden()
  const risks = page.getByTestId('risks-fold')
  await risks.getByTestId('show-row').click()
  await expect(risks.getByTestId('risks')).toHaveCount(0)
  await page.getByTestId('tab-behaviour').click()
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a review's Overview: the author's words while Flow reads, then the Behaviour view`, async () => {
    await setTheme(theme)
    await openCard('review', 'Add filters to search')
    await page.getByTestId('tab-read').click()
    // While the review runs, the PR in its author's words, then one waiting state (components/RunGate.tsx).
    await expect(page.getByTestId('run-gate')).toContainText('Flow is reviewing the change')
    await expect(page.getByTestId('run-gate')).toContainText('This fills in when the review is done. Nothing needed from you.')
    await expect(page.getByText('The author says')).toBeVisible()
    // Above the wait, so the tab is never only a wait (design.md section 32).
    expect((await page.getByTestId('author-says').boundingBox())!.y).toBeLessThan((await page.getByTestId('run-gate').boundingBox())!.y)
    expect(await overflow(page)).toEqual([])
    await page.screenshot({ path: join(shots, `behaviour-review-reading-${theme}.png`), animations: 'disabled' })

    await openCard('review', 'Rewrite the onboarding emails')
    await page.getByTestId('tab-read').click()
    const view = page.getByTestId('read').getByTestId('behaviour')
    await expect(view.getByTestId('headline')).toBeVisible()
    // An older walkthrough, with no rules part: what it says elsewhere is folded into the rows, or rows of their own
    // (its contracts and cases for existing users), never a How it works of its own.
    await expect(view.getByTestId('behaviour-item').first()).toBeVisible()
    for (const gone of ['reference', 'ref-works', 'underneath-fold']) await expect(view.getByTestId(gone), gone).toHaveCount(0)
    await firstScreen(view)
    await page.screenshot({ path: join(shots, `behaviour-review-${theme}.png`), animations: 'disabled' })
    await size(1100, 860)
  })
}

test("a review's walkthrough written before the latest changes says so, and always reads as the latest", async () => {
  await setTheme('light')
  await openCard('review', 'Fix average')
  await page.getByTestId('tab-read').click()
  const view = page.getByTestId('read').getByTestId('behaviour')
  // A quiet mark, with when it was written in its tooltip (the fixture's status carries no automatic update).
  const mark = view.getByTestId('stale-mark')
  await expect(mark).toContainText(/^May be out of date/)
  await expect(mark).toHaveAttribute('title', /^Written before the latest changes/)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.waitForTimeout(100)
    await view.getByTestId('lead').screenshot({ path: join(shots, `behaviour-review-stale-${theme}.png`) })
  }
  await setTheme('light')
  // One list, as on a build: a round changes the rows, and each says what changed since you read it. No versions.
  await expect(view.getByTestId('versions')).toHaveCount(0)
  await expect(view.getByTestId('what-changed')).toHaveCount(0)
  await expect(view).not.toContainText(/\bv[12]\b/)
  // On a review, a part can become a finding of your own.
  await openAll(view.getByTestId('what-it-does'))
  const first = view.locator('.askable >> visible=true').first()
  await first.hover()
  await expect(first.getByTestId('comment-this').first()).toHaveText('Raise')
  await first.getByTestId('comment-this').first().click()
  await expect(page.getByTestId('comment-sheet')).toBeVisible()
  await expect(page.getByTestId('comment-what')).toContainText('Nothing goes up until you post your review.')
  await page.keyboard.press('Escape')
  // A row the walkthrough page never wrote (the record's own words) is raised too: a finding of your own, quoting it.
  const row = view.locator('[data-testid=what-it-does] .askable >> visible=true').first()
  await row.hover()
  await row.getByTestId('comment-this').first().click()
  await page.getByTestId('comment-text').fill('Newest first should hold on every page.')
  await page.getByTestId('comment-send').click()
  await expect(page.getByTestId('comment-done')).toContainText('Added to your findings', { timeout: 10_000 })
  await expect(page.getByTestId('comment-error')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await shoot('behaviour-review-latest-light')
})

test('asking about a part opens a conversation with it quoted; a reference opens the code', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  await openAll(view)
  // The contract card's own Ask (the code inside it has its own, for the request or response alone), on How it's
  // built, opened from the row that calls it: its thread opens in line, under the card, the box taking the first key
  // (design.md section 19).
  await view.getByTestId('open-touches').first().click()
  await expect(page.locator('.tabs .tab.active')).toHaveText(/^How it’s built/)
  // Sent from a row, the tab offers the way back to it (issue 29).
  await expect(page.getByTestId('jump-back')).toHaveText('Back to Behaviour')
  const touches = page.getByTestId('how-built').getByTestId('what-it-touches')
  await openAll(touches)
  const contract = touches.getByTestId('contract').first().locator('..')
  await contract.hover()
  await contract.getByTestId('ask-this').last().click()
  const thread = page.getByTestId('inline-ask')
  await expect(thread).toBeVisible()
  await expect(thread).toHaveAttribute('data-thread', /^ask:/)
  await expect(thread.getByTestId('inline-quote')).not.toBeEmpty()
  await expect(thread.locator('textarea')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(thread).toBeHidden()

  // A disputed claim in a system diagram's notes: on How it's built, with its own thread there too.
  const built = page.getByTestId('how-built')
  await openAll(built)
  await built.getByTestId('discuss-disputed').first().click()
  await expect(thread).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTestId('tab-behaviour').click()
  await openAll(view)

  await view.getByTestId('code-ref').first().click()
  await expect(page.getByTestId('code-sheet')).toBeVisible()
  await page.keyboard.press('Escape')

  // Selecting text offers to ask about it: the change as written, behind the lead's quiet "As written".
  await view.getByTestId('as-written-toggle').click()
  const story = view.getByTestId('as-written').locator('.bmd p').first()
  await story.selectText()
  await story.dispatchEvent('mouseup')
  await expect(page.getByTestId('selection-ask')).toBeVisible()
  await page.getByTestId('selection-ask').getByRole('button', { name: 'Ask' }).click()
  await expect(thread.getByTestId('inline-quote')).toContainText((await story.innerText()).trim().slice(0, 20))
  await expect(thread).toHaveAttribute('data-thread', /^ask:/)
  await page.keyboard.press('Escape')

})

test('Update writes a stale walkthrough again, and the page follows', async () => {
  await setTheme('light')
  await openCard('review', 'Fix average')
  await page.getByTestId('tab-read').click()
  const view = page.getByTestId('read').getByTestId('behaviour')
  await view.getByTestId('update').click()
  await expect(view.getByTestId('updating')).toBeVisible()
  await page.screenshot({ path: join(shots, 'behaviour-updating-light.png') })
  await expect(view.getByTestId('updating')).toBeHidden({ timeout: 10_000 })
  await expect(view.getByTestId('stale')).toHaveCount(0)
})

// A point worth raising is a row on Findings (design.md section 32) when it restates no finding: Comment on it records
// that and notes the comment at the point's line, at once. Nothing goes to GitHub here.
test('Comment on it, on Findings, keeps a walkthrough point as your comment; a passage becomes a finding of your own', async () => {
  await setTheme('light')
  await openCard('review', 'Rewrite the onboarding emails')
  await page.getByTestId('tab-decisions').click()
  const point = page.locator('[data-testid="finding-row"][data-source="point"]').first()
  await expect(point).toHaveAttribute('data-state', 'open')
  await expect(point.getByTestId('finding-comment')).toHaveText('Comment on it')
  await expect(point.getByTestId('finding-drop')).toHaveText('Drop it')
  const title = await point.getByTestId('finding-title').innerText()
  await point.getByTestId('finding-comment').click()
  await point.getByTestId('finding-choose-go').click()
  // It moves to Your comments, a fold below what still needs you.
  await page.getByTestId('findings-comments-toggle').click()
  const kept = page.getByTestId('findings-comments').getByTestId('finding-row').filter({ hasText: title }).first()
  await expect(kept).toHaveAttribute('data-state', 'comment')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.screenshot({ path: join(shots, `behaviour-comment-${theme}.png`) })
  }
  await setTheme('light')
  // A passage on Behaviour with no reference: flow finds where it belongs, which takes a moment.
  await page.getByTestId('tab-read').click()
  const view = page.getByTestId('read').getByTestId('behaviour')
  await view.getByTestId('as-written-toggle').click()
  const part = view.getByTestId('as-written').locator('.askable').first()
  await part.hover()
  await part.getByTestId('comment-this').first().click()
  const sheet = page.getByTestId('comment-sheet')
  await sheet.getByTestId('comment-send').click()
  await expect(sheet.getByTestId('comment-pending')).toBeVisible()
  await expect(sheet.getByTestId('comment-done')).toContainText(/Added to your findings as D\d+/)
  await expect(sheet.getByTestId('comment-anchor')).toHaveText('Comment on the PR as a whole')
  await page.keyboard.press('Escape')
})

test('a point worth raising and a disputed claim each have their own thread', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  // On Decisions, Raise it records the choice and opens the point's own thread.
  await page.getByTestId('tab-decisions').click()
  const choice = page.locator('[data-testid="change-choice"][data-entity="raise:1"]')
  await expect(choice.getByTestId('choice-ask')).toHaveText('Raise this?')
  const thread = page.getByTestId('inline-ask')
  // Ask about this, in view on every choice, opens a thread about it before anything is chosen (2026-12-14).
  await expect(choice.getByTestId('choice-ask-flow')).toBeVisible()
  await choice.getByTestId('choice-ask-flow').click()
  await expect(thread).toBeVisible()
  await expect(choice).not.toHaveAttribute('data-chosen', /./)
  await page.keyboard.press('Escape')
  await choice.getByTestId('choice-act').click()
  await expect(thread).toHaveAttribute('data-thread', 'raise:1')
  await thread.locator('textarea').fill('Why does this matter?')
  await thread.locator('textarea').press('Enter')
  // The reply names the point by its title (its claim, not the stake it opens with), never by its key.
  await expect(thread).toContainText('On the walkthrough this is “The invoices export queues a second export', { timeout: 10_000 })
  await expect(thread).not.toContainText('raise:1')
  await page.screenshot({ path: join(shots, 'behaviour-thread-light.png') })
  await page.keyboard.press('Escape')
  // Raised, it is recorded, and says so in place.
  await expect(choice).toHaveAttribute('data-chosen', 'Raise it')
  await expect(choice.getByTestId('choice-made')).toHaveText('Recorded: Raise it')
  // Decided, it is about the work: under About the work, as the point itself, with nothing to see running.
  await page.getByTestId('decisions-work-toggle').click()
  const raised = page.getByTestId('decision').filter({ has: page.getByTestId('decision-chosen').getByText('Raise it', { exact: true }) })
  await expect(raised).toBeVisible()
  await expect(raised).not.toContainText('Raise:')
  await expect(raised).not.toHaveAttribute('data-followed', /./)
  await page.getByTestId('tab-built').click()
  const view = page.getByTestId('how-built')
  await openAll(view)
  await view.getByTestId('discuss-disputed').first().click()
  await expect(thread).toHaveAttribute('data-thread', 'disputed:flows:1')
  await page.keyboard.press('Escape')
})

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: Details by area, at the end of How it's built, names the files, and a reference the diff leaves out opens the file at the branch's head`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    // How the code does it, not proof: on How it's built, its last part, and nowhere on Behaviour with the proof.
    await page.getByTestId('tab-behaviour').click()
    await expect(page.getByTestId('closing-folds')).toBeVisible()
    await expect(page.getByTestId('details-fold')).toHaveCount(0)
    await page.getByTestId('tab-built').click()
    const view = page.getByTestId('how-built')
    await expect(view.getByTestId('details-by-area')).toBeVisible()
    expect(await view.evaluate((el) => {
      const parts = [...el.querySelectorAll('[data-testid="design-decisions"], [data-testid="how-parts-fit"], [data-testid="details-by-area"]')]
      return parts.at(-1)?.getAttribute('data-testid')
    })).toBe('details-by-area')
    await view.getByTestId('details-fold').getByTestId('show-row').click()
    const chapter = view.getByTestId('chapter').first()
    await chapter.getByRole('button').first().click()
    // The one place file names show.
    await expect(chapter.getByTestId('code-ref').first()).not.toHaveText('code')
    await chapter.getByTestId('code-ref').first().click()
    const code = page.getByTestId('code-sheet')
    await expect(code.getByTestId('file-note')).toContainText('Unchanged on this branch')
    await expect(code.getByTestId('file-lines').locator('[data-hit]').first()).toBeVisible()
    await page.screenshot({ path: join(shots, `behaviour-code-file-${theme}.png`) })
    await page.keyboard.press('Escape')
  })
}

// A behaviour whose decision contradicts another card's says so in its signpost, "A decision conflicts", and nothing on
// One job per tab (QA fresh P4): Behaviour carries no decision chip, not even for a conflict. The Next panel says the
// conflict, and its note opens Decisions at it, where Settle it › Accept the change records this change's answer as
// replacing the other change's.
test('a decision that conflicts with another change is said by the Next panel and settled on Decisions, never on Behaviour', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  await expect(view.getByTestId('row-conflict')).toHaveCount(0)
  await openFolds(view)
  await expect(view.getByTestId('what-it-does').getByTestId('row-chips').first()).toBeVisible()
  await expect(view.getByTestId('decision-chip')).toHaveCount(0)
  await expect(view.getByText(/Needs a decision|Settles (a|\d+) decisions?|A decision conflicts/)).toHaveCount(0)
  await page.getByTestId('next').getByTestId('next-note').filter({ hasText: /conflicts? with earlier ones/ }).click()
  const conflict = page.getByTestId('decision-conflict')
  await expect(conflict).toHaveCount(1)
  await expect(conflict).toContainText('Conflicts with ‘7 days, for every emailed link’ (decided 3 Dec on ‘Org invites’)')
  await conflict.getByTestId('conflict-settle').click()
  await page.getByTestId('accept-change-go').click()
  await expect(page.getByTestId('decision-conflict')).toHaveCount(0, { timeout: 10_000 })
})

// Beside the browser pane the view is narrow: a row's chips go under its words, never squeezing them.
test('a narrow view wraps a row\'s chips under its words', async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  await view.evaluate((el) => (el.style.maxWidth = '560px'))
  await openFolds(view)
  const row = view.getByTestId('criterion').filter({ hasText: /owner or admin can export/i }).first()
  await expect(row).toBeVisible()
  expect(await overflow(page)).toEqual([])
  const words = await row.locator('[data-statement]').boundingBox()
  expect(words!.width).toBeGreaterThan(236)
  await row.screenshot({ path: join(shots, 'behaviour-narrow-row-light.png') })
  await view.evaluate((el) => (el.style.maxWidth = ''))
})

// One behaviour per fact: a screen, state, wait or copy that shows a criterion is under its row, by tag, once the row
// is opened, keeping only the chips that are its own; the count counts the criterion once.
test("a criterion's screens and waits are under it by tag, with only their own chips", async () => {
  await setTheme('light')
  await openCard('build', 'Export members as CSV')
  const view = page.getByTestId('behaviour')
  await openFolds(view)
  const a3 = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-behaviour-id="A3"]') }).first()
  await a3.getByTestId('behaviour-open').click()
  // Each tag names what the thing is (a screen, a wait), never the question it answers (QA 2026-12-13).
  const looks = a3.locator('[data-testid="facet-group"][data-tag="Screens"]')
  const s1 = looks.getByTestId('facet')
  await expect(s1).toHaveAttribute('data-kind', 'screens')
  // The screen is a tag before what it shows, never words of the sentence (issue 31).
  await expect(s1.getByTestId('row-tag')).toHaveText('Members')
  await expect(s1).toContainText('Members Export CSV beside Invite member')
  // Its status is the criterion's, so it does not repeat it.
  await expect(s1.getByTestId('evidence-chip')).toHaveCount(0)
  // A wait with nothing of its own shows no chips at all.
  const a4 = view.getByTestId('behaviour-item').filter({ has: page.locator('[data-behaviour-id="A4"]') }).first()
  await a4.getByTestId('behaviour-open').click()
  const wait = a4.locator('[data-testid="facet-group"][data-tag="Waits"]').getByTestId('facet')
  await expect(wait).toContainText('Queue the export takes 0.4 s')
  await expect(wait.getByTestId('row-chips')).toHaveCount(0)
  // The facets are not behaviours of their own.
  await expect(view.getByTestId('what-it-does').locator('[data-testid="criterion"][data-behaviour-id="S1"]')).toHaveCount(0)
  await a3.screenshot({ path: join(shots, 'behaviour-facets-light.png'), animations: 'disabled' })
})

// What it touches: the database and the API routes a reviewer signs off on, first on How it's built
// (2026-12-14), open from the start when something changes. Every row is asked about like any other, and each route
// opens to its contract.
for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: How it's built starts with What it touches: the migration and the routes, each row its own`, async () => {
    await setTheme(theme)
    await openCard('build', 'Export members as CSV')
    await page.getByTestId('tab-built').click()
    const view = page.getByTestId('how-built')
    await expect(view.locator('section > h3').first()).toHaveText('What it touches')
    const u = view.getByTestId('underneath-fold')
    await expect(u).toHaveAttribute('data-open', '')
    await expect(u.getByTestId('show-row').first()).toContainText('1 new table and 1 migration; 1 new route, 1 changed; 1 new job')
    // The database: each schema change before and after, the migration by name and whether it reverses.
    await expect(u.getByTestId('underneath-schema').getByTestId('underneath-row')).toHaveCount(3)
    await expect(u.getByTestId('underneath-row').first()).toContainText('member_exports')
    await expect(u.getByTestId('underneath-migration')).toContainText('db/migrations/20261212_member_exports.sql')
    await expect(u.getByTestId('reversible')).toHaveText('Reversible')
    await expect(u.getByTestId('underneath-none-database')).toHaveCount(0)
    // The routes: method and path, what changes, the nearest route for a new one, and its contract when opened.
    const routes = u.getByTestId('underneath-route')
    await expect(routes).toHaveCount(2)
    await expect(routes.first()).toContainText('POST /api/members/export')
    await expect(routes.first()).toContainText('nearest: POST /api/invoices/export')
    await routes.first().getByTestId('show-row').click()
    await expect(routes.first().getByTestId('contract')).toBeVisible()
    await expect(routes.first().getByTestId('sibling')).toBeVisible()
    await routes.nth(1).getByTestId('show-row').click()
    await expect(routes.nth(1).getByTestId('contract-diff')).toBeVisible()
    await expect(u.getByTestId('underneath-other')).toContainText('members-export')
    await expect(u.getByTestId('underneath-unlisted')).toHaveCount(0)
    for (const id of ['D1', 'D2', 'D3', 'M1', 'P1', 'P2', 'X1']) await expect(u.locator(`[data-behaviour-id="${id}"]`).first(), id).toBeAttached()
    await shootBuilt(`behaviour-underneath-${theme}`, u)
    // A row is asked about like any other.
    const m1 = u.getByTestId('underneath-migration')
    await m1.hover()
    await m1.getByTestId('ask-this').click()
    await expect(page.getByTestId('ask-sheet').or(page.getByTestId('inline-ask'))).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByTestId('tab-behaviour').click()
  })
}

// A tested card Flow wrote no walkthrough for: the same view, a line saying so with a way to write
// it, and the tests and decisions in the past tense.
test('a finished card without a walkthrough says so and reads back what its tests showed', async () => {
  await setTheme('light')
  await openCard('build', 'Show reports in the viewer’s timezone')
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  await expect(view.getByTestId('unwritten')).toContainText("Flow didn't write this change's behaviours, so this is its plan and what its tests showed.")
  await expect(view.getByTestId('write-now')).toHaveText('Write them now')
  await expect(view.getByText('What will be true')).toHaveCount(0)
  await expect(view.getByTestId('intended-lead')).toHaveCount(0)
  // Its record's rows with their proof (2026-12-18: the Evidence tab's list is Behaviour's now), all proven, so folded:
  // Proven, not "Passed" (QA fresh P6); and no amber warning to open on.
  await expect(view.getByTestId('proven-fold')).toHaveText('All 2 proven · 2 unread')
  await view.getByTestId('proven-fold').click()
  await expect(view.getByTestId('what-it-does').getByTestId('criterion')).toHaveText([/each day's average in the viewer's own timezone.*Proven/, /nothing to average yet.*Proven/])
  // Each test it ran, in "All 2 tests Flow ran".
  await view.getByTestId('tests-fold-toggle').click()
  await expect(view.getByTestId('tests-fold').getByTestId('test-row')).toHaveCount(2)
  await expect(view.locator('[role=status]')).toHaveCount(0)
  // Its decisions are the Decisions tab's, not read back here too (QA 2026-12-13).
  await expect(view.getByTestId('planned-decisions')).toHaveCount(0)
  await shoot('behaviour-finished-unwritten-light')
})

// Last: the pane stays open on this card for the rest of the run.
test("Open in the app opens the screen in the card's browser pane", async () => {
  await setTheme('light')
  // At 1440 the pane splits the window with the card (below 1200 it is a sheet over it).
  await size(1440, 900)
  await openCard('build', 'Export members as CSV')
  // The screens across the change are in Behaviour's last fold; each opens in the app.
  await (await captured('screens')).getByTestId('open-in-app').first().click()
  await expect(page.getByTestId('browser-pane')).toBeVisible()
  await page.getByTestId('tab-behaviour').click()
  await openFolds(page.getByTestId('behaviour'))
  // Beside the pane, rows keep their words whole: nothing overflows, no statement under 240 px.
  const row = page.getByTestId('behaviour').getByTestId('criterion').filter({ hasText: /owner or admin can export/i }).first()
  await page.screenshot({ path: join(shots, 'behaviour-pane-open-light.png'), animations: 'disabled' })
  await expect(row).toBeVisible()
  expect(await overflow(page)).toEqual([])
  expect((await row.locator('[data-statement]').boundingBox())!.width).toBeGreaterThan(236)
  await row.scrollIntoViewIfNeeded()
  await page.screenshot({ path: join(shots, 'behaviour-pane-open-light.png'), animations: 'disabled' })
  await size(1100, 860)
})
