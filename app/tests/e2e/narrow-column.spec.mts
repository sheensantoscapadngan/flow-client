// A card beside the browser pane (design.md section 16): Try it splits the window, and the card's column is narrower
// than the card's own width even on a wide window. Every tab lays out from the width its column has (the `narrow:`
// variant, a container query on the card's column), never the window's: on Behaviour a row's title takes the whole
// width and its status, Mark read, Ask and Raise are one line under it, lined up with the title; opened, what proves it
// (its lines of proof, once Evidence's rows) takes the row's whole width; nothing runs off the column on any tab. With the pane closed the same window shows the rows as before, status beside the
// title. On demo data at 1920 x 1080, the review shaped like "Search your notes" (long titles, chips, Before and Now)
// and a build. On How it's built no row's Ask (and Raise) ever sits on its Mark read, Read or chips, wide or narrow,
// hovered or not, read or not. Screenshots, light and dark, go to FLOW_NARROW_SHOTS (test-results/shots/narrow-column by default).
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_NARROW_SHOTS || join(root, 'test-results', 'shots', 'narrow-column')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-narrow-'))
  mkdirSync(shots, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({ args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // Behaviour's rows in a narrow column: the old view, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', FLOW_APP_DEMO_SEARCH: '1' } as Record<string, string> })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1920, 1080))
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The window as a person sees it (the pane's page is a webview, its own surface), light and dark. */
async function shoot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    mkdirSync(shots, { recursive: true })
    writeFileSync(join(shots, `${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function openCard(board: 'build' | 'review', title: string) {
  if (await page.getByTestId('back').count()) await page.getByTestId('back').click()
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

/** Try it, and the pane beside the card. */
async function openPane() {
  const tryIt = page.getByTestId('try-it-header')
  if ((await tryIt.getAttribute('aria-pressed')) !== 'true') await tryIt.click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(page.getByTestId('browser-pane')).toBeVisible()
}

async function closePane() {
  const tryIt = page.getByTestId('try-it-header')
  if ((await tryIt.getAttribute('aria-pressed')) === 'true') await tryIt.click()
  await expect(page.getByTestId('browser-split')).toHaveCount(0)
}

/** The card's own column: the left of the split, or the card's page with the pane closed. */
const column = () => page.locator('.content .browser-left').or(page.locator('.content:not(:has(.browser-left))'))

/** Elements that stick out of the card's column on the right, and the column scrolling sideways. Waits for transitions
 * in flight (a chevron turning) first. */
async function overflow(): Promise<string[]> {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => null))))
  return column().evaluate((col) => {
    const bad: string[] = []
    const r = col.getBoundingClientRect()
    if (col.scrollWidth > col.clientWidth + 1) bad.push(`the column scrolls sideways (${col.scrollWidth} > ${col.clientWidth})`)
    const clips = (el: Element | null): boolean => {
      for (let p = el?.parentElement; p && p !== col; p = p.parentElement)
        if (['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(p).overflowX)) return true
      return false
    }
    for (const el of col.querySelectorAll('*')) {
      const e = el.getBoundingClientRect()
      if (!e.width || !e.height || getComputedStyle(el).position === 'fixed') continue
      if (e.right > r.right + 1 && !clips(el)) bad.push(`${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 3).join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}" ends at ${Math.round(e.right)} > ${Math.round(r.right)}`)
    }
    return bad.slice(0, 10)
  })
}

type Box = { x: number; y: number; width: number; height: number }
const box = async (l: Locator): Promise<Box> => {
  const b = await l.boundingBox()
  expect(b, 'laid out').not.toBeNull()
  return b!
}

/** A Behaviour row in a narrow column: the title the whole width, the status one line under it, lined up with the
 * title's words, Ask (and Raise) on that line too, nothing past the row. */
async function narrowBehaviourRow(row: Locator) {
  const head = row.getByTestId('criterion')
  const [rowBox, title, words, status] = await Promise.all([box(head), box(row.getByTestId('behaviour-open')), box(row.locator('[data-statement]')), box(row.getByTestId('row-status'))])
  expect(title.width, 'the title takes the row').toBeGreaterThan(rowBox.width * 0.9)
  expect(status.y, 'the status is under the title').toBeGreaterThanOrEqual(words.y + words.height - 1)
  expect(Math.abs(status.x + 20 - words.x), 'the status lines up with the title').toBeLessThanOrEqual(2)
  const chips = row.getByTestId('row-status').locator('> *')
  for (let i = 0; i < await chips.count(); i++) {
    const c = await box(chips.nth(i))
    expect(c.x + c.width, 'a chip stays in the row').toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
  }
  const actions = await box(head.getByTestId('ask-actions'))
  expect(actions.y, 'Ask is on the status line').toBeGreaterThanOrEqual(words.y + words.height - 1)
  expect(actions.x + actions.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)
}

/** A screen's part (under an opened Behaviour row's proof) in a narrow column: the title the whole width, its state
 * under it and lined up with it, what proves it the whole width. */
async function narrowPartRow(row: Locator) {
  const head = row.getByTestId('evidence-head').first()
  const [headBox, title, status] = await Promise.all([box(head), box(head.getByTestId('evidence-title')), box(head.getByTestId('evidence-status'))])
  const inner = await head.evaluate((el) => { const s = getComputedStyle(el); return el.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) })
  // The title's words wrap to the column: its box is the row's whole width, not what chips leave over.
  const titleCell = await box(head.getByTestId('evidence-title').locator('xpath=..'))
  expect(titleCell.width, 'the title takes the row').toBeGreaterThan(inner * 0.95)
  expect(titleCell.width, 'the title is wider than its status area').toBeGreaterThan(headBox.width * 0.6)
  expect(status.y, 'the status is under the title').toBeGreaterThanOrEqual(title.y + title.height - 1)
  // The status's box starts at the row's left; its padding puts what it says under the title's words.
  const pad = await head.getByTestId('evidence-status').evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))
  expect(Math.abs(status.x + pad - title.x), 'the status lines up with the title').toBeLessThanOrEqual(2)
  const detail = head.getByTestId('evidence-detail')
  if (await detail.count()) expect((await box(detail)).width, 'Before and Now take the row').toBeGreaterThan(inner * 0.95)
}

/** Every row's folds shown: "+N more" and the proven ones. */
async function openFolds(list: Locator) {
  await expect(list.getByTestId('behaviour-item').first()).toBeVisible()
  if (await list.getByTestId('show-more').count()) await list.getByTestId('show-more').click()
  if (await list.locator('[data-testid="proven-fold"][aria-expanded="false"]').count()) await list.getByTestId('proven-fold').click()
}

/** A Behaviour row opened in a narrow column (what Evidence's row showed is here now): what proves it takes the row's
 * whole width, its head ("What proves it" and Prove it) the same, each line of proof stays in the row with its title
 * and its Ask, and a screen's parts lay out as narrowPartRow says. Returns whether the row had proof. */
async function narrowProof(row: Locator): Promise<boolean> {
  if ((await row.getAttribute('data-open')) === null) await row.getByTestId('behaviour-open').click()
  await expect(row).toHaveAttribute('data-open', '')
  const proof = row.getByTestId('row-proof')
  if (!(await proof.count())) return false
  const [rowBox, proofBox] = await Promise.all([box(row.getByTestId('criterion')), box(proof)])
  expect(proofBox.width, 'what proves it takes the row').toBeGreaterThan(rowBox.width * 0.85)
  const head = proof.getByTestId('row-proof-head')
  if (await head.count()) {
    const h = await box(head)
    expect(h.width, 'its head takes the proof').toBeGreaterThan(proofBox.width * 0.95)
    const status = head.getByTestId('evidence-status')
    if (await status.count()) {
      const st = await box(status)
      expect(st.x + st.width, 'Prove it stays in the row').toBeLessThanOrEqual(proofBox.x + proofBox.width + 1)
    }
  }
  const list = proof.getByTestId('row-proof-list')
  if (await list.count()) {
    expect((await box(list)).width, 'its lines take the proof').toBeGreaterThan(proofBox.width * 0.95)
    const lines = list.getByTestId('evidence-item')
    for (let i = 0; i < await lines.count(); i++) {
      const line = lines.nth(i)
      if (!(await line.isVisible())) continue
      const l = await box(line)
      expect(l.x + l.width, 'a line of proof stays in the row').toBeLessThanOrEqual(proofBox.x + proofBox.width + 1)
      const title = line.getByTestId('evidence-item-toggle')
      if (await title.count()) {
        const t = await box(title)
        expect(t.x + t.width, 'its title stays in the line').toBeLessThanOrEqual(l.x + l.width + 1)
      }
    }
  }
  const parts = proof.locator('[data-testid=evidence-behaviour][data-part]')
  for (let i = 0; i < await parts.count(); i++) if (await parts.nth(i).isVisible()) await narrowPartRow(parts.nth(i))
  return true
}

/** On How it's built: every Ask/Raise pair that would sit on another row's control. Each pair of Ask (and Raise) and
 * a read control (Mark read, Read) or a row's chips (Out of date, …) whose boxes cross, among what is shown. */
async function askOverlaps(): Promise<string[]> {
  return page.getByTestId('how-built').evaluate((root) => {
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? r : null }
    const name = (el: Element) => `${el.getAttribute('data-testid') ?? el.getAttribute('data-slot')} "${(el.textContent ?? '').trim().slice(0, 30)}" in ${(el.closest('[data-testid]:not([data-testid=read-mark]):not([data-testid=ask-actions])')?.getAttribute('data-testid')) ?? '?'}`
    const asks = [...root.querySelectorAll('[data-testid=ask-actions]')].filter(shown)
    const controls = [...root.querySelectorAll('[data-testid=read-mark], [data-slot=trailing]')].filter(shown)
    const bad: string[] = []
    for (const a of asks) {
      const ra = a.getBoundingClientRect()
      for (const c of controls) {
        const rc = c.getBoundingClientRect()
        if (ra.left < rc.right - 0.5 && rc.left < ra.right - 0.5 && ra.top < rc.bottom - 0.5 && rc.top < ra.bottom - 0.5) bad.push(`${name(a)} crosses ${name(c)}`)
      }
    }
    return bad
  })
}

/** Every row on How it's built that pairs Ask with a read control or chips, hovered and not: none crosses another. */
async function builtRows(label: string) {
  await page.getByTestId('tab-built').click()
  const view = page.getByTestId('how-built')
  await expect(view).toBeVisible()
  expect(await askOverlaps(), `${label}, not hovered`).toEqual([])
  const rows = view.locator('.askable:has([data-testid=read-mark]), .askable:has([data-slot=trailing])')
  const n = await rows.count()
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i)
    if (!(await row.isVisible())) continue
    await row.hover()
    expect(await askOverlaps(), `${label}, row ${i} hovered`).toEqual([])
  }
  expect(await overflow(), label).toEqual([])
  return n
}

test('How it’s built: on every row, Ask never sits on its Mark read, Read or chips, read or not, wide and narrow', async () => {
  await openCard('build', 'Export members as CSV')
  await closePane()
  await page.getByTestId('tab-built').click()
  const also = page.getByTestId('underneath-other')
  await expect(also.first()).toBeVisible()
  // One row of Also underneath read (folded: no line under it) and one unread with its line.
  await also.first().getByTestId('read-mark').locator('input').check()
  await expect(also.first()).toHaveAttribute('data-read-collapsed', /.*/)
  const others = await also.count()
  if (others > 1) await expect(also.nth(1).getByTestId('read-mark')).toHaveAttribute('data-state', 'unread')
  expect(await builtRows('build, wide')).toBeGreaterThan(2)
  // The read row: its Read, then Ask, on its one line, side by side.
  const [mark, ask] = await Promise.all([box(also.first().getByTestId('read-mark')), box(also.first().getByTestId('ask-actions'))])
  expect(ask.x).toBeGreaterThanOrEqual(mark.x + mark.width)
  expect(Math.abs((ask.y + ask.height / 2) - (mark.y + mark.height / 2))).toBeLessThanOrEqual(3)
  await shoot('build-built-wide')
  await openPane()
  expect(await builtRows('build, narrow')).toBeGreaterThan(2)
  await shoot('build-built-narrow-rows')
  await closePane()

  // On a review each row has Ask and Raise, wider than a build's Ask alone. The demo reviews' walkthroughs touch
  // nothing underneath, so this one reads the build's walkthrough (its database, routes and Also underneath rows).
  await app.evaluate(() => {
    type F = { file: (n: string, p: string) => Promise<Response>; __file?: F['file'] }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    f.__file ??= f.file.bind(f)
    const file = f.__file
    f.file = async (n: string, p: string) => file(n === 'review-search-notes' && p === 'walkthrough.json' ? 'members-csv' : n, p)
  })
  await openCard('review', 'Search your notes')
  await closePane()
  await page.getByTestId('tab-built').click()
  const rows = page.getByTestId('underneath-other')
  await expect(rows.first()).toBeVisible()
  await expect(rows.first().getByTestId('comment-this')).toHaveText('Raise')
  await rows.first().getByTestId('read-mark').locator('input').check()
  await expect(rows.first()).toHaveAttribute('data-read-collapsed', /.*/)
  expect(await builtRows('review, wide')).toBeGreaterThan(2)
  await shoot('review-built-wide')
  await openPane()
  expect(await builtRows('review, narrow')).toBeGreaterThan(2)
  await shoot('review-built-narrow')
  await closePane()
  await app.evaluate(() => {
    type F = { file: (n: string, p: string) => Promise<Response>; __file?: F['file'] }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    if (f.__file) f.file = f.__file
  })
})

test('a review beside the pane: Behaviour rows put the title first, the whole width, and their proof the row, at 1920 x 1080', async () => {
  await openCard('review', 'Search your notes')
  await openPane()
  // The card's column is narrower than the card's own width (832 px) though the window is 1920 wide.
  const width = await column().evaluate((el) => el.getBoundingClientRect().width)
  expect(width).toBeLessThan(880)

  await page.getByTestId('tab-read').click()
  const rows = page.getByTestId('read').locator('[data-testid=what-it-does] [data-testid=behaviour-item]')
  await openFolds(page.getByTestId('read').getByTestId('what-it-does'))
  const n = await rows.count()
  expect(n).toBeGreaterThan(2)
  for (let i = 0; i < n; i++) if (await rows.nth(i).isVisible()) await narrowBehaviourRow(rows.nth(i))
  expect(await overflow()).toEqual([])
  await rows.first().getByTestId('behaviour-open').click()
  await expect(rows.first()).toHaveAttribute('data-open', '')
  expect(await overflow()).toEqual([])
  await shoot('review-behaviour-narrow')

  // Each row opened: what proves it (once Evidence's row) takes the row's whole width.
  let proven = 0
  for (let i = 0; i < n; i++) if (await rows.nth(i).isVisible() && await narrowProof(rows.nth(i))) proven++
  expect(proven).toBeGreaterThan(2)
  expect(await overflow()).toEqual([])

  // The card's other tabs, at the same width: nothing runs off the column.
  for (const tab of ['conversation', 'decisions', 'built', 'comments']) {
    const t = page.getByTestId(`tab-${tab}`)
    if (!(await t.count())) continue
    await t.click()
    await page.waitForTimeout(300)
    expect(await overflow(), tab).toEqual([])
    await shoot(`review-${tab}-narrow`)
  }
})

test('with the pane closed the same window shows the rows as before: the status beside the title', async () => {
  await openCard('review', 'Search your notes')
  await closePane()
  await page.getByTestId('tab-read').click()
  const row = page.getByTestId('read').locator('[data-testid=what-it-does] [data-testid=behaviour-item]').first()
  const [head, words, status] = await Promise.all([box(row.getByTestId('criterion')), box(row.locator('[data-statement]')), box(row.getByTestId('row-status'))])
  expect(status.y, 'beside the title, on its first line').toBeLessThan(words.y + 20)
  expect(status.x, 'at the right').toBeGreaterThan(head.x + head.width * 0.5)
  // Opened, what proves it has its state and actions beside "What proves it", at the right, on its first line; and a
  // line of proof has its title at the left and its Ask beside it at the right, on one line. A row only read in the
  // code has no line of proof to show (only what was seen proves, 0.5.0): the first row a test ran is the one.
  const rows = page.getByTestId('read').locator('[data-testid=what-it-does] [data-testid=behaviour-item]')
  const tested = rows.filter({ has: page.getByTestId('row-status').filter({ hasNotText: 'Not proven' }) }).first()
  if ((await tested.getAttribute('data-open')) === null) await tested.getByTestId('behaviour-open').click()
  const proofHead = tested.getByTestId('row-proof').getByTestId('row-proof-head')
  if (await proofHead.count()) {
    const [h, s] = await Promise.all([box(proofHead), box(proofHead.getByTestId('evidence-status'))])
    expect(s.y, 'beside "What proves it", on its first line').toBeLessThan(h.y + 20)
    expect(s.x, 'at the right').toBeGreaterThan(h.x + 200)
  }
  const ev = tested.getByTestId('row-proof').getByTestId('evidence-item').first()
  const [title, st] = await Promise.all([box(ev.getByTestId('evidence-item-toggle')), box(ev.getByTestId('ask-row'))])
  expect(st.y).toBeLessThan(title.y + 20)
  expect(st.x).toBeGreaterThan(title.x + 200)
  expect(await overflow()).toEqual([])
  await tested.getByTestId('behaviour-open').click()
})

test('a build beside the pane: the same on its Behaviour, rows and their proof, and nothing runs off any tab', async () => {
  await openCard('build', 'Export members as CSV')
  await openPane()
  await page.getByTestId('tab-behaviour').click()
  const rows = page.locator('[data-testid=what-it-does] [data-testid=behaviour-item]')
  await openFolds(page.getByTestId('what-it-does'))
  for (let i = 0; i < await rows.count(); i++) if (await rows.nth(i).isVisible()) await narrowBehaviourRow(rows.nth(i))
  expect(await overflow()).toEqual([])
  await shoot('build-behaviour-narrow')
  let proven = 0
  for (let i = 0; i < await rows.count(); i++) if (await rows.nth(i).isVisible() && await narrowProof(rows.nth(i))) proven++
  expect(proven).toBeGreaterThan(0)
  expect(await overflow()).toEqual([])
  for (const tab of ['conversation', 'decisions', 'built']) {
    const t = page.getByTestId(`tab-${tab}`)
    if (!(await t.count())) continue
    await t.click()
    await page.waitForTimeout(300)
    expect(await overflow(), tab).toEqual([])
    await shoot(`build-${tab}-narrow`)
  }
  await closePane()
})
