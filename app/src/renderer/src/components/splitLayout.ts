// How the card's body and the browser pane share the card now (BrowserPane.tsx BrowserSplit): closed, split, full, or
// the pane as a sheet over a narrow window. What lays itself out on the card's column (a slide-over sheet, Side.tsx; a
// diagram's view, DiagramView.tsx) looks for the column again when it changes, as the card is no longer rebuilt then.
// The pane itself reads it for its own buttons (PaneTools.tsx).
import { createContext, useContext } from 'react'
import type { PaneLayout, PaneShape } from '../../../shared/browser'

export interface Split {
  shape: PaneShape
  /** The pane and the card don't fit side by side: open, the pane is over the card. */
  narrow: boolean
  set: (layout: PaneLayout) => void
}

export const SplitCtx = createContext<Split>({ shape: 'closed', narrow: false, set: () => {} })
export const useSplit = (): Split => useContext(SplitCtx)
export const useSplitLayout = (): PaneShape => useContext(SplitCtx).shape
