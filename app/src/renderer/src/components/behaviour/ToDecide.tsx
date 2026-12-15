// What the walkthrough leaves the person to decide, on the Decisions tab (QA 2026-12-13: whatever needs deciding
// belongs in Decisions): each risk that needs a decision and each point worth raising, worded as
// the choice and settled in one click, which records the decision (and, to act on it, opens its conversation: the
// discussion on a build, a drafted comment on a review). What another module puts there comes first (the comments on
// the person's own pull request). The risks with nothing to decide are one quiet line, with the list a click away.
import { MessageSquare } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { behaviourModel, changeChoices, plain, type ChangeChoice } from '../../../../shared/behaviour'
import { couldnt } from '../../../../shared/errors'
import { decisionMessage, decisionRequest, type CardRecord } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { flow } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { sendTurn } from '../Chat'
import { cardEnded } from '../Done'
import { Shell, unchecked, useWalkthrough } from './Behaviour'
import { useBehaviour } from './context'
import { Md } from './Md'
import { ShowRow } from './More'
import { RiskRows, Unchecked } from './Parts'
import { useBehaviourSlots } from './slots'

export interface ToDecide {
  /** The comments on the person's own pull request, and the like: first, above the open decisions. */
  top: ReactNode
  /** The choices not yet made. */
  choices: ReactNode
  /** How many choices are left. */
  count: number
  /** "Risks checked", in a line, below what was decided. */
  quiet: ReactNode
}

/** The choice already made for one, as the record has it. */
const madeFor = (record: CardRecord, c: ChangeChoice) => record.decisions.find((d) => !d.superseded_by && d.chosen !== null && d.title === c.question)

/**
 * How many of the change's choices still need the person (a risk or a point worth raising marked as one): the page
 * counts them with its open decisions, on the Decisions tab and in the Next panel, as the tab lists them.
 */
export function useChoicesLeft(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null): number {
  const { w } = useWalkthrough(task, kind, s ?? NO_STATUS, Boolean(s))
  const ended = s ? cardEnded(s) : true
  return useMemo(() => {
    if (!s || !w || !record || ended) return 0
    return changeChoices(behaviourModel(w, null), kind).filter((c) => c.stake && !madeFor(record, c)).length
  }, [s, w, record, ended, kind])
}
/** What useChoicesLeft reads before the page has its status: nothing, and nothing is read. */
const NO_STATUS = {} as TaskStatus

export function useToDecide({ task, kind, s, session, record, onRecorded }: {
  task: string
  kind: 'build' | 'review'
  s: TaskStatus
  session: 'plan' | 'discuss'
  record: CardRecord
  onRecorded?: () => void
}): ToDecide {
  const slots = useBehaviourSlots()
  const { w } = useWalkthrough(task, kind, s)
  const m = useMemo(() => (w ? behaviourModel(w, null) : null), [w])
  const ended = cardEnded(s)
  const all = useMemo(() => (m && !ended ? changeChoices(m, kind) : []), [m, kind, ended])
  // Made here: kept in place, saying what was chosen, so the conversation it opened stays open beside it. Kept from
  // the click on, too: the record has the decision before the check against earlier decisions answers, and the row
  // must not leave the list in between and come back (2026-12-15).
  const [made, setMade] = useState<Record<string, string>>({})
  const [choosing, setChoosing] = useState<Record<string, true>>({})
  const left = all.filter((c) => !madeFor(record, c))
  const shown = all.filter((c) => made[c.id] || choosing[c.id] || !madeFor(record, c))
  const top = slots.toDecide?.({ task, kind, s }) ?? null
  const frame = (testid: string, children: ReactNode) => (
    <Shell task={task} kind={kind} session={session} w={w} ended={ended} testid={testid}>{children}</Shell>
  )
  return {
    top,
    count: left.length,
    choices: shown.length > 0 ? frame('change-choices', (
      <div className="flex flex-col gap-2">
        {shown.map((c) => <Choice key={c.id} c={c} task={task} session={session} chosen={made[c.id] ?? null}
          onChoosing={() => setChoosing((x) => ({ ...x, [c.id]: true }))}
          onRecorded={(o) => (setMade((x) => ({ ...x, [c.id]: o })), onRecorded?.())} />)}
      </div>
    )) : null,
    quiet: m?.risks ? frame('risks-checked', (
      <ShowRow label="Risks checked" testid="risks-fold" attrs={{ 'data-part': 'Risks' }}
        detail={all.some((c) => c.kind === 'risk') ? undefined : m.risks.none ? plain(m.risks.none).split(/(?<=\.)\s/)[0] : 'none needs you'}>
        {unchecked(m, 'risk') && <Unchecked />}
        {m.risks.intro && <Md text={m.risks.intro} where="Risks" />}
        {m.risks.decide?.length ? <RiskRows rows={m.risks.decide} /> : null}
        {m.risks.rest && <Md text={m.risks.rest} where="Risks" className="mt-3" />}
      </ShowRow>
    )) : null
  }
}

/**
 * One choice: what it asks, what it is, then its two answers. Either records the decision; the first also opens its
 * conversation (the discussion to act on it, or on a review the comment to draft), and nothing goes to GitHub here.
 */
function Choice({ c, task, session, chosen, onChoosing, onRecorded }: {
  c: ChangeChoice
  task: string
  session: 'plan' | 'discuss'
  chosen: string | null
  /** Clicked: the row stays in the list whatever the record says meanwhile. */
  onChoosing: () => void
  onRecorded: (option: string) => void
}) {
  const b = useBehaviour()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const item = c.kind === 'raise' ? b.keys?.raise({ md: c.md }) ?? null : null
  const quote = { text: c.md, where: c.kind === 'risk' ? 'Risks' : 'Worth raising', item }
  // Asking Flow about it before choosing, in line under the choice, so the person
  // can get more detail without leaving it (2026-12-14).
  const askButton = (
    <Button size="sm" variant="ghost" className="ml-auto text-muted" onClick={() => (box.current?.focus({ preventScroll: true }), b.ask(quote, 'ask'))}
      data-testid="choice-ask-flow"><MessageSquare strokeWidth={1.75} />Ask about this</Button>
  )
  const choose = async (option: string, act: boolean) => {
    onChoosing()
    setBusy(option)
    setError(null)
    // Raising a point or accepting a risk is about the work: nobody would see it in the running app.
    const req = decisionRequest({ task, question: c.question, chosen: option, why: '', options: c.options, conversation: session, kind: 'process' })
    if ('error' in req) return (setBusy(null), setError(req.error))
    const r = await flow().recordDecision(req)
    setBusy(null)
    if (!r.ok) return setError(couldnt('record that', r.error))
    // Flow without the record's route: say it in the conversation, which keeps it in the notes.
    if (r.value?.recorded === false) void sendTurn(task, session, decisionMessage(req))
    if (act) {
      // Asked from the choice, which stays once its buttons go, so the thread opens beside it.
      box.current?.focus({ preventScroll: true })
      b.ask(quote, b.kind === 'review' ? 'comment' : 'discuss')
    }
    onRecorded(option)
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-surface p-4 outline-none" data-testid="change-choice" data-kind={c.kind} data-entity={c.id}
      ref={box} tabIndex={-1} data-chosen={chosen ?? undefined}>
      <div className="flex items-start gap-2.5">
        <span className={cn('mt-[7px] size-1.5 flex-none rounded-full', c.stake ? 'bg-needs' : 'bg-faint')} aria-hidden />
        <div className="min-w-0 flex-1 text-[13px]">
          <div className="text-muted" data-testid="choice-ask">{c.ask}</div>
          <div className="font-medium text-text" data-testid="choice-title">{c.title}</div>
          {c.detail && <div className="mt-0.5 text-muted">{c.detail}</div>}
        </div>
      </div>
      {chosen ? (
        <div className="flex flex-wrap items-center gap-2 pl-4">
          <p className="m-0 text-[12px] text-muted" role="status" data-testid="choice-made">Recorded: {chosen}</p>
          {askButton}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pl-4">
          {c.options.map((o, i) => (
            <Button key={o} size="sm" variant={i === 0 ? 'outline' : 'ghost'} disabled={busy !== null} loading={busy === o}
              onClick={() => void choose(o, i === 0)} data-testid={i === 0 ? 'choice-act' : 'choice-drop'}>{o}</Button>
          ))}
          {busy && <span className="text-[12px] text-muted" role="status">Checking it against earlier decisions…</span>}
          {error && <span className="text-[12px] text-failed" role="alert">{error}</span>}
          {askButton}
        </div>
      )}
    </div>
  )
}
