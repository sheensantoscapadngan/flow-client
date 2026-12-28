// A pane's own buttons at the end of its toolbar, the same in every pane beside a card or a chat (the browser, a replay,
// Try it's terminal and logs, a chat's files) and at every width: Fill the window and back, and Close while the pane lies
// over the page. Every pane shown in a BrowserSplit has them: tests/unit/columns.test.ts and tests/e2e/pane-sizes.spec.mts
// fail on one that doesn't.
import { Maximize2, Minimize2, X } from 'lucide-react'
import { IconButton } from './PaneTabs'
import { useSplit } from './splitLayout'

/** `over`: what the pane is beside or over, in words. `onClose`: the pane has a Close of its own at every width. */
export function PaneTools({ over = 'page', onClose }: { over?: 'page' | 'chat'; onClose?: () => void }) {
  const { shape, narrow, set } = useSplit()
  if (shape === 'closed') return null
  const full = shape === 'full'
  // Filling the window keeps Close in a narrow one, so the buttons stay where they were pressed.
  const close = onClose ?? (narrow ? () => set('closed') : null)
  return (
    <>
      <IconButton label={full ? `Back ${narrow ? 'over' : 'beside'} the ${over}` : 'Fill the window'} testid="pane-expand" onClick={() => set(full ? 'split' : 'full')}>
        {full ? <Minimize2 /> : <Maximize2 />}
      </IconButton>
      {close && <IconButton label="Close the pane" testid="pane-close" onClick={close}><X /></IconButton>}
    </>
  )
}
