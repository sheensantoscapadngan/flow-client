// Runs the helper that reads the text highlighted in the app in front (link/select/flow-select.swift), for a press of
// Ask from anywhere's shortcut (overlay.ts).
import { spawn, type ChildProcess } from 'node:child_process'
import { toQuote, type OverlayOpen } from '../shared/overlay'

/** The helper's exit code when macOS does not let it read. */
const NOT_ALLOWED = 3
/** An app in front that is stuck is not waited for longer (ms). */
const WAIT = 3000

export class SelectionReader {
  /** A helper that has answered, and runs on to put the clipboard back after a copy that comes late. */
  private lingers: ChildProcess | null = null

  constructor(private log: (line: string) => void, private wait = WAIT) {}

  /** From here on a change of the clipboard is the person's own: a helper still watching for one ends. */
  end() {
    this.lingers?.kill()
    this.lingers = null
  }

  /** What is highlighted; nothing when the helper fails, which is logged without any of the text. */
  read(helper: string): Promise<Pick<OverlayOpen, 'quote' | 'blocked'>> {
    this.end()
    return new Promise((done) => {
      const p = spawn(helper, [], { stdio: ['ignore', 'pipe', 'ignore'] })
      const late = setTimeout(() => p.kill(), this.wait)
      let out = ''
      let over = false
      p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d))
      // Its answer is whole once it closes its output.
      p.stdout.on('end', () => {
        if (!out) return
        clearTimeout(late)
        if (p.exitCode === null) this.lingers = p
        done({ quote: toQuote(out), blocked: false })
      })
      const ended = (how: string | number | null | undefined) => {
        clearTimeout(late)
        if (this.lingers === p) this.lingers = null
        if (out || over) return
        over = true
        if (how !== NOT_ALLOWED) this.log(`reading the highlighted text failed (${how ?? 'no code'})`)
        done({ quote: null, blocked: how === NOT_ALLOWED })
      }
      p.on('error', (e: NodeJS.ErrnoException) => ended(e.code))
      p.on('close', (code, signal) => ended(code ?? signal))
    })
  }
}
