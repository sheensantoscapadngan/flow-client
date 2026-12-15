// The app replaced on disk under a running instance (on macOS closing the window does not quit it, so
// `npm run package` lands under a process that keeps showing the old build): a bar says so and restarts.
import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')

test('a new build on disk shows the restart bar, and Restart relaunches into it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-app-updated-'))
  const watched = join(dir, 'app.asar')
  writeFileSync(watched, 'build 1')
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DEMO: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'),
      FLOW_APP_WATCH_FILE: watched, FLOW_APP_UPDATE_POLL_MS: '150' } as Record<string, string>
  })
  try {
    await app.evaluate(({ app }) => {
      const g = globalThis as unknown as { __restart: string[] }
      g.__restart = []
      app.relaunch = () => void g.__restart.push('relaunch')
      app.exit = () => void g.__restart.push('exit')
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId('board')).toBeVisible()
    await page.waitForTimeout(600)
    await expect(page.getByTestId('update-bar')).toHaveCount(0)

    writeFileSync(watched, 'build 2, a little longer')
    await expect(page.getByTestId('update-bar')).toHaveText(/Flow was updated\. Restart to use the new version\./)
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
