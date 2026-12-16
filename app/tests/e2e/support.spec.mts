// Settings' Troubleshooting (design.md section 34): Save logs for support says what the zip holds and never holds,
// then saves it where the person picks and shows it in Finder; Copy diagnostics puts Flow's own text on the clipboard;
// Open opens the app's logs folder. Demo data: the zip and the text are fixtures the engine made
// (fixtures/support); the save dialog, Finder and the folder are stand-ins, so nothing opens on the Mac.
import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')

type Seen = { asked?: { defaultPath?: string }; shown?: string; opened?: string }

test("Settings' Troubleshooting: Save logs for support lists what is and isn't in it and saves the zip; Copy diagnostics copies Flow's own text; Open opens the logs folder", async () => {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-support-'))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_DOCTOR: 'fine' } as Record<string, string>
  })
  try {
    const page = await app.firstWindow()
    // A save dialog only answers with a folder that is there.
    mkdirSync(join(userData, 'picked'))
    const out = join(userData, 'picked', 'flow-logs-picked.zip')
    // The save dialog answers with `out` (or, once asked to, as if closed), and Finder and the folder are only noted.
    await app.evaluate(({ dialog, shell }, out) => {
      const g = globalThis as { __support?: Seen; __supportCancel?: boolean }
      g.__support = {}
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        g.__support!.asked = args[args.length - 1] as { defaultPath?: string }
        return g.__supportCancel ? { canceled: true, filePath: '' } : { canceled: false, filePath: out }
      }) as typeof dialog.showSaveDialog
      shell.showItemInFolder = (p: string) => void (g.__support!.shown = p)
      shell.openPath = async (p: string) => ((g.__support!.opened = p), '')
    }, out)
    const seen = () => app.evaluate(() => (globalThis as { __support?: Seen }).__support ?? {})

    await expect(page.getByTestId('nav-build')).toBeVisible()
    await page.keyboard.press('Meta+,')
    const section = page.getByTestId('troubleshooting')
    await expect(section).toBeVisible()
    await expect(section.locator('h2')).toHaveText('Troubleshooting')
    await expect(section.getByTestId('support-save')).toHaveText('Save logs…')
    await expect(section.getByTestId('support-copy')).toHaveText('Copy')
    await expect(section.getByTestId('support-logs')).toHaveText('Open')

    // Save logs… first says what the zip holds and what it never holds.
    await section.getByTestId('support-save').click()
    await expect(section.getByTestId('support-included')).toContainText("Flow's checks of this Mac and their results")
    const never = section.getByTestId('support-never')
    for (const line of ['Your code, diffs and plans', 'Findings, decisions, notes and chats', 'What Claude, Codex or another agent wrote',
      'Card titles, branch, repository and file names', 'Tokens, keys, passwords and saved test logins'])
      await expect(never).toContainText(line)

    await section.screenshot({ path: join(root, 'test-results', 'shots', 'support-what.png') })

    // Closing the save dialog saves nothing and keeps the list open.
    await app.evaluate(() => void ((globalThis as { __supportCancel?: boolean }).__supportCancel = true))
    await section.getByTestId('support-save-go').click()
    await expect.poll(async () => (await seen()).asked?.defaultPath ?? '').toMatch(/\/flow-logs-\d{4}-\d\d-\d\d\.zip$/)
    await expect(section.getByTestId('support-what')).toBeVisible()
    expect(existsSync(out)).toBe(false)

    // Save… goes through: the zip is where the person picked, and Show in Finder shows it.
    await app.evaluate(() => void ((globalThis as { __supportCancel?: boolean }).__supportCancel = false))
    await section.getByTestId('support-save-go').click()
    await expect(section.getByTestId('support-save-row')).toContainText("Saved flow-logs-picked.zip. Send it to Flow's developer.")
    await expect(section.getByTestId('support-what')).toHaveCount(0)
    expect(readFileSync(out).subarray(0, 2).toString()).toBe('PK')
    expect(readFileSync(out).includes(Buffer.from('flow-logs/README.txt'))).toBe(true)
    await section.screenshot({ path: join(root, 'test-results', 'shots', 'support-saved.png') })
    await section.getByTestId('support-show').click()
    await expect.poll(async () => (await seen()).shown).toBe(out)

    // Copy diagnostics: the versions and Flow's checks, as text, on the clipboard.
    await app.evaluate(({ clipboard }) => clipboard.writeText('before'))
    await section.getByTestId('support-copy').click()
    await expect(section.getByTestId('support-copy')).toHaveText('Copied')
    const text = await app.evaluate(({ clipboard }) => clipboard.readText())
    expect(text).toBe(readFileSync(join(root, 'fixtures', 'support', 'diagnostics.txt'), 'utf8'))
    expect(text).toContain('Flow diagnostics')
    expect(text).toMatch(/^Checks: \d+ ok/m)
    expect(text).not.toMatch(/\/Users\/|@[a-z0-9-]+\.[a-z]{2,}/i)

    // Open: the app's own logs folder.
    await section.getByTestId('support-logs').click()
    await expect.poll(async () => (await seen()).opened).toBe(join(userData, 'logs'))
    await expect(section.getByTestId('support-error')).toHaveCount(0)
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
