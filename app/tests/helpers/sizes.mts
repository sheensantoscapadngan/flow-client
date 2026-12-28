// Sizing the window, its columns and its panes as a person does, for the specs about them: the window's real size (never
// an emulated one, so a zoomed page is as it is on a screen), a handle dragged with the mouse, and where things are, all in
// the page's own px.
import { expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'

export async function sizeWindow(app: ElectronApplication, page: Page, width: number, height: number, zoom = 1) {
  await app.evaluate(({ BrowserWindow }, [w, h, z]) => {
    const win = BrowserWindow.getAllWindows().find((x) => !x.webContents.isOffscreen())!
    win.webContents.setZoomFactor(z)
    win.setContentSize(w, h)
  }, [width, height, zoom] as const)
  // Zoomed, the page's px don't divide evenly: the nearest either way.
  await expect.poll(async () => Math.abs((await page.evaluate(() => innerWidth)) - width / zoom)).toBeLessThan(1)
}

export interface Rect { left: number; right: number; top: number; bottom: number; width: number; height: number }
export const rect = (of: Locator): Promise<Rect> => of.evaluate((el) => {
  const r = el.getBoundingClientRect()
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
})
export const widthOf = async (of: Locator) => Math.round((await rect(of)).width)

/** What the page shows now is on the screen. Which page a press goes to (the window, or the one in the browser pane) is
 * told from the last frame drawn: a press right after a handle moved, sooner than a person's could be, would go to the
 * page that was there before. */
export const drawn = (page: Page) => page.evaluate(() => new Promise<void>((done) => {
  let frames = 4
  const next = () => (frames-- ? requestAnimationFrame(next) : done())
  next()
}))

/** A double-click on a handle: back to where it started. */
export async function reset(page: Page, handle: Locator) {
  await drawn(page)
  await handle.dblclick()
}

/** Drags a handle `by` px to the right (less than 0: to the left), let go there, or at the window's edge before it. */
export async function drag(page: Page, handle: Locator, by: number) {
  await drawn(page)
  const r = await rect(handle)
  const [x, y] = [r.left + r.width / 2, r.top + Math.min(r.height / 2, 300)]
  const to = Math.min(Math.max(x + by, 1), (await page.evaluate(() => innerWidth)) - 2)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move((x + to) / 2, y, { steps: 3 })
  await page.mouse.move(to, y + 4, { steps: 3 })
  await page.mouse.up()
}

/** Every column on the page (as tall as half the window, with a line down one side) that has no handle on that line. */
export const columnsWithoutHandle = (page: Page): Promise<string[]> => page.evaluate(() => {
  const handles = [...document.querySelectorAll('[role=separator][aria-orientation=vertical]')].map((h) => h.getBoundingClientRect())
  const found: string[] = []
  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    const r = el.getBoundingClientRect()
    if (r.height < innerHeight / 2 || r.width < 96) continue
    const css = getComputedStyle(el)
    if (css.visibility === 'hidden') continue
    const line = (side: 'Left' | 'Right' | 'Top') => parseFloat(css[`border${side}Width`]) > 0 && !/, 0\)$|transparent/.test(css[`border${side}Color`])
    // A line all round is a card's, not a column's; one along the window's own edge is nobody's.
    if (line('Top') || line('Left') === line('Right')) continue
    const at = line('Left') ? r.left : r.right
    if (at < 4 || at > innerWidth - 4) continue
    if (!handles.some((h) => h.left - 2 <= at && h.right + 2 >= at && h.top <= r.top + 8 && h.bottom >= r.bottom - 8))
      found.push(`${el.tagName.toLowerCase()}[${el.dataset.testid ?? el.className.slice(0, 60)}] ${Math.round(r.width)} px wide`)
  }
  return found
})
