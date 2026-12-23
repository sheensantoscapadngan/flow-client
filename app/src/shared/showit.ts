// Show it working (design.md section 19): a behaviour only read in the code is not "Proven", and its row on Behaviour can
// ask Flow for real evidence. Its chip says how it is known (shown working in the app, tested, found in the code,
// failing); Show it working on a row has Flow write a test for it and run it on the card's own app with video and
// screenshots (`flow test --show`); Gather evidence does that for every row only found in the code, as one pass with one
// progress line. Only the person's click starts it: Flow never shows rows working by itself. Clicked while something
// holds the card, a row waits in the card's queue ("Up next") and goes once it is free (showQueue).
import type { TestRun } from './tests'

// ------------------------------------------------------------------------------------------------ the run going on

/** `flow test --show` going on, as the engine reports it (`test.running.show`), or as started here until it does. */
export interface ShowRun {
  /** The behaviours being shown. */
  behaviours: string[]
  /** The one row whose Show it working started it: only that row says "Testing…". Null for Gather evidence. */
  clicked: string | null
  /** Flow is still writing the tests: no scenario runs yet. */
  writing: boolean
  /** How many of the behaviours have a result in this run. */
  done: number
}

type Running = (TestRun & { show?: string[] | null }) | null | undefined

/**
 * The show run going on: the engine's (`running.show`), else one started here (`local`) that the engine has not
 * reported yet. `scenariosOf` gives a behaviour's scenarios (its own tests, and the cases kept for it), to count which
 * have a result.
 */
export function showRun(running: Running, local: { ids: string[]; clicked: string | null } | null, scenariosOf: (id: string) => string[]): ShowRun | null {
  const ids = running?.show?.length ? running.show : local?.ids ?? null
  if (!ids?.length) return null
  // A row's own click, while the run is that row alone.
  const clicked = local?.clicked && ids.length === 1 && ids[0] === local.clicked ? local.clicked : null
  const only = running?.only ?? []
  const progress = running?.progress ?? {}
  const writing = !running?.show || !only.length
  const done = writing ? 0 : ids.filter((id) => {
    const mine = scenariosOf(id).filter((s) => only.includes(s))
    return mine.length > 0 && mine.every((s) => typeof progress[s] === 'string' && progress[s] !== 'running')
  }).length
  return { behaviours: ids, clicked, writing, done }
}

/**
 * What waits to be shown working (design.md section 19): the card's queue as the engine keeps it (`test.show_queue`),
 * and clicks made here it has not reported yet, less what the run going on already shows. In the order asked.
 */
export function showQueue(kept: string[] | null | undefined, asked: string[], run: ShowRun | null): string[] {
  const out: string[] = []
  for (const id of [...(kept ?? []), ...asked]) if (!out.includes(id) && !run?.behaviours.includes(id)) out.push(id)
  return out
}

/** Why Flow could not show it working, in one line, and the fix where there is one: `setup` opens Set up how it runs. */
export interface ShowWhy {
  text: string
  fix: 'setup' | null
}

/** The line for a card with no app to run: nothing can be shown working until it has one. */
export const NO_APP: ShowWhy = { text: "Flow can't run this app yet, so it can't show these working.", fix: 'setup' }

/** The engine's refusal or failure, as one plain line. */
export function showWhy(error: string): ShowWhy {
  const e = error.replace(/^Error:\s*/, '')
  if (/has a stack|no stack|run the app in/i.test(e)) return NO_APP
  if (/slot/i.test(e) && /(in use|free|busy|could not start)/i.test(e)) return { text: "Every app slot is in use. Stop another change's app, then try again.", fix: null }
  if (/could not write a test|draft pass failed|could not turn/i.test(e)) return { text: "Flow couldn't write a test for it this time. Try again.", fix: null }
  // The engine's own words name ids and commands: never shown. What it means, where it is known; else plainly that it didn't.
  if (/takes the ids of the card's behaviou?rs/i.test(e)) return { text: "Flow's record of this change has moved on since this page was made. Test again to bring the page up to date.", fix: null }
  return { text: "Flow couldn't show it working this time. Try again.", fix: null }
}

/** What a row's Show it working slot shows (ShowIt.tsx ShowItSlot): its own run, the run it is part of, its turn
 * waiting, why its last try did not work (under the button, so a click is never answered by nothing), or the button.
 * Nothing while the card has no app to run. */
export type ShowSlot =
  | { kind: 'testing' }
  | { kind: 'also' }
  | { kind: 'queued' }
  | { kind: 'none' }
  | { kind: 'offer'; why: ShowWhy | null }

export function showSlot(show: { run: ShowRun | null; queued: string[]; blocked: ShowWhy | null; failed: { row: string | null; why: ShowWhy } | null }, id: string): ShowSlot {
  if (show.run?.clicked === id) return { kind: 'testing' }
  if (show.run?.behaviours.includes(id)) return { kind: 'also' }
  if (show.queued.includes(id)) return { kind: 'queued' }
  if (show.blocked) return { kind: 'none' }
  return { kind: 'offer', why: show.failed && (show.failed.row === id || show.failed.row === null) ? show.failed.why : null }
}

// ------------------------------------------------------------------------------------------------ what was seen
