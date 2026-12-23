// The README's pictures (../README.md): docs/ux/readme-*.png, each in light and dark, from the demo data. One change is
// carried through them, "Let admins remove a member" (src/main/fixtures-remove.ts): what the idea touches, its plan, what
// it does with the evidence, its decisions and a test replayed; then a command-line test replayed, and a review. They are
// drawn at 2x whatever the screen, in a window narrow enough to read at the width GitHub gives a README (about 900 px).
// The sidebar's note that this is demo data is hidden here, never in the app. To refresh them:
// npm run test:e2e -- tests/e2e/readme.spec.mts
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { openItem } from '../helpers/item.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { settle } from '../helpers/settle.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_UX_SHOTS || join(root, 'docs', 'ux')
const CHANGE = 'Let admins remove a member'
let app: ElectronApplication
let page: Page
let userData: string

test.afterAll(() => quit())

/** The app started again with the demo card a picture needs, at the stage it shows. */
async function again(extra: Record<string, string>) {
  await quit()
  userData = mkdtempSync(join(tmpdir(), 'flow-app-readme-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root, '--force-device-scale-factor=2'],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_REPLAY: 'manual', FLOW_APP_BROWSER_ENDPOINT: '', ...extra } as Record<string, string>
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await ready()
}

async function quit() {
  if (!app) return
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
}

/** The window up, without the note that this is demo data and the scrollbar of a scrolled page, and with a thin edge:
 *  a light picture has none of its own on GitHub's white page. */
async function ready() {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await page.addStyleTag({ content: `[data-testid="source-note"] { visibility: hidden !important }
    *::-webkit-scrollbar { display: none }
    body::after { content: ''; position: fixed; inset: 0; z-index: 9999; pointer-events: none; border: 1px solid rgb(128 128 128 / 35%) }` })
}

async function size(width: number, height: number) {
  // The app's window, not the demo's offscreen stand-in page (main/standin-browser.ts).
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows().find((x) => !x.webContents.isOffscreen())!.setContentSize(w, h), [width, height] as const)
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height])
}

async function shot(name: string, height: number, width = 1080) {
  await size(width, height)
  // Nothing in a picture says it is a demo.
  await expect(page.getByText(/demo data|stand-in/i).filter({ visible: true })).toHaveCount(0)
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await settle(page)
    await page.waitForTimeout(400)
    await screenshot(page, join(shots, `readme-${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function open(board: 'build' | 'review', title: string) {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

test('what an idea touches: a question the plan raises, and what each answer means', async () => {
  await again({ FLOW_APP_DEMO_REMOVE: 'deciding' })
  await open('build', CHANGE)
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByText('What happens to the scheduled reports a removed member owns?')).toBeVisible()
  await shot('decide', 760)
})

test('the plan: what will be true, waiting to be approved', async () => {
  await again({ FLOW_APP_DEMO_REMOVE: 'planned' })
  await open('build', CHANGE)
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('q-plan')).toBeVisible()
  await expect(page.getByTestId('primary')).toContainText('Approve plan')
  await shot('plan', 640)
})

test('the change: what it does now, seen working', async () => {
  await again({ FLOW_APP_DEMO_REMOVE: 'built' })
  await open('build', CHANGE)
  await page.getByTestId('tab-behaviour').click()
  await expect(page.getByTestId('evidence-page')).toBeVisible()
  await expect(page.getByTestId('primary')).toHaveText('Open the pull request')
  // From "The change" down: the card's header is in the plan's picture, the proof is this one's.
  await size(1080, 860)
  await page.getByTestId('evidence-page').getByText('The change', { exact: true }).evaluate((el) => {
    let box = el.parentElement!
    while (box.scrollHeight <= box.clientHeight || !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement!
    box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 12
  })
  await shot('change', 860)
})

test('changing direction: what to do differently, said on the built change', async () => {
  await page.getByTestId('tab-conversation').click()
  await page.getByTestId('change-what-open').click()
  await page.getByTestId('change-what-box').fill('Let the admin choose who takes over each report')
  await expect(page.getByTestId('change-what')).toContainText('Nothing is planned or approved again.')
  await shot('direction', 640)
  await page.getByTestId('change-what-cancel').click()
})

test('a replay: the steps beside the page, one click from taking over', async () => {
  // Wide enough for the page and the browser side by side, so the pane can fill the window.
  await size(1200, 700)
  await page.getByTestId('tab-behaviour').click()
  await openItem(page, 'scenario:T1')
  await page.getByTestId('item-pane').getByTestId('replay').click()
  const pane = page.getByTestId('browser-pane')
  // Setting up, signing in, then its first two steps.
  for (let i = 0; i < 4; i++) {
    await app.evaluate(() => (globalThis as unknown as { flowDemoReplay: (op: string) => unknown }).flowDemoReplay('next'))
    await page.waitForTimeout(300)
  }
  await expect(pane.getByTestId('replay-words')).toContainText('step 3 of 5', { timeout: 20_000 })
  await pane.getByTestId('pane-expand').click()
  await page.mouse.move(0, 0)
  await shot('replay', 700, 1200)
})

test('a review: what is wrong, for whom, and your choice', async () => {
  await again({ FLOW_APP_DEMO_SHOP: '1' })
  await open('review', 'Search your orders')
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('finding-row').first()).toBeVisible()
  await shot('review', 760)
})

test('a command-line replay: the steps beside a terminal, one click from taking over', async () => {
  await again({ FLOW_APP_DEMO_CLI: '1' })
  await size(1200, 700)
  await open('build', 'Export orders as JSON from the command line')
  await page.getByTestId('tab-behaviour').click()
  await openItem(page, 'scenario:T1')
  await page.getByTestId('item-pane').getByTestId('replay').click()
  const pane = page.getByTestId('browser-pane')
  await pane.getByTestId('pane-expand').click()
  await page.mouse.move(0, 0)
  await expect(pane.getByTestId('replay-words')).toContainText('step 2 of 3', { timeout: 20_000 })
  await shot('terminal', 700, 1200)
})
