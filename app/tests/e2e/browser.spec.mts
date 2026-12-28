// The browser pane (design.md section 16) in the built app on demo data: Try it (⌘T, ⌘B) opens it beside a card and
// starts the app, which streams its steps and shows the card's app in a webview, the address bar shows the path only, navigation and tabs work,
// mailto: goes to the system, Comment on this screen reaches the chat's composer (build) or a review note (review), a
// review you started runs its PR by itself in an open pane,
// and each state reads in plain words: no setup, every slot in use, a failed start with its log, code changed.
// The demo slots (main/preview.ts) serve a little app of their own, so nothing here needs Docker or flow.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const ux = process.env.FLOW_APP_UX_SHOTS || join(root, 'test-results', 'shots', 'browser')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-browser-'))
  mkdirSync(ux, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_DEMO_APP: JSON.stringify({
        'invoices-empty-state': 'no_setup', 'webhook-retries': 'busy', 'login-rate-limit': 'fail', 'report-timezones': 'changed'
      })
    } as Record<string, string>
  })
  // Links that leave the app are recorded, never opened.
  await app.evaluate(({ shell }) => {
    const g = globalThis as { __opened?: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => void g.__opened!.push(url)
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

/** The window as a person sees it: webviews are their own surfaces, so the native capture is the true picture. */
async function shot(name: string) {
  await page.waitForTimeout(250)
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
  mkdirSync(ux, { recursive: true }) // another run may have cleared test-results meanwhile
  writeFileSync(join(ux, `${name}.png`), Buffer.from(png, 'base64'))
}

/** Runs script in the pane's visible webview, as a click by the person (a user gesture). */
async function inPage(script: string) {
  return app.evaluate(async ({ webContents }, code) => {
    const views = webContents.getAllWebContents().filter((w) => w.getType() === 'webview' && !w.isDestroyed())
    const view = views[views.length - 1]
    return view ? view.executeJavaScript(code, true) : null
  }, script)
}

/** What the pane's page, or the sign-in popup it opens, may have: the camera, microphone, location and notifications as
 * the page asks, and the clipboard read. */
const ASK = `Promise.all([...['camera', 'microphone', 'geolocation', 'notifications'].map((name) =>
  navigator.permissions.query({ name }).then((s) => name + ' ' + s.state)), Notification.requestPermission().then((p) => 'asked ' + p),
  navigator.clipboard.readText().then(() => 'clipboard read', (e) => 'clipboard ' + e.name)])`
const granted = ['camera granted', 'microphone granted', 'geolocation granted', 'notifications granted', 'asked granted', 'clipboard read']
const denied = ['camera denied', 'microphone denied', 'geolocation denied', 'notifications denied', 'asked denied', 'clipboard NotAllowedError']

/** The pane's page, focused (a clipboard read needs focus), then a sign-in popup it opens, each asked ASK. */
async function permissions(): Promise<{ page: unknown; popup: unknown }> {
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === 'webview').at(-1)?.focus())
  const inPane = await inPage(ASK)
  await inPage("window.open('/help', 'signin', 'width=400,height=400') && 'opened'")
  await expect.poll(() => app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().some((c) => c.getType() === 'window' && c.getURL().endsWith('/help')))).toBe(true)
  const inPopup = await app.evaluate(async ({ webContents }, code) => {
    const w = webContents.getAllWebContents().find((c) => c.getType() === 'window' && c.getURL().endsWith('/help'))!
    w.focus()
    return w.executeJavaScript(code, true)
  }, ASK)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('/help'))?.close())
  return { page: inPane, popup: inPopup }
}

/** Sends the pane's page to `url` and says whether it went to the system (shell.openExternal, recorded). */
async function toSystem(url: string): Promise<boolean> {
  await inPage(`location.href = ${JSON.stringify(url)}; 'sent'`)
  await page.waitForTimeout(300)
  return ((await app.evaluate(() => (globalThis as { __opened?: string[] }).__opened)) ?? []).includes(url)
}

const openCard = async (title: string, board: 'build' | 'review' = 'build') => {
  await page.getByTestId(`nav-${board}`).click()
  await page.getByText(title, { exact: true }).first().click()
}

const pane = () => page.getByTestId('browser-pane')

/** Each card remembers its own pane. A card with something to try opens it with Try it, which starts it; one without
 * yet (planned, or being built) has its app started once something on the card opens it, as a step to do in the app
 * does (openInPane, the event below), and Try it, pressed, closes it. */
async function openPane(task?: string) {
  if (task) {
    await page.evaluate((t) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: t, path: '/' } })), task)
    await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
    await expect(page.getByTestId('try-it-header')).toHaveAttribute('aria-pressed', 'true')
  } else {
    const tryIt = page.getByTestId('try-it-header')
    if ((await tryIt.getAttribute('aria-pressed')) !== 'true') await tryIt.click()
  }
  await expect(pane()).toBeVisible()
}

test('Try it (⌘B too) opens the pane beside the card, starts the app with its steps, and shows it', async () => {
  await openCard('Export members as CSV')
  // One button for the pane: Try it, no redundant Browser beside it (2026-12-14).
  const toggle = page.getByTestId('try-it-header')
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(toggle).toHaveText(/^Try it/)
  await shot('browser-not-running')
  // Every step the pane marks current, in order, as it happens: each lasts a moment only, too short to poll for on a
  // busy machine.
  await page.evaluate(() => {
    const seen: string[] = []
    const watch = new MutationObserver(() => {
      const now = document.querySelector('[data-testid=browser-pane] [data-testid=app-step][data-status=current]')?.textContent?.trim()
      if (now && seen[seen.length - 1] !== now) seen.push(now)
    })
    watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-status'] })
    ;(globalThis as { __currentSteps?: { seen: string[]; watch: MutationObserver } }).__currentSteps = { seen, watch }
  })
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(pane().getByTestId('app-starting')).toBeVisible()
  await expect(toggle).toHaveAttribute('data-state', 'starting')
  // While it starts, the toolbar keeps its shape: the path that will load, read-only, and Stop.
  await expect(pane().getByTestId('address')).toHaveValue('/')
  await expect(pane().getByTestId('address')).toHaveAttribute('readonly', '')
  await expect(pane().getByTestId('stop-app')).toBeVisible()
  await expect(pane().getByTestId('app-step')).toHaveText(['Restoring data', 'Starting', 'Waiting for it to answer'])
  await shot('browser-starting')
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  // Each step was the current one in turn.
  const steps = await page.evaluate(() => {
    const s = (globalThis as { __currentSteps?: { seen: string[]; watch: MutationObserver } }).__currentSteps!
    s.watch.disconnect()
    return s.seen
  })
  expect(steps).toEqual(['Restoring data', 'Starting', 'Waiting for it to answer'])
  const view = pane().getByTestId('browser-view')
  await expect(view).toHaveAttribute('partition', 'persist:slot-demo-1')
  await expect(pane().getByTestId('address')).toHaveValue('/')
  // Never a port, a host, or a slot number in the pane.
  await expect.poll(async () => (await inPage('document.title')) as string).toBe('Projects')
  const text = await pane().evaluate((el) => (el as HTMLElement).innerText)
  expect(text).not.toMatch(/localhost|127\.0\.0\.1|:\d{2,5}|slot \d/i)
  await shot('browser-running')
})

test('the address bar takes a path; back and forward work', async () => {
  const address = pane().getByTestId('address')
  await address.click()
  await address.fill('/settings/members')
  await address.press('Enter')
  await expect(address).toHaveValue('/settings/members')
  await expect.poll(async () => inPage('document.title')).toBe('Members')
  await pane().getByRole('button', { name: 'Back' }).click()
  await expect(address).toHaveValue('/')
  await pane().getByRole('button', { name: 'Forward' }).click()
  await expect(address).toHaveValue('/settings/members')
  await shot('browser-path')
  // A URL of another site is not this app: it opens in a tab of its own, with its full address, and the app's tab keeps
  // its page.
  await address.click()
  await address.fill('http://127.0.0.1:9/elsewhere')
  await address.press('Enter')
  const web = pane().locator('[data-testid=pane-tab][data-kind=web]')
  await expect(web).toHaveCount(1)
  await expect(web).toHaveAttribute('aria-selected', 'true')
  await expect(address).toHaveValue('http://127.0.0.1:9/elsewhere')
  await web.getByTestId('close-tab').click()
  await expect(web).toHaveCount(0)
  await expect(address).toHaveValue('/settings/members')
})

test('a page whose server is still starting says so, and reloads by itself once it answers', async () => {
  // /warming-up asks /api/warm, which answers 502 for its first 3 seconds, as a gateway before the backend is up.
  const address = pane().getByTestId('address')
  await address.click()
  await address.fill('/warming-up')
  await address.press('Enter')
  await expect(pane().getByTestId('app-unanswered')).toBeVisible({ timeout: 5000 })
  await expect(pane().getByTestId('app-unanswered')).toContainText('This page reloads once it answers')
  await shot('browser-unanswered')
  await expect.poll(async () => inPage("document.getElementById('warm')?.textContent"), { timeout: 15_000 }).toBe('Ready')
  await expect(pane().getByTestId('app-unanswered')).toHaveCount(0)
})

test('new-window links open as tabs, outside sign-ins stay in the pane, mailto goes to the system', async () => {
  await pane().getByTestId('address').fill('/')
  await pane().getByTestId('address').press('Enter')
  await expect(pane().getByTestId('address')).toHaveValue('/')
  await expect.poll(async () => inPage('document.title')).toBe('Projects')
  await inPage("document.getElementById('newtab').click()")
  // The one strip: the app, the stack's pages, and the new window's page after them, shown.
  const tabs = pane().getByTestId('pane-tab')
  await expect(tabs).toHaveCount(4)
  await expect(tabs.nth(3)).toHaveAttribute('aria-selected', 'true')
  await expect(pane().getByTestId('address')).toHaveValue('/help')
  // A web page's tab shows its page's icon, which the app fetches for the window (it loads no image from a local
  // server); the app's and the pages' tabs show what they are.
  await expect(tabs.locator('img')).toHaveCount(1)
  for (const icon of await tabs.locator('img').all()) {
    await expect(icon).toHaveAttribute('src', /^flow-file:\/\/favicon\/\d+\?u=/)
    await expect.poll(() => icon.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(1)
  }
  await shot('browser-tabs')
  await tabs.first().click()
  await expect(pane().getByTestId('address')).toHaveValue('/')
  await inPage("document.getElementById('mail').click()")
  await expect.poll(async () => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened)).toContain('mailto:help@example.com')
  // The person's own app (a build card) is a browser tab as any other: another app's link opens it, and the page and
  // its sign-in popup have what they ask for. A share or a remote session is never opened, whoever's page it is.
  expect(await toSystem('slack://open')).toBe(true)
  expect(await toSystem('smb://attacker.example/share')).toBe(false)
  expect(await permissions()).toEqual({ page: granted, popup: granted })
  await inPage("document.getElementById('signin').click()")
  await expect(pane().getByTestId('address-outside')).toHaveText('127.0.0.1')
  await expect(pane().getByTestId('address')).toHaveValue('/signed-in')
  // Close the extra tab again.
  await tabs.nth(3).hover()
  await tabs.nth(3).getByTestId('close-tab').click()
  await expect(tabs).toHaveCount(3)
})

test('the menu holds Copy link, Open in browser and Developer tools, and nothing else', async () => {
  await pane().getByRole('button', { name: 'More' }).click()
  await expect(pane().getByTestId('browser-menu').getByRole('menuitem')).toHaveText(['Copy link', 'Open in browser', 'Developer tools'])
  await expectWhole(pane().getByTestId('browser-menu'))
  await shot('browser-menu')
  await pane().getByRole('menuitem', { name: 'Open in browser' }).click()
  await expect.poll(async () => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened!.at(-1))).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/signed-in$/)
})

test('Screenshot to chat puts the screenshot in the chat composer, and says so', async () => {
  // Named for what it does (2026-12-14).
  await expect(pane().getByTestId('comment-screen')).toHaveAttribute('aria-label', 'Screenshot to chat')
  await pane().getByTestId('comment-screen').click()
  await expect(page.getByTestId('chat')).toBeVisible()
  const chip = page.getByTestId('chat').locator('img[alt]').first()
  await expect(chip).toBeVisible({ timeout: 5000 })
  await expect(pane().getByTestId('shot-note')).toContainText('Screenshot added to your message')
  // The cursor is in the box, which asks what is wrong with the screen.
  await expect(page.getByTestId('composer-input')).toBeFocused()
  await expect(page.getByTestId('composer-input')).toHaveAttribute('placeholder', /Say what’s wrong with this screen/)
  await shot('browser-comment-build')
})

test('Try it closes it, the pane\'s own button fills the window, and the card remembers', async () => {
  await expect(pane().getByTestId('pane-expand')).toHaveAttribute('aria-label', 'Fill the window')
  await pane().getByTestId('pane-expand').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'full')
  await shot('browser-full')
  // The pane alone hides the card: its title in the top bar brings the card back beside the pane.
  await page.getByTestId('title-show-card').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(page.getByTestId('title-show-card')).toHaveCount(0)
  // The pane's own button fills the window and puts it back beside the card (2026-12-14).
  await pane().getByTestId('pane-expand').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'full')
  await expect(pane().getByTestId('pane-expand')).toHaveAttribute('aria-label', 'Back beside the page')
  await pane().getByTestId('pane-expand').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  // A card left with the pane alone opens with the card in view, the pane beside it.
  await pane().getByTestId('pane-expand').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'full')
  await page.getByTestId('back').click()
  await openCard('Export members as CSV')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(page.locator('.browser-left')).toBeVisible()
  await pane().getByTestId('pane-expand').click()
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'full')
  // Esc takes the full pane back beside the card.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  // Try it, pressed while the pane is open, closes it; ⌘B, as it did, too.
  await page.getByTestId('try-it-header').click()
  await expect(page.getByTestId('browser-split')).toHaveCount(0)
  await expect(page.getByTestId('try-it-header')).toHaveAttribute('aria-pressed', 'false')
  // Closed, its state word says the app runs (the Browser button's dot, before).
  await expect(page.getByTestId('try-it-state')).toContainText('Running')
  await shot('browser-closed-running')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('browser-split')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+t')
  await page.getByTestId('back').click()
  await openCard('Export members as CSV')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
})

test('below 1200 px the pane is a sheet over the card; its Close and Esc close it', async () => {
  await page.setViewportSize({ width: 980, height: 760 })
  const split = page.getByTestId('browser-split')
  await expect(split).toHaveAttribute('data-layout', 'sheet')
  // The card stays underneath, its left part in view; the sheet covers the right 70%.
  const [whole, sheet] = await Promise.all([split.boundingBox(), page.getByTestId('browser-sheet').boundingBox()])
  expect(Math.abs(sheet!.width - whole!.width * 0.7)).toBeLessThan(2)
  expect(sheet!.x + sheet!.width).toBeCloseTo(whole!.x + whole!.width, 0)
  await expect(page.locator('.browser-left')).toBeVisible()
  await expect(pane().getByTestId('browser-view').first()).toBeVisible()
  await shot('browser-sheet')
  // Its handle sizes it (pane-sizes.spec.mts); a click there leaves it as it is.
  await page.getByTestId('sheet-handle').click()
  await expect(split).toHaveAttribute('data-layout', 'sheet')
  await page.getByTestId('pane-close').click()
  await expect(split).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(split).toHaveAttribute('data-layout', 'sheet')
  // The page in the pane takes focus as it loads, and keeps its own Esc then: wait for it, then focus the card.
  await expect.poll(async () => inPage('document.readyState')).toBe('complete')
  await page.waitForTimeout(200)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('Escape')
  await expect(split).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('a split remembered at 1440 comes back as a sheet at 1100, with the card dimmed under it', async () => {
  const split = page.getByTestId('browser-split')
  await page.getByTestId('back').click()
  await openCard('Export members as CSV')
  await openPane()
  await expect(split).toHaveAttribute('data-layout', 'split')
  await page.getByTestId('back').click()
  await page.setViewportSize({ width: 1100, height: 760 })
  await openCard('Export members as CSV')
  // The window's width now decides, not the split the card remembers.
  await expect(split).toHaveAttribute('data-layout', 'sheet')
  await expect(page.getByTestId('browser-handle')).toHaveCount(0)
  const [whole, scrim] = await Promise.all([split.boundingBox(), page.getByTestId('sheet-scrim').boundingBox()])
  expect(scrim).toEqual(whole)
  await shot('browser-sheet-restored')
  // A click on the dimmed card closes the sheet, and the card is whole again.
  await page.getByTestId('sheet-scrim').click({ position: { x: 40, y: 200 } })
  await expect(split).toHaveCount(0)
  await expect(page.locator('.browser-left')).toHaveCount(0)
  await expect(page.getByTestId('tab-conversation')).toBeVisible()
  await page.setViewportSize({ width: 1440, height: 900 })
})

test('no setup says what is needed', async () => {
  await page.getByTestId('back').click()
  await openCard('Show an empty state on the invoices page')
  await openPane('invoices-empty-state')
  await expect(pane().getByTestId('app-no-setup')).toContainText("Flow can't run this yet")
  await shot('browser-no-setup')
  // Setting it up happens here, with Claude (stacksetup.spec.mts walks it); no Terminal instructions.
  await expect(pane()).not.toContainText('flow stack init')
  await pane().getByTestId('setup').click()
  await expect(pane().getByTestId('stack-setup')).toBeVisible()
})

test('every slot in use lists the cards holding them, each with Stop', async () => {
  await page.getByTestId('back').click()
  await openCard('Add retries to webhook delivery')
  await openPane('webhook-retries')
  await expect(pane().getByTestId('app-busy')).toContainText('3 others are running')
  await expect(pane().getByTestId('holder')).toHaveCount(3)
  await shot('browser-busy')
  await pane().getByTestId('holder-stop').first().click()
  // Stop says what it did, as the engine has it; the pane was opened to try this card, so it starts in the freed slot.
  await expect(pane().getByTestId('stop-note')).toHaveText('Stopped.')
  await expect(pane().getByTestId('app-busy')).toHaveCount(0)
})

test('a failed start says why, with Retry and the log', async () => {
  await page.getByTestId('back').click()
  await openCard('Rate limit the login endpoint')
  // Opened, it starts, and here the start fails.
  await openPane('login-rate-limit')
  await expect(pane().getByTestId('app-failed')).toContainText("It didn't start", { timeout: 10_000 })
  await expect(pane().getByTestId('app-failed')).toContainText('It stopped while it was starting.')
  await shot('browser-failed')
  await pane().getByTestId('show-log').click()
  await expect(pane().getByTestId('app-log')).toContainText('container acme-api exited')
  await shot('browser-log')
  await pane().getByRole('button', { name: 'Close log' }).click()
  await pane().getByTestId('retry').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
})

test('code changed offers a restart', async () => {
  await page.getByTestId('back').click()
  await openCard('Show reports in the viewer’s timezone')
  await openPane()
  await expect(pane().getByTestId('code-changed')).toContainText('Code changed')
  await shot('browser-code-changed')
  await pane().getByTestId('restart').click()
  await expect(pane().getByTestId('code-changed')).toHaveCount(0, { timeout: 10_000 })
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
})

test('a review card runs the PR; Raise a finding makes a finding of your own with its screenshot', async () => {
  await openCard('Fix average', 'review')
  await expect(page.getByTestId('browser-split')).toHaveCount(0)
  // Try it runs the PR.
  await page.getByTestId('try-it-header').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await expect(pane().getByTestId('address')).toHaveValue('/')
  await pane().getByTestId('address').fill('/settings/members')
  await pane().getByTestId('address').press('Enter')
  await expect(pane().getByTestId('address')).toHaveValue('/settings/members')
  // A PR's page (in the same slot the build card used) has the strict rules: no other app's link, no share, and
  // neither it nor its sign-in popup gets the clipboard, camera, microphone, location or notifications.
  expect(await toSystem('mailto:author@example.com')).toBe(true)
  expect(await toSystem('slack://review')).toBe(false)
  expect(await toSystem('smb://attacker.example/review')).toBe(false)
  expect(await permissions()).toEqual({ page: denied, popup: denied })
  await pane().getByTestId('address').fill('/settings/members')
  await pane().getByTestId('address').press('Enter')
  await expect(pane().getByTestId('address')).toHaveValue('/settings/members')
  await expect(pane().getByTestId('comment-screen')).toHaveAttribute('aria-label', 'Raise a finding')
  await pane().getByTestId('comment-screen').click()
  await expect(pane().getByTestId('screen-note-text')).toHaveValue('On /settings/members: ')
  await pane().getByTestId('screen-note-text').pressSequentially('the export button has no label')
  await shot('browser-comment-review')
  await pane().getByTestId('screen-note-send').click()
  await expect(pane().getByTestId('screen-note')).toHaveCount(0)
  await expect(page.getByTestId('toast')).toHaveAttribute('data-tone', 'info')
  await expect(page.getByTestId('toast')).toContainText('Added to your findings, with the screenshot.')
  // It joins Findings as yours, already your comment, with its screenshot and the page it was raised on.
  await page.getByTestId('tab-decisions').click()
  await page.getByTestId('findings-comments-toggle').click()
  const mine = page.getByTestId('finding-row').filter({ hasText: 'the export button has no label' })
  await expect(mine).toHaveAttribute('data-source', 'own')
  await expect(mine).toHaveAttribute('data-state', 'comment')
  await mine.getByTestId('finding-open').click()
  const img = mine.getByTestId('finding-screenshot')
  await expect(img).toHaveJSProperty('complete', true)
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
  await mine.getByTestId('finding-details').click()
  await expect(mine.getByTestId('finding-raw')).toContainText('On /settings/members')
  await shot('browser-comment-draft')
})

test('dark mode', async () => {
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'dark'))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForTimeout(300)
  await shot('browser-running-dark')
  await page.getByTestId('back').click()
  await openCard('Add retries to webhook delivery')
  await page.waitForTimeout(300)
  await shot('browser-none-dark')
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'system'))
  await page.emulateMedia({ colorScheme: 'light' })
})

test('openInPane opens the pane, starts the app and loads the path (the walkthrough\'s Open in the app)', async () => {
  await page.getByTestId('back').click()
  await openCard('Make average handle empty lists')
  await expect(page.getByTestId('browser-split')).toHaveCount(0)
  // What openInPane('average-empty-lists', '/settings/members') sends.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: 'average-empty-lists', path: '/settings/members' } })))
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await expect(pane().getByTestId('address')).toHaveValue('/settings/members')
  await expect.poll(async () => inPage('document.title')).toBe('Members')
})

test('a review you started runs its PR by itself in an open pane; one you stopped waits for Run this PR', async () => {
  // The pane left open on a review whose app is not running: it starts the PR's app with no button to press.
  await page.evaluate(() => localStorage.setItem('flow.browser.review-onboarding-copy', JSON.stringify({ layout: 'split', ratio: 0.5 })))
  await openCard('Rewrite the onboarding emails', 'review')
  await expect(pane()).toBeVisible()
  await expect(pane().getByTestId('start-app')).toHaveCount(0)
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  await expect(pane().getByTestId('address')).toHaveValue('/')
  // A review whose app the person stopped on that card stays stopped until they run it again.
  await page.evaluate(() => {
    localStorage.setItem('flow.browser.review-billing-retries', JSON.stringify({ layout: 'split', ratio: 0.5 }))
    localStorage.setItem('flow.app-stopped.review-billing-retries', '1')
  })
  await openCard('Retry failed card payments', 'review')
  await expect(pane().getByTestId('app-none')).toBeVisible()
  await page.waitForTimeout(800)
  await expect(pane()).toHaveAttribute('data-state', 'none')
  await pane().getByTestId('start-app').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 10_000 })
  expect(await page.evaluate(() => localStorage.getItem('flow.app-stopped.review-billing-retries'))).toBeNull()
})
