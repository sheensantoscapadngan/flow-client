// A tab's content on a card, and a view that takes the whole tab over (design.md section 17, "An opened behaviour is its
// own view"). Whatever a tab renders around its list (a notice, the author's words, a line that says a round is
// running) belongs to the list. While something inside the tab shows as a full view (an opened behaviour, which calls
// useFullView), the rest of the tab's content is not shown: the view starts right under the tab bar, and nothing of
// the list reads as part of it. Nothing is unmounted, so the way back finds the list as it was. The view marks its tab
// and the tab's block that holds it while it shows, and one line of CSS (styles.css `.tab-view`) hides the tab's other
// blocks, so it holds for anything a card puts in a tab, now or later. Never a `:has()` over the tab: with one, every
// change anywhere in the tab made the browser look through all of the tab again, and a page of terminal recordings
// (each measures its letters by writing them into the page, one change each) took seconds to draw.
import { useLayoutEffect, type ReactNode, type RefObject } from 'react'

/** The content of a card's tab: what it renders, as one column under the tab bar. */
export function TabView({ children }: { children: ReactNode }) {
  return <div className="tab-view" data-testid="tab-view">{children}</div>
}

/** Marks `view`'s tab as taken over (`data-full`) and the tab's block that holds it (`data-full-holder`); returns the
 * unmarking. Outside a tab, nothing. */
export function takeOver(view: Element): () => void {
  const tab = view.closest('.tab-view')
  if (!tab) return () => {}
  let holder = view
  while (holder.parentElement && holder.parentElement !== tab) holder = holder.parentElement
  tab.setAttribute('data-full', '')
  holder.setAttribute('data-full-holder', '')
  return () => {
    tab.removeAttribute('data-full')
    holder.removeAttribute('data-full-holder')
  }
}

/** The element in `ref` takes its tab over while it is mounted, from its first frame. */
export function useFullView(ref: RefObject<Element | null>): void {
  useLayoutEffect(() => (ref.current ? takeOver(ref.current) : undefined), [ref])
}
