// Let Flow set it up (design.md section 19): a test Flow couldn't finish by itself (Your step) has a chat of its own,
// the thread `step:<scenario id>` (lib/flowunblock.py). Its first turn is the click: Flow says what is missing, what it
// would add or run for this change only, what it needs from the person, and whether it can be done here at all. The
// person talks it through; their go ahead (the Go ahead button, or saying so) sets it up and runs that one test again,
// and the result lands on Evidence as any rerun's. Each turn ends with a `result` line whose `step` says where it
// stands; a setup's own lines (`step_setup`) show in the chat as notes. What the repository needs every time is
// proposed for its stack profile and kept only when the person confirms it (Remember this for the repository).
import type { YourStep } from './step'
import type { StreamLine } from './types'

export const SETUP_LABEL = 'Let Flow set it up'
/** What the click says for the person: the request, in the chat as theirs. */
export const SETUP_FIRST = 'Can you set up what this test needs by yourself, and test it?'
/** The Go ahead button's words; the engine takes the same words typed (lib/flowunblock.py go_ahead). */
export const GO_AHEAD = 'Go ahead.'

// As lib/flowunblock.py GO: an agreement at the start of a short message that asks nothing.
const GO = /^\W*(?:(?:ok(?:ay)?|yes|yep|yeah|sure|great|sounds good|perfect|please|alright|right)\b[\s,.!:-]*)*(?:go ahead|go for it|do it|set it up|let'?s do it|let'?s go|proceed|go)\b/i

/** Whether the person's message is their go ahead (the engine decides the same way; the demo data uses this). */
export function goAhead(words: string): boolean {
  const text = words.split(/\s+/).filter(Boolean).join(' ')
  return Boolean(text) && text.length <= 300 && !text.includes('?') && GO.test(text)
}

/** The thread of a blocked test, and its session as the chat names it. */
export const setupKey = (id: string) => `step:${id}`
export const setupSession = (id: string): `thread:${string}` => `thread:${setupKey(id)}`

/**
 * Whether a step offers Let Flow set it up: every one but a judgement only the person can make. A login, an inbox, even
 * a phone code may have a stand-in Flow can run; the plan says when it can't.
 */
export const canSetUp = (step: YourStep) => step.blocker.kind !== 'judge'

export type SetupPhase = 'none' | 'planned' | 'setting-up' | 'testing' | 'tested' | 'set-up' | 'failed' | 'refused'

export interface SetupPlan {
  feasible: 'yes' | 'partly' | 'no' | null
  summary: string | null
  needs: string[]
}

export interface SetupState {
  phase: SetupPhase
  /** Flow's plan, as its latest turn left it. */
  plan: SetupPlan | null
  /** What was set up, once it was. */
  summary: string | null
  /** The test's result after the rerun. */
  result: string | null
  /** Why it was refused or failed. */
  why: string | null
  /** A change to the stack profile the person can keep. */
  remember: { summary: string; files: string[] } | null
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

function planOf(v: unknown): SetupPlan | null {
  if (!v || typeof v !== 'object') return null
  const p = v as Record<string, unknown>
  const feasible = p.feasible === 'yes' || p.feasible === 'partly' || p.feasible === 'no' ? p.feasible : null
  return { feasible, summary: str(p.summary), needs: Array.isArray(p.needs) ? p.needs.filter((x): x is string => typeof x === 'string') : [] }
}

function rememberOf(v: unknown): SetupState['remember'] {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  const files = Array.isArray(r.files) ? r.files.filter((x): x is string => typeof x === 'string') : []
  return str(r.summary) && files.length ? { summary: str(r.summary)!, files } : null
}

/**
 * Where a blocked test's chat stands, from its lines: the latest turn's result, the setup's own lines while it runs
 * (setting up, then testing), and the latest plan Flow gave. A go ahead under way that has not ended yet reads from
 * its last `step_setup` line.
 */
export function setupState(lines: readonly StreamLine[]): SetupState {
  const s: SetupState = { phase: 'none', plan: null, summary: null, result: null, why: null, remember: null }
  for (const l of lines) {
    if (l.type !== 'flow') continue
    if (l.event === 'step_setup') {
      const state = String(l.state ?? '')
      if (state === 'setting-up' || state === 'testing') s.phase = state
    } else if (l.event === 'result' && l.step && typeof l.step === 'object') {
      const st = l.step as Record<string, unknown>
      const phase = String(st.phase ?? '') as SetupPhase
      if (!['planned', 'tested', 'set-up', 'failed', 'refused'].includes(phase)) continue
      s.phase = phase
      if (phase === 'planned') s.plan = planOf(st.plan) ?? s.plan
      if (phase !== 'planned') {
        s.summary = str(st.summary)
        s.result = str(st.result)
        s.why = str(st.why)
      }
      s.remember = rememberOf(st.remember) ?? (phase === 'planned' ? s.remember : null)
    }
  }
  return s
}

/** Whether Go ahead is offered: after Flow's plan (or a setup that didn't work, to try again), unless the plan says it
 * can't be done here at all, and never while one runs. */
export function canGoAhead(s: SetupState): boolean {
  if (s.phase === 'planned') return s.plan?.feasible !== 'no'
  return s.phase === 'failed' || s.phase === 'refused'
}

/** The line above the chat's box: where the setup stands, in a few plain words; null when the chat says it. */
export function setupLine(s: SetupState): string | null {
  switch (s.phase) {
    case 'planned':
      return s.plan?.feasible === 'no' ? 'Flow can’t set this up here. Talk it through, or check it yourself.'
        : s.plan?.needs.length ? `Flow needs from you: ${s.plan.needs.join('; ')}.`
          : 'Say go ahead and Flow sets it up for this change only, then tests it again.'
    case 'setting-up':
      return 'Setting it up…'
    case 'testing':
      return 'Testing it again…'
    case 'tested':
      return s.result === 'pass' ? 'Set up and tested again: it passed.' : s.result === 'fail' ? 'Set up and tested again: it failed.' : 'Set up and tested again.'
    case 'set-up':
      return 'Set up; Try again on the test runs it.'
    case 'failed':
      return 'It didn’t work. Your other ways stay: give Flow what it asks for, or check it yourself.'
    case 'refused':
      return s.why
    default:
      return null
  }
}
