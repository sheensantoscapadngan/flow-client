import { expect, type Locator } from '@playwright/test'

/** An open picker's list is whole, at its field: inside the window, just under the field or just above it, and with
 * nothing over it or cutting it off, as every point just inside its edges is the list's own. */
export async function whole(picker: Locator) {
  await expect(picker.getByRole('listbox')).toBeVisible()
  expect(await picker.evaluate((field) => {
    const el = field.querySelector('[role="listbox"]')!
    const [f, r] = [field.getBoundingClientRect(), el.getBoundingClientRect()]
    if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return `outside the window: ${JSON.stringify(r)}`
    const gap = r.top >= f.bottom ? r.top - f.bottom : f.top - r.bottom
    if (gap < 0 || gap > 8 || r.right < f.left || r.left > f.right) return `not at its field: the field ${JSON.stringify(f)}, the list ${JSON.stringify(r)}`
    const at = (x: number, y: number) => el.contains(document.elementFromPoint(x, y))
    const [xs, ys] = [[r.left + 8, (r.left + r.right) / 2, r.right - 8], [r.top + 8, (r.top + r.bottom) / 2, r.bottom - 8]]
    const hidden = xs.flatMap((x) => ys.filter((y) => !at(x, y)).map((y) => `${Math.round(x)},${Math.round(y)}`))
    return hidden.length ? `hidden at ${hidden.join(' ')}` : 'whole'
  })).toBe('whole')
}
