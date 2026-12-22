// Files in a terminal (design.md, "Terminals") on demo data: a picture pasted into a card's terminal is sent to the
// card (the demo keeps it as the engine does, in a folder of the card's attachments, and says where) and its path is
// typed at the prompt, then a space, never Enter: the shell finds the file there. "Sending picture…" shows at once.
// A clipboard with real text beside a picture pastes the text, as before. A picture pasted into a terminal outside any
// card is kept in the app's own folder. On a card whose machine runs an older Flow (its upload says nowhere), the paste
// says that Flow needs an update, with Try again, and types nothing. The shell is /bin/sh with a throwaway HOME, so
// nobody's startup files run.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let userData: string
let home: string
const TMP = '/tmp/flow-e2e'
// Where the demo keeps the card's uploads (main/fixtures.ts upload, as lib/flowattach.py keeps them in the task).
const kept = join(TMP, 'flow-demo-attachments', 'members-csv')

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  rmSync(kept, { recursive: true, force: true })
  userData = mkdtempSync(join(tmpdir(), 'flow-app-termpaste-'))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-termpaste-home-')))
  writeFileSync(join(home, '.profile'), "PS1='$ '; export PS1\n")
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_INHERIT_ENV: '1', SHELL: '/bin/sh', HOME: home, ENV: '', BASH_ENV: '', TMPDIR: TMP,
      // inference-2 runs "Rate limit the login endpoint" on an older Flow (main/fixtures-machines.ts).
      FLOW_APP_DEMO_MACHINES: '1'
    } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
  rmSync(kept, { recursive: true, force: true })
})

const panel = () => page.getByTestId('card-terminal-panel')
const shown = (where = panel()) => where.locator('[data-testid=terminal][data-visible]')
/** What the shown terminal has on its screen, its rows joined (a long path wraps). */
const screenText = async (where = panel()) => (await shown(where).locator('.xterm-rows').innerText()).replace(/\n/g, '')

/**
 * Pastes into the shown terminal as the system's paste does (⌘V): a paste event on xterm's textarea carrying a PNG,
 * drawn here, and `text` beside it. Gives how long the "Sending picture…" note took to show, in ms.
 */
async function pastePicture(where: ReturnType<typeof panel>, text = ''): Promise<number | null> {
  const id = await shown(where).getAttribute('data-id')
  return page.evaluate(async ({ id, text }) => {
    const canvas = new OffscreenCanvas(40, 24)
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#2563eb'
    ctx.fillRect(0, 0, 40, 24)
    const png = await canvas.convertToBlob({ type: 'image/png' })
    const dt = new DataTransfer()
    dt.items.add(new File([png], 'image.png', { type: 'image/png' }))
    if (text) dt.setData('text/plain', text)
    const term = document.querySelector(`[data-testid=terminal][data-id="${id}"]`)!
    const w = window as unknown as { noteAt?: number }
    w.noteAt = undefined
    const seen = new MutationObserver(() => {
      if (w.noteAt === undefined && term.querySelector('[data-testid=terminal-sending]')) w.noteAt = performance.now()
    })
    seen.observe(term, { childList: true, subtree: true })
    const start = performance.now()
    term.querySelector('textarea')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 300))
    seen.disconnect()
    return w.noteAt === undefined ? null : w.noteAt - start
  }, { id, text })
}

test.describe.configure({ mode: 'serial' })

/** A word the shell prints each of its arguments as, one after another on one line: <first><second>. */
const ARGS = "printf '<%s>' "

test('a picture pasted into a card’s terminal is sent to the card and its path typed, then a space: the file is there', async () => {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await page.getByTestId('card-terminal-button').click()
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await shown().getByTestId('terminal-screen').click()
  // What the shell makes of the typed path: each argument it gets, printed between < and >.
  await page.keyboard.type(ARGS)
  const ms = await pastePicture(panel())
  console.log(`paste → "Sending picture…" shown: ${ms?.toFixed(1)} ms`)
  expect(ms).not.toBeNull()
  expect(ms!).toBeLessThan(100)
  await expect.poll(() => (existsSync(kept) ? readdirSync(kept) : []).length, { timeout: 10_000 }).toBe(1)
  const name = readdirSync(kept)[0]
  // Named as the engine names an upload: its time, four hex digits, then the pasted screenshot's name.
  expect(name).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}-Screenshot_\d{4}-\d\d-\d\d_at_\d\d\.\d\d\.\d\d\.png$/)
  const path = join(kept, name)
  expect([...readFileSync(path).subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  await expect(panel().getByTestId('terminal-sending')).toHaveCount(0, { timeout: 10_000 })
  // Typed after what was there and not run (no output yet), then a space: what is typed next is another argument.
  expect(await screenText()).not.toContain(`<${kept}`)
  await page.keyboard.type('end')
  await page.keyboard.press('Enter')
  await expect.poll(() => screenText()).toContain(`<${path}><end>`)
})

test('real text beside a picture pastes the text, as before, and sends nothing', async () => {
  await shown().getByTestId('terminal-screen').click()
  await pastePicture(panel(), 'echo pasted""words')
  await page.keyboard.press('Enter')
  await expect.poll(() => screenText()).toContain('pastedwords')
  expect(readdirSync(kept)).toHaveLength(1)
})

test('a picture pasted into a terminal outside any card is kept in the app’s own folder', async () => {
  await page.getByTestId('nav-build').click()
  await page.keyboard.press('Control+Backquote')
  const homePanel = page.getByTestId('terminal-panel')
  await expect(shown(homePanel)).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await shown(homePanel).getByTestId('terminal-screen').click()
  await page.keyboard.type(ARGS)
  await pastePicture(homePanel)
  const folder = join(userData, 'terminal-files')
  await expect.poll(() => (existsSync(folder) ? readdirSync(folder) : []).length, { timeout: 10_000 }).toBe(1)
  const path = join(folder, readdirSync(folder)[0])
  await expect(homePanel.getByTestId('terminal-sending')).toHaveCount(0, { timeout: 10_000 })
  await page.keyboard.type('end')
  await page.keyboard.press('Enter')
  // One argument, the file's path as it is (the app's folder can have a space in it: Application Support).
  await expect.poll(() => screenText(homePanel)).toContain(`<${path}><end>`)
})

test('a card on a machine whose Flow is older: the paste says that Flow needs an update, with Try again, and types nothing', async () => {
  await page.keyboard.press('Control+Backquote')
  await page.getByTestId('nav-build').click()
  await page.getByText('Rate limit the login endpoint', { exact: true }).first().click()
  await page.getByTestId('card-terminal-button').click()
  await expect(shown()).toHaveAttribute('data-state', 'running', { timeout: 15_000 })
  await shown().getByTestId('terminal-screen').click()
  await page.keyboard.type(ARGS)
  await pastePicture(panel())
  const failed = panel().getByTestId('terminal-send-failed')
  await expect(failed).toContainText('needs an update to take files pasted into its terminal.')
  await expect(failed.getByTestId('terminal-send-again')).toBeVisible()
  await failed.getByTestId('terminal-send-again').click()
  await expect(failed).toContainText('needs an update')
  await failed.getByRole('button', { name: 'Dismiss' }).click()
  await expect(failed).toHaveCount(0)
  // Nothing was typed: the line runs with no argument.
  await shown().getByTestId('terminal-screen').click()
  await page.keyboard.type('end')
  await page.keyboard.press('Enter')
  await expect.poll(() => screenText()).toContain('<end>')
  expect(await screenText()).not.toContain('Screenshot')
})
