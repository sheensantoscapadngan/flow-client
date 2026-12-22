// Every screenshot the specs take (docs/ux, test-results/shots) is taken here, so none can catch a transition partway:
// a control fading in under the pointer, a panel sliding open, a colour changing with the theme. Playwright finishes
// every finite animation and transition before it captures, and one that starts while it captures too; an endless one
// (a spinner) is held at its start. tests/unit/screenshots.test.ts fails on a spec that takes one itself.
import type { Locator, Page } from '@playwright/test'

/** A screenshot of the page or of one element, to `path`, never caught mid-fade. `fullPage`: the whole scrolled page. */
export function screenshot(target: Page | Locator, path: string, o: { fullPage?: boolean } = {}): Promise<Buffer> {
  return target.screenshot({ path, animations: 'disabled', ...o })
}
