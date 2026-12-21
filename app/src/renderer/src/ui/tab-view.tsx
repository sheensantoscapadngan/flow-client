// A tab's content on a card, and a view that takes the whole tab over (design.md section 17, "An opened behaviour is its
// own view"). Whatever a tab renders around its list (a notice, the author's words, a line that says a round is
// running) belongs to the list. While something inside the tab shows as a full view (an opened behaviour, marked
// with FULL_VIEW), the rest of the tab's content is not shown: the view starts right under the tab bar, and nothing of
// the list reads as part of it. Nothing is unmounted, so the way back finds the list as it was. The rule is one line of
// CSS (styles.css `.tab-view`), so it holds for anything a card puts in a tab, now or later, with no state to keep in
// step.
import type { ReactNode } from 'react'

/** The content of a card's tab: what it renders, as one column under the tab bar. */
export function TabView({ children }: { children: ReactNode }) {
  return <div className="tab-view" data-testid="tab-view">{children}</div>
}

/** Marks the element that takes its tab over while it shows (spread on it). */
export const FULL_VIEW = { 'data-full-view': '' } as const
