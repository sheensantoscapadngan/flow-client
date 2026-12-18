// A card's chat drives Flow's browser in the card's pane (design.md section 16, "A chat drives the browser"), on the
// demo data's stand-in turn (src/main/fixtures-chat-browser.ts): with the app not open in the pane, the chat says so
// and offers Try it; with it open, the pane gains Flow's browser as a tab of its own and shows it while the chat's
// steps read in plain words, with the screenshot a step took; afterwards the person can take over and hand back.
// The agent browser is a throwaway headless Chrome on an invented shop page. Views go to docs/ux/chat-browser-*.png.
import { _electron as electron, chromium, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { findChrome, launchChrome, serveTestPage, type TestChrome } from '../helpers/chrome.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string
let chrome: TestChrome | null = null
let shop: { url: string; close: () => void } | null = null
const chromeExe = findChrome()

const SHOP = `<!doctype html><meta charset="utf-8"><title>Checkout · Acme shop</title>
<style>
body{font:15px/1.45 -apple-system,system-ui,sans-serif;margin:0;background:#f6f7f9;color:#1d2330}
header{display:flex;align-items:center;gap:10px;padding:14px 28px;background:#fff;border-bottom:1px solid #e3e6eb;font-weight:600}
header span{display:inline-block;width:22px;height:22px;border-radius:6px;background:#3b6ef5}
main{max-width:520px;margin:28px auto;padding:0 20px}
h1{font-size:22px;margin:0 0 14px}
.card{background:#fff;border:1px solid #e3e6eb;border-radius:10px;padding:16px 18px}
.row{display:flex;justify-content:space-between;padding:6px 0}
.total{border-top:1px solid #e3e6eb;margin-top:6px;padding-top:10px;font-weight:600}
button{margin-top:16px;width:100%;height:42px;border:0;border-radius:8px;background:#3b6ef5;color:#fff;font:600 15px system-ui}
.done{display:none;margin-top:16px;padding:12px 14px;border-radius:8px;background:#e9f7ef;color:#155c33}
</style>
<header><span></span>Acme shop</header>
<main><h1>Checkout</h1>
<div class="card">
<div class="row"><span>Order</span><span>#42</span></div>
<div class="row"><span>Blue mug × 2</span><span>$30.00</span></div>
<div class="row"><span>Shipping</span><span>$5.00</span></div>
<div class="row total"><span>Total</span><span>$35.00</span></div>
</div>
<button id="pay" onclick="document.getElementById('done').style.display='block';this.disabled=true;document.title='paid'">Pay $35.00</button>
<div class="done" id="done">Order #42 placed. Receipt total: $30.00</div>
</main>`

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-browser-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  if (chromeExe) {
    shop = await serveTestPage(SHOP)
    // Opened where the demo's agent says it goes, so the pane's address reads /checkout.
    chrome = await launchChrome(chromeExe, `${shop.url}checkout`)
  }
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4',
      FLOW_APP_BROWSER_ENDPOINT: chrome?.endpoint ?? '' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
})

test.afterAll(async () => {
  await closeApp(app)
  chrome?.close()
  shop?.close()
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `chat-browser-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

async function narrow(check: () => Promise<void>) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 820))
  await page.setViewportSize({ width: 980, height: 820 })
  try {
    await check()
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
    await page.setViewportSize({ width: 1280, height: 820 })
  }
}

const box = () => page.getByTestId('composer-input')
const pane = () => page.getByTestId('browser-pane')
const tabs = () => pane().getByTestId('pane-tab')
const live = () => pane().locator('[data-testid=pane-tab][data-kind=live]')

async function ask(words: string) {
  await box().fill(words)
  await box().press('Enter')
}

/** The card, on its Chat tab (each test opens it, so one runs alone as well as after the other). */
async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.getByTestId('tab-conversation').click()
  await expect(page.getByTestId('chat-strip')).toBeVisible()
}

test('with the app not open in the pane, the chat says it isn’t running and offers Try it', async () => {
  await openCard()
  // A chat of its own. Its box is ready once it has focus.
  await page.getByTestId('chat-new').click()
  await expect(page.getByTestId('chat-chip').last()).toHaveAttribute('data-active', 'true')
  await expect(box()).toBeFocused()
  await ask('Click through checkout and tell me what breaks')
  await expect(page.getByTestId('user-message').last()).toContainText('Click through checkout')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('answer').last()).toContainText('The app isn’t running')
  await expect(page.getByTestId('answer').last()).toContainText('Try it')
  await expect(live()).toHaveCount(0)
})

test('a chat drives Flow’s browser: the pane opens it as a tab, the steps read in the chat, a screenshot shows small', async () => {
  test.skip(!chrome, 'no Chrome on this Mac')
  await openCard()
  await page.getByTestId('try-it-header').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(tabs()).toHaveText(['Acme', 'Admin', 'Mail inbox2'], { timeout: 15_000 })
  await expect(tabs().first()).toHaveAttribute('aria-selected', 'true')
  // A new chat, so it reads as one ask, its steps and the answer.
  await page.getByTestId('chat-new').click()
  await expect(page.getByTestId('chat-chip').last()).toHaveAttribute('data-active', 'true')
  await expect(page.getByTestId('chat')).not.toContainText('The app isn’t running')
  await ask('Click through checkout and tell me what breaks')

  // The first browser step opens Flow's browser beside the app's own tabs, and shows it while Flow uses it.
  await expect(live()).toHaveCount(1, { timeout: 10_000 })
  await expect(live()).toHaveAttribute('aria-selected', 'true')
  await expect(live()).toContainText('Flow’s browser')
  await expect(pane().getByTestId('claude-driving')).toHaveText('Flow is using it')
  await expect(pane().getByTestId('live-frame')).toBeVisible()
  await expect(pane().getByTestId('address')).toHaveValue('/checkout')
  await expect(pane().getByTestId('live-ring')).toBeVisible()
  await expect(tabs().evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')))).resolves.toEqual(['app', 'tool', 'mail', 'live'])
  // What the agent does there (as the chat says: Pay), so the pane shows it happening.
  const cdp = await chromium.connectOverCDP(chrome!.endpoint)
  try {
    const shopPage = cdp.contexts()[0].pages().find((p) => p.url().startsWith(shop!.url))!
    await shopPage.click('#pay')
  } finally {
    await cdp.close()
  }
  await expect(page.getByTestId('chat')).toContainText('Clicking Pay $35.00 button', { timeout: 10_000 })
  await page.waitForTimeout(600)
  await shot('driving')

  // Done: the steps read as what was done, the screenshot shows small, and the person may take over.
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 30_000 })
  await expect(page.getByTestId('answer').last()).toContainText('receipt total is $30.00')
  await expect(pane().getByTestId('chat-finished')).toBeVisible()
  await expect(pane().getByTestId('live-idle')).toHaveText('Flow’s browser')
  await expect(pane().getByTestId('live-ring')).toHaveCount(0)
  await expect(page.getByTestId('browser-shots').last().getByTestId('browser-shot')).toHaveCount(1)
  const chat = page.getByTestId('chat')
  await expect(chat).toContainText('took 5 steps in the browser')
  await shot('done')
  await narrow(async () => {
    await expect(live()).toBeVisible()
    await expect(page.getByTestId('browser-shot').last()).toBeVisible()
  })

  // Take over and hand back, as with a test Flow runs.
  await pane().getByTestId('takeover').click()
  await expect(pane().getByTestId('you-driving')).toHaveText("You're in control")
  await pane().getByTestId('takeover').click()
  await expect(pane().getByTestId('live-idle')).toBeVisible()

  // The app's own tab is still there; the live tab closes like a page opened beside it.
  await tabs().first().click()
  await expect(tabs().first()).toHaveAttribute('aria-selected', 'true')
  await live().getByTestId('close-tab').click()
  await expect(live()).toHaveCount(0)
})
