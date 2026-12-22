// The one media viewer (QA 2026-12-13): one click on any screenshot opens it large, right away. ←/→ move through that
// item's media, and Esc or a click outside closes it. On Behaviour, in a test's pane on the evidence page. Saved in
// light and dark to docs/ux/media-viewer-behaviour-*.png.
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-media-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 800))
  await page.setViewportSize({ width: 1100, height: 800 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

async function openCard(title: string) {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: title }).locator('.tile-title').click()
  await expect(page.getByTestId('head-row')).toBeVisible()
}

const viewer = () => page.getByTestId('media-viewer')

test('Behaviour: a test’s screenshots open in the viewer, page through, and close', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  // A test on the evidence page, opened in its pane: what it showed, each screenshot full width.
  await page.getByTestId('evidence-page').locator('[data-testid="page-item"][data-key="scenario:T1"]').click()
  const frames = page.getByTestId('item-pane').getByTestId('pane-frame')
  // Its two screenshots, each once: its checks name none, and there are more checks than screenshots.
  await expect(frames).toHaveCount(2)
  // Its recording first, as the player itself (Video first); the screenshots under it open in the viewer.
  await expect(page.getByTestId('behaviour').locator('video[controls]')).toHaveCount(1)
  await expect(page.getByTestId('item-pane').getByTestId('pane-video-video')).toBeVisible()
  // One click: large, right away.
  await frames.first().getByRole('button').click()
  await expect(viewer().getByTestId('viewer-image')).toBeVisible()
  await expect(viewer()).toHaveAttribute('data-at', '0')
  await expect(viewer().getByTestId('viewer-caption')).toContainText('1 of 2')
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await screenshot(page, join(shots, `media-viewer-behaviour-${theme}.png`))
  }
  await setTheme('light')
  // → and ← move through that test's screenshots, and wrap.
  await page.keyboard.press('ArrowRight')
  await expect(viewer()).toHaveAttribute('data-at', '1')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer()).toHaveAttribute('data-at', '0')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer()).toHaveAttribute('data-at', '1')
  // The buttons do the same, for a mouse.
  await viewer().getByTestId('viewer-next').click()
  await expect(viewer()).toHaveAttribute('data-at', '0')
  // Esc closes it, the pane still open behind it.
  await page.keyboard.press('Escape')
  await expect(viewer()).toHaveCount(0)
  await expect(page.getByTestId('item-pane')).toBeVisible()
  // A click on the picture keeps it; a click outside closes it.
  await frames.nth(1).getByRole('button').click()
  await viewer().getByTestId('viewer-image').click()
  await expect(viewer()).toBeVisible()
  await viewer().click({ position: { x: 8, y: 400 } })
  await expect(viewer()).toHaveCount(0)
})
