// The screenshots the person takes to the clipboard (⌘⌃⇧4), as macOS takes them: a program that waits for its
// screenshot tool and sends each one (link/select/flow-select.swift --screenshots), for Ask from anywhere (overlay.ts).
import { spawn, type ChildProcess } from 'node:child_process'

/** A helper that ended by itself is started again after this long (ms), twice as long each time. */
const AGAIN = { first: 5_000, most: 10 * 60_000 }
/** One that ran this long was well: the next wait is the first one again. */
const WELL = 60_000

/** Takes the helper's output as it comes and gives each picture once it is whole: its length in 4 bytes, then it. */
export function pictureFrames(each: (png: Uint8Array) => void): (chunk: Buffer) => void {
  let parts: Buffer[] = []
  let held = 0
  return (chunk) => {
    parts.push(chunk)
    held += chunk.length
    while (held >= 4) {
      const head = parts[0].length >= 4 ? parts[0] : Buffer.concat(parts)
      const whole = 4 + head.readUInt32BE(0)
      if (held < whole) {
        if (head !== parts[0]) parts = [head]
        return
      }
      const all = Buffer.concat(parts)
      each(new Uint8Array(all.subarray(4, whole)))
      // A copy, and none of nothing: a part of it would keep all of it.
      held -= whole
      parts = held ? [Buffer.from(all.subarray(whole))] : []
    }
  }
}

export class Screenshots {
  private running: ChildProcess | null = null
  private again: ReturnType<typeof setTimeout> | null = null
  private wait = AGAIN.first
  private on = false

  constructor(private helper: () => string | null, private taken: (png: Uint8Array) => void, private log: (line: string) => void, private after = AGAIN.first) {
    this.wait = after
  }

  /** Hears of screenshots from now on, or no more. */
  set(on: boolean) {
    if (on === this.on) return
    this.on = on
    if (on) return this.start()
    if (this.again) clearTimeout(this.again)
    this.again = null
    this.running?.kill()
    this.running = null
  }

  private start() {
    const helper = this.helper()
    if (!helper) return
    const since = Date.now()
    // Its input stays open while the app runs: it ends when that closes, however the app goes.
    const p = spawn(helper, ['--screenshots'], { stdio: ['pipe', 'pipe', 'ignore'] })
    this.running = p
    p.stdin.on('error', () => {})
    p.stdout.on('data', pictureFrames((png) => this.running === p && this.taken(png)))
    let over = false
    const ended = (how: string | number | null | undefined) => {
      if (over || this.running !== p) return
      over = true
      this.running = null
      this.log(`watching for screenshots ended (${how ?? 'no code'})`)
      if (Date.now() - since > WELL) this.wait = this.after
      this.again = setTimeout(() => ((this.again = null), this.start()), this.wait)
      this.again.unref?.()
      this.wait = Math.min(this.wait * 2, AGAIN.most)
    }
    p.on('error', (e: NodeJS.ErrnoException) => ended(e.code))
    p.on('close', (code, signal) => ended(code ?? signal))
  }
}
