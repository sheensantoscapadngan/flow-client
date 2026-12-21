// Links in a terminal (design.md, "Terminals") on demo data, with a real shell printing them: a link a program marked
// (OSC 8) and a web address in plain text behave the same. A click opens a web page at once beside the card, with no
// question from the system and no window of its own; ⌘-click, the card's own PR or repository, and a terminal outside
// any card open it in the person's browser; a link that is not a web page opens nothing and says so where it was
// clicked. The pointer over a link is told where a click takes it. The shell is /bin/sh with a throwaway HOME; the
// addresses are this computer's own closed port, so nothing is asked of the network.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string
let home: string
const TMP = '/tmp/flow-e2e'
/** Every question the system was made to ask (a link must never ask one). */
const dialogs: string[] = []
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  userData = mkdtempSync(join(tmpdir(), 'flow-app-terminal-links-'))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-terminal-links-home-')))
  writeFileSync(join(home, '.profile'), "PS1='$ '; export PS1\n")
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_INHERIT_ENV: '1', SHELL: '/bin/sh', HOME: home, ENV: '', BASH_ENV: '', TMPDIR: TMP
    } as Record<string, string>
  })
  // What would have left the app for the person's browser is kept here instead.
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = async (url: string) => void g.__opened.push(url)
  })
  page = await app.firstWindow()
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

const pane = () => page.getByTestId('browser-pane')
const panel = () => page.getByTestId('card-terminal-panel')
const note = () => page.getByTestId('terminal-link-note')
const web = () => pane().locator('[data-testid=pane-tab][data-kind=web]')
const opened = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.splice(0))
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

/** The terminal a panel shows, running. */
async function running(where: Locator): Promise<Locator> {
  const term = where.locator('[data-testid=terminal][data-visible]')
  await expect(term).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  return term
}

async function typeIn(term: Locator, line: string) {
  await term.getByTestId('terminal-screen').click({ position: { x: 600, y: 8 } })
  await page.keyboard.type(line)
  await page.keyboard.press('Enter')
}

/** Prints a link the program marks (OSC 8): `text` shown, `url` behind it. The text is quoted apart, so the line typed
 * does not hold the words the output does. */
const marked = (term: Locator, url: string, text: string) =>
  typeIn(term, `printf '\\033]8;;${url}\\007${text.slice(0, 3)}''${text.slice(3)}\\033]8;;\\007\\n'`)

/** The middle of the last place the terminal shows `text`, on the screen. */
async function pointOf(term: Locator, text: string): Promise<{ x: number; y: number }> {
  await expect(term.locator('.xterm-rows')).toContainText(text)
  const at = await term.locator('.xterm-rows').evaluate((rows, needle) => {
    const walk = document.createTreeWalker(rows, NodeFilter.SHOW_TEXT)
    let found: { x: number; y: number } | null = null
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const i = (n.nodeValue ?? '').lastIndexOf(needle)
      if (i < 0) continue
      const r = document.createRange()
      r.setStart(n, i)
      r.setEnd(n, i + needle.length)
      const b = r.getBoundingClientRect()
      found = { x: b.left + b.width / 2, y: b.top + b.height / 2 }
    }
    return found
  }, text)
  expect(at, `“${text}” on the terminal's screen`).not.toBeNull()
  return at!
}

/** Moves onto `text` in the terminal, waits for what the link says, and clicks it (with ⌘ when asked). */
async function clickLink(term: Locator, text: string, o: { mod?: boolean; says: RegExp | string }) {
  const at = await pointOf(term, text)
  await page.mouse.move(at.x - 3, at.y)
  await page.mouse.move(at.x, at.y)
  await expect(note()).toBeVisible()
  await expect(note()).toHaveAttribute('data-state', 'hover')
  await expect(note()).toContainText(o.says)
  if (o.mod) await page.keyboard.down(MOD)
  await page.mouse.click(at.x, at.y)
  if (o.mod) await page.keyboard.up(MOD)
  return at
}

async function openBuild() {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await expect(page.getByTestId('try-it-header')).toBeVisible()
}

test('a link a program marked opens beside the card at once: no question, no window, nothing sent to the browser', async () => {
  await openBuild()
  await page.getByTestId('card-terminal-button').click()
  const term = await running(panel())
  await marked(term, 'http://127.0.0.1:9/orders/42', 'order-page')
  await expect(pane()).toHaveCount(0)
  await clickLink(term, 'order-page', { says: 'Opens beside the card.' })
  // The pointer was told where it leads, the address it hides included.
  await expect(pane()).toBeVisible()
  await expect(web()).toHaveCount(1)
  await expect(pane().getByTestId('address')).toHaveValue('http://127.0.0.1:9/orders/42')
  // The terminal stays, below the pane.
  await expect(panel()).toBeVisible()
  expect(dialogs).toEqual([])
  expect(await windows()).toBe(1)
  expect(await opened()).toEqual([])
})

test('a web address in plain text opens the same way', async () => {
  const term = await running(panel())
  // Quoted apart, so the line typed does not hold the address the output does.
  await typeIn(term, "echo see http://127.0.0.1:9/pl''ain/7 for more")
  await clickLink(term, 'plain/7', { says: 'Opens beside the card.' })
  await expect(pane().getByTestId('address')).toHaveValue('http://127.0.0.1:9/plain/7')
  expect(dialogs).toEqual([])
  expect(await windows()).toBe(1)
  expect(await opened()).toEqual([])
})

test('⌘-click opens a link in the person’s browser, marked or plain', async () => {
  const term = await running(panel())
  const tabs = await web().count()
  await marked(term, 'http://127.0.0.1:9/orders/43', 'next-order')
  await clickLink(term, 'next-order', { mod: true, says: 'Opens beside the card.' })
  await expect.poll(opened).toEqual(['http://127.0.0.1:9/orders/43'])
  await typeIn(term, "echo http://127.0.0.1:9/pl''ain/8")
  await clickLink(term, 'plain/8', { mod: true, says: 'to open it in your browser' })
  await expect.poll(opened).toEqual(['http://127.0.0.1:9/plain/8'])
  await expect(web()).toHaveCount(tabs)
  expect(dialogs).toEqual([])
})

test('a link that is not a web page opens nothing and says so where it was clicked', async () => {
  const term = await running(panel())
  const tabs = await web().count()
  await marked(term, 'file:///tmp/flow-e2e/notes.txt', 'notes-file')
  const at = await clickLink(term, 'notes-file', { says: 'Flow opens only web links (http and https) from a terminal, not “file:” links.' })
  await expect(note()).toHaveAttribute('data-state', 'refused')
  await expect(note()).toHaveText(/Not opened\. Flow opens only web links \(http and https\) from a terminal, not “file:” links\./)
  await expect(note().getByTestId('terminal-link-url')).toHaveText('file:///tmp/flow-e2e/notes.txt')
  // Where it was clicked: right by the pointer, inside the window.
  const box = (await note().boundingBox())!
  expect(Math.abs(box.y + box.height - at.y)).toBeLessThan(40)
  expect(box.x).toBeGreaterThan(at.x - 20)
  expect(box.x + box.width).toBeLessThanOrEqual(1440)
  // It stays when the pointer moves off (to the empty end of its line), long enough to read.
  await page.mouse.move(at.x + 400, at.y)
  await page.mouse.move(at.x + 420, at.y)
  await expect(note()).toHaveAttribute('data-state', 'refused')
  await expect(web()).toHaveCount(tabs)
  expect(dialogs).toEqual([])
  expect(await windows()).toBe(1)
  expect(await opened()).toEqual([])
})

test('a review’s own PR and repository open in the person’s browser; another site opens beside the review', async () => {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toHaveText('Fix average')
  await page.getByTestId('card-terminal-button').click()
  const term = await running(panel())
  await marked(term, 'https://github.com/acme/app/pull/7/files', 'their-changes')
  await clickLink(term, 'their-changes', { says: 'Opens in your browser.' })
  await expect.poll(opened).toEqual(['https://github.com/acme/app/pull/7/files'])
  await typeIn(term, "echo https://github.com/acme/app/iss''ues/3")
  await clickLink(term, 'issues/3', { says: 'Opens in your browser.' })
  await expect.poll(opened).toEqual(['https://github.com/acme/app/issues/3'])
  await expect(pane()).toHaveCount(0)
  await marked(term, 'http://127.0.0.1:9/docs', 'the-docs')
  await clickLink(term, 'the-docs', { says: 'Opens beside the card.' })
  await expect(pane().getByTestId('address')).toHaveValue('http://127.0.0.1:9/docs')
  expect(await opened()).toEqual([])
  expect(dialogs).toEqual([])
})

test('a terminal outside any card has no pane: its links open in the person’s browser', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('Control+Backquote')
  const term = await running(page.getByTestId('terminal-panel'))
  await marked(term, 'http://127.0.0.1:9/orders/44', 'home-order')
  await clickLink(term, 'home-order', { says: 'Opens in your browser.' })
  await expect.poll(opened).toEqual(['http://127.0.0.1:9/orders/44'])
  await expect(pane()).toHaveCount(0)
  expect(dialogs).toEqual([])
  expect(await windows()).toBe(1)
})
