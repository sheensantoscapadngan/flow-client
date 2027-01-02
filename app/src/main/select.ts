// Runs the helper that reads the text highlighted in the app in front and takes a picture of its window
// (link/select/flow-select.swift), for a press of Ask from anywhere's shortcut (overlay.ts).
import { spawn, type ChildProcess } from 'node:child_process'
import { NOTHING, toBrought, type Brought } from '../shared/overlay'

/** An app in front that is stuck is not waited for longer (ms). */
const WAIT = 3000
/** macOS now and then asks the person whether Flow may go on taking pictures: one waits for their answer this long. */
const PICTURE_WAIT = 30_000

export class SelectionReader {
  /** A helper that has answered, and runs on to put the clipboard back after a copy that comes late. */
  private lingers: ChildProcess | null = null

  constructor(private log: (line: string) => void, private wait = WAIT) {}

  /** From here on a change of the clipboard is the person's own: a helper still watching for one ends. */
  end() {
    this.lingers?.kill()
    this.lingers = null
  }

  /** What is highlighted, and in which window; nothing when the helper fails, which is logged without any of the text. */
  read(helper: string): Promise<Brought> {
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
        done(toBrought(out))
      })
      const ended = (how: string | number | null | undefined) => {
        clearTimeout(late)
        if (this.lingers === p) this.lingers = null
        if (out || over) return
        over = true
        this.log(`reading the highlighted text failed (${how ?? 'no code'})`)
        done(NOTHING)
      }
      p.on('error', (e: NodeJS.ErrnoException) => ended(e.code))
      p.on('close', (code, signal) => ended(code ?? signal))
    })
  }

  /** That window as it is on the screen; null when there is no picture of it, which is logged. */
  async picture(helper: string, window: number, wait = PICTURE_WAIT): Promise<Uint8Array | null> {
    const { how, out } = await ran(helper, ['--picture', String(window)], wait)
    if (how === 0 && out.length) return new Uint8Array(out)
    this.log(`taking a picture of the window failed (${how ?? 'no code'})`)
    return null
  }

  /** Whether macOS lets Flow take pictures, asked of a program that just started: a running one may not hear of a change. */
  async pictures(helper: string): Promise<boolean> {
    return (await ran(helper, ['--pictures'], this.wait)).how === 0
  }

  /** Has macOS ask the person for that, and list Flow among the apps that want it. */
  async askPictures(helper: string): Promise<void> {
    await ran(helper, ['--ask-pictures'], this.wait)
  }
}

/** A run of the helper to its end: its exit code, or why it has none, and what it wrote. */
function ran(helper: string, args: string[], wait: number): Promise<{ how: string | number | null | undefined; out: Buffer }> {
  return new Promise((done) => {
    const p = spawn(helper, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    const late = setTimeout(() => p.kill(), wait)
    const out: Buffer[] = []
    const ended = (how: string | number | null | undefined) => (clearTimeout(late), done({ how, out: Buffer.concat(out) }))
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.on('error', (e: NodeJS.ErrnoException) => ended(e.code))
    p.on('close', (code, signal) => ended(code ?? signal))
  })
}
