// Every screen in light and dark, at a small window, a laptop and a large display: nothing may cross its box (a tile,
// a panel, a draft, the page itself), and each screen is saved for a look. Set FLOW_APP_SHOTS to keep them.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'visual')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-visual-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  // PR chips must never open a real browser from a test.
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const BOXES = ['.tile', '.panel', '.finding', '.draft', '.scenario', '.choice', '.stop', '.judgment', '.point', '.card-head',
  '.convo', '.dialog', '.waiting-pr', '.pick', '.decided-line', '.row', '.strip', '.tabs', '.column']

/** Elements that stick out of their box, and whether the page scrolls sideways. Scrolling areas inside a box may hold
 * wider content (a diff, a strip of steps); they count only if they themselves stick out. */
async function overflow(p: Page) {
  return p.evaluate((boxes) => {
    const bad: string[] = []
    const scrolls = (el: Element) => ['auto', 'scroll', 'hidden', 'clip'].includes(getComputedStyle(el).overflowX)
    const label = (el: Element) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent ?? '').trim().slice(0, 40)}"`
    for (const box of document.querySelectorAll(boxes.join(','))) {
      const r = box.getBoundingClientRect()
      if (!r.width) continue
      if (!scrolls(box) && box.scrollWidth > box.clientWidth + 1) bad.push(`${label(box)} scrolls ${box.scrollWidth} > ${box.clientWidth}`)
      for (const el of box.querySelectorAll('*')) {
        const e = el.getBoundingClientRect()
        if (!e.width || !e.height || getComputedStyle(el).position === 'fixed') continue
        let clipped = false
        for (let a = el.parentElement; a && a !== box; a = a.parentElement) if (scrolls(a)) clipped = true
        if (!clipped && (e.right > r.right + 1 || e.left < r.left - 1)) bad.push(`${label(el)} crosses ${label(box)} by ${Math.round(e.right - r.right)}px`)
      }
    }
    const content = document.querySelector('.content')!
    if (content.scrollWidth > content.clientWidth + 1) bad.push(`the page scrolls sideways: ${content.scrollWidth} > ${content.clientWidth}`)
    return [...new Set(bad)].slice(0, 12)
  }, BOXES)
}

async function look(name: string, theme: string, width: number) {
  await page.waitForTimeout(150)
  expect(await overflow(page), `${name} (${theme}, ${width}px)`).toEqual([])
  await screenshot(page, join(shots, `${theme}-${width}-${name}.png`))
}

async function size(width: number, height = 860) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await page.setViewportSize({ width, height })
}

/** The OS theme for the window, and the page's color scheme (Playwright otherwise emulates light). */
async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

const openCard = async (title: string) => {
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row').or(page.locator('.card-head')).first()).toBeVisible()
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: boards at 1100, 1440 and full screen, with the PR chip`, async () => {
    await setTheme(theme)
    for (const [w, h] of [[1100, 760], [1440, 900], [1920, 1080]]) {
      await size(w, h)
      await page.getByTestId('nav-build').click()
      await expect(page.getByTestId('board')).toBeVisible()
      await look('board', theme, w)
      await page.getByTestId('nav-review').click()
      await expect(page.getByTestId('column-your_turn').getByTestId('tile')).toHaveCount(4)
      await expect(page.getByTestId('tile').filter({ hasText: 'Fix average' }).getByTestId('pr-chip')).toHaveText('#7')
      await look('review-board', theme, w)
    }
    // A long title stays inside its tile and can be read in full on hover; the tile carries no branch.
    await size(1100, 760)
    await page.getByTestId('nav-build').click()
    const tile = page.getByTestId('tile').filter({ hasText: 'Show reports in the viewer' })
    await expect(tile.locator('.tile-title')).toHaveAttribute('title', /Show reports in the viewer/)
    await expect(tile).not.toContainText('report-timezones')
  })

  test(`${theme}: build cards in every phase and every tab`, async () => {
    await setTheme(theme)
    await size(1100, 760)
    const cards = [
      ['Show an empty state on the invoices page', 'planning'],
      ['Add retries to webhook delivery', 'plan-ready'],
      ['Rate limit the login endpoint', 'building'],
      ['Make average handle empty lists', 'needs-you'],
      ['Export members as CSV', 'ready-to-test'],
      ['Show reports in the viewer’s timezone', 'finished']
    ]
    for (const [title, name] of cards) {
      await page.getByTestId('nav-build').click()
      await openCard(title)
      await look(`card-${name}`, theme, 1100)
    }
    for (const [tab, name] of [['Behaviour', 'behaviour'], ['Decisions', 'decisions'], ['Chat', 'chat']]) {
      await page.locator('.tabs .tab').filter({ hasText: new RegExp(`^${tab}`) }).click()
      await look(`card-finished-${name}`, theme, 1100)
    }
    await page.getByTestId('head-row').getByTestId('view-changes').or(page.getByTestId('head-row').getByTestId('pr-size')).click()
    await look('card-finished-changes', theme, 1100)
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-build').click()
    await openCard('Make average handle empty lists')
    // Its proof, on Behaviour (the Evidence tab is folded into it), in a narrow window.
    await page.locator('.tabs .tab').filter({ hasText: /^Behaviour/ }).click()
    await page.waitForTimeout(150)
    expect(await overflow(page), `needs-you behaviour (${theme}, 1100px)`).toEqual([])
    await size(980, 640)
    await look('card-needs-you-narrow', theme, 980)
    await size(1440, 900)
    await page.locator('.tabs .tab').filter({ hasText: /^Decisions/ }).click()
    await look('card-needs-you-decisions', theme, 1440)
  })

  test(`${theme}: review cards in every phase, the machine and the dialogs`, async () => {
    await setTheme(theme)
    for (const w of [1100, 1440]) {
      await size(w, w === 1100 ? 760 : 900)
      for (const [title, name] of [['Fix average', 'triage'], ['Rewrite the onboarding emails', 'read'], ['Retry failed card payments', 'comments'],
        ['Import members from CSV', 'waiting'], ['Dark mode for the dashboard', 'round'], ['Add filters to search', 'reviewing']]) {
        await page.getByTestId('nav-review').click()
        await openCard(title)
        await look(`review-${name}`, theme, w)
      }
    }
    await page.getByTestId('nav-review').click()
    await openCard('Fix average')
    for (const tab of ['read', 'decisions']) {
      await page.getByTestId(`tab-${tab}`).click()
      await look(`review-triage-${tab}`, theme, 1440)
    }
    await page.getByTestId('nav-machine').click()
    await look('machines', theme, 1440)
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await look('machine', theme, 1440)
    await page.getByTestId('nav-review').click()
    await page.getByTestId('new').click()
    await page.getByTestId('pr-button').click()
    await expect(page.getByTestId('pr-option')).toHaveCount(2)
    await look('new-review', theme, 1440)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-build').click()
    await page.getByTestId('new').click()
    await look('new-card', theme, 1440)
    await page.keyboard.press('Escape')
  })
}
