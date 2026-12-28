// A chat's own files (design.md section 37) on the demo data (FLOW_APP_DEMO_FILES=1, src/main/fixtures-chats.ts): a
// repository chat whose agent wrote demo.html and chart.png into the chat's folder (fixtures/chat-files/rc-5ee0a1).
// The chart shows inline and opens in the media viewer; the files are chips under the reply, a page opening as a tab
// in the chat's own pane beside it; a link opens there too, and in the browser with ⌘-click. The pane's files profile
// serves the chat's folder only, under a policy that keeps a page from Flow and this machine. Shots:
// docs/ux/chats-files-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
const CHAT = 'repo-chat:rc-5ee0a1'
let app: ElectronApplication
let page: Page
let userData: string

/** A chat file's address, as renderer/src/api.ts fileUrl makes it, with no version (read each time). */
const fileUrl = (chat: string, path: string) =>
  `flow-file://${Buffer.from(chat).toString('hex').match(/.{1,60}/g)!.join('.')}/${path}`
/** The same with the version its chat knows: when the turn that last wrote or named it started, and that step
 * (shared/chat-files.ts fileStamps). */
const SEEN = /^\d+\.\d+$/
const versioned = (chat: string, path: string) => new RegExp(`^${fileUrl(chat, path).replace(/[.]/g, '\\.')}\\?seen=\\d+\\.\\d+$`)

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-chat-files-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '4', FLOW_APP_DEMO_FILES: '1' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    const g = globalThis as { __external?: string[] }
    g.__external = []
    shell.openExternal = async (u: string) => void g.__external!.push(u)
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  // What the chat asks the pane for (chat-open.ts), as the pane hears it.
  await page.evaluate(() => {
    const w = window as unknown as { __opened: unknown[] }
    w.__opened = []
    window.addEventListener('flow:chat-open', (e) => w.__opened.push((e as CustomEvent).detail))
  })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `chats-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const opened = () => page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened)

test("a reply's chart shows inline and opens in the media viewer", async () => {
  await expect(page.getByTestId('nav-chat')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+3')
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('How do invoice totals add up?')
  const image = page.getByTestId('chat-image')
  await expect(image).toBeVisible()
  await expect(image).toHaveAttribute('src', versioned(CHAT, 'chart.png'))
  const chart = (await image.getAttribute('src'))!
  await expect.poll(() => image.evaluate((i: HTMLImageElement) => i.complete && [i.naturalWidth, i.getBoundingClientRect().width])).toEqual([560, 562])
  await expect(page.getByTestId('browser-toggle')).toHaveCount(0)
  await expect(page.getByTestId('chat-pane')).toHaveCount(0)
  await shot('files')
  // The same address wherever it shows, so the viewer shows what the window has.
  await image.click()
  await expect(page.getByTestId('viewer-image')).toHaveAttribute('src', chart)
  await expect(page.getByTestId('viewer-caption')).toHaveText('Totals by month')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('media-viewer')).toHaveCount(0)
})

test('the files the turn made are chips: a picture opens the viewer, a page a tab beside the chat', async () => {
  // Wide enough for the list of chats, the chat and its pane side by side: narrower, the pane is over the chat.
  await page.setViewportSize({ width: 1440, height: 820 })
  const chips = page.getByTestId('file-chip')
  await expect(chips).toHaveCount(2)
  await expect(chips.nth(0)).toHaveText('demo.html')
  await expect(chips.nth(0)).toHaveAttribute('data-kind', 'page')
  await expect(chips.nth(1)).toHaveText('chart.png')
  await chips.nth(1).click()
  await expect(page.getByTestId('viewer-image')).toHaveAttribute('src', (await page.getByTestId('chat-image').getAttribute('src'))!)
  await page.keyboard.press('Escape')
  expect(await opened()).toEqual([])

  await chips.nth(0).click()
  expect(await opened()).toEqual([{ chat: CHAT, target: { kind: 'file', chat: CHAT, path: 'demo.html', seen: expect.stringMatching(SEEN) } }])
  // The chat's own pane opens beside it, resizable, and the Browser toggle hides and shows it again.
  await expect(page.getByTestId('chat-pane')).toHaveAttribute('data-chat', CHAT)
  await expect(page.getByTestId('browser-handle')).toBeVisible()
  await page.getByTestId('browser-toggle').click()
  await expect(page.getByTestId('chat-pane')).toHaveCount(0)
  await page.getByTestId('browser-toggle').click()
  await expect(page.getByTestId('chat-pane')).toBeVisible()
})

test('a link opens as a tab beside the chat, and in the browser with ⌘-click', async () => {
  const link = page.getByTestId('chat-link').filter({ hasText: 'the number format guide' })
  await expect(link).toHaveAttribute('title', /Opens beside the chat/)
  await link.click()
  expect((await opened()).at(-1)).toEqual({ chat: CHAT, target: { kind: 'url', url: 'https://example.com/docs/number-format' } })
  expect(await app.evaluate(() => (globalThis as { __external?: string[] }).__external)).toEqual([])
  await link.click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })
  expect(await app.evaluate(() => (globalThis as { __external?: string[] }).__external)).toEqual(['https://example.com/docs/number-format'])
  expect(await opened()).toHaveLength(2)
})

test("the files profile serves the chat's folder only, and a page there reaches nothing else", async () => {
  // The window itself gets only the folder's pictures.
  const status = (u: string) => page.evaluate((x) => fetch(x).then((r) => r.status, () => 0), u)
  expect(await status(fileUrl(CHAT, 'chart.png'))).toBe(200)
  expect(await status(fileUrl(CHAT, 'demo.html'))).toBe(404)
  const out = await app.evaluate(async ({ BrowserWindow }, { url, other }) => {
    const w = new BrowserWindow({ show: false, webPreferences: { partition: 'flow-files' } })
    try {
      await w.loadURL(url)
      const js = (code: string) => w.webContents.executeJavaScript(code)
      await js("document.getElementById('discount').value = 20; document.getElementById('discount').dispatchEvent(new Event('input'))")
      return {
        title: await js('document.title'),
        total: await js("document.querySelector('tr.total td:last-child').textContent"),
        own: await js("fetch('chart.png').then(r => r.status, () => 0)"),
        flow: await js("fetch('http://127.0.0.1:9/api/tasks').then(r => r.status, () => 'refused')"),
        another: await js(`fetch(${JSON.stringify(other)}).then(r => r.status, () => 'refused')`),
        outside: await js("fetch('../../chat.json').then(r => r.status, () => 'refused')")
      }
    } finally {
      w.destroy()
    }
  }, { url: fileUrl(CHAT, 'demo.html'), other: fileUrl('repo-chat:rc-7f3a2c', 'demo.html') })
  expect(out).toEqual({ title: 'Invoice totals', total: '136.88', own: 200, flow: 'refused', another: 'refused', outside: 404 })
})
