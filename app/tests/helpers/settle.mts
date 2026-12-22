// The one wait for a page to settle before a spec measures it or looks at it: every frame near the part in view drawn
// (ui/near.tsx mounts each in its turn), and every animation and transition in flight that ends, ended. One that never
// ends (a running card's pulse in the sidebar, a spinner) is left as it is: waiting on it would never return, so a spec
// that waited on every animation hung for as long as any card ran. tests/unit/settle.test.ts fails on a spec that
// waits on the page's animations itself.
import type { Page } from '@playwright/test'

/** Waits until every frame in view has drawn and every animation and transition that ends has ended. */
export async function settle(page: Page): Promise<void> {
  await page.waitForFunction(() => [...document.querySelectorAll('[data-near="waiting"]')].every((el) => {
    const r = el.getBoundingClientRect()
    return r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth
  }))
  await page.evaluate(() => Promise.all(document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .map((a) => a.finished.catch(() => null))))
}
