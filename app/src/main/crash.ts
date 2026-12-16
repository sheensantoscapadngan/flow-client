// What the main process does with an error nothing caught: it writes it to the app's log and carries on. Without a
// handler, Electron shows its own "A JavaScript error occurred in the main process" dialog with a raw stack, which
// tells the person nothing they can act on. The log is main.log in the app's logs folder (~/Library/Logs/Flow), with
// the window's own console errors, failed calls and setup steps' results beside it. Settings' Save logs for support
// sends it through Flow's support bundle, which keeps only the safe part of each line (lib/flowsupport.py).
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

export interface LoggedError {
  at: string
  kind: string
  message: string
}

const MAX_LOG = 2_000_000
const kept: LoggedError[] = []

/** The last errors logged in this run, newest last; the e2e tests read them. */
export function loggedErrors(): readonly LoggedError[] {
  return kept
}

function text(e: unknown): string {
  if (e instanceof Error) return e.stack || `${e.name}: ${e.message}`
  return typeof e === 'string' ? e : JSON.stringify(e) ?? String(e)
}

let echo = false

/** Writes one line (or a stack) to the log; never throws. */
export function logError(file: string, kind: string, e: unknown): void {
  const entry = { at: new Date().toISOString(), kind, message: text(e) }
  kept.push(entry)
  if (kept.length > 100) kept.shift()
  try {
    // Only in development: a packaged app's stderr can be a closed pipe, whose EPIPE would come back here.
    if (echo) process.stderr.write(`[${kind}] ${entry.message}\n`)
    mkdirSync(dirname(file), { recursive: true })
    // One earlier log is kept beside it once it grows past 2 MB.
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG) renameSync(file, `${file}.1`)
    appendFileSync(file, `${entry.at} [${kind}] ${entry.message}\n`)
  } catch {
    // A log that cannot be written is not worth a second error.
  }
}

/** A setup step's end, as one line of the log: `<step> done`, or `<step> failed: <why>`, with `machine <host> `
 * first for another machine's. Flow's support bundle reads these back as the setup results (lib/flowsupport.py). */
export function setupLine(host: string | null, step: string, ok: boolean, error?: string | null): string {
  const why = ok ? '' : `: ${(error ?? '').split('\n')[0].slice(0, 300) || 'it did not finish'}`
  return `${host ? `machine ${host} ` : ''}${step} ${ok ? 'done' : 'failed'}${why}`
}

/** Catches what nothing else did, in the main process, from the first line on; `toStderr` also prints each one. */
export function installCrashGuard(file: () => string, toStderr: boolean): void {
  echo = toStderr
  process.on('uncaughtException', (e) => logError(file(), 'uncaughtException', e))
  process.on('unhandledRejection', (e) => logError(file(), 'unhandledRejection', e))
}
