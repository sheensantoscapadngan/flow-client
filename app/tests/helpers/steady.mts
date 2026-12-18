// Watches a page over a stretch of time rather than at one moment (design.md "Never blank"): a MutationObserver on
// the body, installed in the renderer, notes the fewest elements each counted selector ever matched, whether each
// watched selector ever matched nothing, and whether each unwanted one ever matched something. A list that shrank
// for one poll and came back shows up here, where an assertion made before and after would miss it.
import type { Page } from '@playwright/test'

export interface Steady {
  /** The fewest elements each counted selector matched while watched. */
  min: Record<string, number>
  /** Whether each watched selector ever matched nothing. */
  absent: Record<string, boolean>
  /** Whether each unwanted selector ever matched something. */
  seen: Record<string, boolean>
  /** How many times the page was looked at. */
  checks: number
}

/** Starts watching: `count` selectors for their fewest, `present` ones for ever being gone, `never` ones for ever
 * showing. */
export async function watchSteady(page: Page, o: { count?: string[]; present?: string[]; never?: string[] }): Promise<void> {
  await page.evaluate(({ count, present, never }) => {
    const w = window as unknown as { __steady?: Steady & { stop: () => void } }
    w.__steady?.stop()
    const state: Steady = { min: {}, absent: {}, seen: {}, checks: 0 }
    const look = () => {
      state.checks++
      for (const sel of count) {
        const n = document.querySelectorAll(sel).length
        state.min[sel] = Math.min(state.min[sel] ?? n, n)
      }
      for (const sel of present) if (!document.querySelector(sel)) state.absent[sel] = true
      for (const sel of never) if (document.querySelector(sel)) state.seen[sel] = true
    }
    for (const sel of present) state.absent[sel] = false
    for (const sel of never) state.seen[sel] = false
    look()
    const mo = new MutationObserver(look)
    mo.observe(document.body, { childList: true, subtree: true, attributes: true })
    w.__steady = Object.assign(state, { stop: () => mo.disconnect() })
  }, { count: o.count ?? [], present: o.present ?? [], never: o.never ?? [] })
}

/** What was seen since watchSteady, and stops watching. */
export async function steadySeen(page: Page): Promise<Steady> {
  return page.evaluate(() => {
    const w = window as unknown as { __steady?: Steady & { stop: () => void } }
    w.__steady?.stop()
    const { min, absent, seen, checks } = w.__steady ?? { min: {}, absent: {}, seen: {}, checks: 0 }
    return { min, absent, seen, checks }
  })
}
