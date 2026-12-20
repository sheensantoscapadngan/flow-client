// How the card's body and the browser pane share the card now (BrowserPane.tsx BrowserSplit): closed, split, full, or
// the pane as a sheet over a narrow window. What lays itself out on the card's column (a slide-over sheet, Side.tsx; a
// diagram's view, DiagramView.tsx) looks for the column again when it changes, as the card is no longer rebuilt then.
import { createContext, useContext } from 'react'

export type SplitShape = 'closed' | 'split' | 'full' | 'sheet'

export const SplitCtx = createContext<SplitShape>('closed')
export const useSplitLayout = (): SplitShape => useContext(SplitCtx)
