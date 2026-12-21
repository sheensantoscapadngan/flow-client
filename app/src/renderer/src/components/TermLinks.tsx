// Links in a terminal (design.md, "Terminals"): every xterm the app draws gets its links here, so none is left with
// the library's own handler (a native "this link could be dangerous" question, then a blank window). A link marked by
// the program that printed it (OSC 8) and a web address in plain text go through the same handler: where a click
// goes is shared/terminal.ts's termLink; the pointer over a link is told where, and a link that does not open says so
// where it was clicked.
import { WebLinksAddon } from '@xterm/addon-web-links'
import type { Terminal as XTerm } from '@xterm/xterm'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { linkHint, ownPages, refusedLine, termLink, type TermLink } from '../../../shared/terminal'
import { flow } from '../api'
import { mod, OS } from '../os'
import { taskStatus } from '../resources'
import { cn } from '../ui/cn'
import { openInPane } from './BrowserPane'

const MOD_CLICK = OS === 'mac' ? '⌘-click' : 'Ctrl-click'
/** How long "Not opened" stays once the pointer has left the link. */
const REFUSED_MS = 6000

interface Note { x: number; y: number; url: string; words: string; to: TermLink['to']; refused: boolean }

/**
 * A terminal's links. `card` is the card whose terminal (or recording) it is, null for the terminals outside any card.
 * `attach` gives an xterm its links, once, when it is made; `note` is drawn by the component (it floats at the
 * pointer).
 */
export function useTermLinks(card: string | null): { attach: (term: XTerm) => void; note: ReactNode } {
  const [note, setNote] = useState<Note | null>(null)
  const where = useRef(card)
  where.current = card
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  // The page scrolled under a resting pointer (no move, so xterm says nothing): the line would point at nothing.
  const hovering = note !== null && !note.refused
  useEffect(() => {
    if (!hovering) return
    const gone = () => setNote((n) => (n?.refused ? n : null))
    window.addEventListener('scroll', gone, true)
    window.addEventListener('blur', gone)
    return () => {
      window.removeEventListener('scroll', gone, true)
      window.removeEventListener('blur', gone)
    }
  }, [hovering])

  const attach = useCallback((term: XTerm) => {
    const read = (e: MouseEvent, url: string): TermLink => {
      const c = where.current
      return termLink(url, { card: c !== null, own: c ? ownPages(taskStatus.get(c).value) : [], mod: mod(e) })
    }
    const say = (e: MouseEvent, url: string, link: TermLink, refused: boolean) => {
      clearTimeout(timer.current)
      const words = link.to === 'none' && refused ? refusedLine(link.why) : linkHint(link, MOD_CLICK)
      setNote({ x: e.clientX, y: e.clientY, url, words, to: link.to, refused })
      if (refused) timer.current = setTimeout(() => setNote(null), REFUSED_MS)
    }
    const activate = (e: MouseEvent, url: string) => {
      // A drag that selected some of the link's text is a selection, not a click on it.
      if (term.hasSelection()) return
      const link = read(e, url)
      if (link.to === 'none') return say(e, url, link, true)
      clearTimeout(timer.current)
      setNote(null)
      if (link.to === 'pane') openInPane(where.current!, { kind: 'url', url: link.url })
      else void flow().app.external(link.url)
    }
    const hover = (e: MouseEvent, url: string) => say(e, url, read(e, url), false)
    // What a click said stays for a moment after the pointer moves off; what the pointer was told goes with it.
    const leave = () => setNote((n) => (n?.refused ? n : null))
    // Marked links of any kind reach the handler (not only web ones), so one that does not open can say so.
    term.options.linkHandler = { activate, hover, leave, allowNonHttpProtocols: true }
    term.loadAddon(new WebLinksAddon(activate, { hover, leave }))
  }, [])

  return { attach, note: note && <LinkNote note={note} /> }
}

/** The line at the pointer: the address, and what a click does (or why it did nothing). Above the pointer, as a
 * card's terminals are at the foot of the window. */
function LinkNote({ note }: { note: Note }) {
  const width = 380
  const left = Math.max(8, Math.min(note.x + 8, window.innerWidth - width - 8))
  const above = note.y > 90
  return createPortal(
    <div role={note.refused ? 'status' : undefined} data-testid="terminal-link-note" data-to={note.to} data-state={note.refused ? 'refused' : 'hover'}
      className="pointer-events-none fixed z-50 flex flex-col gap-0.5 rounded-md border border-border-strong bg-surface-raised px-2 py-1.5 text-xs shadow-[var(--shadow-raised)]"
      style={{ left, maxWidth: width, ...(above ? { bottom: window.innerHeight - note.y + 14 } : { top: note.y + 20 }) }}>
      <span className="truncate font-mono text-[11px] text-muted" data-testid="terminal-link-url">{note.url}</span>
      <span className={cn(note.refused ? 'font-medium text-text' : 'text-text')}>{note.words}</span>
    </div>,
    document.body
  )
}
