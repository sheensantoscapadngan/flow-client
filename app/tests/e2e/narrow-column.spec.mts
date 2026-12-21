// A card beside the browser pane (design.md section 16): Try it splits the window, and the card's column is narrower
// than the card's own width even on a wide window. Every tab lays out from the width its column has (the `narrow:`
// variant, a container query on the card's column), never the window's: nothing runs off the column on any tab, the
// evidence page included. On demo data at 1920 x 1080, the review shaped like "Search your notes" (long titles, chips, Before and Now)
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
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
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
    type F = { walkthrough: (n: string) => Promise<unknown>; __walkthrough?: F['walkthrough'] }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    f.__walkthrough ??= f.walkthrough.bind(f)
    const read = f.__walkthrough
    f.walkthrough = async (n: string) => read(n === 'review-search-notes' ? 'members-csv' : n)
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
    type F = { walkthrough: (n: string) => Promise<unknown>; __walkthrough?: F['walkthrough'] }
    const f = (globalThis as unknown as { __flowFixtures: F }).__flowFixtures
    if (f.__walkthrough) f.walkthrough = f.__walkthrough
  })
})

test('a review beside the pane: its evidence page and every other tab fit the column, at 1920 x 1080', async () => {
  await openCard('review', 'Search your notes')
  await openPane()
  // The card's column is narrower than the card's own width (832 px) though the window is 1920 wide.
  const width = await column().evaluate((el) => el.getBoundingClientRect().width)
  expect(width).toBeLessThan(880)

  await page.getByTestId('tab-read').click()
  const view = page.getByTestId('evidence-page')
  await expect(view).toBeVisible()
  expect(await overflow()).toEqual([])
  await shoot('review-behaviour-narrow')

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

test('a build beside the pane: the same on its evidence page, and nothing runs off any tab', async () => {
  await openCard('build', 'Export members as CSV')
  await openPane()
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('evidence-page')
  await expect(view).toBeVisible()
  expect(await overflow()).toEqual([])
  await shoot('build-behaviour-narrow')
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
