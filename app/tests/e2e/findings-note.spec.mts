// A note with Comment on it or Drop it (design.md section 32): the decision takes effect at once, as before, and a
// line at the top of Needs you offers a note on it without asking for one; Enter keeps it. The note shows on the
// decided row, where Edit changes it and Clear takes it off, and it is still there once the page loads again. Saved in
// light, dark and a narrow window to docs/ux/findings-note-*.png.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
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
  userData = mkdtempSync(join(tmpdir(), 'flow-app-note-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

const theme = async (t: 'light' | 'dark') => {
  await app.evaluate(({ nativeTheme }, x) => (nativeTheme.themeSource = x), t)
  await page.emulateMedia({ colorScheme: t })
  await page.waitForTimeout(250)
}

const ROUNDING = 'Rounding moved from half up to half even'
const CALLERS = 'Two callers still pass the old precision argument'

/** The review card's Findings tab, with Your comments and Dropped opened when asked. */
async function findings(open: ('comments' | 'dropped')[] = []) {
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).click()
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('findings-list')).toBeVisible()
  for (const part of open) {
    const toggle = page.getByTestId(`findings-${part}-toggle`)
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  }
  return page.getByTestId('findings-list').getByTestId('finding-row')
}

test('a note on Comment on it and Drop it: added in a line, shown on the row, edited, cleared, kept', async () => {
  const rows = await findings(['comments'])
  const strip = page.getByTestId('finding-note-strip')
  await expect(strip).toHaveCount(0)

  // Comment on it is still one click: the row moves on, the next one opens and takes the keyboard, and the line to
  // add a note waits at the top without taking it.
  const rounding = rows.filter({ hasText: ROUNDING })
  await rounding.getByTestId('finding-comment').click()
  await expect(rounding).toHaveAttribute('data-state', 'comment')
  const next = page.getByTestId('findings-needs').getByTestId('finding-row').filter({ has: page.locator('[data-testid=finding-detail]') })
  await expect(next).toBeFocused()
  await expect(strip).toHaveAttribute('data-choice', 'comment')
  await expect(strip).toContainText(`Commented on ${ROUNDING}`)
  await expect(strip.getByTestId('finding-note-input')).toHaveAttribute('placeholder', 'Add a note: how the comment should read (optional)')
  await expect(strip.getByTestId('finding-note-save')).toHaveCount(0)
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.screenshot({ path: join(shots, `findings-note-strip-${t}.png`) })
  }
  await theme('light')
  await strip.getByTestId('finding-note-input').fill('Keep it as a question.')
  await strip.getByTestId('finding-note-input').press('Enter')
  await expect(strip).toHaveCount(0)
  await expect(rounding.getByTestId('finding-note-text')).toHaveText('Keep it as a question.')

  // Drop it the same; closing the line leaves the drop with no note, and Add a note on the opened row adds one.
  const callers = rows.filter({ hasText: CALLERS })
  await callers.getByTestId('finding-drop').click()
  await expect(strip).toHaveAttribute('data-choice', 'drop')
  await expect(strip.getByTestId('finding-note-input')).toHaveAttribute('placeholder', 'Add a note: why you dropped it (optional)')
  await strip.getByTestId('finding-note-strip-close').click()
  await expect(strip).toHaveCount(0)
  await page.getByTestId('findings-dropped-toggle').click()
  await expect(callers.getByTestId('finding-note')).toHaveCount(0)
  await callers.getByTestId('finding-open').click()
  await callers.getByTestId('finding-note-add').click()
  await expect(callers.getByTestId('finding-note-input')).toBeFocused()
  await callers.getByTestId('finding-note-input').fill('The author already said it’s intended.')
  await callers.getByTestId('finding-note-input').press('Enter')
  await expect(callers.getByTestId('finding-note-text')).toHaveText('The author already said it’s intended.')
  await callers.getByTestId('finding-open').click()

  // Edit changes it in place; Escape leaves it as it was.
  await rounding.getByTestId('finding-note-edit').click()
  await rounding.getByTestId('finding-note-input').fill('Something else')
  await rounding.getByTestId('finding-note-input').press('Escape')
  await expect(rounding.getByTestId('finding-note-text')).toHaveText('Keep it as a question.')
  await rounding.getByTestId('finding-note-edit').click()
  await rounding.getByTestId('finding-note-input').fill('Only a nit, say so.')
  await rounding.getByTestId('finding-note-save').click()
  await expect(rounding.getByTestId('finding-note-text')).toHaveText('Only a nit, say so.')
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await page.screenshot({ path: join(shots, `findings-note-rows-${t}.png`) })
  }
  await theme('light')
  await page.setViewportSize({ width: 720, height: 880 })
  await rows.filter({ hasText: 'Report title puts the user' }).getByTestId('finding-comment').click()
  await expect(strip).toBeVisible()
  const box = await strip.boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(720)
  await page.screenshot({ path: join(shots, 'findings-note-narrow.png') })
  await strip.getByTestId('finding-note-strip-close').click()
  await page.setViewportSize({ width: 1360, height: 880 })

  // The notes are the engine's: still there when the page loads again.
  await page.reload()
  const again = await findings(['comments', 'dropped'])
  await expect(again.filter({ hasText: ROUNDING }).getByTestId('finding-note-text')).toHaveText('Only a nit, say so.')
  await expect(again.filter({ hasText: CALLERS }).getByTestId('finding-note-text')).toHaveText('The author already said it’s intended.')

  // Clear takes it off; the decision stays.
  await again.filter({ hasText: ROUNDING }).getByTestId('finding-note-clear').click()
  await expect(again.filter({ hasText: ROUNDING }).getByTestId('finding-note')).toHaveCount(0)
  await expect(again.filter({ hasText: ROUNDING })).toHaveAttribute('data-state', 'comment')
})
