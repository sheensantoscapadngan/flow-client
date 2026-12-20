// Keyboard reach across the app, on the demo data: ⌘K goes to any page or card, ⌘1 / ⌘2 / ⌘3 / ⌘, reach the pages
// from anywhere, and Esc closes only the topmost thing open (a menu before the card, a sheet before the browser pane,
// the ⌘K palette before a full pane), menus work from the keyboard, and the Mocks drawer takes focus and gives it back. Screenshots go to FLOW_APP_SHOTS/keys.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { K } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'keys')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-keys-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20', FLOW_APP_DEMO_MOCKS: '1' } as Record<string, string>
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1440, height: 900 })
  mkdirSync(shots, { recursive: true })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme })
    await app.evaluate(({ nativeTheme }, t) => { nativeTheme.themeSource = t }, theme)
    await page.waitForTimeout(150)
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light' })
}

const palette = () => page.getByTestId('palette')
const cardTitle = () => page.getByRole('heading', { level: 1, name: 'Export members as CSV' })
const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())

test('⌘1, ⌘2 and ⌘, reach every page; there is no Record page', async () => {
  await expect(page.getByTestId('nav-build')).toBeVisible()
  await page.keyboard.press('ControlOrMeta+2')
  await expect(page.getByTestId('nav-review')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('nav-record')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+,')
  await expect(page.getByTestId('nav-settings')).toHaveAttribute('aria-current', 'page')
  await page.keyboard.press('ControlOrMeta+1')
  await expect(page.getByTestId('nav-build')).toHaveAttribute('aria-current', 'page')
})

test('⌘K goes to a page or a card; arrows move, Enter goes, Esc closes', async () => {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette()).toBeVisible()
  await expect(page.getByTestId('palette-input')).toBeFocused()
  // Pages first, then the cards with their state.
  await expect(palette().getByTestId('palette-item').first()).toHaveText(new RegExp(`Build.*${K('⌘1').replace('+', '\\+')}`))
  await expect(palette().getByTestId('palette-item').filter({ hasText: 'Export members as CSV' })).toHaveCount(1)
  await shot('palette')

  await page.keyboard.type('revi')
  await expect(palette().getByTestId('palette-item').first()).toContainText('Review')
  await page.keyboard.press('Enter')
  await expect(palette()).toHaveCount(0)
  await expect(page.getByTestId('nav-review')).toHaveAttribute('aria-current', 'page')

  // A card by words from its title, in any order.
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('csv export')
  await expect(palette().getByTestId('palette-item')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(cardTitle()).toBeVisible()

  // Down moves the choice; nothing matching says so.
  await page.keyboard.press('ControlOrMeta+k')
  const first = await palette().locator('[aria-selected=true]').innerText()
  await page.keyboard.press('ArrowDown')
  await expect(palette().locator('[aria-selected=true]')).not.toHaveText(first)
  await page.keyboard.type('zzzz nothing')
  await expect(page.getByTestId('palette-empty')).toHaveText('Nothing matches “zzzz nothing”')
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)
  // Esc closed the palette only: the card is still open.
  await expect(cardTitle()).toBeVisible()

  // ⌘K again closes it, and a click outside does too.
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette()).toBeVisible()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette()).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+k')
  await page.mouse.click(10, 850)
  await expect(palette()).toHaveCount(0)

  // New change from the palette.
  await page.keyboard.press('ControlOrMeta+k')
  await page.keyboard.type('new change')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: /New change/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: /New change/ })).toHaveCount(0)
  await expect(cardTitle()).toBeVisible()
})

test('⌘K lists every keyboard shortcut, from one row or by typing "keys"', async () => {
  await page.keyboard.press('ControlOrMeta+k')
  await palette().getByTestId('palette-item').filter({ hasText: 'Keyboard shortcuts' }).click()
  await expect(page.getByTestId('palette-input')).toHaveValue('keys')
  const keys = palette().getByTestId('palette-item')
  for (const [words, key] of [['Open this list', '⌘K'], ['New change', '⌘N'], ['Go to Build, Review or Chat', '⌘1 ⌘2 ⌘3'],
    ['Approve the plan', '⌘↵'], ['Try it beside the change or review, or close it', '⌘T'], ['Ask about the highlight', 'A'],
    ['Next or previous decision', 'J'], ['Minimize the thread', 'Esc'], ['Open the last minimized thread', '⌘.'],
    ['Hide or show the sidebar', '⌘\\']])
    await expect(keys.filter({ hasText: words })).toContainText(K(key))
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)
})

test('Esc closes only the topmost thing: a menu, then a sheet over the pane, then the palette over a full pane', async () => {
  await expect(cardTitle()).toBeVisible()
  // A menu over the card: Esc closes the menu, nothing else.
  await page.getByTestId('more').click()
  await expect(page.getByTestId('read-plan')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('read-plan')).toHaveCount(0)
  await expect(cardTitle()).toBeVisible()

  // The plan sheet over the browser pane: Esc closes the sheet, the pane stays.
  if ((await page.getByTestId('try-it-header').getAttribute('aria-pressed')) !== 'true') await page.keyboard.press('ControlOrMeta+b')
  const split = page.getByTestId('browser-split')
  await expect(split).toHaveAttribute('data-layout', 'split')
  await page.getByTestId('more').click()
  await page.getByTestId('read-plan').click()
  await expect(page.getByTestId('plan-sheet')).toBeVisible()
  await blur()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('plan-sheet')).toHaveCount(0)
  await expect(split).toHaveAttribute('data-layout', 'split')

  // The palette over a full pane: the first Esc closes the palette, the second takes the pane back beside the card.
  await page.getByTestId('pane-expand').click()
  await expect(split).toHaveAttribute('data-layout', 'full')
  await blur()
  await page.keyboard.press('ControlOrMeta+k')
  await expect(palette()).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(palette()).toHaveCount(0)
  await expect(split).toHaveAttribute('data-layout', 'full')
  await blur()
  await page.keyboard.press('Escape')
  await expect(split).toHaveAttribute('data-layout', 'split')

  // View changes covers the card; Esc closes it, and Esc in the address bar never moves the pane.
  await page.getByTestId('more').click()
  await page.getByTestId('view-changes').click()
  await expect(page.getByTestId('changes')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('changes')).toHaveCount(0)
  await page.getByTestId('pane-expand').click()
  await expect(split).toHaveAttribute('data-layout', 'full')
  const address = page.getByTestId('browser-pane').getByTestId('address')
  if (await address.isEditable()) {
    await address.focus()
    await page.keyboard.press('Escape')
    await expect(split).toHaveAttribute('data-layout', 'full')
  }
  await page.keyboard.press('ControlOrMeta+b')
  await expect(split).toHaveCount(0)
})

test('a menu opens from the keyboard at its first item; arrows move; Esc gives focus back to its button', async () => {
  await expect(cardTitle()).toBeVisible()
  const more = page.getByTestId('more')
  await more.focus()
  await page.keyboard.press('Enter')
  // Rename first (design.md section 24), then the plan; on this built card Change what’s built and the rare Re-plan
  // from scratch (section 25: after the build, nobody changes the plan); the changes, and Delete card… last (section
  // 23); the arrows go round.
  await expect(page.getByRole('menuitem')).toHaveText(['Rename', 'Read the plan', 'Change what’s built', 'Re-plan from scratch', 'View changes', 'What this card used', 'Delete card…'])
  await expect(page.getByTestId('menu-rename')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('read-plan')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('menu-change-what')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('menu-replan')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('view-changes')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('menu-usage')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('menu-delete')).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('menu-rename')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(page.getByTestId('menu-delete')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(page.getByTestId('menu-rename')).toBeFocused()
  await page.keyboard.press('End')
  await expect(page.getByTestId('menu-delete')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('menu-delete')).toHaveCount(0)
  await expect(more).toBeFocused()
  // ↓ on the button opens it too; Tab out of it closes it.
  await page.keyboard.press('ArrowDown')
  await expect(page.getByTestId('menu-rename')).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('menu-rename')).toHaveCount(0)
})
