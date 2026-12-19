// A walkthrough its last build left unwritten (design.md section 18, bin/flow doc_outcome): the reading says why in
// one plain line with Rerun, never only the generic placeholder; the chapter it could not write says its own reason in
// its place under How it's built; Rerun writes it again and the line goes. On the demo data: FLOW_APP_DEMO_DOC_STOPPED
// names the card whose second chapter flow could not save, FLOW_APP_DEMO_DOC_STOPPED_WHOLE=1 stops the whole build
// instead (src/main/fixtures-docstopped.ts). Screenshots go to docs/ux/doc-stopped-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication | undefined
let page: Page
let userData: string

async function launch(env: Record<string, string>, width = 1100) {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-doc-stopped-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    // A walkthrough that stopped, read on the old Behaviour view, which a record from before 0.5.0 still gets.
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_DEMO_OLD_VIEW: '1', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '1',
      FLOW_APP_DEMO_DOC_STOPPED: 'members-csv', ...env } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 860), width)
  await page.setViewportSize({ width, height: 860 })
}

test.afterEach(async () => {
  await closeApp(app)
  app = undefined
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app!.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard() {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
}

test('a chapter flow could not save: the reading says which, the chapter says why, and Rerun writes it again', async () => {
  await launch({})
  await openCard()
  await page.getByTestId('tab-behaviour').click()
  const view = page.getByTestId('behaviour')
  const stopped = view.getByTestId('walk-stopped')
  await expect(stopped).toHaveText(/One part of the walkthrough could not be written: chapter 2, The background job and the email\./)
  await expect(stopped.getByTestId('walk-rerun')).toHaveText('Rerun')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await stopped.screenshot({ path: join(shots, `doc-stopped-part-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')

  // How it's built: the same line, and the chapter says its own reason instead of flow's placeholder.
  await page.getByTestId('tab-built').click()
  const built = page.getByTestId('how-built')
  await expect(built.getByTestId('walk-stopped')).toBeVisible()
  await built.getByTestId('details-fold').getByTestId('show-row').first().click()
  await built.getByTestId('chapter').nth(1).getByRole('button').first().click()
  const missing = built.getByTestId('chapter-missing')
  await expect(missing).toHaveText("This chapter could not be written. Flow could not save it: AttributeError: 'str' object has no attribute 'removesuffix'. Rerun writes it again.")
  await expect(built.getByText('Rerun `flow doc` to try again')).toHaveCount(0)
  await missing.screenshot({ path: join(shots, 'doc-stopped-chapter-light.png'), animations: 'disabled' })

  // Rerun: Flow writes it again (the stand-in takes 3 s), and the walkthrough is whole.
  await built.getByTestId('walk-rerun').click()
  await expect(built.getByTestId('walk-rerun')).toHaveText('Writing…')
  await expect(built.getByTestId('walk-stopped')).toHaveCount(0, { timeout: 15_000 })
  await expect(built.getByTestId('chapter-missing')).toHaveCount(0)
})

test('a build that stopped says so in plain words with Rerun, and fits a narrow window', async () => {
  await launch({ FLOW_APP_DEMO_DOC_STOPPED_WHOLE: '1' }, 640)
  await openCard()
  await page.getByTestId('tab-behaviour').click()
  const stopped = page.getByTestId('behaviour').getByTestId('walk-stopped')
  await expect(stopped).toHaveText(/^The walkthrough stopped: AttributeError: 'str' object has no attribute 'removesuffix'\.\s*Rerun$/)
  // The line wraps; the button stays whole and inside the window.
  const box = (await stopped.getByTestId('walk-rerun').boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(640)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await stopped.screenshot({ path: join(shots, `doc-stopped-whole-${theme}.png`), animations: 'disabled' })
  }
})
