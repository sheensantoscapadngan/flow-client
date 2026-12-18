// How long the person waits, measured where they see it: in the renderer, from the input event's own time
// (`event.timeStamp`, on performance.now()'s clock) to the first animation frame in which the answer is on screen.
// Playwright's own clock would add the round trips to the test process. Used by timing.spec.mts to report, never to
// fail a run on a number.
import type { Page } from '@playwright/test'

export interface Timing {
  /** From the click to the first frame showing `until` (ms); null when it did not show within the timeout. */
  ms: number | null
  /** Whether a placeholder (`skeleton`) showed in any frame in between. */
  skeleton: boolean
  /** Frames looked at. */
  frames: number
}

/**
 * Times `act` (a click): arms a capture-phase pointerdown listener and a requestAnimationFrame loop in the page, runs
 * `act`, and waits for the first frame in which `until` matches a visible element. `skeleton`: a selector for
 * placeholders that must not show on the way (a grey box, a loading line).
 */
export async function timeClick(page: Page, act: () => Promise<unknown>, until: string,
  o: { skeleton?: string; timeout?: number } = {}): Promise<Timing> {
  await page.evaluate(({ until, skeleton, timeout }) => {
    const w = window as unknown as { __timing?: Promise<Timing> }
    const shows = (sel: string) => [...document.querySelectorAll(sel)].some((el) => {
      const r = (el as HTMLElement).getBoundingClientRect()
      return r.width > 0 && r.height > 0
    })
    w.__timing = new Promise<Timing>((done) => {
      let t0: number | null = null
      let frames = 0
      let skel = false
      const end = performance.now() + timeout
      const frame = () => {
        frames++
        if (t0 !== null && skeleton && shows(skeleton)) skel = true
        if (t0 !== null && shows(until)) return done({ ms: performance.now() - t0, skeleton: skel, frames })
        if (performance.now() > end) return done({ ms: null, skeleton: skel, frames })
        requestAnimationFrame(frame)
      }
      document.addEventListener('pointerdown', (e) => {
        t0 = e.timeStamp
        requestAnimationFrame(frame)
      }, { capture: true, once: true })
    })
  }, { until, skeleton: o.skeleton ?? '', timeout: o.timeout ?? 10_000 })
  await act()
  return page.evaluate(() => (window as unknown as { __timing: Promise<Timing> }).__timing)
}

/** The median of the numbers that came back, or null. */
export function median(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x != null).sort((a, b) => a - b)
  if (!v.length) return null
  const m = Math.floor(v.length / 2)
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}
