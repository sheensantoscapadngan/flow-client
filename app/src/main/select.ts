// Runs the helper that reads the text highlighted in the app in front (link/select/flow-select.swift), for a press of
// Ask from anywhere's shortcut (overlay.ts).
import { spawn } from 'node:child_process'
import { toQuote, type OverlayOpen } from '../shared/overlay'

/** The helper's exit code when macOS does not let it read. */
const NOT_ALLOWED = 3
/** An app in front that is stuck is not waited for longer (ms). */
const WAIT = 3000

/** What is highlighted; nothing when the helper fails, which is logged without any of the text. */
export function readSelection(helper: string, log: (line: string) => void, wait = WAIT): Promise<Pick<OverlayOpen, 'quote' | 'blocked'>> {
  return new Promise((done) => {
    const p = spawn(helper, [], { stdio: ['ignore', 'pipe', 'ignore'] })
    const late = setTimeout(() => p.kill(), wait)
    let out = ''
    let over = false
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d))
    // Its answer is whole once it closes its output; it may run on a moment, for the clipboard's sake.
    p.stdout.on('end', () => {
      if (!out) return
      clearTimeout(late)
      done({ quote: toQuote(out), blocked: false })
    })
    const ended = (how: string | number | null | undefined) => {
      clearTimeout(late)
      if (out || over) return
      over = true
      if (how !== NOT_ALLOWED) log(`reading the highlighted text failed (${how ?? 'no code'})`)
      done({ quote: null, blocked: how === NOT_ALLOWED })
    }
    p.on('error', (e: NodeJS.ErrnoException) => ended(e.code))
    p.on('close', (code, signal) => ended(code ?? signal))
  })
}
