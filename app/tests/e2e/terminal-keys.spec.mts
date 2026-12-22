// The keys of a terminal inside the app (design.md, "Terminals"), in the real window with a real shell. A program that
// asks for them (Claude Code, Codex, an editor: the kitty keyboard protocol) gets Shift+Enter apart from Enter, also
// after the card was left and come back to; the shell gets every key as before, before and after it. And a terminal
// that comes back never answers its old output again, which would type into the shell. The program is a stand-in.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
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

/** Asks the terminal what it can do, turns the keys on if it says it can, and says every key it gets until "q". */
const PROGRAM = `import os, re, sys, termios, tty
fd = sys.stdin.fileno()
was = termios.tcgetattr(fd)
tty.setraw(fd)
def say(s): os.write(1, (s + '\\r\\n').encode())
os.write(1, b'\\x1b[?u\\x1b[c')
got = b''
while not re.search(rb'\\x1b\\[\\?[\\d;]+c', got): got += os.read(fd, 100)
can = re.search(rb'\\x1b\\[\\?\\d+u', got) is not None
if can: os.write(1, b'\\x1b[>5u')
say('ready, keys ' + ('on' if can else 'off'))
while True:
    k = os.read(fd, 100)
    if k == b'q': break
    say('got ' + repr(k)[2:-1].replace('\\\\x1b', 'ESC'))
if can: os.write(1, b'\\x1b[<u')
termios.tcsetattr(fd, termios.TCSADRAIN, was)
print('left')
`

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  userData = mkdtempSync(join(tmpdir(), 'flow-app-terminal-keys-'))
  home = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-terminal-keys-home-')))
  writeFileSync(join(home, '.profile'), "PS1='$ '; export PS1\n")
  writeFileSync(join(home, 'keys.py'), PROGRAM)
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_INHERIT_ENV: '1', SHELL: '/bin/sh', HOME: home, ENV: '', BASH_ENV: '', TMPDIR: TMP
    } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
  rmSync(home, { recursive: true, force: true })
})

const shown = () => page.getByTestId('card-terminal-panel').locator('[data-testid=terminal][data-visible]')
const screen = () => shown().locator('.xterm-rows')
/** The lines on the screen that hold anything. */
const lines = async () => (await screen().locator('> div').allTextContents()).map((l) => l.replace(/\u00a0/g, ' ').trimEnd()).filter(Boolean)

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByText('Export members as CSV', { exact: true }).first().click()
  await expect(page.getByTestId('try-it-header')).toBeVisible()
}

test('Shift+Enter reaches a program that asks for it as itself, also after leaving the card, and the shell stays as it was', async () => {
  await openCard()
  await page.getByTestId('card-terminal-button').click()
  await expect(screen()).toContainText('$')
  await shown().getByTestId('terminal-screen').click()
  // In the shell, Shift+Enter is Enter.
  await page.keyboard.type('echo pl""ain')
  await page.keyboard.press('Shift+Enter')
  await expect(screen()).toContainText('plain')

  await page.keyboard.type('python3 ~/keys.py')
  await page.keyboard.press('Enter')
  await expect(screen()).toContainText('ready, keys on')
  await page.keyboard.press('Shift+Enter')
  await expect(screen()).toContainText('got ESC[13;2u')
  await page.keyboard.press('Enter')
  await expect(screen()).toContainText('got \\r')
  await page.keyboard.press('Control+c')
  await expect(screen()).toContainText('got ESC[99;5u')
  await page.keyboard.press('Shift+A')
  await expect(screen()).toContainText('got A')

  // The card left and come back to: the program still gets its keys, and none that nobody pressed.
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('try-it-header')).toBeHidden()
  await openCard()
  await expect(screen()).toContainText('got A')
  await page.waitForTimeout(500)
  expect((await lines()).filter((l) => l.startsWith('got'))).toEqual(['got ESC[13;2u', 'got \\r', 'got ESC[99;5u', 'got A'])
  await shown().getByTestId('terminal-screen').click()
  await page.keyboard.press('Shift+Enter')
  await expect.poll(async () => (await lines()).filter((l) => l === 'got ESC[13;2u').length).toBe(2)

  // It ends: the shell's keys are the shell's again.
  await page.keyboard.type('q')
  await expect(screen()).toContainText('left')
  await page.keyboard.type('echo ag""ain')
  await page.keyboard.press('Shift+Enter')
  await expect(screen()).toContainText('again')
})

test('coming back to a card types nothing into its shell', async () => {
  // Its output still holds what the program asked.
  await page.getByTestId('nav-build').click()
  await expect(page.getByTestId('try-it-header')).toBeHidden()
  await openCard()
  await expect(screen()).toContainText('again')
  await page.waitForTimeout(500)
  expect((await lines()).at(-1)).toBe('$')
})
