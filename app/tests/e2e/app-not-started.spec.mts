// A build's test pass that could not start the app says so at once: the Next panel shows the stop, why from the
// service's log when Flow could tell, and Try again, never "Building. Nothing needed from you" with the test step
// still counting up while the run finishes the walkthrough (design.md section 30). Demo data, laid over the demo card
// as the engine shapes it. Saved to docs/ux/app-not-started-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-not-started-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1100, height: 860 })
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as { __flowFixtures?: unknown }).__flowFixtures))).toBe(true)
  // The demo card while `flow run` writes the walkthrough after its test pass stopped: the step's progress ended failed
  // (`__k.step`), the stop holding the card, and the engine's next state as an older engine said it ("running").
  await app.evaluate(() => {
    const g = globalThis as unknown as { __k: { on: boolean; step: string }; __flowFixtures: { task: (n: string) => Promise<Record<string, unknown>> } }
    g.__k = { on: false, step: 'failed' }
    const f = g.__flowFixtures
    const task = f.task.bind(f)
    f.task = async (n: string) => {
      const s = await task(n)
      if (n !== 'members-csv' || !g.__k.on) return s
      const started = new Date(Date.now() - 30 * 60 * 1000).toISOString()
      return { ...s, running: [{ lock: 'run', command: 'run', pid: 4242 }],
        working: { command: 'run', phase: 'test', step: 5, of: 5, label: 'Try it end to end',
          steps: ['Build it', 'Check it is as simple as it can be', 'Review it', 'Fix what the reviews found', 'Try it end to end'],
          started, command_started: started, estimate_s: 900, later_s: 0, last_output: started, pid: 4242, state: g.__k.step, took: [600, 60, 300, 120] },
        needs_you: [{ code: 'app_not_started', title: "It didn't start", action: 'test', action_label: 'Retry', blocks: true,
          detail: "backend is missing @acme/widgets, even after its image was built again from this worktree. Its log says: Error: Cannot find module '@acme/widgets'",
          cause: "backend can't find @acme/widgets, even after a rebuild" }],
        next: { ...(s.next as object), state: 'running', stopped: null } }
    }
  })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function set(k: { on?: boolean; step?: string }) {
  await app.evaluate((_e, next) => Object.assign((globalThis as unknown as { __k: object }).__k, next), k)
}

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: a test step that could not start the app shows the stop and why, not "nothing needed"`, async () => {
    await setTheme(theme)
    await set({ on: true, step: 'failed' })
    await openCard()
    const next = page.getByTestId('next')
    await expect(next).toHaveAttribute('data-state', 'needs_you')
    await expect(next.getByTestId('next-says')).toHaveText("It didn't start for the tests: backend can't find @acme/widgets, even after a rebuild.")
    await expect(next).not.toContainText('Nothing needed from you')
    await expect(next.getByTestId('primary')).toHaveText('Try again')
    await expect(next.getByTestId('progress')).toHaveCount(0)
    await screenshot(next, join(shots, `app-not-started-${theme}.png`))
    // A narrow window keeps the sentence and the button.
    await page.setViewportSize({ width: 760, height: 860 })
    await expect(next.getByTestId('next-says')).toBeVisible()
    await expect(next.getByTestId('primary')).toBeVisible()
    await page.setViewportSize({ width: 1100, height: 860 })
    // Retry under way: the step runs again, and the card says it is working.
    await set({ step: 'running' })
    await page.getByTestId('back').click()
    await openCard()
    await expect(page.getByTestId('next').getByTestId('next-says')).toContainText('Nothing needed from you')
    await set({ on: false })
    await page.getByTestId('back').click()
  })
}
