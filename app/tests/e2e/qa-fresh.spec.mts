// A fresh-eyes QA pass: a new person's walk through the whole app on demo data, after the stages,
// the Next panel, one job per tab, the media viewer, one chat and Try it landed - This Mac, Machines and Add a machine,
// the Build board, New change, every change in every stage with every tab, Try it, the plan reopened from the chat,
// Done · N, the Review board, its inbox and New review, every review with every tab, ⌘K, Ask and the media viewer.
// Each view is shot at 1100×800 and 1440×900 in light and dark, into FLOW_APP_QA_SHOTS (a scratch folder by default),
// and checked for what a screenshot can miss (sideways
// scroll, controls hidden until hover, engine words, our words).
// Opt-in: FLOW_APP_QA_FRESH=1 npm run test:e2e -- qa-fresh.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

test.skip(!process.env.FLOW_APP_QA_FRESH, 'the fresh-eyes walk runs only with FLOW_APP_QA_FRESH=1')

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_QA_SHOTS || join(tmpdir(), 'flow-app-qa-fresh-shots')
let app: ElectronApplication
let page: Page
let userData: string

function record(key: string, value: unknown) {
  const path = join(shots, 'findings.json')
  const all = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  all[key] = value
  writeFileSync(path, JSON.stringify(all, null, 1))
}

async function launch(env: Record<string, string>) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-qa-fresh-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3', ...env } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => record(`pageerror ${Date.now()}`, String(e)))
  page.on('console', (m) => {
    if (m.type() === 'error') record(`console ${Date.now()}`, m.text().slice(0, 400))
  })
  await size(1440, 900)
  mkdirSync(shots, { recursive: true })
}

async function close() {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

async function size(w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
  await page.setViewportSize({ width: w, height: h })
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
    /\[object \w+\]/, /\bnull\b/, /\bcards?\b/i, /\bslots?\b/i, /\bSSH\b/, /\bgh\b/, /\bthe app\b/i, /\bBehaves\b/, /\bFeels\b/,
    /\bLooks\b/, /Can I approve/i, /Finishing/, /Ready to test/, /\bRecord\b/].flatMap((re) => [...text.matchAll(new RegExp(re, re.flags.includes('g') ? re.flags : re.flags + 'g'))]
      .map((m) => `${m[0]}: …${text.slice(Math.max(0, m.index! - 40), m.index! + m[0].length + 40).replace(/\s+/g, ' ')}…`))
  return { sideways, hidden, words: [...new Set(words)] }
})

async function shot(name: string) {
  for (const [w, h] of [[1100, 800], [1440, 900]] as const) {
    await size(w, h)
    await page.waitForTimeout(250)
    const a = await audit()
    if (a.sideways.length || a.hidden.length || a.words.length) record(`${name}@${w}`, a)
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
      await page.emulateMedia({ colorScheme: theme })
      await page.waitForTimeout(150)
      await screenshot(page, join(shots, `${name}-${w}-${theme}.png`))
    }
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
  await size(1440, 900)
}

/** A step of the walk that may not apply to this demo state: it is noted, and the walk goes on. */
async function maybe(what: string, fn: () => Promise<void>) {
  try {
    await fn()
  } catch (e) {
    record(`skipped ${what}`, String(e).slice(0, 300))
  }
}

const back = async () => {
  if (await page.getByTestId('back').count()) await page.getByTestId('back').click()
}

const openTile = async (nav: 'build' | 'review', title: string) => {
  await page.getByTestId(`nav-${nav}`).click()
  await page.waitForTimeout(300)
  await page.getByTestId('tile').filter({ hasText: title }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.waitForTimeout(600)
}

const tabs = async (prefix: string) => {
  await shot(`${prefix}-0-first`)
  const ids = await page.locator('[data-testid^="tab-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')!))
  for (const id of ids) {
    await page.getByTestId(id).click()
    await page.waitForTimeout(500)
    await shot(`${prefix}-${id.replace('tab-', '')}`)
  }
}

const BUILD: [string, string][] = [
  ['b1-planning', 'Show an empty state on the invoices page'],
  ['b2-plan-ready', 'Add retries to webhook delivery'],
  ['b3-building', 'Rate limit the login endpoint'],
  ['b4-needs-you', 'Make average handle empty lists'],
  ['b5-discussion', 'Export members as CSV'],
  ['b6-ready', 'Show reports in the viewer’s timezone']
]
const REVIEWS: [string, string][] = [
  ['r1-reviewing', 'Add filters to search'],
  ['r2-ready-to-read', 'Rewrite the onboarding emails'],
  ['r3-triage', 'Fix average'],
  ['r5-comments', 'Retry failed card payments'],
  ['r6-waiting', 'Import members from CSV'],
  ['r7-author-pushed', 'Dark mode for the dashboard']
]

test.describe('the whole app on demo data', () => {
  test.beforeAll(() => launch({
    FLOW_APP_DEMO_MOCKS: '1', FLOW_APP_DEMO_INBOX: '1', FLOW_APP_DEMO_REVIEWERS: '1',
    FLOW_APP_DEMO_DONE: JSON.stringify({ 'report-timezones': 'ready' }),
    FLOW_APP_DEMO_KIND: JSON.stringify({ 'members-csv': 'web', 'average-empty-lists': 'cli' })
  }))
  test.afterAll(close)

  test('first screen, This Mac', async () => {
    test.setTimeout(240_000)
    await page.waitForTimeout(1000)
    await shot('a1-start')
    await page.getByTestId('nav-machine').click()
    // This Mac's own page, from its row on Machines.
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await page.waitForTimeout(800)
    await shot('a2-this-mac')
    await page.mouse.wheel(0, 3000)
    await page.waitForTimeout(400)
    await shot('a3-this-mac-end')
  })

  test('the Build board, New change and Done', async () => {
    test.setTimeout(240_000)
    await page.getByTestId('nav-build').click()
    await page.waitForTimeout(800)
    await shot('b0-board')
    await page.keyboard.press('ControlOrMeta+n')
    await page.waitForTimeout(600)
    await shot('b0-new-change')
    await page.keyboard.press('Escape')
    await maybe('done list', async () => {
      await page.getByTestId('done-link').click()
      await page.waitForTimeout(500)
      await shot('b0-done-list')
      await page.keyboard.press('Escape')
      await back()
    })
  })

  for (const [prefix, title] of BUILD)
    test(`build: ${title}`, async () => {
      test.setTimeout(600_000)
      await openTile('build', title)
      await tabs(prefix)
    })

  test('Try it, the media viewer, Ask and ⌘K on a change in Discussion', async () => {
    test.setTimeout(400_000)
    await openTile('build', 'Export members as CSV')
    await maybe('try it', async () => {
      await page.getByTestId('try-it-header').click()
      await page.waitForTimeout(1500)
      await shot('c1-try-it')
      // ⌘K over the pane: at 1100 wide the pane is a sheet over the change.
      await page.keyboard.press('ControlOrMeta+k')
      await page.waitForTimeout(400)
      await shot('c1-try-it-palette')
      await page.keyboard.press('Escape')
      await page.keyboard.press('ControlOrMeta+b')
      await page.waitForTimeout(600)
      record('pane after ⌘B, once ⌘K closed', await page.getByTestId('browser-pane').isVisible())
      if (await page.getByTestId('browser-pane').isVisible()) await page.getByTestId('try-it-header').click()
      await page.waitForTimeout(400)
    })
    await maybe('media viewer', async () => {
      // A recording in a behaviour's proof on Behaviour (the Evidence tab joined it, 2026-12-18): its row and its
      // proof line opened.
      await page.getByTestId('tab-behaviour').click()
      const view = page.getByTestId('behaviour')
      const video = view.locator('[data-testid=evidence-video]:visible').first()
      for (let i = 0; i < 40 && !(await video.count()); i++) {
        const closed = view.locator('[data-testid="proven-fold"][aria-expanded="false"], [data-testid="show-more"], [data-testid="behaviour-open"][aria-expanded="false"], [data-testid="evidence-item-toggle"][aria-expanded="false"]')
        if (!(await closed.count())) break
        await closed.first().click()
      }
      await video.click()
      await expect(page.getByTestId('media-viewer')).toBeVisible()
      await page.waitForTimeout(600)
      await shot('c2-media-viewer')
      await page.keyboard.press('Escape')
    })
    await maybe('ask', async () => {
      await page.getByTestId('tab-decisions').click()
      const row = page.getByTestId('decision').first()
      await row.hover()
      await row.getByTestId('ask-row').click()
      await expect(page.getByTestId('inline-ask')).toBeVisible()
      await page.waitForTimeout(500)
      await shot('c3-ask')
      await page.keyboard.press('Escape')
    })
    await page.keyboard.press('ControlOrMeta+k')
    await page.waitForTimeout(400)
    await shot('c4-palette')
    await page.keyboard.press('Escape')
  })

  test('changing the plan from the chat', async () => {
    test.setTimeout(400_000)
    await openTile('build', 'Export members as CSV')
    await page.getByTestId('tab-conversation').click()
    await page.getByTestId('composer-input').fill("Let's drop the joined column instead of renaming it")
    await page.getByTestId('composer-input').press('Enter')
    // Built, so it is a change in what it does (design.md section 25); re-planning from scratch is the rare way, in ⋯.
    await maybe('change proposal', async () => {
      await expect(page.getByTestId('change-what-proposal')).toBeVisible({ timeout: 15_000 })
      await page.waitForTimeout(400)
      await shot('c5-change-proposal')
      await page.getByTestId('just-discuss').click()
      await page.getByTestId('more').click()
      await page.getByTestId('menu-replan').click()
      await expect(page.getByTestId('replan-banner')).toBeVisible()
      await page.waitForTimeout(1500)
      await shot('c6-replanning')
      await page.getByTestId('tab-behaviour').click()
      await page.waitForTimeout(400)
      await shot('c7-replanning-behaviour')
      await page.getByTestId('replan-cancel').click()
    })
  })

  test('the Review board, the inbox and New review', async () => {
    test.setTimeout(300_000)
    await page.getByTestId('nav-review').click()
    await page.waitForTimeout(1000)
    await shot('r0-board')
    await maybe('inbox preview', async () => {
      await page.getByTestId('inbox-tile').first().click()
      await page.waitForTimeout(2500)
      await shot('r0-inbox-preview')
      await back()
    })
    await maybe('new review', async () => {
      await page.getByTestId('nav-review').click()
      await page.getByTestId('new').click()
      await page.waitForTimeout(500)
      await shot('r0-new-review')
      await page.getByTestId('pr-button').click()
      await page.waitForTimeout(400)
      await shot('r0-new-review-picker')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
    })
  })

  for (const [prefix, title] of REVIEWS)
    test(`review: ${title}`, async () => {
      test.setTimeout(600_000)
      await openTile('review', title)
      await tabs(prefix)
    })
})

test.describe('Machines', () => {
  test.beforeAll(() => launch({ FLOW_APP_DEMO_MACHINES: '1' }))
  test.afterAll(close)

  test('the Machines page and Add a machine', async () => {
    test.setTimeout(240_000)
    await page.getByTestId('nav-machine').click()
    await page.waitForTimeout(1500)
    await shot('m1-machines')
    await page.mouse.wheel(0, 3000)
    await page.waitForTimeout(400)
    await shot('m2-machines-end')
    await maybe('add a machine', async () => {
      await page.mouse.wheel(0, -3000)
      await page.getByTestId('machine-add').click()
      await page.waitForTimeout(600)
      await shot('m3-add-machine')
      await page.keyboard.press('Escape')
    })
    await page.getByTestId('nav-build').click()
    await page.waitForTimeout(600)
    await shot('m4-board-machines')
    await page.keyboard.press('ControlOrMeta+n')
    await page.waitForTimeout(800)
    await shot('m5-new-change-machines')
    await page.keyboard.press('Escape')
  })
})
