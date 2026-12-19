// A request whose answer its caller reads (a recorded decision and what it conflicts with, evidence recorded): sent as
// an intent like every click (renderer/src/intent.ts), so it is kept and sent again while Flow can't be reached, and a
// failure is said in Flow's own words (shared/reasons.ts). The caller's row shows the click at once and the answer
// when it comes; a failure comes back as the words to show there, the row's own button being the way to try again.
import { plainError } from '../../shared/errors'
import type { IntentKind } from '../../shared/intent'
import { reasonLine } from '../../shared/reasons'
import { runIntent, type RunOptions } from './intent'

export type Asked<T> = { ok: true; value: T } | { ok: false; error: string }

/** Sends one request on a card and resolves with its result, or the reason it failed in words. */
export function ask<T = unknown>(card: string, kind: IntentKind, args: Record<string, unknown>, o: Omit<RunOptions, 'line' | 'onAnswer'> = {}): Promise<Asked<T>> {
  return new Promise((done) => {
    const v = runIntent(card, kind, args, { ...o, line: true, onAnswer: (a) => {
      if (a.state !== 'failed') return done({ ok: true, value: a.result as T })
      done({ ok: false, error: a.reason ? reasonLine(a.reason) : a.error ? plainError(a.error) : reasonLine('failed.engine') })
      // The row says it, and its own button tries again: nothing is kept to show elsewhere.
      queueMicrotask(() => v.dismiss())
    } })
  })
}
