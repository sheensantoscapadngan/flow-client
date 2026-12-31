// A machine's line on its own page (design.md section 55): how many changes the machine works on at a time, with a −
// and a + that change it at once, each machine its own number, kept when the page is opened again; one quiet line with
// how many it works on now and how many wait, then who goes next; and a save that failed puts the old number back and
// says why. Demo data with the demo machines (FLOW_APP_DEMO_MACHINES=1). No pictures: the page's are machine-page's.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'

const root = join(import.meta.dirname, '..', '..')

async function launch() {
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-machine-line-'))
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: ['/fixture/repo'] }))
  const app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root], cwd: root,
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData, FLOW_APP_SPEED: '20',
      FLOW_APP_DEMO_DOCTOR: 'fine', FLOW_APP_DEMO_MACHINES: '1' } as Record<string, string>
  })
  const page = await app.firstWindow()
  await size(app, page, 1280, 820)
  await page.evaluate(() => localStorage.clear())
  return { app, page, userData }
}

async function size(app: ElectronApplication, page: Page, w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
  await page.setViewportSize({ width: w, height: h })
}

/** A machine's page, from the Machines list. */
async function open(page: Page, machine: string) {
  if (await page.getByTestId('back').count()) await page.getByTestId('back').click()
  else await page.getByTestId('nav-machine').click()
  await page.locator(`[data-testid=machine-row][data-machine=${machine}]`).getByTestId('machine-name').click()
  await expect(page.getByTestId('line')).toBeVisible()
  return page.getByTestId('line')
}

/** What of the line's section does not fit: anything past the window's right edge, the − and + not on one row beside
 * the words, or the page scrolling sideways. */
async function crowded(page: Page) {
  return page.evaluate(() => {
    const right = document.documentElement.clientWidth
    const bad: string[] = []
    if (document.documentElement.scrollWidth > right) bad.push('the page scrolls sideways')
    for (const el of document.querySelectorAll('[data-testid="line"], [data-testid="line"] *')) {
      const r = el.getBoundingClientRect()
      if (r.width && r.right > right + 0.5) bad.push(`${el.tagName} "${(el.textContent ?? '').slice(0, 30)}"`)
    }
    const box = (id: string) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect()
    const [fewer, limit, more, words] = ['line-fewer', 'line-limit', 'line-more', 'line-words'].map(box)
    if (fewer.top !== more.top || limit.left < fewer.right || more.left < limit.right) bad.push('the − and + are not on one row around the number')
    if (fewer.left < words.right) bad.push('the − and + sit over the words')
    return bad
  })
}

type Net = { __flowNet?: Record<string, { delay?: number; fail?: string; times?: number; change?: (v: unknown) => unknown } | undefined> }

test('Changes at a time: the number with a − and a +, shown at once and kept, each machine its own, and what is there now', async () => {
  const { app, page, userData } = await launch()
  try {
    const line = await open(page, 'local')
    const limit = line.getByTestId('line-limit')
    await expect(line.getByRole('heading')).toHaveText('Changes at a time')
    await expect(line.getByTestId('line-words')).toHaveText('Flow builds and reviews this many changes here at once. The rest wait their turn and start by themselves.')
    await expect(limit).toHaveText('3')
    await expect(line.getByTestId('line-now')).toHaveText(/^(Working on \d+ now|Nothing running now)( · \d+ waiting)?$/)
    await expect(line.getByTestId('line-error')).toHaveCount(0)
    // It sits over the machine's cards, after its storage.
    expect(await page.evaluate(() => {
      const top = (id: string) => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().top
      return top('storage') < top('line') && top('line') < top('running-here')
    })).toBe(true)
    expect(await crowded(page)).toEqual([])

    // A click shows its number at once; the last click is what the machine keeps.
    await line.getByTestId('line-more').click()
    await expect(limit).toHaveText('4')
    await line.getByTestId('line-more').click()
    await line.getByTestId('line-more').click()
    await line.getByTestId('line-fewer').click()
    await expect(limit).toHaveText('5')
    // Opened again, it is still 5, and nothing failed.
    await open(page, 'local')
    await expect(limit).toHaveText('5')
    await expect(line.getByTestId('line-error')).toHaveCount(0)

    // The window as narrow as it is commonly kept: the words wrap beside the − and +, nothing is cut off.
    await size(app, page, 1134, 760)
    await expect(limit).toHaveText('5')
    expect(await crowded(page)).toEqual([])
    await size(app, page, 1280, 820)

    // Another machine has its own number, and says what it works on: inference-2 runs two of the board's cards.
    const there = await open(page, 'inference-2')
    await expect(there.getByTestId('line-limit')).toHaveText('3')
    await expect(there.getByTestId('line-now')).toHaveText(/^Working on 2 now( · \d+ waiting)?$/)
    // The fewest is 1: the − has nothing more to do there, and the + still works while the machine does.
    await there.getByTestId('line-fewer').click()
    await there.getByTestId('line-fewer').click()
    await expect(there.getByTestId('line-limit')).toHaveText('1')
    await expect(there.getByTestId('line-fewer')).toBeDisabled()
    await expect(there.getByTestId('line-more')).toBeEnabled()
    await there.getByTestId('line-more').click()
    await expect(there.getByTestId('line-limit')).toHaveText('2')

    // This Mac's is as it was left.
    await open(page, 'local')
    await expect(limit).toHaveText('5')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('Changes at a time: who waits is said in order, and a number that was not saved goes back and says why', async () => {
  const { app, page, userData } = await launch()
  try {
    // Two changes wait their turn on mini (the machine's answer, changed for this test), in the order they go.
    await app.evaluate(() => {
      const g = globalThis as Net
      g.__flowNet = { ...g.__flowNet, line: { change: (v) => v && { ...(v as object), waiting: [
        { name: 'order-export', title: 'Order export', kind: 'build' }, { name: 'review-coupon-codes', title: 'Coupon codes', kind: 'review' },
        { name: 'saved-carts', title: 'Saved carts', kind: 'build' }] } } }
    })
    const line = await open(page, 'mini')
    const limit = line.getByTestId('line-limit')
    await expect(line.getByTestId('line-now')).toHaveText('Nothing running now · 3 waiting')
    await expect(line.getByTestId('line-next')).toHaveText('Next: Order export, then Coupon codes and 1 more')
    await size(app, page, 1134, 760)
    expect(await crowded(page)).toEqual([])

    // The machine does not take the new number: it shows at once, then the old one is back, with why.
    await app.evaluate(() => {
      const g = globalThis as Net
      g.__flowNet = { ...g.__flowNet, setLine: { delay: 800, fail: 'mini did not answer.', times: 1 } }
    })
    await expect(limit).toHaveText('3')
    await line.getByTestId('line-more').click()
    await expect(limit).toHaveText('4')
    await expect(line.getByTestId('line-error')).toHaveText('That was not saved: mini did not answer.')
    await expect(limit).toHaveText('3')
    expect(await crowded(page)).toEqual([])
    // The next click is taken as any other, and the words about the failed one go.
    await line.getByTestId('line-more').click()
    await expect(limit).toHaveText('4')
    await expect(line.getByTestId('line-error')).toHaveCount(0)
    await open(page, 'mini')
    await expect(limit).toHaveText('4')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})
