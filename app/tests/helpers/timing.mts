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

/**
 * Times a click to its first visible answer in the part of the page it changes: from the input event to the first
 * frame after a change (a node added or removed, text, or an attribute other than class and style) inside the clicked
 * element's nearest [data-intent-region], else the page, or that region going. A hover or focus ring is never an answer. `ms` null: nothing
 * changed within `timeout`.
 */
export async function timeAnswer(page: Page, act: () => Promise<unknown>, o: { timeout?: number } = {}): Promise<{ ms: number | null; kind: string | null }> {
  await page.evaluate((timeout) => {
    const w = window as unknown as { __answer?: Promise<{ ms: number | null; kind: string | null }> }
    w.__answer = new Promise((done) => {
      document.addEventListener('pointerdown', (e) => {
        const t0 = e.timeStamp
        const el = e.target as Element
        const clicked = el.closest('[data-intent]')
        const kind = clicked?.getAttribute('data-intent') ?? null
        const region = clicked?.closest('[data-intent-region]') ?? document.body
        let over = false
        const obs = new MutationObserver((list) => {
          if (over || !list.some((m) => m.type !== 'attributes' || (m.attributeName !== 'class' && m.attributeName !== 'style'))) return
          over = true
          obs.disconnect()
          requestAnimationFrame(() => done({ ms: performance.now() - t0, kind }))
        })
        obs.observe(region, { subtree: true, childList: true, characterData: true, attributes: true })
        // The region itself going (a row decided away) is an answer too.
        if (region.parentElement) obs.observe(region.parentElement, { childList: true })
        setTimeout(() => !over && (obs.disconnect(), done({ ms: null, kind })), timeout)
      }, { capture: true, once: true })
    })
  }, o.timeout ?? 3000)
  await act()
  return page.evaluate(() => (window as unknown as { __answer: Promise<{ ms: number | null; kind: string | null }> }).__answer)
}
