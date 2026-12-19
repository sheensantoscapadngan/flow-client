// The Decisions view (design.md section 19): everything that needs or records a choice, and how the thinking on a card
// moved. What needs the person on top: the comments on their own pull request, open decisions with their options and
// Flow's recommendation, and the walkthrough's risks to decide and points worth raising, each worded as the choice
// (behaviour/ToDecide.tsx). Then what was decided, grouped by who decided (Flow decided, You decided, Reviewers), each
// with its why quoted from the conversation and a link back to it; decisions about code are the How it's built tab's,
// and a line here points there, saying how many Flow made. What a decision replaced folds
// under it ("was X, changed because Y"); a conflict with another decision (on this card or one before it) is flagged
// in amber. On a review card, triage sits here too: deciding on findings
// is deciding.
import { CircleCheck, ChevronRight, MessageSquareQuote, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  acceptChange,
  answerChoices,
  conflictLine,
  decisionsModel,
  alsoLine,
  decidedTitle,
  fromLabel,
  standaloneIds,
  askKey,
  chipNames,
  isProcess,
  followedOf,
  ownQuote,
  quoteAdds,
  keptLine,
  settleConflictRequest,
  settledLine,
  wasLine,
  followedCounts,
  decidedBy,
  decidedGroups,
  WHO_LABEL,
  type CardRecord,
  type DecisionEntry,
  type DecisionRequest,
  type From,
  type FollowedView,
  type RecBehaviour,
  type RecDecision
} from '../../../../shared/record'
import { outcomeOf, outcomeTitle, rowReason } from '../../../../shared/decided'
import { displayText } from '../../../../shared/display'
import { couldnt } from '../../../../shared/errors'
import { timeAgo } from '../../api'
import { ask as askFlow } from '../../ask'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { EmptyState } from '../../ui/feedback'
import { DecisionContext } from './DecisionContext'
import { RecordDecision } from './RecordDecision'
import { AskButton, Replies, useAskThread, useRowKeys } from './Ask'
import { FollowedChip, FollowedDetail, ShowIt, followedSays } from './Followed'
import { peekFocus, takeFocus, usePublished, watchFocus } from './store'
import { aboutCode, codeChoicesLine } from '../../../../shared/built'
import { useHowBuilt } from '../behaviour/HowBuilt'
import { useToDecide, type ToDecide } from '../behaviour/ToDecide'
import { ReadBar, useReadProgress, useReadRow } from './ReadMark'
import { useCardEngine } from '../Machines'
import { decisionReadItem, type ReadItem } from '../../../../shared/readmarks'
import type { TaskStatus } from '../../../../shared/types'

export interface DecisionsProps {
  task: string
  record: CardRecord
  /** Answers an open decision with one of its options (the plan's questions go to the plan's conversation). */
  onChoose?: (d: RecDecision, option: string) => unknown
  /** Opens the conversation a decision came from. */
  onConversation?: (from: From) => void
  /** Opens Behaviour at a behaviour's row. */
  onBehaviour?: (id: string) => void
  /** Finds a decision from another card on the Record page. */
  onRecord?: (d: RecDecision) => void
  /** Decisions waiting elsewhere on the card, shown with the open ones: a review's triage, a build's findings. */
  deciding?: ReactNode
  /** Leave out open decisions that `deciding` already shows (a review's untriaged findings). */
  hideOpen?: (d: RecDecision) => boolean
  /** Leave out decided ones that `deciding` already shows in place (a review's triaged findings). */
  hideCurrent?: (d: RecDecision) => boolean
  /** "Record a decision", at the foot. */
  footer?: ReactNode
  /** Around an open decision's answers: a planning card's earlier answer to it, with Use this. */
  answerOpen?: (d: RecDecision, answers: ReactNode) => ReactNode
  /** The conversation a decision settling a conflict is recorded from; without one, a conflict can only be looked at. */
  session?: string
  /** The card's threads and their turns (status `threads`): "2 replies" on a row that has one. */
  threads?: Record<string, number>
  /** Called once a conflict is settled (the card refreshes its record). */
  onRecorded?: () => void
  /** Show it, on a decision not seen yet or out of date: runs the tests that would show it; null where it cannot. */
  onShow?: ((d: RecDecision, f: FollowedView) => Promise<unknown>) | null
  /** The scenarios a test run is rerunning now: a row whose tests they are says Showing it. */
  proving?: string[]
  /** The card, for what its walkthrough and other modules leave to decide (risks, points worth raising, the comments
   * on its pull request); without it, only the record's decisions. */
  change?: { s: TaskStatus; kind: 'build' | 'review' }
}

export function Decisions(props: DecisionsProps) {
  return props.change ? <WithChange {...props} change={props.change} /> : <DecisionsView {...props} />
}

function WithChange(props: DecisionsProps & { change: NonNullable<DecisionsProps['change']> }) {
  const { s, kind } = props.change
  const all = useToDecide({ task: props.task, kind, s, session: props.session === 'plan' ? 'plan' : 'discuss', record: props.record, onRecorded: props.onRecorded })
  // On a review the walkthrough's risks and points are Findings rows (record/Findings.tsx), under the finding each
  // restates: not choices here as well.
  const extra = kind === 'review' ? { ...all, choices: null, count: 0 } : all
  // How many choices How it's built lists, its walkthrough's too, not only the record's; and how many Flow made (a
  // walkthrough choice the record does not hold is Flow's).
  const choices = useHowBuilt(props.task, kind, s, props.record).choices
  const built = { n: choices.length, flow: choices.filter((c) => !c.decision || decidedBy(c.decision.who) === 'claude').length }
  return <DecisionsView {...props} extra={extra} built={built} />
}

/**
 * Scrolls to the entity the view was opened at, or is sent to while open, and marks it for a moment. What loads above
 * it a moment later (the walkthrough's choices on Decisions) would push it away, so it is kept in view while the view
 * settles, until the person moves.
 */
export function useFocus(task: string) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let watch: ResizeObserver | null = null
    let stop: ReturnType<typeof setTimeout> | undefined
    const release = () => {
      watch?.disconnect()
      watch = null
      clearTimeout(stop)
      for (const ev of ['wheel', 'pointerdown', 'keydown']) window.removeEventListener(ev, release, { capture: true })
    }
    // Only an entity this view holds: another open view leaves it for the one that has it.
    const go = () => {
      const id = peekFocus(task)
      const el = id ? root.current?.querySelector<HTMLElement>(`[data-entity="${CSS.escape(id)}"]`) : null
      if (!el || !root.current) return
      takeFocus(task)
      release()
      el.scrollIntoView({ block: 'center' })
      el.dataset.focused = 'true'
      setTimeout(() => delete el.dataset.focused, 1600)
      watch = new ResizeObserver(() => el.isConnected && el.scrollIntoView({ block: 'center' }))
      watch.observe(root.current)
      for (const ev of ['wheel', 'pointerdown', 'keydown']) window.addEventListener(ev, release, { once: true, capture: true })
      stop = setTimeout(release, 5000)
    }
    // Opened at it: taken whether or not it is here, as a view opened elsewhere would leave it unused.
    const frame = requestAnimationFrame(() => (go(), takeFocus(task)))
    const unwatch = watchFocus((t) => t === task && go())
    return () => (cancelAnimationFrame(frame), unwatch(), release())
  }, [task])
  return root
}

const panel = 'rounded-[10px] border border-border bg-surface transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60'

function DecisionsView({ task, record, onChoose, onConversation, onBehaviour, onRecord, deciding, hideOpen, hideCurrent, footer, session, onRecorded, answerOpen, threads, onShow = null, proving = [], change, extra, built: builtCount }: DecisionsProps & { extra?: ToDecide; built?: { n: number; flow: number } }) {
  const m = decisionsModel(record)
  const root = useFocus(task)
  // Ask about this on any decision: its own thread, from a click or `a` on the row in focus.
  const asking = useAskThread(task, session === 'plan' ? 'plan' : 'discuss', record)
  useRowKeys(root, (id, row) => {
    const d = record.decisions.find((x) => x.id === id)
    if (d) asking.ask({ kind: 'decision', e: d }, row)
  })
  const askOf = (d: RecDecision): RowAsk => ({
    open: asking.asking === askKey(task, d.id),
    replies: threads?.[askKey(task, d.id)],
    onAsk: () => asking.ask({ kind: 'decision', e: d })
  })
  const open = m.open.filter((e) => !hideOpen?.(e.d))
  const shown = m.current.filter((e) => !hideCurrent?.(e.d))
  // What it behaves like; decisions about code, with any nothing you could see would show, are the
  // How it's built tab's, and only a line here points there (2026-12-14); decisions about the work itself, not
  // the product, fold under About the work.
  const current = shown.filter((e) => !isProcess(e.d) && !aboutCode(e.d))
  const built = shown.filter((e) => !isProcess(e.d) && aboutCode(e.d))
  const work = shown.filter((e) => isProcess(e.d))
  // Decided, by who decided: Flow's own first (design.md section 19, 2026-12-18). A review's decisions are its
  // triage, all the person's: one group there, as before.
  const review = change?.kind === 'review'
  const groups = review ? (current.length ? [{ by: 'all', label: 'Decided', entries: current }] : []) : decidedGroups(current)
  const builtOwn = { n: built.length, flow: built.filter((e) => decidedBy(e.d.who) === 'claude').length }
  const toCode = builtCount && builtCount.n >= builtOwn.n ? builtCount : builtOwn
  const openView = usePublished(task)?.open ?? null
  const [workOpen, setWorkOpen] = useState(() => work.some((e) => e.d.id === peekFocus(task)))
  // Sent here at a decision about code (the Next panel's "not followed"): it is on How it's built, so it opens there.
  const builtIds = built.map((e) => e.d.id).join('\n')
  useEffect(() => {
    const id = peekFocus(task)
    if (id && openView && builtIds.split('\n').includes(id)) openView('built', id)
  }, [task, openView, builtIds])
  const notFollowed = (entries: DecisionEntry[]) => entries.filter((e) => followedOf(record, e.d)?.state === 'not_followed')
  // On a review, the record's whole count in its one heading, as before; on a build, each group's own, and the code's on
  // the line pointing to How it's built.
  const counts = review ? followedCounts(record) : null
  const builtNot = review ? [] : notFollowed(built)
  const jump = (id: string) => {
    // A decision about code is on How it's built: opened there, at it.
    if (built.some((e) => e.d.id === id) && openView) return openView('built', id)
    const el = root.current?.querySelector<HTMLElement>(`[data-entity="${CSS.escape(id)}"]`)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.focus({ preventScroll: true })
    el.dataset.focused = 'true'
    setTimeout(() => delete el.dataset.focused, 1600)
  }
  // Each decided one as it is read (design.md section 28), in page order; Next unread opens a folded group first.
  const reads = [...groups.flatMap((g) => g.entries), ...work].map((e) => decisionReadItem(e.d, record))
  const readOf = new Map(reads.map((r) => [r.id, r]))
  const reveal = (key: string) => {
    if (work.some((e) => `d:${e.d.id}` === key)) setWorkOpen(true)
  }
  const behaviours = new Map(record.behaviours.map((b) => [b.id, b]))
  const aboutOf = (d: RecDecision) => standaloneIds(record, d.about).map((a) => behaviours.get(a)).filter((b): b is RecBehaviour => Boolean(b))
  const row = (e: DecisionEntry) => {
    const f = followedOf(record, e.d)
    return (
      <Current key={e.d.id} task={task} kind={change?.kind} e={e} f={f} about={aboutOf(e.d)} onConversation={onConversation} onBehaviour={onBehaviour} onRecord={onRecord}
        settle={session ? { task, session, onRecorded } : undefined} ask={askOf(e.d)} read={readOf.get(e.d.id) ?? null}
        onShow={f && onShow ? () => onShow(e.d, f) : null} showing={Boolean(f && proving.length && (f.tests.length ? f.tests.some((t) => proving.includes(t)) : proving.includes('*')))} />
    )
  }
  const choices = extra?.count ?? 0
  // The walkthrough's choices on the page: those left, and those answered here, which stay in place saying what was
  // recorded and what follows, also once none is left (the answer itself folds under About the work).
  const choosing = Boolean(extra?.choices)
  const toBuilt = toCode.n > 0 ? (
    <BuiltLine n={toCode.n} flow={toCode.flow} onOpen={openView ? () => openView('built') : null}
      notFollowed={builtNot.length ? { n: builtNot.length, onOpen: () => jump(builtNot[0].d.id) } : null} />
  ) : null
  if (!open.length && !current.length && !work.length && !deciding && !choosing)
    return (
      // The comments on the pull request are something to decide: with them, "No decisions yet" would be wrong.
      <div ref={root} className="flex flex-col gap-6 [&:has([data-testid=reviewers-section])_[data-testid=decisions-empty]]:hidden" data-testid="decisions-view">
        {extra?.top}
        <EmptyState title="No decisions yet" line="Choices made in the plan, the chat and the reviews land here, each with why." testid="decisions-empty" />
        {toBuilt}
        {extra?.quiet}
        {footer && <div className="mt-6 flex justify-center">{footer}</div>}
      </div>
    )
  return (
    <div ref={root} className="flex flex-col gap-6" data-testid="decisions-view">
      {extra?.top}
      {(open.length > 0 || deciding || choosing) && (
        <section className="flex flex-col gap-2" data-testid="decisions-open">
          {/* On a review the findings list (deciding) needs no label. The tab counts what needs the person. */}
          {open.length + choices > 0 && <Label>Open</Label>}
          {open.map((e) => <OpenDecision key={e.d.id} e={e} about={aboutOf(e.d)} onChoose={onChoose} onBehaviour={onBehaviour} answerOpen={answerOpen} ask={askOf(e.d)} />)}
          {extra?.choices}
          {deciding}
        </section>
      )}
      {reads.length > 0 && <ReadBar task={task} tab="decisions" items={reads} reveal={reveal} className="-mb-3" />}
      {groups.length > 0 && (
        // No Keep on each of Flow's decisions: they count as accepted when the person approves, and the heading says how
        // many are read (2026-12-18).
        <div className="flex flex-col gap-6" data-testid="decisions-current">
          {groups.map((g) => {
            const own = notFollowed(g.entries)
            const not = counts ? (counts.not_followed ? { n: counts.not_followed, first: counts.first! } : null)
              : own.length ? { n: own.length, first: own[0].d.id } : null
            return (
              <section key={g.by} className="flex flex-col gap-2" data-testid="decisions-group" data-by={g.by}>
                <Label>
                  {g.label} · {g.entries.length}
                  {!review && <GroupRead task={task} items={g.entries.map((e) => readOf.get(e.d.id)).filter((x): x is ReadItem => Boolean(x))} />}
                  {/* The one state that needs the person, said in its group (the stop above the tabs settles it). */}
                  {not && <NotFollowed n={not.n} onOpen={() => jump(not.first)} />}
                </Label>
                <div className={cn(panel, 'divide-y divide-border')}>{g.entries.map(row)}</div>
              </section>
            )
          })}
        </div>
      )}
      {toBuilt}
      {work.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="decisions-work">
          <button type="button" onClick={() => setWorkOpen((v) => !v)} aria-expanded={workOpen} data-testid="decisions-work-toggle"
            className="inline-flex w-fit cursor-pointer items-center gap-1 text-[12px] font-medium text-muted outline-none hover:text-text focus-visible:text-text">
            <ChevronRight className={cn('size-3 transition-transform duration-150', workOpen && 'rotate-90')} aria-hidden />
            About the work · {work.length}
          </button>
          {workOpen && <div className={cn(panel, 'divide-y divide-border')}>{work.map(row)}</div>}
        </section>
      )}
      {extra?.quiet}
      {footer && <div>{footer}</div>}
      {asking.sheet}
    </div>
  )
}

/** ", 4 read" after a group's count, from the read marks; nothing until one is read, or where the engine keeps none. */
function GroupRead({ task, items }: { task: string; items: ReadItem[] }) {
  const p = useReadProgress(task, items)
  if (!p || !p.read) return null
  return <span className="tabular-nums" data-testid="decisions-group-read">, {p.read === p.total ? 'all read' : `${p.read} read`}</span>
}

/** "· 1 not followed", amber, jumping to the first. */
function NotFollowed({ n, onOpen }: { n: number; onOpen: () => void }) {
  return (
    <>
      <span aria-hidden className="text-faint"> · </span>
      <button type="button" onClick={onOpen} data-testid="followed-not"
        className="inline-flex cursor-pointer items-center gap-1 rounded-sm tabular-nums text-needs underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
        <span className="size-1.5 rounded-full bg-needs" aria-hidden />{n} not followed
      </button>
    </>
  )
}

/** Where the decisions about code went: one line saying how many of them Flow made, with the way to the How it's built
 * tab. */
function BuiltLine({ n, flow, onOpen, notFollowed }: { n: number; flow: number; onOpen: (() => void) | null; notFollowed: { n: number; onOpen: () => void } | null }) {
  const tab = 'How it’s built'
  return (
    <p className="m-0 text-[12px] text-muted" data-testid="decisions-build">
      {codeChoicesLine(n, flow)}{' '}
      {onOpen ? (
        <button type="button" onClick={onOpen} data-testid="decisions-build-link"
          className="cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">{tab}</button>
      ) : tab}.
      {notFollowed && <NotFollowed n={notFollowed.n} onOpen={notFollowed.onOpen} />}
    </p>
  )
}

/** A row's Ask about this: whether its thread is open, its replies, and what opens it. */
interface RowAsk {
  open: boolean
  replies: number | undefined
  onAsk: () => void
}

/** The row's own keys and focus: `a` asks about it, `j` and `k` move between rows (useRowKeys). */
const askRow = (id: string) => ({ tabIndex: 0, 'data-ask-row': id })

/** A conflict with an earlier card: this card meant to change it. Accepting records that, and settles the conflict. */
function AcceptChange({ other, accept, onRecord, onClose, onRecorded }: {
  other: RecDecision
  accept: DecisionRequest
  onRecord: () => void
  onClose: () => void
  onRecorded: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const go = async () => {
    setBusy(true)
    setError(null)
    const r = await askFlow(accept.task, 'record.decision', { ...accept })
    setBusy(false)
    if (!r.ok) return setError(couldnt('accept the change', r.error))
    onRecorded()
  }
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-bg px-3 py-2.5" data-testid="accept-change" data-intent-region="">
      <p className="m-0 text-[13px]">
        This change replaces what ‘{other.card?.title ?? 'an earlier change'}’ decided: <span className="font-medium">{displayText(accept.chosen)}</span> instead of {displayText(other.chosen ?? other.title)}.
      </p>
      {busy && <p className="m-0 text-[12px] text-muted" role="status">Checking it against earlier decisions…</p>}
      {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="default" size="sm" loading={busy} onClick={() => !busy && void go()} data-testid="accept-change-go" data-intent="record.decision">Accept the change</Button>
        <Button size="sm" onClick={onRecord} data-testid="conflict-record">Record a different answer</Button>
        <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      </div>
    </div>
  )
}

/** An answer read as a sentence: "yes, a name of only spaces…" starts "Yes". Not a name like "v1". */
const sentenceStart = (t: string) => (/^[a-z]+\b(?![\d-])/.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : t)

const Label = ({ children }: { children: ReactNode }) => <h3 className="m-0 text-[12px] font-medium text-muted">{children}</h3>

function Meta({ d, onConversation }: { d: RecDecision; onConversation?: (f: From) => void }) {
  const where = fromLabel(d.from)
  const parts: ReactNode[] = [WHO_LABEL[d.who]]
  if (where) parts.push(
    onConversation && d.from ? (
      <button key="from" type="button" className="cursor-pointer text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:underline"
        onClick={() => onConversation(d.from!)} data-testid="decision-from">{where}</button>
    ) : where
  )
  if (d.at) parts.push(<span key="at" title={new Date(d.at).toLocaleString()}>{timeAgo(d.at)}</span>)
  // A walkthrough decision that restates this one is folded in: listed once, and it says so.
  const also = alsoLine(d)
  if (also) parts.push(<span key="also" data-testid="decision-also">{also}</span>)
  // A recorded decision is checked against the repo's earlier ones; say so while that runs, or when it could not.
  // A discussion's `pending` is a change not made yet, which its chip says (shared/decided.ts).
  if (d.pending && d.source !== 'discuss') parts.push(<span key="check" data-testid="decision-pending">Checking it against earlier decisions…</span>)
  else if (d.check?.verdict === 'failed') parts.push(<span key="check" title={d.check.error ?? undefined}>Not checked against earlier decisions</span>)
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
      {parts.map((p, i) => <span key={i} className="inline-flex items-center gap-1.5">{i > 0 && <span aria-hidden className="text-faint">·</span>}{p}</span>)}
    </div>
  )
}

function About({ items, onBehaviour }: { items: RecBehaviour[]; onBehaviour?: (id: string) => void }) {
  if (!items.length) return null
  return (
    <div className="flex min-w-0 flex-wrap gap-1">
      {chipNames(items).map((name, i) => [items[i], name] as const).map(([b, name]) => (
        <button key={b.id} type="button" title={b.statement} onClick={() => onBehaviour?.(b.id)} data-testid="decision-about"
          className="inline-flex h-5 max-w-[280px] cursor-pointer items-center rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <span className="truncate">{name}</span>
        </button>
      ))}
    </div>
  )
}

/**
 * Why, in the person's words where there are some: the quote from the conversation, then the reason given. A quote
 * that only says the answer again is left out (picking the suggested answer); the footer still opens the conversation.
 */
function Why({ d }: { d: RecDecision }) {
  // One message may answer several of the plan's questions: each quotes only its own answer.
  const own = ownQuote(d)
  const quote = own && quoteAdds(own, d.chosen) ? own : null
  if (!quote && !d.why) return null
  return (
    <div className="flex flex-col gap-1">
      {quote && (
        <blockquote className="m-0 flex gap-2 border-l-2 border-border pl-2.5 text-[13px] text-text" data-testid="decision-quote">
          <span className="min-w-0">“{displayText(quote)}”</span>
        </blockquote>
      )}
      {d.why && (!quote || !quote.includes(d.why)) && <p className="m-0 text-[13px] text-muted">{quote ? `Why: ${displayText(d.why)}` : displayText(d.why)}</p>}
    </div>
  )
}

function OpenDecision({ e, about, onChoose, onBehaviour, answerOpen, ask }: {
  e: DecisionEntry
  about: RecBehaviour[]
  onChoose?: (d: RecDecision, o: string) => unknown
  onBehaviour?: (id: string) => void
  answerOpen?: DecisionsProps['answerOpen']
  ask: RowAsk
}) {
  const d = e.d
  const [busy, setBusy] = useState<string | null>(null)
  const [own, setOwn] = useState(false)
  const choices = answerChoices(d)
  const send = (answer: string) => {
    setBusy(answer)
    return Promise.resolve(onChoose?.(d, answer)).finally(() => setBusy(null))
  }
  return (
    <div className={cn(panel, 'group/ask flex flex-col gap-2.5 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/60')} data-entity={d.id} data-testid="decision-open" {...askRow(d.id)}>
      <div className="flex items-start gap-2.5">
        <span className="mt-[7px] size-1.5 flex-none rounded-full bg-needs" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px] font-medium [overflow-wrap:anywhere]">{displayText(d.title)}</div>
        <Replies n={ask.replies} onClick={ask.onAsk} />
        <AskButton onClick={ask.onAsk} open={ask.open} className="-my-0.5" />
      </div>
      {d.recommended && (
        <p className="m-0 pl-4 text-[13px] text-muted [overflow-wrap:anywhere]" data-testid="decision-recommends">Flow recommends <span className="font-medium text-text">{displayText(d.recommended)}</span>{d.why ? `. ${displayText(d.why)}` : ''}</p>
      )}
      {d.from?.quote && <div className="pl-4"><Why d={{ ...d, why: d.recommended ? '' : d.why }} /></div>}
      {/* When it matters and what each answer means, so it is answered from here without asking first. */}
      <div className="pl-4 empty:hidden"><DecisionContext when={d.when} outcomes={d.outcomes} testid="decision" /></div>
      {(choices.length > 0 || onChoose) && (() => {
        // A long answer wraps inside the card, its button growing taller, never running past the card's edge.
        const answers = (
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {choices.length > 0 && (
                <div className="contents" data-testid="decision-options">
                  {choices.map((c) => (
                    <Button key={c.answer} variant="outline" size="sm" disabled={!onChoose || busy !== null} loading={busy === c.answer}
                      className="h-auto min-h-7 max-w-full justify-start whitespace-normal py-1 text-left"
                      title={c.short ? c.answer : undefined} data-testid={c.short ? 'decision-use-recommended' : 'decision-option'}
                      onClick={() => void send(c.answer)}>
                      {c.short ? 'Use Flow’s recommendation' : <span className="min-w-0 [overflow-wrap:anywhere]">{displayText(c.answer)}</span>}
                      {c.recommended && !c.short && <span className="flex-none text-[11px] font-medium text-muted">Flow recommends</span>}
                    </Button>
                  ))}
                </div>
              )}
              {onChoose && !own && (
                <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setOwn(true)} data-testid="decision-own">Your own answer</Button>
              )}
            </div>
            {own && <OwnAnswer busy={busy !== null} onSend={send} onCancel={() => setOwn(false)} />}
          </div>
        )
        return <div className="min-w-0 pl-4">{answerOpen ? answerOpen(d, answers) : answers}</div>
      })()}
      {/* A plan question goes to the plan's conversation; any other is recorded, after a check that takes seconds. */}
      {busy !== null && !d.id.startsWith('plan:') && (
        <p className="m-0 pl-4 text-[12px] text-muted" role="status" data-testid="decision-checking">Checking it against earlier decisions…</p>
      )}
      {about.length > 0 && <div className="pl-4"><About items={about} onBehaviour={onBehaviour} /></div>}
    </div>
  )
}

/**
 * An answer in the person's own words, sent the way a chosen option is (a plan question to the plan's conversation,
 * any other recorded). Enter sends, Shift+Enter starts a new line, Escape puts it away.
 */
function OwnAnswer({ busy, onSend, onCancel }: { busy: boolean; onSend: (answer: string) => Promise<unknown>; onCancel: () => void }) {
  const [text, setText] = useState('')
  const answer = text.trim()
  const send = () => {
    if (!answer || busy) return
    void onSend(answer).then(() => (setText(''), onCancel()), () => undefined)
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-testid="decision-own-answer">
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} autoFocus disabled={busy}
        placeholder="Answer in your own words" aria-label="Your own answer" data-testid="decision-own-text"
        className="block max-h-40 min-h-[52px] w-full resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] leading-5 text-text outline-none [field-sizing:content] placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), send())
          else if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), onCancel())
        }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={!answer} loading={busy} onClick={send} data-testid="decision-own-send">Answer</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

function Current({ task, kind, e, f, about, onConversation, onBehaviour, onRecord, settle, ask, onShow, showing, read }: {
  task: string
  /** The card's kind: dropping a point on someone else's PR is not raising it. */
  kind?: 'build' | 'review'
  /** The decision as it is read: its Mark read, and folded to its answer once read. */
  read: ReadItem | null
  e: DecisionEntry
  /** Whether it's followed; null for no status (about the work, or nothing you could see shows it). */
  f: FollowedView | null
  onShow: (() => unknown) | null
  showing: boolean
  about: RecBehaviour[]
  onConversation?: (f: From) => void
  onBehaviour?: (id: string) => void
  onRecord?: (d: RecDecision) => void
  settle?: { task: string; session: string; onRecorded?: () => void }
  ask: RowAsk
}) {
  const d = e.d
  const r = useReadRow(task, read)
  // An answer on a finding or a review point, said as what happens to it ("Won’t fix"), as a chip under the title.
  const outcome = outcomeOf(d, kind)
  // Whether it is followed says more than its chip and Show it; when not, Show it sits on the footer line.
  const says = f ? followedSays(f) : false
  const [folded, setFolded] = useState(true)
  // Settling a conflict: choose (accept another card's change, or record what holds now), then record.
  const [settling, setSettling] = useState<'choose' | 'record' | null>(null)
  // Settled without a new decision: both stand, or this one wins (kept by the engine, never raised again unless one
  // of them changes). The conflict it is about, while it is sent; what went wrong, when it could not be.
  const [keeping, setKeeping] = useState<string | null>(null)
  const [keepError, setKeepError] = useState<string | null>(null)
  const engine = useCardEngine(settle?.task ?? task)
  const keep = async (withId: string, how: 'both' | 'wins') => {
    if (!settle) return
    setKeeping(withId)
    setKeepError(null)
    const req = settleConflictRequest(settle.task, d, withId, how)
    const r = await askFlow(req.task, 'record.decision', { ...req })
    setKeeping(null)
    if (!r.ok) return setKeepError(couldnt(how === 'both' ? 'keep both' : 'settle it', r.error))
    settle.onRecorded?.()
  }
  const other = e.conflicts.find((c): c is RecDecision => typeof c !== 'string') ?? null
  const accept = settle && other ? acceptChange(settle.task, d, other, settle.session) : null
  // Change the decision, from its Needs-you item: what holds now, recorded to replace it.
  const self = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = self.current
    if (!el || !settle) return
    const change = () => setSettling('record')
    el.addEventListener('flow-change', change)
    return () => el.removeEventListener('flow-change', change)
  }, [settle])
  return (
    <div ref={self} className="group/ask flex flex-col gap-2 px-4 py-3 outline-none focus-visible:bg-hover data-[focused=true]:bg-hover" data-entity={d.id} data-testid="decision"
      data-followed={f?.state} {...askRow(d.id)} {...r.props}>
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1 text-[13px]">
          {outcome ? (
            <>
              <span className="text-text">{displayText(outcomeTitle(d))}</span>
              <div className="mt-1 flex">
                <Badge tone={outcome.tone} data-testid="decision-chosen" data-outcome={d.chosen?.toLowerCase()}>{outcome.label}</Badge>
              </div>
            </>
          ) : (
            <>
              <span className="text-muted">{displayText(decidedTitle(d))}</span>
              <div className="mt-0.5 font-medium text-text" data-testid="decision-chosen">{sentenceStart(displayText(d.chosen))}</div>
            </>
          )}
        </div>
        <Replies n={ask.replies} onClick={ask.onAsk} />
        <AskButton onClick={ask.onAsk} open={ask.open} />
        {f && <FollowedChip f={f} className="mt-px" />}
        {r.mark}
      </div>
      {r.changes}
      {/* The reason, unless it only says the title again. */}
      <Why d={{ ...d, why: rowReason(d) }} />
      {f && says && <FollowedDetail task={d.card?.task ?? task} f={f} onBehaviour={onBehaviour} onShow={onShow} showing={showing} />}
      {e.conflicts.map((c, i) => {
        const with_ = typeof c === 'string' ? null : c
        return (
          <div key={i} className="flex min-w-0 items-start gap-2 rounded-md bg-needs-soft px-2.5 py-1.5 text-[12px] text-needs" data-testid="decision-conflict">
            <TriangleAlert className="mt-px size-3.5 flex-none" aria-hidden />
            <span className="min-w-0 flex-1">{conflictLine(c)}</span>
            {with_ && onRecord && (
              <button type="button" className="flex-none cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline"
                onClick={() => onRecord(with_)} data-testid="conflict-open">Open</button>
            )}
            {/* Settled by accepting the change, or by recording what holds now, which replaces this decision. */}
            {settle && i === 0 && !settling && (
              <button type="button" className="flex-none cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline"
                onClick={() => setSettling(accept ? 'choose' : 'record')} data-testid="conflict-settle">Settle it</button>
            )}
            {/* Or without a new decision: both stand, or (two of this card's own) this one wins. Only where the card's
                Flow keeps that (an older one would record it as one more decision); Settle it still works there. */}
            {settle && !settling && engine.has('settleConflict') && (
              <span className="flex flex-none items-center gap-2">
                <button type="button" disabled={keeping !== null} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:opacity-60"
                  onClick={() => void keep(typeof c === 'string' ? c : c.id, 'both')} data-testid="conflict-keep-both" data-intent="record.decision">Keep both</button>
                {(typeof c === 'string' ? !c.includes('/') : !c.card || c.card.task === d.card?.task) && (
                  <button type="button" disabled={keeping !== null} className="cursor-pointer font-medium underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:opacity-60"
                    onClick={() => void keep(typeof c === 'string' ? c : c.id, 'wins')} data-testid="conflict-wins" data-intent="record.decision">This one wins</button>
                )}
              </span>
            )}
          </div>
        )
      })}
      {keeping && <p className="m-0 text-[12px] text-muted" role="status" data-testid="conflict-keeping">Settling it…</p>}
      {keepError && <p className="m-0 text-[12px] text-failed" role="alert">{keepError}</p>}
      {/* A conflict the person settled without a new decision: said once, quietly, never amber. */}
      {e.kept.map((k, i) => (
        <div key={`kept-${i}`} className="flex min-w-0 items-start gap-2 text-[12px] text-muted" data-testid="decision-kept">
          <CircleCheck className="mt-px size-3.5 flex-none text-ready" aria-hidden />
          <span className="min-w-0 flex-1">{keptLine(k, d)}</span>
        </div>
      ))}
      {/* A conflict this newer answer settled, by taking the place of one side: said once, quietly, never amber. */}
      {e.settles.map((x, i) => (
        <div key={`settles-${i}`} className="flex min-w-0 items-start gap-2 text-[12px] text-muted" data-testid="decision-settles">
          <CircleCheck className="mt-px size-3.5 flex-none text-ready" aria-hidden />
          <span className="min-w-0 flex-1">{settledLine(x)}</span>
        </div>
      ))}
      {settle && settling === 'choose' && accept && other && (
        <AcceptChange other={other} accept={accept} onRecord={() => setSettling('record')} onClose={() => setSettling(null)} onRecorded={() => settle.onRecorded?.()} />
      )}
      {settle && settling === 'record' && (
        <RecordDecision task={settle.task} session={settle.session} supersedes={d} startOpen
          onClose={() => setSettling(null)} onRecorded={() => settle.onRecorded?.()} />
      )}
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1"><Meta d={d} onConversation={onConversation} /></div>
        {f && !says && <ShowIt f={f} onShow={onShow} showing={showing} />}
      </div>
      <About items={about} onBehaviour={onBehaviour} />
      {e.was.length > 0 && (
        <div>
          <button type="button" aria-expanded={!folded} onClick={() => setFolded((v) => !v)} data-testid="decision-was"
            className="inline-flex max-w-full cursor-pointer items-center gap-1 text-left text-[12px] text-muted outline-none hover:text-text focus-visible:text-text">
            <ChevronRight className={cn('size-3 flex-none transition-transform duration-150', !folded && 'rotate-90')} aria-hidden />
            <span className="min-w-0 truncate">{wasLine(e.was[0], d, kind)}</span>
          </button>
          {!folded && (
            <div className="mt-2 flex flex-col gap-3 border-l border-border pl-4" data-testid="decision-history">
              {e.was.map((old) => (
                <div key={old.id} className="flex flex-col gap-1">
                  <div className="text-[13px] text-muted line-through decoration-faint">{outcomeOf(old, kind)?.label ?? (old.chosen ? displayText(old.chosen) : 'Open')}</div>
                  {old.from?.quote ? (
                    <div className="flex gap-1.5 text-[12px] text-muted"><MessageSquareQuote className="mt-px size-3.5 flex-none" aria-hidden />“{displayText(ownQuote(old))}”</div>
                  ) : rowReason(old) ? <div className="text-[12px] text-muted">{displayText(rowReason(old))}</div> : null}
                  <Meta d={old} onConversation={onConversation} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
