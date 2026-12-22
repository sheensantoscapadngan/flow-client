// A note with Comment on it or Drop it (design.md section 32): each opens a line in the row first ("Anything the
// comment should say?", "Why drop it?"), optional. Enter decides, with or without a note, and only then does the row
// move on; Escape or Cancel leaves it undecided. The note shows on the decided row, where Edit changes it and Clear
// takes it off, and it is still there once the page loads again. Saved in light, dark and a narrow window to
// docs/ux/findings-note-*.png.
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

test('Comment on it and Drop it ask for an optional note in the row first; Enter decides, Escape leaves it', async () => {
  const rows = await findings(['comments'])
  await expect(page.getByTestId('finding-note-strip')).toHaveCount(0)

  // Comment on it opens the line in the row; nothing is decided yet, and the row stays where it is.
  const rounding = rows.filter({ hasText: ROUNDING })
  await rounding.getByTestId('finding-comment').click()
  const field = rounding.getByTestId('finding-choose')
  await expect(field).toHaveAttribute('data-choice', 'comment')
  await expect(field.getByTestId('finding-choose-note')).toBeFocused()
  await expect(field.getByTestId('finding-choose-note')).toHaveAttribute('placeholder', 'Anything the comment should say? (optional)')
  await expect(field.getByTestId('finding-choose-go')).toHaveText(/^Comment/)
  await expect(rounding).toHaveAttribute('data-state', 'open')
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await screenshot(page, join(shots, `findings-note-field-${t}.png`))
  }
  await theme('light')

  // Escape leaves it as it was: no decision, no field.
  await field.getByTestId('finding-choose-note').fill('Something')
  await field.getByTestId('finding-choose-note').press('Escape')
  await expect(field).toHaveCount(0)
  await expect(rounding).toHaveAttribute('data-state', 'open')

  // Enter with a note: the row moves on to Your comments with the note kept, and the next one opens and takes the
  // keyboard.
  await rounding.getByTestId('finding-comment').click()
  await rounding.getByTestId('finding-choose-note').fill('Keep it as a question.')
  await rounding.getByTestId('finding-choose-note').press('Enter')
  await expect(rounding).toHaveAttribute('data-state', 'comment')
  await expect(rounding.getByTestId('finding-note-text')).toHaveText('Keep it as a question.')
  const next = page.getByTestId('findings-needs').getByTestId('finding-row').filter({ has: page.locator('[data-testid=finding-detail]') })
  await expect(next).toBeFocused()

  // Drop it the same, with its own question; Cancel leaves it undecided, and the fast path is a click and Enter.
  const callers = rows.filter({ hasText: CALLERS })
  await callers.getByTestId('finding-drop').click()
  await expect(callers.getByTestId('finding-choose')).toHaveAttribute('data-choice', 'drop')
  await expect(callers.getByTestId('finding-choose-note')).toHaveAttribute('placeholder', 'Why drop it? (optional)')
  await expect(callers.getByTestId('finding-choose-go')).toHaveText(/^Drop/)
  await callers.getByTestId('finding-choose-cancel').click()
  await expect(callers.getByTestId('finding-choose')).toHaveCount(0)
  await expect(callers).toHaveAttribute('data-state', 'open')
  await callers.getByTestId('finding-drop').click()
  await callers.getByTestId('finding-choose-note').press('Enter')
  // Folded away under Dropped, as any drop.
  await expect(page.getByTestId('findings-dropped-toggle')).toHaveText('Dropped · 1')
  await page.getByTestId('findings-dropped-toggle').click()
  await expect(callers).toHaveAttribute('data-state', 'drop')
  await expect(callers.getByTestId('finding-note')).toHaveCount(0)
  // A note added later on the decided row, as before.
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
    await screenshot(page, join(shots, `findings-note-rows-${t}.png`))
  }
  await theme('light')
  // In a narrow window the line goes under the title, inside the row.
  await page.setViewportSize({ width: 720, height: 880 })
  const title = rows.filter({ hasText: 'Report title puts the user' })
  await title.getByTestId('finding-comment').click()
  await expect(title.getByTestId('finding-choose')).toBeVisible()
  const box = await title.getByTestId('finding-choose').boundingBox()
  expect(box!.x + box!.width).toBeLessThanOrEqual(720)
  await screenshot(page, join(shots, 'findings-note-narrow.png'))
  await title.getByTestId('finding-choose-note').press('Escape')
  await expect(title).toHaveAttribute('data-state', 'open')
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
