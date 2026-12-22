// What the walkthrough leaves the person to decide, on the Decisions tab (QA 2026-12-13: whatever needs deciding
// belongs in Decisions): each risk that needs a decision and each point worth raising, worded as
// the choice and settled in one click, which records the decision (and, to act on it, opens its conversation: the
// discussion on a build, a drafted comment on a review). What another module puts there comes first (the comments on
// the person's own pull request). The risks with nothing to decide are one quiet line, with the list a click away.
import { MessageSquare } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { behaviourModel, changeChoices, choiceAnswerIds, choiceChecking, matchChoices, orphanLine, plain, riskChoiceId, withMeaning, type ChangeChoice, type ChoiceAnswer, type ChoiceMatches, type ChoiceStanding } from '../../../../shared/behaviour'
import { restatedBy } from '../../../../shared/also'
import { couldnt } from '../../../../shared/errors'
import { CANT_RECORD, choiceDoneLine, choiceHint, opensConversation, riskFixOf, type RiskFix } from '../../../../shared/choicewords'
import { ASKED_AGAIN } from '../../../../shared/earlier'
import { decisionRequest, type CardRecord } from '../../../../shared/record'
import { testsSeen } from '../../../../shared/tests'
import type { Restated, TaskStatus } from '../../../../shared/types'
import { ask } from '../../ask'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { cardEnded } from '../Done'
import { DecisionContext } from '../record/DecisionContext'
import { askMeaning, useReadMarks } from '../record/ReadMark'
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
  /** The record's decisions the choices answered here show where they are: the record's line leaves them out while they
   * do (shared/attention.ts recordApart). */
  inPlace: readonly string[]
  /** "Risks checked", in a line, below what was decided. */
  quiet: ReactNode
}

/** Whether the record already answers it: under its risk's key, or in its words. One answered before in other words
 * waits for the person to keep that answer in a click (shared/behaviour.ts matchChoices). */
const answered = (m: ChoiceMatches, c: ChangeChoice) => m.of.get(c.id)?.state === 'answered'
/** Whether it restates a finding (decided with that finding, on its row) or a risk (shown on the risk's card): the
 * engine placed it there (bin/flow fold_choices), so it is not asked on its own. */
const placed = (m: ChoiceMatches, c: ChangeChoice) => Boolean(m.under?.get(c.id))
/** Whether it still needs the person: not answered, not placed elsewhere, not waiting on the meaning check. */
const needsAnswer = (m: ChoiceMatches, c: ChangeChoice) => !answered(m, c) && !placed(m, c) && !choiceChecking(m.of.get(c.id))

/**
 * Each choice's standing against the earlier answers (matchChoices), with the meaning check's verdicts the card's read
 * marks hold (withMeaning). A choice answered in other words that waits on the check is asked about here, once: the
 * engine asked it already when it wrote the page, so this only reads its verdict, and checks a page from before.
 */
export function useChoiceMatches(task: string, all: ChangeChoice[], record: CardRecord | null): ChoiceMatches {
  const { meaning } = useReadMarks(task)
  const matches = useMemo(() => matchChoices(all, record?.decisions ?? [], record?.choices), [all, record])
  const asks = useMemo(() => [...matches.of.values()].flatMap((s) => (s.state === 'earlier' && s.meaning && !meaning?.[s.meaning.key] ? [s.meaning] : [])), [matches, meaning])
  useEffect(() => {
    if (asks.length) void askMeaning(task, asks)
  }, [task, asks])
  return useMemo(() => withMeaning(matches, meaning), [matches, meaning])
}

/**
 * How many of the change's choices still need the person (a risk or a point worth raising marked as one): the page
 * counts them with its open decisions, on the Decisions tab and in the Next panel, as the tab lists them.
 */
export function useChoicesLeft(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null): number {
  return useOpenChoices(task, kind, s, record).filter((x) => x.c.stake && x.open).length
}

/**
 * The change's choices with where each stands: `open` while it needs the person (not answered, not placed under
 * something else, not waiting on the meaning check), else `answer`, the answer it has (null when it is placed or
 * waits). What a chat's suggested answers are matched to (components/SuggestedChoice.tsx).
 */
export function useOpenChoices(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null): { c: ChangeChoice; open: boolean; answer: string | null; earlier: ChoiceAnswer | null; covers?: Restated[] }[] {
  const { w } = useWalkthrough(task, kind, s ?? NO_STATUS, Boolean(s))
  const ended = s ? cardEnded(s) : true
  const all = useMemo(() => (s && w && record && !ended ? changeChoices(behaviourModel(w), kind) : []), [s, w, record, ended, kind])
  const m = useChoiceMatches(task, all, record)
  return useMemo(() => all.map((c) => {
    const st = m.of.get(c.id)
    return { c, open: needsAnswer(m, c), answer: st?.state === 'answered' ? st.earlier.chosen : null, earlier: st?.state === 'earlier' ? st.earlier : null, covers: m.covers?.get(c.id) }
  }), [all, m])
}

/**
 * Records an answer to one of the change's choices, under its key, replacing an earlier answer given in other words
 * (`earlier`), and settling what else its row covers (`covers`); a risk keeps what happens if it goes wrong, which the
 * fix Flow makes for Fix it first goes by. The
 * engine's answer, or why it was not recorded, in words.
 */
export async function recordChoice(c: ChangeChoice, option: string, why: string, ctx: { task: string; session: string; earlier?: ChoiceAnswer | null; covers?: Restated[] }): Promise<{ error: string } | { value: unknown }> {
  // Raising a point or accepting a risk is about the work: nobody would see it in the running app.
  const req = decisionRequest({ task: ctx.task, question: c.question, chosen: option, why, options: c.options, conversation: ctx.session, kind: 'process',
    subject: c.subject, covers: ctx.covers, supersedes: ctx.earlier?.id, quote: c.kind === 'risk' ? c.detail : null })
  if ('error' in req) return { error: req.error }
  const r = await ask<{ recorded?: boolean }>(ctx.task, 'record.decision', { ...req })
  if (!r.ok) return { error: couldnt('record that', r.error) }
  // Flow without the record's route (an older engine, or one on another machine): nothing was recorded.
  if (r.value?.recorded === false) return { error: CANT_RECORD }
  return { value: r.value }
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
  const m = useMemo(() => (w ? behaviourModel(w) : null), [w])
  const ended = cardEnded(s)
  const all = useMemo(() => (m && !ended ? changeChoices(m, kind) : []), [m, kind, ended])
  // Made here: kept in place, saying what was chosen, so the conversation it opened stays open beside it. Kept from
  // the click on, too: the record has the decision before the check against earlier decisions answers, and the row
  // must not leave the list in between and come back (2026-12-15).
  const [made, setMade] = useState<Record<string, string>>({})
  const [choosing, setChoosing] = useState<Record<string, true>>({})
  // Answers from before a later pass reworded or reordered the risks are found again; those nothing matches any more
  // are listed, never silently dropped.
  const matches = useChoiceMatches(task, all, record)
  const orphans = m && !ended ? matches.orphans : []
  const left = all.filter((c) => needsAnswer(matches, c))
  const shown = all.filter((c) => made[c.id] || choosing[c.id] || (!answered(matches, c) && !placed(matches, c)))
  // A point worth raising that restates a risk shows on the risk's card, once.
  const alsoRaised = (c: ChangeChoice) => all.filter((x) => matches.under?.get(x.id)?.choice === c.id)
  // Risks checked lists what the page checked, never again a risk the choices above already ask (riskChoiceId).
  const asked = new Set(shown.filter((c) => c.kind === 'risk').map((c) => c.id))
  const checked = (m?.risks?.decide ?? []).filter((r, i) => !asked.has(riskChoiceId(r, i)))
  const top = slots.toDecide?.({ task, kind, s }) ?? null
  const frame = (testid: string, children: ReactNode) => (
    <Shell task={task} kind={kind} session={session} w={w} seen={testsSeen(s)} ended={ended} testid={testid}>{children}</Shell>
  )
  // The answers it shows where they were: the record's line leaves them out meanwhile. Kept as one list while the same.
  const inPlaceKey = choiceAnswerIds(shown, matches).join('\n')
  const inPlace = useMemo(() => (inPlaceKey ? inPlaceKey.split('\n') : []), [inPlaceKey])
  return {
    top,
    count: left.length,
    inPlace,
    choices: shown.length > 0 ? frame('change-choices', (
      <div className="flex flex-col gap-2">
        {shown.map((c) => <Choice key={c.id} c={c} standing={matches.of.get(c.id)} also={alsoRaised(c)} covers={matches.covers?.get(c.id)} task={task} session={session} chosen={made[c.id] ?? null}
          onChoosing={() => setChoosing((x) => ({ ...x, [c.id]: true }))}
          onRecorded={(o) => (setMade((x) => ({ ...x, [c.id]: o })), onRecorded?.())} />)}
      </div>
    )) : null,
    quiet: m?.risks || orphans.length ? frame('risks-checked', (
      <>
        {orphans.length > 0 && <EarlierAnswers orphans={orphans} />}
        {m?.risks && (
          <ShowRow label="Risks checked" testid="risks-fold" attrs={{ 'data-part': 'Risks' }}
            detail={all.some((c) => c.kind === 'risk') ? undefined : m.risks.none ? plain(m.risks.none).split(/(?<=\.)\s/)[0] : 'none needs you'}>
            {unchecked(m, 'risk') && <Unchecked />}
            {m.risks.intro && <Md text={m.risks.intro} where="Risks" />}
            {checked.length ? <RiskRows rows={checked} /> : null}
            {m.risks.rest && <Md text={m.risks.rest} where="Risks" className="mt-3" />}
          </ShowRow>
        )}
      </>
    )) : null
  }
}

/** The earlier answers no risk or point on the page matches any more (a later pass dropped it, or reworded it past
 * recognising): one line, each answer a click away, so none is lost without a word. */
function EarlierAnswers({ orphans }: { orphans: ChoiceAnswer[] }) {
  return (
    <ShowRow label={orphanLine(orphans)} testid="choice-orphans">
      <ul className="m-0 flex list-none flex-col gap-1 p-0 pb-2 pl-5 text-[13px]">
        {orphans.map((a) => (
          <li key={a.id} className="min-w-0 break-words" data-testid="choice-orphan">
            <span className="text-text">{a.title}</span><span className="text-muted"> · {a.chosen}</span>
          </li>
        ))}
      </ul>
    </ShowRow>
  )
}

/**
 * One choice: what it asks, what it is, then its two answers. Either records the decision; the first also opens its
 * conversation (the discussion to act on it, or on a review the comment to draft), and nothing goes to GitHub here.
 */
function Choice({ c, standing, also = [], covers = [], task, session, chosen, onChoosing, onRecorded }: {
  c: ChangeChoice
  /** How it stands against the earlier answers: new since them, or answered before in other words. */
  standing: ChoiceStanding | undefined
  /** The points worth raising that restate this risk: answered with it, never asked on their own. */
  also?: ChangeChoice[]
  /** Everything its answer settles with it: those points, and the faults that are the same problem. */
  covers?: Restated[]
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
  // What became of a risk's Fix it first, as the engine answered: a fix to make now, or once Flow's work ends.
  const [fix, setFix] = useState<RiskFix | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // Answered before in other words: that answer, to keep in a click or change. Kept from the click on, so the card can
  // say an answer changed it once the record no longer lists it.
  const earlier = standing?.state === 'earlier' ? standing.earlier : null
  // Being checked: whether the item as it reads now still means what that answer answered.
  const checking = choiceChecking(standing)
  const change = standing?.state === 'earlier' ? standing.change ?? null : null
  const offer = checking ? null : earlier
  const [replaced, setReplaced] = useState<ChoiceAnswer | null>(null)
  const faults = restatedBy({ choices: covers.filter((x) => x.kind === 'fault') })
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
    // Recorded under the risk's key, so a later rewording finds it; an answer from before in other words is replaced.
    // Not recorded: the row says why and keeps its buttons, rather than reading as answered while nothing holds it.
    const r = await recordChoice(c, option, '', { task, session, earlier, covers })
    setBusy(null)
    if ('error' in r) return setError(r.error)
    setReplaced(earlier)
    setFix(riskFixOf(r.value))
    if (opensConversation(option, act)) {
      // Asked from the choice, which stays once its buttons go, so the thread opens beside it.
      box.current?.focus({ preventScroll: true })
      b.ask(quote, b.kind === 'review' ? 'comment' : 'discuss')
    }
    onRecorded(option)
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] border border-border bg-surface p-4 outline-none" data-intent-region="" data-testid="change-choice" data-kind={c.kind} data-entity={c.id}
      ref={box} tabIndex={-1} data-chosen={chosen ?? undefined} data-needs={c.stake && !chosen ? '' : undefined}
      data-decision={standing?.state === 'answered' ? standing.earlier.id : undefined}>
      <div className="flex items-start gap-2.5">
        <span className={cn('mt-[7px] size-1.5 flex-none rounded-full', c.stake ? 'bg-needs' : 'bg-faint')} aria-hidden />
        <div className="min-w-0 flex-1 text-[13px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted" data-testid="choice-ask">{c.ask}</span>
            {/* Asked since the person's earlier answers, none of which is about it. */}
            {standing?.state === 'new' && !chosen && <Badge data-testid="choice-new">New</Badge>}
            {/* Answered before in other words (tier c): asked again with that answer to keep, as a finding is. */}
            {earlier && !chosen && !checking && <span className="text-[12px] text-muted" data-testid="choice-asked-again">{ASKED_AGAIN}</span>}
          </div>
          <div className="font-medium text-text" data-testid="choice-title">{c.title}</div>
          {c.detail && <div className="mt-0.5 text-muted">{c.detail}</div>}
          {/* When it matters and what each answer means, so it is answered from here without asking first. */}
          {!chosen && <DecisionContext when={c.when} outcomes={c.outcomes} asks={c.askLine} testid="choice" />}
          {also.length > 0 && (
            <p className="m-0 mt-1 break-words text-[12px] text-muted" data-testid="choice-also">
              Also a point worth raising: {also.map((x) => x.title).join('; ')}
            </p>
          )}
          {faults && <p className="m-0 mt-1 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="choice-restated">{faults}</p>}
          {earlier && !chosen && (checking ? (
            <p className="m-0 mt-1.5 text-[12px] text-muted" role="status" data-testid="choice-checking">Checking whether this still means what you answered…</p>
          ) : (
            <div className="mt-1.5 text-[12px] text-muted" data-testid="choice-earlier">
              <p className="m-0">You answered this before as: <span className="font-medium text-text" data-testid="choice-earlier-answer">{earlier.chosen}</span></p>
              {/* What the meaning check found changed, else the words it was answered in. */}
              {change ? <p className="m-0 break-words" data-testid="choice-what-changed">What changed: {change}</p>
                : earlier.title !== c.title && <p className="m-0 break-words" data-testid="choice-earlier-words">It read then: {earlier.title}</p>}
            </div>
          ))}
        </div>
      </div>
      {chosen ? (
        <div className="flex flex-wrap items-center gap-2 pl-4">
          <p className="m-0 text-[12px] text-muted" role="status" data-testid="choice-made">{choiceDoneLine(chosen, fix)}</p>
          {/* A new answer that goes against the earlier one on the same risk says so: it replaces that answer. */}
          {replaced && replaced.chosen !== chosen && (
            <p className="m-0 basis-full text-[12px] text-needs" data-testid="choice-changed">This changes your earlier answer, {replaced.chosen}.</p>
          )}
          {askButton}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pl-4">
          {/* Answered before in other words: keeping that answer is one click, and opens nothing it opened then. */}
          {/* While the meaning check runs, both answers are there as for any choice. */}
          {offer && (
            <Button size="sm" variant="outline" disabled={busy !== null} loading={busy === offer.chosen}
              title="Records the same answer for the risk as it reads now." onClick={() => void choose(offer.chosen, false)} data-testid="choice-keep" data-intent="record.decision">Keep “{offer.chosen}”</Button>
          )}
          {c.options.map((o, i) => (offer?.chosen === o ? null : (
            <Button key={o} size="sm" variant={i === 0 && !offer ? 'outline' : 'ghost'} disabled={busy !== null} loading={busy === o}
              title={choiceHint(b.kind, o)} onClick={() => void choose(o, i === 0)} data-testid={i === 0 ? 'choice-act' : 'choice-drop'} data-intent="record.decision">{o}</Button>
          )))}
          {busy && <span className="text-[12px] text-muted" role="status">Checking it against earlier decisions…</span>}
          {error && <span className="text-[12px] text-failed" role="alert">{error}</span>}
          {askButton}
        </div>
      )}
    </div>
  )
}
