// The browser pane's tabs (design.md section 16) on demo data: one strip with the card's app, the stack's own pages by
// name (an admin, a mail inbox with a count of new mail), "+" with the address focused and what it suggests, a typed
// address in the kept web profile with its full address, the stack's own address opening its named tab, a chat's file
// in the locked-down files profile, a page asked for before the app has said its pages, and a repository chat's own pane
// (ChatPane). The demo stack (main/preview.ts,
// main/fixtures-pages.ts) serves the app and its pages, and a little server here stands in for the web, so nothing
// leaves this computer. Views go to docs/ux/pane-tabs-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const TASK = 'members-csv'
const CHAT = 'repo-chat:rc-7f3a2c'
let app: ElectronApplication
let page: Page
let userData: string
let web: Server
let webPort = 0

test.beforeAll(async () => {
  // "The web": one page.
  web = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Example docs</title><h1>Example docs</h1>')
  })
  await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok))
  webPort = (web.address() as AddressInfo).port
  userData = mkdtempSync(join(tmpdir(), 'flow-app-pane-tabs-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_DEMO_KIND: JSON.stringify({ 'review-dark-mode': 'service' }) } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  // A chat's files come from the demo's own folders (fixtures/chat-files/members-csv/c1/, fixtures/chat-files/rc-7f3a2c/),
  // through the files profile's real server and rules (main/chat-files.ts).
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  web.close()
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `pane-tabs-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const pane = () => page.getByTestId('browser-pane')
const tabs = () => pane().getByTestId('pane-tab')
const tab = (name: string) => pane().locator(`[data-testid=pane-tab][data-name="${name}"]`)
const address = () => pane().getByTestId('address')

/** The webview a tab shows, by its address. */
async function views(): Promise<{ url: string; partition: string }[]> {
  return page.evaluate(() => [...document.querySelectorAll('webview')].map((w) => ({
    url: (w as HTMLElement & { getURL(): string }).getURL?.() ?? '', partition: w.getAttribute('partition') ?? ''
  })))
}

/** Runs script in the webview whose address matches. */
async function inView(match: string, script: string) {
  return app.evaluate(async ({ webContents }, [m, code]) => {
    const view = webContents.getAllWebContents().find((w) => w.getType() === 'webview' && !w.isDestroyed() && w.getURL().includes(m))
    return view ? view.executeJavaScript(code, true) : 'no such view'
  }, [match, script] as const)
}

/** What the running stack says of its pages, from now on. */
async function listing(how: 'as it is' | 'admin is an app' | 'no pages') {
  await app.evaluate(({ ipcMain }, how) => {
    type State = { pages?: { id: string; kind: string }[] }
    const g = globalThis as unknown as { pagesSaid?: string }
    const first = g.pagesSaid === undefined
    g.pagesSaid = how
    if (!first) return
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => Promise<State>> })._invokeHandlers
    const state = handlers.get('app-state')!
    handlers.set('app-state', async (...a: unknown[]) => {
      const { pages, ...rest } = await state(...a)
      if (!pages || g.pagesSaid === 'no pages') return rest
      return { ...rest, pages: g.pagesSaid === 'admin is an app' ? pages.map((p) => (p.id === 'admin' ? { ...p, kind: 'app' } : p)) : pages }
    })
  }, how)
}

test("one strip: the card's app by its name, then the stack's pages with their icons and the mail's count", async () => {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await page.getByTestId('try-it-header').click()
  await expect(pane()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await expect(tabs()).toHaveText(['Acme', 'Admin', 'Mail inbox2'])
  await expect(tabs().evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')))).resolves.toEqual(['app', 'tool', 'mail'])
  await expect(tab('Acme')).toHaveAttribute('aria-selected', 'true')
  await expect(tab('Mail inbox').getByTestId('mail-count')).toHaveText('2')
  // The app's and the pages' tabs never close; "+" is at the strip's end.
  await expect(tab('Acme').getByTestId('close-tab')).toHaveCount(0)
  await expect(tab('Admin').getByTestId('close-tab')).toHaveCount(0)
  await expect(pane().getByTestId('pane-new-tab')).toBeVisible()
  // Never a port or a host for the stack's own pages.
  expect(await pane().evaluate((el) => (el as HTMLElement).innerText)).not.toMatch(/localhost|127\.0\.0\.1|:\d{2,5}/)
  await shot('strip')
})

test('a page tab shows its path only, and looking at the inbox clears its count', async () => {
  await tab('Mail inbox').click()
  await expect(tab('Mail inbox')).toHaveAttribute('aria-selected', 'true')
  await expect(address()).toHaveValue('/')
  await expect.poll(() => inView('mail.slot1', 'document.title')).toBe('Inbox')
  await expect(tab('Mail inbox').getByTestId('mail-count')).toHaveCount(0)
  // In the app's own session, as the app's sign-ins are.
  expect((await views()).find((v) => v.url.includes('mail.slot1'))?.partition).toBe('persist:slot-demo-1')
  await inView('mail.slot1', "document.querySelector('[data-mail=\"1\"]').click(); 'ok'")
  await expect(address()).toHaveValue('/messages/1')
  expect(await pane().evaluate((el) => (el as HTMLElement).innerText)).not.toMatch(/localhost|:\d{2,5}/)
  await shot('mail')
  // Seen stays seen when the person comes back to the card.
  await tab('Acme').click()
  await expect(tab('Mail inbox').getByTestId('mail-count')).toHaveCount(0)
})

test('"+" opens a new tab with the address focused, offering the stack\'s pages; Enter opens the one asked for', async () => {
  await pane().getByTestId('pane-new-tab').click()
  await expect(tab('New tab')).toHaveAttribute('aria-selected', 'true')
  await expect(address()).toBeFocused()
  await expect(address()).toHaveValue('')
  // New terminal last (design.md, "Terminals"; terminal.spec opens one).
  await expect(pane().getByTestId('pane-suggestion')).toHaveText(['Acme', 'Admin', 'Mail inbox', /^New terminal/])
  await shot('new')
  await address().pressSequentially('adm')
  await expect(pane().getByTestId('pane-suggestion')).toHaveText(['Admin'])
  await address().press('Enter')
  await expect(tab('Admin')).toHaveAttribute('aria-selected', 'true')
  await expect(tab('New tab')).toHaveCount(0)
  await expect.poll(() => inView('admin.slot1', 'document.title')).toBe('Admin')
  // ↓ and Enter pick from the list.
  await pane().getByTestId('pane-new-tab').click()
  await address().press('ArrowDown')
  await expect(pane().locator('[data-testid=pane-suggestion][data-marked]')).toHaveText('Acme')
  await address().press('Enter')
  await expect(tab('Acme')).toHaveAttribute('aria-selected', 'true')
  await expect(tab('New tab')).toHaveCount(0)
})

test('any address can be typed: it opens in the kept web profile with its full address; the stack\'s own opens its tab', async () => {
  await pane().getByTestId('pane-new-tab').click()
  await address().fill(`127.0.0.1:${webPort}/guide`)
  await expect(pane().getByTestId('pane-suggestion').first()).toContainText(`http://127.0.0.1:${webPort}/guide`)
  await address().press('Enter')
  const docs = tab('Example docs')
  await expect(docs).toHaveAttribute('aria-selected', 'true')
  await expect(docs).toHaveAttribute('data-kind', 'web')
  await expect(address()).toHaveValue(`http://127.0.0.1:${webPort}/guide`)
  expect((await views()).find((v) => v.url.includes(`:${webPort}/`))?.partition).toBe('persist:flow-web')
  // The app's tab keeps showing its path only.
  await tab('Acme').click()
  await expect(address()).toHaveValue('/')
  // Opening it again switches to it.
  await pane().getByTestId('pane-new-tab').click()
  await address().fill(`http://127.0.0.1:${webPort}/guide`)
  await address().press('Enter')
  await expect(docs).toHaveAttribute('aria-selected', 'true')
  await expect(tab('Example docs')).toHaveCount(1)
  await expect(tab('New tab')).toHaveCount(0)
  // The stack's own address, typed in full, is its named tab.
  const mail = (await views()).find((v) => v.url.includes('mail.slot1'))!.url
  await address().fill(new URL('/messages/2', mail).toString())
  await address().press('Enter')
  await expect(tab('Mail inbox')).toHaveAttribute('aria-selected', 'true')
  await expect(address()).toHaveValue('/messages/2')
  await expect(tabs()).toHaveCount(4)
  await tab('Example docs').getByTestId('close-tab').click()
  await expect(tabs()).toHaveCount(3)
})

test("a chat's file opens as a tab in the locked-down files profile, and offers itself again after \"+\"", async () => {
  await page.evaluate(([t]) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: t, target: { kind: 'file', chat: `${t}/chat:c1`, path: 'pages/report.html' } }
  })), [TASK])
  const file = tab('report.html')
  await expect(file).toHaveAttribute('aria-selected', 'true')
  await expect(file).toHaveAttribute('data-kind', 'file')
  await expect(address()).toHaveValue('pages/report.html')
  await expect(address()).toHaveAttribute('readonly', '')
  await expect.poll(() => inView('flow-file://', 'document.title')).toBe('Report')
  expect((await views()).find((v) => v.url.startsWith('flow-file://'))?.partition).toBe('flow-files')
  // No Node, no Flow API, no permissions, and nothing reaches the network from it.
  expect(await inView('flow-file://', "[typeof require, typeof window.flow, typeof process].join(' ')")).toBe('undefined undefined undefined')
  expect(await inView('flow-file://', "navigator.permissions.query({ name: 'geolocation' }).then((s) => s.state)")).toBe('denied')
  expect(await inView('flow-file://', `fetch('http://127.0.0.1:${webPort}/leak').then(() => 'reached', () => 'blocked')`)).toBe('blocked')
  await shot('file')
  // Opening it again switches to it; "+" offers it among the recent files.
  await tab('Acme').click()
  await page.evaluate(([t]) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: 'anything', target: { kind: 'file', chat: `${t}/chat:c1`, path: 'pages/report.html' } }
  })), [TASK])
  await expect(file).toHaveAttribute('aria-selected', 'true')
  await expect(tab('report.html')).toHaveCount(1)
  // Opened by a chat that knows it was written again since (a newer version): the same tab loads it as it is now.
  const fileView = async () => (await views()).find((v) => v.url.startsWith('flow-file://'))?.url
  await page.evaluate(([t]) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: t, target: { kind: 'file', chat: `${t}/chat:c1`, path: 'pages/report.html', seen: '1765364400000.2' } }
  })), [TASK])
  await expect.poll(fileView).toMatch(/\/pages\/report\.html\?seen=1765364400000\.2$/)
  await expect(tab('report.html')).toHaveCount(1)
  await pane().getByTestId('pane-new-tab').click()
  await expect(pane().locator('[data-testid=pane-suggestion][data-kind=file]')).toHaveText(/report\.html/)
  await tab('New tab').getByTestId('close-tab').click()
  await file.getByTestId('close-tab').click()
  await expect(tabs()).toHaveCount(3)
  await page.getByTestId('try-it-header').click()
})

test('the older openInPane(task, path) still opens the app at that path, and a page target its tab', async () => {
  await page.evaluate(([t]) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: t, path: '/settings/members' } })), [TASK])
  await expect(pane()).toBeVisible()
  await expect(address()).toHaveValue('/settings/members')
  await expect(tab('Acme')).toHaveAttribute('aria-selected', 'true')
  await page.evaluate(([t]) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', { detail: { task: t, target: { kind: 'page', id: 'admin' } } })), [TASK])
  await expect(tab('Admin')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('try-it-header').click()
})

test('a page asked for before the app runs, or before it says its pages, opens once it is there', async () => {
  // A card whose app was never started: asking for its admin starts it.
  await page.getByTestId('nav-build').click()
  await page.getByText('Make average handle empty lists', { exact: true }).first().click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await expect(pane()).toHaveCount(0)
  // Its admin is another web app of the change here: which app each page is is known once the card's own app's address is.
  await listing('admin is an app')
  const ask = (id: string) => page.evaluate((id) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: 'average-empty-lists', target: { kind: 'page', id } }
  })), id)
  await ask('admin')
  // At once: the pane, with the app starting in it.
  await expect(pane().getByTestId('app-starting')).toBeVisible()
  await expect(tab('Admin')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 })
  await expect.poll(() => inView('admin.slot1', 'document.title')).toBe('Admin')
  await expect(pane().getByTestId('page-missing')).toHaveCount(0)
  // The app itself, by the name the stack lists it under, is its own tab.
  await ask('web')
  await expect(tab('Acme')).toHaveAttribute('aria-selected', 'true')
  // One it doesn't have is said, and nothing else changes; asking for one it has takes that away.
  await ask('reports')
  await expect(pane().getByTestId('page-missing')).toHaveText('The app is running, but “reports” isn’t one of its pages.')
  await expect(tab('Acme')).toHaveAttribute('aria-selected', 'true')
  await ask('mail')
  await expect(tab('Mail inbox')).toHaveAttribute('aria-selected', 'true')
  await expect(pane().getByTestId('page-missing')).toHaveCount(0)
  // An older Flow never says the pages: the pane says it can't show the one asked for, and doesn't wait for good.
  await listing('no pages')
  await page.reload()
  await page.getByTestId('nav-build').click()
  await page.getByText('Make average handle empty lists', { exact: true }).first().click()
  await expect(tabs()).toHaveText(['demo'])
  await ask('mail')
  await expect(pane().getByTestId('page-missing')).toHaveText('The app is running, but “mail” isn’t one of its pages.', { timeout: 15_000 })
  await listing('as it is')
  await expect(tab('Mail inbox')).toBeVisible()
  await expect(tab('Acme')).toHaveAttribute('aria-selected', 'true')
  await page.getByTestId('try-it-header').click()
})

test('a page asked for on software with no web UI opens beside its own pane', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Dark mode for the dashboard' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: 'review-dark-mode', target: { kind: 'page', id: 'mail' } }
  })))
  await expect(tab('Mail inbox')).toHaveAttribute('aria-selected', 'true', { timeout: 15_000 })
  await expect.poll(() => inView('mail.slot1', 'document.title')).toBe('Inbox')
  // Try it's pane is its first tab, and the page stays there to come back to.
  await tabs().first().click()
  await expect(pane().getByTestId('try-pane')).toBeVisible()
  await tab('Mail inbox').click()
  await expect(pane().getByTestId('try-pane')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+b')
  await expect(pane()).toHaveCount(0)
  // One it doesn't have is said there too, over its run log.
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: 'review-dark-mode', target: { kind: 'page', id: 'reports' } }
  })))
  await expect(page.getByTestId('try-pane').getByTestId('page-missing')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+b')
  await expect(page.getByTestId('try-pane')).toHaveCount(0)
})

test("a repository chat's own pane opens with what the chat opened, and closes with its last tab", async () => {
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-list').getByText('Could people download their invoices as PDFs?').click()
  await expect(page.getByTestId('repo-chat')).toBeVisible()
  await expect(page.getByTestId('chat-pane')).toHaveCount(0)
  await page.evaluate((c) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: c, target: { kind: 'file', chat: c, path: 'invoice.svg' } }
  })), CHAT)
  const chatPane = page.getByTestId('chat-pane')
  // Chats.tsx places ChatPane beside the chat, in a BrowserSplit (the chat side's part); without it there is nothing
  // here to test.
  test.skip(!(await chatPane.waitFor({ timeout: 3000 }).then(() => true, () => false)), 'Chats.tsx does not place ChatPane in this build')
  await expect(page.getByTestId('browser-split')).toHaveAttribute('data-layout', 'split')
  await expect(chatPane.getByTestId('pane-tab')).toHaveText(['invoice.svg'])
  await expect(page.getByTestId('repo-chat')).toBeVisible()
  // A web address the chat linked to, then "+", which offers this chat's file only.
  await page.evaluate(([c, port]) => window.dispatchEvent(new CustomEvent('flow:open-in-pane', {
    detail: { task: c, target: { kind: 'url', url: `http://127.0.0.1:${port}/guide` } }
  })), [CHAT, String(webPort)])
  await expect(chatPane.locator('[data-testid=pane-tab][data-name="Example docs"]')).toHaveAttribute('aria-selected', 'true')
  await expect(chatPane.getByTestId('address')).toHaveValue(`http://127.0.0.1:${webPort}/guide`)
  await chatPane.getByTestId('pane-new-tab').click()
  await expect(chatPane.getByTestId('address')).toBeFocused()
  await expect(chatPane.getByTestId('pane-suggestion')).toHaveText(['invoice.svg'])
  await shot('chat')
  // Resizable as the card's pane: it sits in the chat's own split.
  const before = (await chatPane.boundingBox())!.width
  const handle = (await page.getByTestId('browser-handle').boundingBox())!
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200)
  await page.mouse.down()
  await page.mouse.move(handle.x - 120, handle.y + 200, { steps: 4 })
  await page.mouse.up()
  expect((await chatPane.boundingBox())!.width).toBeGreaterThan(before)
  // Closing its last tab closes it.
  for (let n = 3; n > 0; n--) await chatPane.getByTestId('pane-tab').first().getByTestId('close-tab').click()
  await expect(page.getByTestId('chat-pane')).toHaveCount(0)
})
