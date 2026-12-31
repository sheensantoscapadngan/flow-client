// Flow's own ways, reached from a chat on the person's own change (design.md section 52). The chat's agent never pushes,
// opens the pull request, updates the branch, approves the plan or checks edits itself: asked for one of these, it offers
// that step (lib/flowdecidemcp.py offer_step) and the reply's `step_offered` line puts the step's own button under it.
// An edit asked for while Flow works on the code is kept as one request on the card (`chat.edit`), which its chat shows
// waiting, with Cancel, until Flow makes it there. No I/O: unit tested.
import { asked, savedIntents, type CardIntent, type Waits } from './intent'
import { planReviewed, primaryAction } from './logic'
import { PR_NOW_LABEL, prNowLine } from './prnow'
import { etaWords, runningWhat } from './reasons'
import { runs } from './running'
import type { StreamLine, TaskStatus } from './types'

/** The steps a chat can offer, as the engine names them (lib/flowdecidemcp.py STEPS). */
export const FLOW_STEPS = ['push', 'open_pr', 'update_base', 'run_tests', 'done_discussing', 'approve_plan'] as const
export type FlowStep = (typeof FLOW_STEPS)[number]
const isStep = (v: unknown): v is FlowStep => FLOW_STEPS.includes(v as FlowStep)

/** One step offered under a reply. `id`: that offer alone, so one answered is not offered again. */
export interface OfferedStep {
  id: string
  step: FlowStep
  /** What it leads to: a push offered as the check of the edits it would carry, which goes first. */
  then: FlowStep | null
}

/** The steps the last reply of a chat offered, in its order; none once anything is said after it. The check a push waited
 * for, done and clean, leaves the push itself. */
export function offeredSteps(lines: readonly StreamLine[]): OfferedStep[] {
  const found: OfferedStep[] = []
  let checked: boolean | null = null
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i] as Record<string, unknown>
    if (l.type === 'user_message' || (l.type === 'flow' && l.event === 'turn_start')) break
    if (l.type !== 'flow') continue
    if (l.event === 'done' && checked === null) checked = l.outcome === 'checked'
    if (l.event !== 'step_offered' || !isStep(l.step)) continue
    const then = isStep(l.then) ? l.then : null
    // Its check ended: what it led to when it came back clean, else nothing, the reply saying what it found.
    const step = l.step !== 'done_discussing' || checked === null ? l.step : checked ? then : null
    if (step && !found.some((x) => x.step === step)) found.unshift({ id: `${String(l.at ?? i)}:${step}`, step, then: step === l.step ? then : null })
  }
  return found
}

/** A step as its button: what it starts (a card's action; `questions`: the plan's open questions, on Decisions), its
 * words, and one line of what happens. */
export interface StepButton { act: 'finish' | 'pr' | 'pr-now' | 'test' | 'approve' | 'questions'; label: string; says: string }

/** The button of a step on the card as it is now; null when it has nothing left to do, or it is under way (the card says
 * how it goes). Update from the base and Done discussing have views of their own. */
export function stepButton(step: FlowStep, s: TaskStatus): StepButton | null {
  const going = new Set([...runs(s).map((r) => r.command), ...asked(s).map((a) => a.command)])
  const under = (...commands: string[]) => commands.some((c) => going.has(c))
  switch (step) {
    case 'push':
      return !s.pr?.url || under('finish', 'pr') ? null : { act: 'finish', label: 'Push it', says: 'Flow runs its final checks, then pushes to the pull request.' }
    case 'open_pr': {
      if (s.pr?.url || under('finish', 'pr', 'pr-now')) return null
      const left = prNowLine(s)
      if (left) return { act: 'pr-now', label: PR_NOW_LABEL, says: `Not done yet: ${left}.` }
      return (s.next as { action?: string } | undefined)?.action === 'pr' ? { act: 'pr', label: 'Open the pull request', says: 'The final checks passed.' }
        : { act: 'finish', label: 'Open the pull request', says: 'Flow runs its final checks first.' }
    }
    case 'run_tests':
      return under('test') ? null : { act: 'test', label: 'Run the tests', says: 'Flow tests the change in the running app.' }
    case 'approve_plan': {
      if (under('approve')) return null
      // What the card's own button does now: Build, which has the plan reviewed first when it is not yet.
      const p = primaryAction(s)
      if (p.kind === 'action' && p.action === 'approve')
        return { act: 'approve', label: p.label, says: planReviewed(s) ? 'Flow builds, reviews and tests it.' : 'Flow has the plan reviewed, then builds it.' }
      const open = s.plan?.unanswered?.length ?? (s.plan?.open_decisions ?? []).filter((d) => !d.answer).length
      return open ? { act: 'questions', label: 'Answer the questions', says: `The plan has ${open === 1 ? 'a question' : `${open} questions`} to answer first.` } : null
    }
    default:
      return null
  }
}

// ------------------------------------------------------------------------------------- an edit that waits for the code

/** The chat a session is, as the engine names it in a kept edit: `discuss`, or a chat's own id. */
const chatOf = (session: string): string => session.replace(/^chat:/, '')
const ofChat = (session: string) => (i: CardIntent) => i.kind === 'chat.edit' && i.args?.chat === chatOf(session)

/** The edits a chat keeps until the code is free, as the person asked for them; null when none waits. */
export function editsWaiting(s: Pick<TaskStatus, 'intents'> | undefined, session: string): { id: string; edits: string[]; when: string } | null {
  const i = savedIntents(s).find(ofChat(session))
  if (!i) return null
  const edits = Array.isArray(i.args?.edits) ? i.args.edits.filter((e): e is string => typeof e === 'string' && Boolean(e.trim())) : []
  return { id: i.id, edits: edits.map(firstLine), when: editWhen(i.waits, edits.length > 1 ? 'them' : 'it') }
}

/** Whether Flow is making a chat's kept edits now: a turn of that chat nobody sent from here. */
export const editsUnderWay = (s: Pick<TaskStatus, 'intents'> | undefined, session: string): boolean =>
  (s?.intents ?? []).filter(ofChat(session)).some((i) => i.state === 'starting' || i.state === 'running')

/** The card's status for its panel while a chat is on screen: that chat shows its own kept edits, so the panel does not
 * list them a second time. */
export function withoutEditsOf(s: TaskStatus, session: string | null): TaskStatus {
  return session === null || !s.intents?.some(ofChat(session)) ? s : { ...s, intents: s.intents.filter((i) => !ofChat(session)(i)) }
}

/** The edit as they would recognise it: its first line, which says what they asked for (edit_later). */
const firstLine = (edit: string): string => {
  const line = edit.trim().split('\n')[0]
  return /^(.{20,}?[.!?])\s/.exec(line)?.[1] ?? line
}

/** "Flow makes it when the test pass finishes (about 6 min).": behind the reply that asked for it, the code itself is
 * what it waits for, so that reply is never named. */
function editWhen(w: Waits | null | undefined, it: string): string {
  const res = String(w?.res ?? '')
  return res.startsWith('conversation') || !w?.what ? `Flow makes ${it} here as soon as the code is free.`
    : `Flow makes ${it} here when ${runningWhat(w.what)} finishes${etaWords(w.eta_s)}.`
}
