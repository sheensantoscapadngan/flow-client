import { expect, type Locator } from '@playwright/test'

/** Something that opens over the page (a menu, a list, a small panel) is whole: inside the window, with nothing over it
 * or cutting it off, as every point just inside its edges is its own, and nothing in it past its side. */
export async function expectWhole(open: Locator) {
  await expect(open).toBeVisible()
  await expect.poll(() => open.evaluate((el) => {
    const r = el.getBoundingClientRect()
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return `outside the window: ${JSON.stringify(r)}`
    const at = (x: number, y: number) => el.contains(document.elementFromPoint(x, y))
    const [xs, ys] = [[r.left + 8, (r.left + r.right) / 2, r.right - 8], [r.top + 8, (r.top + r.bottom) / 2, r.bottom - 8]]
    const hidden = xs.flatMap((x) => ys.filter((y) => !at(x, y)).map((y) => `${Math.round(x)},${Math.round(y)}`))
    if (hidden.length) return `hidden at ${hidden.join(' ')}`
    return el.scrollWidth > el.clientWidth + 1 ? `its rows run ${el.scrollWidth - el.clientWidth} px past its side` : 'whole'
  })).toBe('whole')
}

/** An open picker's list is whole, and at its field: just under it or just above it. */
export async function whole(picker: Locator) {
  await expectWhole(picker.getByRole('listbox'))
  expect(await picker.evaluate((field) => {
    const [f, r] = [field.getBoundingClientRect(), field.querySelector('[role="listbox"]')!.getBoundingClientRect()]
    const gap = r.top >= f.bottom ? r.top - f.bottom : f.top - r.bottom
    return gap < 0 || gap > 8 || r.right < f.left || r.left > f.right ? `not at its field: the field ${JSON.stringify(f)}, the list ${JSON.stringify(r)}` : 'at its field'
  })).toBe('at its field')
}

/** A field's text has its whole line: a box too short for it cuts the tails off its letters. */
export async function expectLineWhole(field: Locator) {
  expect(await field.evaluate((el) => {
    const css = getComputedStyle(el)
    const room = el.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
    return room >= parseFloat(css.fontSize) * 1.35 ? 'whole' : `${room} px for ${css.fontSize} text`
  })).toBe('whole')
}
