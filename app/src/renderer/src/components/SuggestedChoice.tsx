// The answer a reply recommends, as buttons under it (design.md section 19, "Suggested in the chat"; shared/choose.ts):
// "Drop · <reason>", one click records it with that reason, and "Change the reason" lets the person say it their way
// first. The click shows its result at once ("Recorded: Drop"): the host sends it as a request on the card whose target
// is the item's key (renderer/src/intent.ts), and the line reads that request; if it fails, the buttons come back with
// why and Try again. A chat (Chat.tsx `choose`) says what its items are and how each
// is recorded; a line no item or button fits stays in the reply as written.
import { createContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { runIntent, useIntent } from '../intent'
import type { ChangeChoice, ChoiceAnswer } from '../../../shared/behaviour'
import { resolveLine, chooseLines, type ChoiceTarget, type ChooseLine } from '../../../shared/choose'
import { planAnswered } from '../../../shared/deciding'
import { useDisplay } from '../names'
import { planReviewSection } from '../../../shared/planreview'
import type { CardRecord, RecDecision } from '../../../shared/record'
import type { DecisionChoice, Restated, TaskStatus } from '../../../shared/types'
import { Button } from '../ui/button'
import { recordChoice } from './behaviour/ToDecide'

/** What a chat's replies may recommend answers for, and how an answer is recorded. */
export interface ChooseHost {
  /** The card the answers are recorded on. */
  task: string
  /** The items the person decides here, open or answered. */
  targets: ChoiceTarget[]
  /** A thread's own item (its key): a line with no title is about it. Null in a chat about several items. */
  own?: string | null
  /** Records the answer with its reason, at once: a request on the card whose target is the item's key. */
  record: (target: ChoiceTarget, option: string, reason: string) => void
}

export const ChooseContext = createContext<ChooseHost | null>(null)

// The host of each open card, for its threads (a finding's, a point's, a decision's, a plan review finding's): a
// thread's Chat finds its item there by its key, wherever the thread is opened.
const hosts = new Map<string, ChooseHost>()
const watchers = new Set<() => void>()
const subscribe = (l: () => void) => (watchers.add(l), () => void watchers.delete(l))

/** The card's host, for the chats and threads on it, while the card is open. */
export function usePublishChoose(task: string, host: ChooseHost | null) {
  useEffect(() => {
    if (!host) return
    hosts.set(task, host)
    watchers.forEach((w) => w())
    return () => {
      if (hosts.get(task) === host) hosts.delete(task)
      watchers.forEach((w) => w())
    }
  }, [task, host])
}

export function usePublishedChoose(task: string): ChooseHost | null {
  return useSyncExternalStore(subscribe, () => hosts.get(task) ?? null)
}

/** The thread key a session is about (`thread:BUG-1@ab` → BUG-1@ab), or null for a chat about the whole change. */
export const threadOf = (session: string) => (session.startsWith('thread:') ? session.slice('thread:'.length) : null)

/** A finding's buttons on the person's own change, by the decision each records (panels.tsx DecideRow). */
const FINDING_OPTIONS: [string, DecisionChoice][] = [['Fix it', 'fix'], ['Drop', 'drop'], ['Later', 'defer']]
/** The button an answer was given with: a note, from before Drop and Note were one, is a Drop. */
const findingAnswer = (a: string | null | undefined) =>
  (a ? FINDING_OPTIONS.find(([, c]) => c === a || (a === 'change' && c === 'fix') || (a === 'note' && c === 'drop'))?.[0] ?? a : null)

/**
 * The host of a change on the person's own branch (views/Card.tsx): its open findings (and those decided on the
 * record, so a reply that suggested one still says what became of it), the plan review's findings, the walkthrough's
 * risks and points, and the record's open decisions; each recorded the way its own row records it.
 */
export function useCardChoose({ task, s, record, choices, session, decide, answerOpen, refresh }: {
  task: string
  /** Absent while the card loads: nothing to suggest yet. */
  s: TaskStatus | undefined
  record: CardRecord | null
  choices: { c: ChangeChoice; open: boolean; answer: string | null; earlier: ChoiceAnswer | null; covers?: Restated[] }[]
  session: string
  /** Records a finding's decision (Card.tsx decide): a request whose target is the finding's key. */
  decide: (key: string, choice: DecisionChoice, reason: string) => unknown
  /** Answers an open decision (Card.tsx choose). */
  answerOpen: (d: RecDecision, option: string, why: string) => Promise<string | null>
  refresh: () => void
}): ChooseHost {
  const planRows = useMemo(() => (s ? planReviewSection(s.plan, (s.running ?? []).some((r) => r.command === 'revise-plan'))?.rows ?? [] : []), [s])
  const latest = useRef({ decide, answerOpen, refresh, choices, record, task, session, planRows })
  latest.current = { decide, answerOpen, refresh, choices, record, task, session, planRows }
  const targets = useMemo(() => {
    const out: ChoiceTarget[] = []
    const seen = new Set<string>()
    const add = (t: ChoiceTarget) => !seen.has(t.key) && (seen.add(t.key), out.push(t))
    for (const f of s?.findings?.open ?? []) {
      add({ key: f.key, title: f.title, options: FINDING_OPTIONS.map(([o]) => o), decided: f.pending_fix ? 'Fix it' : null })
    }
    for (const d of s?.decisions ?? []) {
      if (/^[A-Z]+-\d+@/.test(d.subject) && d.answer) add({ key: d.subject, title: d.question ?? '', options: FINDING_OPTIONS.map(([o]) => o), decided: findingAnswer(d.answer) })
    }
    for (const r of planRows) {
      add({ key: r.key, title: r.f.title ?? '', options: ['Change the plan', 'Keep the plan'], decided: r.state === 'open' ? null : r.state === 'keep' ? 'Keep the plan' : 'Change the plan' })
    }
    for (const x of choices) if (x.open || x.answer) add({ key: x.c.id, title: x.c.title, options: [...x.c.options], decided: x.open ? null : x.answer })
    for (const d of record?.decisions ?? []) {
      // An open decision; its thread is keyed by its uid (`<task>/<id>`).
      if (d.chosen === null && d.options.length) add({ key: `${task}/${d.id}`, title: d.title, options: d.options, decided: null })
    }
    return out
  }, [s, record, choices, task, planRows])
  return useMemo<ChooseHost>(() => ({
    task,
    targets,
    own: null,
    // Each answer is a request on the card under the item's key, shown at once (the line reads it back).
    record: (t, option, reason) => {
      const { decide, answerOpen, refresh, choices, record, session, planRows } = latest.current
      const finding = FINDING_OPTIONS.find(([o]) => o === option)
      // Fix it's reason says why, not how: the fix follows what the thread settled (its line on how), not this.
      if (t.options.includes('Fix it') && finding) return void decide(t.key, finding[1], finding[1] === 'fix' ? '' : reason)
      const row = planRows.find((r) => r.key === t.key)
      const keep = option === 'Keep the plan'
      if (row) {
        const answer = keep ? 'keep' : 'change'
        const text = keep ? reason : ''
        return void runIntent(task, 'plan.answer', { id: row.f.id, answer, text }, { target: t.key, status: (x) => planAnswered(x, row.f.id, answer, text) })
      }
      const choice = choices.find((x) => x.c.id === t.key)
      const d = record?.decisions.find((x) => `${task}/${x.id}` === t.key)
      // A walkthrough choice and an open decision are recorded by their own calls, as the request.
      if (choice || d) runIntent(task, 'record.decision', {}, {
        target: t.key,
        via: async () => {
          if (choice) {
            const r = await recordChoice(choice.c, option, reason, { task, session, earlier: choice.earlier, covers: choice.covers })
            refresh()
            return 'error' in r ? { ok: false, error: r.error } : { ok: true }
          }
          const error = await answerOpen(d!, option, reason)
          return error ? { ok: false, error } : { ok: true }
        }
      })
    }
  }), [targets, task])
}

/** A reply's Choose lines that name an item and a button here. */
export type Suggested = ChooseLine & { target: ChoiceTarget; choice: string }

export function suggestedIn(text: string, host: ChooseHost | null): Suggested[] {
  if (!host) return []
  return chooseLines(text).flatMap((l) => {
    const r = resolveLine(l, host.targets, host.own ?? null)
    return r ? [{ ...l, target: r.target, choice: r.option }] : []
  })
}

export function SuggestedChoices({ items, host }: { items: Suggested[]; host: ChooseHost }) {
  // An item answered already, here or elsewhere, shows its answer once, not a button per line.
  const decided = new Set<string>()
  return (
    <div className="mt-1 flex min-w-0 flex-col gap-1.5" data-testid="choose">
      {items.map((s, i) => {
        if (s.target.decided !== null && decided.has(s.target.key)) return null
        decided.add(s.target.key)
        return <SuggestedChoice key={`${s.target.key}\0${s.choice}\0${i}`} s={s} host={host} />
      })}
    </div>
  )
}

/** The request an item's answer is (data-intent): a finding's decision, a plan review finding's answer, else a
 * decision recorded. */
const intentOf = (t: ChoiceTarget) =>
  t.options.includes('Fix it') || t.options.includes('Comment on it') ? 'decide' : t.options.includes('Keep the plan') ? 'plan.answer' : 'record.decision'

function SuggestedChoice({ s, host }: { s: Suggested; host: ChooseHost }) {
  const { displayText } = useDisplay()
  // The request this item has on the card (its newest), whoever sent it: its phase is what the line shows.
  const req = useIntent(host.task).forTarget(s.target.key).at(-1) ?? null
  // What this line sent (its reason), so the line says it while the request is on its way; and Change the reason.
  const [sent, setSent] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const titled = Boolean(s.about)
  const kind = intentOf(s.target)
  const record = (reason: string) => {
    setEditing(null)
    setSent(reason)
    host.record(s.target, s.choice, reason)
  }
  // Not saved: the button comes back, with why and Try again when this line sent it. Sent from elsewhere, or from here
  // before the line was shown again (a decided finding's row folds, and opens again when its save fails), it is said
  // where it was sent: on the item's row (decideFold.ts), else in a toast; never twice.
  const failed = req?.phase === 'failed' && sent !== null ? req : null
  if ((sent !== null && !failed) || (sent === null && s.target.decided !== null)) {
    const answer = sent !== null ? s.choice : s.target.decided!
    return (
      <p className="m-0 text-[12px] text-muted [overflow-wrap:anywhere]" role="status" data-testid="choose-made" data-key={s.target.key}>
        {titled && <span>{displayText(s.target.title)}: </span>}Recorded: <span className="font-medium text-text">{answer}</span>
        {sent ? ` · ${displayText(sent)}` : ''}
        {sent !== null && req?.phase === 'pending' && <span className="ml-2 text-faint" data-testid="choose-saving">Saving…</span>}
      </p>
    )
  }
  if (editing !== null) {
    const save = () => editing.trim() && record(editing.trim())
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="choose-reason" data-key={s.target.key} data-intent-region="">
        <label className="text-[12px] font-medium text-muted" htmlFor={`choose-${s.target.key}`}>{s.choice}, because</label>
        <input id={`choose-${s.target.key}`} type="text" autoFocus value={editing} className="h-7 min-w-[200px] flex-1 text-[13px]"
          onChange={(e) => setEditing(e.target.value)}
          onKeyDown={(e) => (e.key === 'Enter' ? save() : e.key === 'Escape' ? (e.stopPropagation(), setEditing(null)) : undefined)} />
        <Button variant="outline" size="sm" disabled={!editing.trim()} title={editing.trim() ? undefined : 'Say why first, in a line'} onClick={save}
          data-testid="choose-save" data-intent={kind}>{s.choice}</Button>
        <Button variant="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
      </div>
    )
  }
  const reason = failed ? sent ?? s.reason : s.reason
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="choose-line" data-key={s.target.key} data-choice={s.choice} data-intent-region="">
      {titled && <span className="text-[12px] text-muted [overflow-wrap:anywhere]">{displayText(s.target.title)}</span>}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="h-auto min-h-7 max-w-full justify-start whitespace-normal py-1 text-left"
          onClick={() => record(reason)} data-testid="choose-button" data-intent={kind}>
          <span className="font-medium">{s.choice}</span>
          <span className="min-w-0 text-muted [overflow-wrap:anywhere]">· {displayText(reason)}</span>
        </Button>
        <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted"
          onClick={() => setEditing(reason)} data-testid="choose-change">Change the reason</Button>
      </div>
      {failed && (
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-[12px] text-failed" role="alert" data-testid="choose-error">
          {failed.line}
          <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={failed.retry} data-testid="choose-retry">Try again</Button>
        </p>
      )}
    </div>
  )
}
