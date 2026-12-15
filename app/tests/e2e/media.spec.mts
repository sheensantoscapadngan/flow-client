// The one media viewer (QA 2026-12-13): one click on any screenshot or recording opens it large, right away. A
// recording plays there; inline it is a poster with a play mark and no native controls. ←/→ move through that item's
// media, and Esc or a click outside closes it. On Behaviour (a behaviour's own proof) and on Evidence (a test's
// proof). Saved in light and dark to docs/ux/media-viewer-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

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

/** A recording inline is its poster: a click opens the viewer, which plays it with controls; →/← page through the
 * rest of that item's media; Esc closes. Then a screenshot opens in one click, and a click outside closes it. */
async function check(within: Locator, name: string) {
  // Inline, no native player anywhere: a poster with a play mark.
  await expect(within.locator('video[controls]')).toHaveCount(0)
  const tile = within.getByTestId('evidence-video').first()
  await expect(tile).toBeVisible()
  await expect(tile.locator('svg')).toHaveCount(1)
  await tile.click()
  await expect(viewer()).toBeVisible()
  const playing = viewer().getByTestId('viewer-video')
  await expect(playing).toHaveAttribute('controls', '')
  await expect.poll(() => playing.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0)
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await page.screenshot({ path: join(shots, `media-viewer-${name}-${theme}.png`), animations: 'disabled' })
  }
  await setTheme('light')
  // → goes to its screenshots, ← back to the recording, and it wraps.
  await page.keyboard.press('ArrowRight')
  await expect(viewer().getByTestId('viewer-image')).toBeVisible()
  await expect(viewer()).toHaveAttribute('data-at', '1')
  await expect(viewer().getByTestId('viewer-caption')).toContainText(/\d of \d/)
  await page.keyboard.press('ArrowLeft')
  await expect(viewer().getByTestId('viewer-video')).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(viewer().getByTestId('viewer-image')).toBeVisible()
  // The buttons do the same, for a mouse.
  await viewer().getByTestId('viewer-next').click()
  await expect(viewer().getByTestId('viewer-video')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(viewer()).toHaveCount(0)

  // A screenshot: one click, large; a click on it keeps it, a click outside closes it.
  const shot = within.getByTestId('shot').first()
  await shot.click()
  await expect(viewer().getByTestId('viewer-image')).toBeVisible()
  await viewer().getByTestId('viewer-image').click()
  await expect(viewer()).toBeVisible()
  await viewer().click({ position: { x: 8, y: 400 } })
  await expect(viewer()).toHaveCount(0)
}

test('Behaviour: a behaviour’s recording and screenshots open in the viewer', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-behaviour').click()
  const row = page.getByTestId('behaviour-item').filter({ has: page.locator('[data-behaviour-id="A1"]') }).first()
  await row.getByTestId('behaviour-open').click()
  await check(row.getByTestId('behaviour-detail'), 'behaviour')
  // Nothing on the whole tab plays inline.
  await expect(page.getByTestId('behaviour').locator('video[controls]')).toHaveCount(0)
})

test('Evidence: a test’s recording and screenshots open in the viewer', async () => {
  await setTheme('light')
  await openCard('Export members as CSV')
  await page.getByTestId('tab-evidence').click()
  const item = page.locator('[data-testid=evidence-item][data-kind=scenario]').filter({ has: page.getByTestId('evidence-video') }).first()
  await check(item, 'evidence')
})
