// Flow updating itself (design.md section 35), with the stand-in updater (FLOW_APP_UPDATE_FAKE): a version that has
// downloaded shows the restart bar and Settings' About Flow row, and Restart restarts; Check now checks.
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots')

async function launch(dir: string, env: Record<string, string>): Promise<ElectronApplication> {
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DEMO: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), ...env } as Record<string, string>
  })
  await app.evaluate(({ app }) => {
    const g = globalThis as unknown as { __restart: string[] }
    g.__restart = []
    app.relaunch = () => void g.__restart.push('relaunch')
    app.exit = () => void g.__restart.push('exit')
  })
  return app
}

test('a downloaded version shows the restart bar and the About Flow row, and Restart restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-app-autoupdate-'))
  const app = await launch(dir, { FLOW_APP_UPDATE_FAKE: '0.1.1', FLOW_APP_UPDATE_FIRST_MS: '200', FLOW_APP_UPDATE_FAKE_MS: '100' })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('board')).toBeVisible()
    await expect(page.getByTestId('update-bar')).toHaveText(/^A new version of Flow is ready\.\s*Restart$/)
    await screenshot(page, join(shots, 'update-ready-bar.png'))

    await page.getByTestId('nav-settings').click()
    const about = page.getByTestId('about')
    await about.scrollIntoViewIfNeeded()
    await expect(about.getByTestId('about-version')).toHaveText(/^Flow \d+\.\d+\.\d+$/)
    await expect(about.getByTestId('about-update')).toHaveText('Version 0.1.1 is ready')
    await expect(about.getByTestId('about-check')).toHaveCount(0)
    await screenshot(about, join(shots, 'update-about-ready.png'))

    // A window opened later (a reload) still knows.
    await page.reload()
    await expect(page.getByTestId('update-bar')).toBeVisible()
    await page.getByTestId('update-restart').click()
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __restart: string[] }).__restart)).toEqual(['relaunch', 'exit'])
  } finally {
    await closeApp(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Check now checks, says so while it does, and then says Up to date', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-app-autoupdate-'))
  const app = await launch(dir, { FLOW_APP_UPDATE_FAKE: 'none', FLOW_APP_UPDATE_FIRST_MS: '600000', FLOW_APP_UPDATE_FAKE_MS: '800' })
  try {
    const page = await app.firstWindow()
    await page.getByTestId('nav-settings').click()
    const about = page.getByTestId('about')
    await expect(about.getByTestId('about-update')).toHaveText('Not checked yet')
    await about.getByTestId('about-check').click()
    await expect(about.getByTestId('about-update')).toHaveText('Checking…')
    await expect(about.getByTestId('about-check')).toBeDisabled()
    await expect(about.getByTestId('about-update')).toHaveText('Up to date')
    await expect(about.getByTestId('about-check')).toBeEnabled()
    await screenshot(about, join(shots, 'update-about-current.png'))
    await expect(page.getByTestId('update-bar')).toHaveCount(0)
  } finally {
    await closeApp(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a development build without a stand-in never checks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-app-autoupdate-'))
  const app = await launch(dir, {})
  try {
    const page = await app.firstWindow()
    await page.getByTestId('nav-settings').click()
    const about = page.getByTestId('about')
    await expect(about.getByTestId('about-update')).toHaveText("This copy of Flow doesn't update itself.")
    await expect(about.getByTestId('about-check')).toHaveCount(0)
  } finally {
    await closeApp(app)
    rmSync(dir, { recursive: true, force: true })
  }
})
