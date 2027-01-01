// What the checks of the words people read share (engine-words.spec.mts, ids-in-sentences.spec.mts): the text of a
// part of the window as a person reads or hears it, and the walk over every card of a board, every tab, with what
// is folded opened.
import { expect, type Page } from '@playwright/test'

export const BUILD_TABS = ['conversation', 'behaviour', 'decisions', 'built']
export const REVIEW_TABS = ['conversation', 'read', 'decisions', 'built', 'comments']

export function wordsOf(page: () => Page) {
  /** What the person reads in a part of the window: its text without code, and its tooltips and labels. */
  async function visibleText(scope = 'main'): Promise<string> {
    await page().waitForTimeout(300)
    return page().evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return ''
      const copy = el.cloneNode(true) as HTMLElement
      copy.querySelectorAll('code, pre, kbd, script, style, [data-code], .xterm').forEach((n) => n.remove())
      const said = [...copy.querySelectorAll('[title], [aria-label], img[alt]')].map((n) => ['title', 'aria-label', 'alt'].map((a) => n.getAttribute(a) ?? '').join('\n'))
      // Block elements apart, so the text of two rows never runs together into something that looks like an ID.
      copy.querySelectorAll('div, p, li, span, button, td, th, h1, h2, h3, h4, label, summary').forEach((n) => n.append(' '))
      return [copy.textContent ?? '', ...said].join('\n')
    }, scope)
  }


  async function tiles(board: 'build' | 'review'): Promise<string[]> {
    await page().getByTestId(`nav-${board}`).click()
    await expect(page().getByTestId('board')).toBeVisible()
    await page().waitForTimeout(300)
    const titles = await page().getByTestId('tile').locator('.tile-title').allTextContents()
    return [...new Set(titles.map((t) => t.trim()).filter(Boolean))]
  }

  async function openCard(board: 'build' | 'review', title: string) {
    await page().getByTestId(`nav-${board}`).click()
    await page().getByTestId('tile').filter({ has: page().locator('.tile-title', { hasText: title }) }).first().click()
    await expect(page().getByTestId('head-row')).toBeVisible()
  }

  async function tab(id: string) {
    const t = page().getByTestId(`tab-${id}`)
    if (!(await t.count())) return false
    await t.click()
    return true
  }

  /** Opens what is folded: the progress steps, the Next panel's notes, Behaviour's rows and folds. */
  async function openAll() {
    await page().waitForTimeout(200)
    for (let i = 0; i < 80; i++) {
      const closed = page().locator('main').locator([
        '[data-testid=progress] [aria-expanded=false]', '[data-testid="proven-fold"][aria-expanded="false"]',
        '[data-testid="show-more"]', '[data-testid="behaviour-open"][aria-expanded="false"]'
      ].join(', '))
      if (!(await closed.count())) break
      await closed.first().click().catch(() => {})
    }
  }

  return { visibleText, tiles, openCard, tab, openAll }
}
