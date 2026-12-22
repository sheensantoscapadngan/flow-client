// A QA pass: a new user's walk through the build side on demo data - This Mac and Machines (with
// Repair), the Build board, New card, and every tab and state of a build card - shot at 1440x900 and 1100x800 in light
// and dark. Each view is also checked for what a screenshot can miss: anything that scrolls sideways, a control hidden
// until hover, a small empty bar near the bottom edge, and engine words (paths, exit codes, raw JSON) on the page.
// Shots go to FLOW_APP_QA_SHOTS (default test-results/shots/qa-build); what the checks found goes to qa-findings.json.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_QA_SHOTS || join(root, 'test-results', 'shots', 'qa-build')
const only = process.env.FLOW_APP_QA_ONLY_SIZE
const SIZES = ([[1440, 900], [1100, 800]] as const).filter(([w]) => !only || String(w) === only)
let app: ElectronApplication
let page: Page
let userData: string

function record(key: string, value: unknown) {
  const path = join(shots, 'qa-findings.json')
  const all = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  all[key] = value
  writeFileSync(path, JSON.stringify(all, null, 1))
}

async function launch(env: Record<string, string>) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-qa-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', ...env } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => record(`pageerror ${Date.now()}`, String(e)))
  await page.setViewportSize({ width: 1440, height: 900 })
  mkdirSync(shots, { recursive: true })
}

async function close() {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

/** What a screenshot can miss, in the page as it is now. */
const audit = () => page.evaluate(() => {
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
  }
  const name = (el: Element) => el.getAttribute('data-testid') || el.getAttribute('aria-label') || (el.className && String(el.className).slice(0, 90)) || el.tagName
  const sideways = [...document.querySelectorAll('*')].filter((el) => {
    const s = getComputedStyle(el)
    return visible(el) && el.scrollWidth > el.clientWidth + 1 && ['auto', 'scroll'].includes(s.overflowX)
  }).map((el) => `${name(el)} (${el.scrollWidth} > ${el.clientWidth})`)
  const hidden = [...document.querySelectorAll('button, a, [role=button]')].filter((el) => {
    if (!visible(el)) return false
    let o = 1
    for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity)
    return o < 0.2 || getComputedStyle(el).visibility === 'hidden'
  }).map(name)
  const text = document.body.innerText
  const words = [/\/Users\/\S+/, /exit(?:ed)? (?:with )?(?:code|status) \d+/i, /Traceback/, /\{"error"/, /\bundefined\b/, /\bNaN\b/,
    /\[object \w+\]/, /\bnull\b/].flatMap((re) => text.match(re) ?? [])
  // Small empty boxes near the bottom edge: a stray bar.
  const bars = [...document.querySelectorAll('*')].filter((el) => {
    const r = el.getBoundingClientRect()
    return visible(el) && r.bottom > innerHeight - 60 && r.height < 30 && r.width > 20 && r.width < 400 && !(el as HTMLElement).innerText?.trim()
      && el.children.length === 0 && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)' && !['svg', 'path', 'IMG', 'INPUT', 'TEXTAREA'].includes(el.tagName)
  }).map((el) => { const r = el.getBoundingClientRect(); return `${name(el)} @${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}` })
  return { sideways, hidden, words, bars }
})

async function shot(name: string) {
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h })
    await page.waitForTimeout(250)
    const a = await audit()
    if (a.sideways.length || a.hidden.length || a.words.length || a.bars.length) record(`${name}@${w}`, a)
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${name}-${w}-${theme}.png`))
    }
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
  await page.setViewportSize({ width: 1440, height: 900 })
}

const openCard = async (title: string) => {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const tabs = async (prefix: string) => {
  const ids = await page.locator('[data-testid^="tab-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!))
  for (const id of ids) {
    await page.getByTestId(id).click()
    await page.waitForTimeout(400)
    await shot(`${prefix}-${id.replace('tab-', '')}`)
  }
}

const CARDS = ['Show an empty state on the invoices page', 'Add retries to webhook delivery', 'Rate limit the login endpoint',
  'Make average handle empty lists', 'Export members as CSV', 'Show reports in the viewer’s timezone']
const slug = (title: string) => title.split(' ').slice(0, 2).join('-').toLowerCase()

test.describe('This Mac with checks to repair, the board, New card and every build card', () => {
  test.beforeAll(() => launch({ FLOW_APP_DEMO_MOCKS: '1', FLOW_APP_DEMO_DOCTOR: '1' }))
  test.afterAll(close)

  test('This Mac and Repair', async () => {
    test.setTimeout(240_000)
    await page.waitForTimeout(800)
    await shot('start')
    await page.getByTestId('nav-machine').click()
    // This Mac's own page, from its row on Machines.
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await page.waitForTimeout(800)
    await shot('this-mac')
    await page.mouse.wheel(0, 2000)
    await page.waitForTimeout(400)
    await shot('this-mac-end')
    // Repair with Claude: the conversation opens over the page, from the button, never covering the checks it is about.
    await page.getByTestId('repair').click()
    await expect(page.getByTestId('inline-ask')).toBeVisible()
    await page.waitForTimeout(1500)
    await shot('this-mac-repair')
    await page.keyboard.press('Escape')
  })

  test('the Build board and New card', async () => {
    test.setTimeout(240_000)
    await page.getByTestId('nav-build').click()
    await page.waitForTimeout(600)
    await shot('board')
    await page.keyboard.press('ControlOrMeta+n')
    await page.waitForTimeout(600)
    await shot('new-card')
    await page.keyboard.press('Escape')
  })

  for (const title of CARDS)
    test(`card: ${title}`, async () => {
      test.setTimeout(400_000)
      await openCard(title)
      await page.waitForTimeout(600)
      await tabs(slug(title))
    })
})

test.describe('Machines', () => {
  test.beforeAll(() => launch({ FLOW_APP_DEMO_MACHINES: '1' }))
  test.afterAll(close)

  test('the Machines page', async () => {
    test.setTimeout(240_000)
    await page.getByTestId('nav-machine').click()
    await page.waitForTimeout(1500)
    await shot('machines')
    await page.mouse.wheel(0, 3000)
    await page.waitForTimeout(400)
    await shot('machines-end')
    await page.getByTestId('nav-build').click()
    await page.keyboard.press('ControlOrMeta+n')
    await page.waitForTimeout(800)
    await shot('machines-new-card')
    await page.keyboard.press('Escape')
  })
})
