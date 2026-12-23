// A diagram up close (design.md section 17, "A diagram up close": scroll through, zoom in, and
// ask about a specific part of a diagram). On "Export members as CSV"'s How
// it's built, a journey's sequence diagram opens full size; + and −, the keys and a pinch zoom it, Fit fits it, a drag
// moves it; the message under the pointer lights up and a click offers Ask and Change at exactly it, quoted with which
// diagram it is from; Esc minimizes the question, then closes the view. A flow diagram's arrow is named by the boxes at its ends.
// On a review, a click on a part shows the highlight's bar there, Ask and Raise as finding, and Raise as finding opens
// the same sheet with the part quoted. The view covers the page only, never the top bar, whose buttons stay usable,
// nor the dock of minimized questions at the window's foot.
// Views go to docs/ux/diagram-*.png in light and dark.
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { screenshot } from '../helpers/screenshot.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const shots = join(root, 'docs', 'ux')
let app: ElectronApplication
let page: Page
let userData: string

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'flow-app-diagram-'))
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
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
  await page.setViewportSize({ width: 1280, height: 860 })
})

test.afterAll(async () => {
  await closeApp(app)
  rmSync(userData, { recursive: true, force: true })
})

async function setTheme(theme: 'light' | 'dark') {
  await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
  await page.emulateMedia({ colorScheme: theme })
}

/** How it's built on the card, with the journey `title` open and its diagrams drawn. */
async function journey(title: RegExp): Promise<Locator> {
  await page.getByTestId('nav-build').click()
  await page.getByTestId('tile').filter({ hasText: 'Export members as CSV' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-built').click()
  const row = page.getByTestId('how-built').getByTestId('flow').filter({ hasText: title })
  const toggle = row.getByTestId('show-row')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  await expect(row.getByTestId('diagram').first()).toBeVisible()
  await expect(row.locator('[data-testid="diagram"][aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
  return row
}

/** The top bar is not covered by the full-size view: it is on top at its own middle, and the view starts under it. */
async function topBarInReach() {
  const bar = page.getByTestId('top-bar')
  await expect(bar).toBeVisible()
  const onTop = await bar.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return Boolean(hit && el.contains(hit))
  })
  expect(onTop).toBe(true)
  const barBox = (await bar.boundingBox())!
  const viewBox = (await page.getByTestId('diagram-backdrop').boundingBox())!
  expect(viewBox.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 1)
}

const scale = async (full: Locator) => Number(await full.getByTestId('diagram-canvas').getAttribute('data-scale'))
const stageAt = (full: Locator) => full.getByTestId('diagram-canvas').locator('> div').first().evaluate((el) => (el as HTMLElement).style.transform)

for (const theme of ['light', 'dark'] as const) {
  test(`a sequence diagram opens full size, zooms, fits and moves, and a message in it can be asked about (${theme})`, async () => {
    await setTheme(theme)
    const row = await journey(/An export, from the click to the file/)
    const diagram = row.getByTestId('diagram').first()
    await expect(diagram).toHaveAttribute('aria-label', 'Sequence diagram')
    await diagram.hover()
    await expect(row.getByTestId('diagram-expand').first()).toBeVisible()
    await row.getByTestId('diagram-expand').first().click()

    const full = page.getByTestId('diagram-full')
    await expect(full).toBeVisible()
    await expect(full.getByTestId('diagram-title')).toContainText('Sequence diagram')
    await expect(full.getByTestId('diagram-title')).toContainText('An export, from the click to the file')
    await expect(full).toBeFocused()
    // Over the page only: the top bar (where the page is, Try it, the minimized questions) stays in reach.
    await topBarInReach()
    // Fitted at first: the whole drawing inside the canvas.
    const fitted = await scale(full)
    const canvasBox = (await full.getByTestId('diagram-canvas').boundingBox())!
    const svgBox = (await full.getByTestId('diagram-canvas').locator('svg').first().boundingBox())!
    expect(svgBox.x).toBeGreaterThanOrEqual(canvasBox.x - 1)
    expect(svgBox.y).toBeGreaterThanOrEqual(canvasBox.y - 1)
    expect(svgBox.x + svgBox.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width + 1)
    expect(svgBox.y + svgBox.height).toBeLessThanOrEqual(canvasBox.y + canvasBox.height + 1)

    // + zooms in, by the button and the key; − out; 0 and Fit fit again.
    await full.getByTestId('diagram-zoom-in').click()
    await expect.poll(() => scale(full)).toBeGreaterThan(fitted)
    await page.keyboard.press('+')
    await expect.poll(() => scale(full)).toBeGreaterThan(fitted * 1.5)
    const zoomed = await scale(full)
    await expect(full.getByTestId('diagram-scale')).toHaveText(`${Math.round(zoomed * 100)}%`)
    await page.keyboard.press('-')
    await expect.poll(() => scale(full)).toBeLessThan(zoomed)
    await page.keyboard.press('0')
    await expect.poll(() => scale(full)).toBeCloseTo(fitted, 2)
    // A pinch (a wheel with ctrl held, as a trackpad sends it) zooms at the pointer.
    await full.getByTestId('diagram-canvas').evaluate((el) => {
      const r = el.getBoundingClientRect()
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }))
    })
    await expect.poll(() => scale(full)).toBeGreaterThan(fitted)
    await full.getByTestId('diagram-fit').click()
    await expect.poll(() => scale(full)).toBeCloseTo(fitted, 2)
    // Scrolling and a drag move it, at the same zoom.
    const before = await stageAt(full)
    await full.getByTestId('diagram-canvas').evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true, cancelable: true })))
    await expect.poll(() => stageAt(full)).not.toBe(before)
    await full.getByTestId('diagram-fit').click()
    const c = (await full.getByTestId('diagram-canvas').boundingBox())!
    await page.mouse.move(c.x + 12, c.y + c.height - 60)
    await page.mouse.down()
    await page.mouse.move(c.x + 80, c.y + c.height - 20, { steps: 4 })
    await page.mouse.up()
    await expect.poll(() => stageAt(full)).not.toBe(before)
    await expect.poll(() => scale(full)).toBeCloseTo(fitted, 2)
    await page.keyboard.press('0')

    // The message under the pointer lights up, and says what a click asks about or changes.
    const message = full.locator('svg text.messageText', { hasText: 'asks for a members export' })
    await message.hover()
    const label = 'Members page → Acme API: asks for a members export'
    await expect(full.getByTestId('diagram-hint')).toHaveText(`Click to ask about or change ${label}`)
    await expect(full.locator('svg [data-hot]')).toHaveCount(2)
    await screenshot(page, join(shots, `diagram-full-${theme}.png`))

    // A click offers Ask and Change at exactly that message, on the person's own change; Ask opens its thread, quoted
    // with which diagram it is from, and the view stays open under it.
    await message.click()
    const bar = full.getByTestId('selection-ask')
    await expect(bar.getByRole('button')).toHaveText(['Ask', 'Change'])
    await expectWhole(bar)
    await bar.getByRole('button', { name: 'Ask', exact: true }).click()
    const thread = page.getByTestId('inline-ask')
    await expect(thread).toBeVisible()
    await expect(thread.getByTestId('inline-quote')).toHaveText(label)
    await expect(thread.getByTestId('inline-source')).toHaveText('From the sequence diagram in “An export, from the click to the file”')
    await expect(thread.locator('textarea')).toBeFocused()
    await expect(full).toBeVisible()
    await expect(full.locator('svg [data-picked]')).toHaveCount(2)
    await screenshot(page, join(shots, `diagram-ask-${theme}.png`))

    // Esc minimizes the question first, then closes the view.
    await page.keyboard.press('Escape')
    await expect(thread).toBeHidden()
    await expect(full).toBeVisible()
    // The minimized question's chip is on the dock at the window's foot, in reach while the view is open: the view
    // covers the page, which makes room for the dock.
    const chip = page.getByTestId('ask-dock-chip').first()
    await expect(chip).toBeVisible()
    const dockTop = (await page.getByTestId('ask-dock').boundingBox())!.y
    await expect.poll(async () => { const v = (await page.getByTestId('diagram-backdrop').boundingBox())!; return v.y + v.height }).toBeLessThanOrEqual(dockTop + 1)
    expect(await chip.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
    })).toBe(true)
    await topBarInReach()
    await page.keyboard.press('Escape')
    await expect(full).toBeHidden()
    await chip.locator('button').first().click()
    await expect(thread.getByTestId('inline-quote')).toHaveText(label)
    await thread.getByTestId('inline-close').click()
  })
}

test('a flow diagram\'s arrow is named by the boxes at its ends, and a box by its words', async () => {
  await setTheme('light')
  const row = await journey(/Where an export starts/)
  // The second diagram is "Now:".
  const now = row.getByTestId('diagram').nth(1)
  await expect(now).toHaveAttribute('aria-label', 'Flow diagram')
  await now.click()
  const full = page.getByTestId('diagram-full')
  await expect(full).toBeVisible()
  await full.locator('svg .edgeLabel p', { hasText: '2. starts an export' }).hover()
  await expect(full.getByTestId('diagram-hint')).toHaveText('Click to ask about or change Members page → Background job: 2. starts an export')
  await full.locator('svg g.node', { hasText: 'Background job' }).hover()
  await expect(full.getByTestId('diagram-hint')).toHaveText('Click to ask about or change Background job')
  await full.locator('svg g.node', { hasText: 'Background job' }).click()
  await full.getByTestId('selection-ask').getByRole('button', { name: 'Ask', exact: true }).click()
  const thread = page.getByTestId('inline-ask')
  await expect(thread.getByTestId('inline-quote')).toHaveText('Background job')
  await expect(thread.getByTestId('inline-source')).toHaveText('From the flow diagram in “Where an export starts, before and after”')
  await thread.getByTestId('inline-close').click()
  await full.getByTestId('diagram-close').click()
  await expect(full).toBeHidden()
  // Esc closes it with the view itself focused too.
  await now.click()
  await expect(full).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(full).toBeHidden()
})

test('on a review, a diagram\'s part offers Ask and Raise as finding, as a highlight does', async () => {
  await setTheme('light')
  await page.getByTestId('nav-review').click()
  await page.getByTestId('tile').filter({ hasText: 'Rewrite the onboarding emails' }).locator('.tile-title').click()
  await expect(page.getByTestId('change-title')).toBeVisible()
  await page.getByTestId('tab-built').click()
  const row = page.getByTestId('how-built').getByTestId('flow').filter({ hasText: /Which email goes out/ })
  const toggle = row.getByTestId('show-row')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  await expect(row.getByTestId('diagram').first()).toBeVisible()
  await expect(row.locator('[data-testid="diagram"][aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 })
  await row.getByTestId('diagram').first().click()
  const full = page.getByTestId('diagram-full')
  await expect(full).toBeVisible()
  await topBarInReach()

  // The part under the pointer says a click asks about it or raises it; the click shows the highlight's bar at it.
  const node = full.locator('svg g.node', { hasText: 'Welcome' })
  await node.hover()
  await expect(full.getByTestId('diagram-hint')).toHaveText('Click to ask about or raise Welcome')
  await node.click()
  const bar = full.getByTestId('selection-ask')
  await expect(bar.getByRole('button', { name: 'Ask', exact: true })).toBeVisible()
  await expect(bar.getByTestId('raise-finding')).toHaveText('Raise as finding')
  await expect(full.locator('svg [data-picked]')).not.toHaveCount(0)
  const barBox = (await bar.boundingBox())!
  const nodeBox = (await node.boundingBox())!
  expect(Math.abs(barBox.x + barBox.width / 2 - (nodeBox.x + nodeBox.width / 2))).toBeLessThan(4)
  await screenshot(page, join(shots, 'diagram-review-bar-light.png'))
  // Esc puts the bar away and leaves the view open; so does moving the drawing.
  await page.keyboard.press('Escape')
  await expect(bar).toBeHidden()
  await expect(full).toBeVisible()
  await expect(full.locator('svg [data-picked]')).toHaveCount(0)
  await node.click()
  await expect(bar).toBeVisible()
  await full.getByTestId('diagram-zoom-in').click()
  await expect(bar).toBeHidden()
  await full.getByTestId('diagram-fit').click()

  // Ask opens the thread about the part, as on a build card.
  await node.click()
  await bar.getByRole('button', { name: 'Ask', exact: true }).click()
  const thread = page.getByTestId('inline-ask')
  await expect(thread.getByTestId('inline-quote')).toHaveText('Welcome')
  await expect(thread.getByTestId('inline-source')).toHaveText('From the flow diagram in “Which email goes out, and when”')
  // Closed, not minimized, so no chip waits on the dock in the shots after this.
  await thread.getByTestId('inline-close').click()
  await expect(thread).toBeHidden()

  // Raise as finding opens the sheet a highlight's Raise as finding opens, the part quoted; the view stays under it.
  await node.click()
  await bar.getByTestId('raise-finding').click()
  const sheet = page.getByTestId('comment-sheet')
  await expect(sheet).toContainText('Raise as finding')
  await expect(sheet.locator('blockquote')).toHaveText('Welcome')
  await expect(sheet).toContainText('The flow diagram in “Which email goes out, and when”')
  await expect(full).toBeVisible()
  await topBarInReach()
  await sheet.getByTestId('comment-text').fill('Welcome should say what the first project is for.')
  await screenshot(page, join(shots, 'diagram-review-raise-light.png'))
  await sheet.getByTestId('comment-send').click()
  await expect(sheet.getByTestId('comment-done')).toContainText(/Added to your findings\. /)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(full).toBeVisible()

  // The top bar works while the view is open: its way back leaves the card, and the view with it.
  await page.getByTestId('top-bar').getByTestId('back').click()
  await expect(full).toBeHidden()
  await expect(page.getByTestId('change-title')).toBeHidden()
})
