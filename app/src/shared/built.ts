// The How it's built tab (design.md section 19): the choices made while building, what else was weighed, why, and the
// existing code each one copies. Implementation, never behaviour: nothing here changes what people see. One list from
// the walkthrough's choices (D2's `flows.decisions`) and the record's decisions about code (isBuild, or nothing you
// could see shows it), each once: a walkthrough choice the record files as a decision about behaviour stays on the
// Decisions tab, and a record decision the walkthrough also wrote takes the walkthrough's words.
import type { DecisionRow } from './behaviour'
import { decisionsModel, isBuild, isProcess, unobservable, type CardRecord, type RecDecision } from './record'
import { runs } from './running'
import type { TaskStatus } from './types'

/** The existing code a choice follows, or that it is new, as its chip says it: "Same as: the invoices export". */
export interface Precedent {
  kind: 'same' | 'new' | 'unlike'
  /** The chip's words, whole: "Same as: the invoices export", "New: nothing in the code does this yet". */
  text: string
}

export interface BuildChoice {
  /** The record's decision id where the record holds it (the Decisions tab and the Next panel point to it), else the
   * walkthrough's own id. */
  id: string
  /** The walkthrough's id (DC1…), when it wrote this choice. */
  ref: string | null
  /** The choice made. */
  choice: string
  /** What else was weighed and not taken, to follow "Rather than": "chaining a not-empty check onto the shared rules". */
  instead: string | null
  why: string | null
  precedent: Precedent | null
  /** The record's decision, for its status (followed or not). */
  decision: RecDecision | null
  /** Where the choice is in this change, and where the code it copies is (`path:line`): opened beside it. */
  code: string[]
  precedentCode: string[]
}

/**
 * The Decisions tab's line pointing to How it's built, up to the tab's name: how many choices about the code there are
 * and how many Flow made on its own. "Flow made 3 of the 4 choices about the code, which change nothing people see.
 * They are on" (How it’s built).
 */
export function codeChoicesLine(n: number, flow: number): string {
  const lead = flow >= n ? `Flow made ${n === 1 ? 'the one choice' : n === 2 ? 'both choices' : `all ${n} choices`}`
    : flow > 0 ? `Flow made ${flow} of the ${n} choices`
    : n === 1 ? 'Flow didn’t make the one choice' : `Flow made none of the ${n} choices`
  return `${lead} about the code, which change${n === 1 ? 's' : ''} nothing people see. ${n === 1 ? 'It is' : 'They are'} on`
}

/** A decision about the code, not about what anyone sees: How it's built's, not Decisions'. */
export const aboutCode = (d: Pick<RecDecision, 'kind' | 'followed' | 'expect'>): boolean => isBuild(d) || unobservable(d)

/**
 * The choices, in the walkthrough's order and then the record's own: each once, the walkthrough's words where it wrote
 * them. A walkthrough choice the record holds as a decision about behaviour (folded into a plan question the person
 * answered) is left to Decisions.
 */
export function buildChoices(rows: DecisionRow[] | null | undefined, record: CardRecord | null): BuildChoice[] {
  const current = record ? decisionsModel(record).current.map((e) => e.d) : []
  const byKey = new Map<string, RecDecision>()
  for (const d of current) for (const k of [d.id, ...(d.also ?? []).map((a) => a.id)]) byKey.set(k, d)
  const used = new Set<string>()
  const out: BuildChoice[] = []
  ;(rows ?? []).forEach((r, i) => {
    const d = r.id ? byKey.get(`walkthrough:${r.id}`) ?? byKey.get(r.id) ?? null : null
    if (d && (isProcess(d) || !aboutCode(d))) return
    if (d) {
      // Two walkthrough rows folded into one decision show once.
      if (used.has(d.id)) return
      used.add(d.id)
    }
    out.push({
      id: d?.id ?? r.id ?? `choice-${i + 1}`,
      ref: r.id ?? null,
      choice: r.choice,
      instead: rather(r.instead),
      why: r.why.trim() || null,
      precedent: precedentOf(r.precedent),
      decision: d,
      code: r.code ?? [],
      precedentCode: r.precedentCode ?? []
    })
  })
  for (const d of current) {
    if (used.has(d.id) || isProcess(d) || !aboutCode(d) || d.chosen === null) continue
    out.push({ id: d.id, ref: null, choice: sentence(d.chosen), instead: rather(otherOption(d)), why: d.why.trim() || null, precedent: precedentOf(d.precedent ?? ''), decision: d, code: [], precedentCode: [] })
  }
  return out
}

/** The option not taken, when the decision names one that is not the chosen one in other words. */
function otherOption(d: RecDecision): string {
  const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 3).join(' ')
  const chosen = words(d.chosen ?? '')
  return d.options.find((o) => o !== d.chosen && words(o) !== chosen) ?? ''
}

/** "Chaining a check" read after "Rather than": "chaining a check". A name ("Audit Log", "API", "v1") keeps its case. */
export function rather(text: string | null | undefined): string | null {
  const t = (text ?? '').trim().replace(/[.;]$/, '')
  if (!t) return null
  return /^(?!I\b)[A-Z][a-z]*(?:[\s,;:]+[a-z(`"'\d]|$)/.test(t) ? t[0].toLowerCase() + t.slice(1) : t
}

/** The first letter up, as a title: "inline in each page" → "Inline in each page". */
const sentence = (t: string) => (/^[a-z]+\b(?![\d-])/.test(t) ? t[0].toUpperCase() + t.slice(1) : t)

/**
 * The precedent as its chip says it, so it reads as the code the choice copies: "Same as: the invoices export";
 * "**new pattern**" → "New: nothing in the code does this yet"; "**exception to the pattern**: invoices queue a second
 * one" → "Unlike existing code: invoices queue a second one"; a repo rule → "Follows: …".
 */
export function precedentOf(raw: string | null | undefined): Precedent | null {
  const t = (raw ?? '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim()
  if (!t || /^(none|n\/a|-|—)$/i.test(t)) return null
  if (/^new pattern\.?$/i.test(t)) return { kind: 'new', text: 'New: nothing in the code does this yet' }
  const unlike = /^(?:an? )?exception(?: to the (?:pattern|rule))?[:.,]?\s*(.*)$/i.exec(t)
  if (unlike) return { kind: 'unlike', text: `Unlike existing code${unlike[1] ? `: ${unlike[1]}` : ''}` }
  const fresh = /^new(?: pattern)?[:.,]?\s+(.*)$/i.exec(t)
  if (fresh) return { kind: 'new', text: /^(for|in|to|here)\b/i.test(fresh[1]) ? `New ${fresh[1]}` : `New: ${fresh[1]}` }
  if (/\b(rule|convention|guideline|policy)\b/i.test(t) && !/\bsame\b/i.test(t)) return { kind: 'same', text: `Follows: ${t}` }
  return { kind: 'same', text: `Same as: ${t}` }
}

// ------------------------------------------------------------------------------------------------ on a build card

/** Something the build did differently from the approved plan, as implement-plan records it in deviations.md. */
export interface Deviation {
  summary: string
  reason: string | null
}

/** The build's changes from the plan (status's `run.deviations`), each with what it did and why. */
export function deviationsOf(s: Pick<TaskStatus, 'run'>): Deviation[] {
  return (s.run?.deviations ?? []).flatMap((d) => {
    const summary = (d?.summary ?? '').trim()
    return summary ? [{ summary, reason: (d.reason ?? '').trim() || null }] : []
  })
}

/** Whether Flow is writing the walkthrough for this card now: its lock, a `flow doc` run, or its stage. */
export const docWriting = (s: Pick<TaskStatus, 'running' | 'stages'>): boolean =>
  (s.running ?? []).some((r) => r.lock === 'doc' || /(^|\s)(flow\s+)?doc(\s|$)/.test(r.command)) ||
  (s.stages ?? []).some((st) => st.name === 'doc' && st.status === 'running')

const stageDone = (s: Pick<TaskStatus, 'stages'>, name: string) => (s.stages ?? []).some((st) => st.name === name && st.status === 'done')

/** Whether the build has begun: the plan is approved, or the code is being written. The tab shows from then on, so
 * the person knows where how it works will be before Flow has written it. */
export function buildBegun(s: Pick<TaskStatus, 'stages'>): boolean {
  return stageDone(s, 'approve') || (s.stages ?? []).some((st) => st.name === 'implement' && st.status !== 'pending')
}

/**
 * Where "how it works" stands on a build card that has none written yet. Flow writes it from the code as built once
 * the code settles (after the reviews and their fixes, beside the test pass of `flow run`):
 * - `building`: the code is still being written or reviewed, so it comes later;
 * - `writing`: Flow is writing it now;
 * - `unwritten`: the code is built and nothing is writing it (a run from a terminal, or one that stopped first).
 */
export type HowItWorksPending = 'building' | 'writing' | 'unwritten'

export function howItWorksPending(s: Pick<TaskStatus, 'running' | 'stages'>): HowItWorksPending {
  if (docWriting(s)) return 'writing'
  // `flow approve` goes on into the run in the same process, so its lock says approve.
  const building = runs(s).some((r) => r.command === 'run' || r.command === 'approve')
  return building || !stageDone(s, 'implement') ? 'building' : 'unwritten'
}
