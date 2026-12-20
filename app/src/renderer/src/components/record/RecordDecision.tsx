// Recording from a conversation (design.md section 19): every conversation (the card's chat, Ask about this, a
// finding's thread) can end in a decision, a finding or evidence for the record, and the person should not have to
// fill a form for it. After a turn, flow drafts what the conversation settled in the background (POST
// …/record/draft, skills/draft-record) and a quiet suggestion offers it: "Record this decision? Links expire after 7
// days, because …" with Record and Not now. Where it lives says what Record a decision does (`from`): in a
// conversation (⌘K, while a chat is open) it drafts what the conversation settled, and when it settled nothing, one
// box takes the decision in the person's own words; on the Decisions tab, where no conversation is in view, it opens
// that box at once and drafts from the words alone, never from a conversation. A one-line change ("make it 30 days")
// drafts it again; Edit fields is there for the rare manual fix. A recorded decision goes through POST
// /api/decisions, so it is checked for conflicts as ever. Flow older than the draft route gets the form, and where it
// cannot record decisions at all, the decision goes into the conversation instead, so it still lands in the notes.
import { Sparkles, TriangleAlert } from 'lucide-react'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { toChat } from '../../../../shared/chat'
import { decidedLine, dismissedKey, isChatProposal, proposalDecision, proposalEvidence, proposalLine, proposalOwn, type ChatProposal, type DraftAsk, type Proposal } from '../../../../shared/draft'
import { couldnt } from '../../../../shared/errors'
import { conflictLine, decisionMessage, decisionRequest, toDecision, type DecisionRequest, type Question, type RecDecision } from '../../../../shared/record'
import { flow } from '../../api'
import { ask as askFlow } from '../../ask'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { sendTurn, useChatSession } from '../Chat'
import { usePublished } from './store'

export interface RecordDecisionProps {
  task: string
  /** Where it lives. In a conversation, Record a decision drafts what the conversation settled, and what a turn
   * settled is offered after it; on the Decisions tab, no conversation is in view, so it opens the box for the
   * person's own words at once, and nothing is drafted from a conversation. */
  from: 'conversation' | 'decisions'
  /** The conversation it closes: plan, discuss, or thread:<finding key>. */
  session: string
  /** The part asked about, when the conversation started from one; else what the person last said is kept. */
  quote?: string | null
  /** What it was about, as a starting point for "Decided" when the fields are opened. */
  topic?: string | null
  /** The behaviours it is about. */
  about?: string[]
  settles?: Question | null
  /** The decision it replaces (settling a conflict), with what was chosen there as the starting point. */
  supersedes?: RecDecision | null
  /** Opens at once, and closing it calls `onClose` (settling a conflict). */
  startOpen?: boolean
  onClose?: () => void
  /** Called once it is recorded (the card refreshes its record). */
  onRecorded?: (d: RecDecision | null) => void
  /** Offer what a turn settled once it ends (on unless it settles a conflict). */
  suggest?: boolean
  /** The change's chat draws what goes on the pull request and a plan change itself (ChatPlan.tsx); `done` takes it
   * away. Without it they are not shown. */
  chatProposal?: (p: ChatProposal, done: (answer: 'accepted' | 'dismissed') => void) => ReactNode
  /** "Record a decision" as a visible button (the build card's Decisions tab foot), not only ⌘K's. */
  visible?: boolean
  className?: string
}

/** What marks something flow worked out for the person to confirm. */
export const ProposalIcon = Sparkles

/** The person's last words in a conversation, and which turn they were. */
export async function lastSaid(task: string, session: string): Promise<{ quote: string | null; turn: number | null }> {
  const lines = await flow().transcript(task, session).catch(() => [])
  const turns = toChat(lines)
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].user?.text.trim()) return { quote: turns[i].user!.text.trim(), turn: i + 1 }
  return { quote: null, turn: null }
}

/** Not now: the turn it was said at, kept per conversation so only a newer turn suggests again. */
function notNowAt(task: string, session: string): number {
  try {
    return Number(localStorage.getItem(dismissedKey(task, session)) ?? 0) || 0
  } catch {
    return 0
  }
}

function setNotNowAt(task: string, session: string, turn: number) {
  try {
    localStorage.setItem(dismissedKey(task, session), String(turn))
  } catch {
    // Not kept: it holds while the card is open.
  }
}

type Done = { text: string; lead: string; conflicts: RecDecision['conflictsWith'] | string[] }
/** idle: the button; drafting: reading the conversation; say: the one box; fields: the manual form (also the form of
 * a flow without the draft route). */
type Mode = 'idle' | 'drafting' | 'say' | 'fields'

export function RecordDecision({ task, from, session, quote, topic, about = [], settles = null, supersedes = null, startOpen = false, onClose, onRecorded, suggest, chatProposal, visible, className }: RecordDecisionProps) {
  // Only a conversation in view offers what it settled.
  const offer = suggest ?? (from === 'conversation' && !supersedes)
  const live = useChatSession(task, session)
  const published = usePublished(task)
  const statement = (id: string) => published?.record.behaviours.find((b) => b.id === id)?.statement ?? null
  const [mode, setMode] = useState<Mode>(startOpen ? 'say' : 'idle')
  const [proposals, setProposals] = useState<{ list: Proposal[]; quiet: boolean; fromTurn: number }>({ list: [], quiet: false, fromTurn: 0 })
  const [fields, setFields] = useState<{ question: string; chosen: string; why: string; quote: string | null; turn: number | null; proposal?: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  // Whether this flow drafts: unknown until it answers, false for one older than the route.
  const drafts = useRef<boolean | null>(null)
  const close = () => (setMode('idle'), setError(null), onClose?.())
  // What only the change's chat shows is left out everywhere else.
  const keep = (list: Proposal[]) => (chatProposal ? list : list.filter((p) => !isChatProposal(p)))

  const draft = async (ask: Omit<DraftAsk, 'session'>) => {
    const r = await flow().draftRecord(task, { session, ...ask })
    if (r.ok && r.value === null) drafts.current = false
    else if (r.ok) drafts.current = true
    return r
  }

  // What was proposed here and not answered yet comes back with the conversation: flow keeps it until it is answered,
  // so leaving the change, or a restart, never loses it.
  useEffect(() => {
    if (!offer) return
    let alive = true
    void flow().draftRecord(task, { session, pending: true }).then((r) => {
      const list = r.ok && r.value ? keep(r.value.proposals) : []
      if (alive && list.length) setProposals((now) => (now.list.length ? now : { list, quiet: true, fromTurn: r.value!.fromTurn }))
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, session])
  /** Answered (Record, Add, Reopen the plan, Not now): flow forgets it, so it is not offered again. */
  const answered = (p: Proposal, answer: 'accepted' | 'dismissed') => void flow().draftRecord(task, { session, answered: p.id, answer })

  // After each turn that ends here, what it settled, quietly and a moment later; nothing when it settled nothing.
  const ran = useRef(live.running)
  useEffect(() => {
    const was = ran.current
    ran.current = live.running
    if (live.running && proposals.quiet) setProposals({ list: [], quiet: false, fromTurn: 0 })
    if (!offer || live.running || !was || drafts.current === false) return
    const timer = setTimeout(() => {
      void draft({}).then((r) => {
        if (!r.ok || !r.value || !keep(r.value.proposals).length || r.value.fromTurn <= notNowAt(task, session)) return
        setProposals((now) => (now.list.length && !now.quiet ? now : { list: keep(r.value!.proposals), quiet: true, fromTurn: r.value!.fromTurn }))
      })
    }, 1200)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.running])

  /** Record a decision: in a conversation, what it settled, ready to confirm, and the one box when it settled nothing;
   * on the Decisions tab, the box, at once. */
  const start = async () => {
    setDone(null)
    setError(null)
    if (from === 'decisions') return setMode('say')
    setMode('drafting')
    const r = await draft({})
    if (r.ok && r.value === null) return openFields(null)
    if (r.ok && r.value && keep(r.value.proposals).length) {
      setProposals({ list: keep(r.value.proposals), quiet: false, fromTurn: r.value.fromTurn })
      return setMode('idle')
    }
    if (!r.ok) setError(couldnt('read the conversation', r.error))
    setMode('say')
  }

  const fromWords = async (said: string) => {
    if (!said.trim()) return
    setError(null)
    setBusy('say')
    const r = await draft({ said })
    setBusy(null)
    if (r.ok && r.value === null) return openFields({ chosen: said })
    if (!r.ok) return setError(couldnt('work that out', r.error))
    const list = (r.value?.proposals ?? []).filter((p) => p.kind === 'decision')
    if (!list.length) return setError("Flow couldn't tell what was decided from that. Say what was chosen, and why if you like.")
    setProposals({ list, quiet: false, fromTurn: r.value!.fromTurn })
    setMode('idle')
  }

  const change = async (p: Proposal, hint: string) => {
    setError(null)
    setBusy(`hint:${p.id}`)
    const r = await draft({ hint, proposal: p })
    setBusy(null)
    if (!r.ok) return setError(couldnt('change it', r.error))
    const next = r.value?.proposals.find((x) => x.kind === p.kind)
    if (!next) return setError("Flow couldn't change it that way. Say it another way, or use Edit fields.")
    setProposals((now) => ({ ...now, quiet: false, list: now.list.map((x) => (x.id === p.id ? { ...next, id: p.id } : x)) }))
  }

  const drop = (p: Proposal, answer: 'accepted' | 'dismissed' = 'dismissed') => {
    answered(p, answer)
    if (proposals.quiet && answer === 'dismissed') setNotNowAt(task, session, proposals.fromTurn)
    setProposals((now) => ({ ...now, list: now.list.filter((x) => x.id !== p.id) }))
  }

  const openFields = async (start: { question?: string; chosen?: string; why?: string; quote?: string | null; turn?: number | null; proposal?: string } | null) => {
    const said = start?.quote !== undefined || quote ? null : await lastSaid(task, session)
    setFields({ question: start?.question ?? topic ?? supersedes?.title ?? '', chosen: start?.chosen ?? supersedes?.chosen ?? '', why: start?.why ?? '',
      quote: start?.quote ?? quote?.trim() ?? said?.quote ?? null, turn: start?.turn ?? said?.turn ?? null, proposal: start?.proposal })
    setMode('fields')
  }

  /** Records a decision request, then says it is recorded, or what it conflicts with. */
  const recordDecision = async (req: DecisionRequest) => {
    const r = await askFlow<{ recorded?: boolean; decision?: unknown }>(req.task, 'record.decision', { ...req })
    if (!r.ok) return setError(couldnt('record the decision', r.error)), false
    // Flow without the record's route: say it in the conversation, which keeps it in the notes.
    const inChat = r.value?.recorded === false
    if (inChat) void sendTurn(task, session, decisionMessage(req))
    // As stored, after flow checked it against the repo's earlier decisions.
    const stored = toDecision(r.value?.decision)
    setDone({ text: req.chosen, lead: inChat ? 'Sent to the conversation to record: ' : 'Recorded: ', conflicts: stored ? (stored.conflictsWith.length ? stored.conflictsWith : stored.conflicts) : [] })
    onRecorded?.(stored)
    return true
  }

  const accept = async (p: Exclude<Proposal, ChatProposal>) => {
    setError(null)
    setBusy(`accept:${p.id}`)
    let ok = false
    if (p.kind === 'decision') {
      const req = proposalDecision(task, session, p, { about, settles, supersedes: supersedes?.id ?? null })
      ok = 'error' in req ? (setError(req.error), false) : await recordDecision(req)
    } else if (p.kind === 'finding') {
      // It joins the Findings tab as the person's own, already commented on; Flow drafts the comment with the others.
      const r = await flow().ownFinding(task, proposalOwn(p))
      ok = r.ok
      if (!r.ok) setError(couldnt('add the finding', r.error))
      else (setDone({ text: p.title, lead: 'Added to your findings: ', conflicts: [] }), onRecorded?.(null))
    } else {
      const r = await askFlow<{ recorded?: boolean }>(task, 'record.evidence', { ...proposalEvidence(task, p) })
      ok = r.ok && r.value?.recorded !== false
      if (!r.ok) setError(couldnt('add it as evidence', r.error))
      else if (r.value?.recorded === false) setError("This version of flow can't record evidence yet.")
      else (setDone({ text: p.shows, lead: 'Added as evidence: ', conflicts: [] }), onRecorded?.(null))
    }
    setBusy(null)
    if (!ok) return
    answered(p, 'accepted')
    setProposals((now) => ({ ...now, list: now.list.filter((x) => x.id !== p.id) }))
    if (startOpen) close()
  }

  const saveFields = async (f: NonNullable<typeof fields>) => {
    const req = decisionRequest({ task, question: f.question, chosen: f.chosen, why: f.why, about: supersedes?.about ?? about, settles: supersedes?.question ?? settles,
      options: supersedes?.options, supersedes: supersedes?.id ?? null, conversation: session, turn: f.turn, quote: f.quote })
    if ('error' in req) return setError(req.error)
    setError(null)
    setBusy('fields')
    const ok = await recordDecision(req)
    setBusy(null)
    if (!ok) return
    // The proposal the fields were opened from is recorded now.
    const from = fields?.proposal
    if (from) {
      void flow().draftRecord(task, { session, answered: from, answer: 'accepted' })
      setProposals((now) => ({ ...now, list: now.list.filter((x) => x.id !== from) }))
    }
    setFields(null)
    close()
  }

  const doneLine = done && (done.conflicts.length ? (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-needs" data-testid="record-decision-conflict">
      <TriangleAlert className="size-3.5 flex-none" aria-hidden />
      <span className="min-w-0 truncate">Recorded. {conflictLine(done.conflicts[0])}</span>
    </span>
  ) : (
    <span className="min-w-0 truncate text-[12px] text-muted" data-testid="record-decision-done">
      {done.lead}<span className="text-text">{done.text}</span>
    </span>
  ))

  if (mode === 'fields' && fields)
    return (
      <DecisionFields className={className} initial={fields} title={supersedes ? 'Settle it: record what holds now' : 'Record a decision'}
        busy={busy === 'fields'} error={error} onCancel={() => (setFields(null), close())} onSave={saveFields} />
    )

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)} data-testid="record-decision">
      {proposals.list.map((p) => isChatProposal(p) ? (chatProposal ? <Fragment key={p.id}>{chatProposal(p, (answer) => drop(p, answer))}</Fragment> : null) : (
        <ProposalCard key={p.id} p={p} quiet={proposals.quiet} statement={statement}
          accepting={busy === `accept:${p.id}`} changing={busy === `hint:${p.id}`}
          onAccept={() => void accept(p)} onDismiss={() => drop(p)} onChange={(hint) => void change(p, hint)}
          onEdit={p.kind === 'decision' ? () => void openFields({ question: p.question, chosen: p.chosen, why: p.why, quote: p.from.quote, turn: p.from.turn, proposal: p.id }) : null} />
      ))}
      {mode === 'say' && (
        <SayBox busy={busy === 'say'} supersedes={supersedes} onSay={(s) => void fromWords(s)}
          onFields={() => void openFields(null)} onCancel={close} />
      )}
      {error && <div className="text-[12px] text-failed" role="alert">{error}</div>}
      {/* Not a standing button under every chat (2026-12-13): what a turn settled is offered by itself, and
          recording on demand is ⌘K's "Record a decision", which clicks this hidden button. At the build card's
          Decisions tab foot it shows (`visible`, 0.4.3). */}
      {mode !== 'say' && mode !== 'drafting' && !proposals.list.length && (visible ? (
        <Button variant="ghost" size="sm" className="w-fit text-muted" onClick={() => void start()} data-testid="record-decision-open"
          data-palette="Record a decision" data-palette-icon="decision">Record a decision</Button>
      ) : (
        <button type="button" hidden onClick={() => void start()} data-testid="record-decision-open"
          data-palette="Record a decision" data-palette-icon="decision" />
      ))}
      {mode !== 'say' && !(proposals.list.length && proposals.quiet) && (mode === 'drafting' || doneLine) && (
        <div className="flex min-w-0 items-center gap-2">
          {mode === 'drafting' && (
            <span className="inline-flex h-7 items-center gap-1.5 px-2.5 text-[12px] text-muted" role="status" data-testid="record-drafting">
              <Sparkles className="size-3.5 animate-pulse" aria-hidden />Reading the conversation…
            </span>
          )}
          {doneLine}
        </div>
      )}
      {mode !== 'say' && proposals.list.length > 0 && proposals.quiet && doneLine}
    </div>
  )
}

/** One proposal: what to record, the person's words it comes from, Record and Not now, and a line to change it. */
function ProposalCard({ p, quiet, statement, accepting, changing, onAccept, onDismiss, onChange, onEdit }: {
  p: Exclude<Proposal, ChatProposal>
  quiet: boolean
  statement: (id: string) => string | null
  accepting: boolean
  changing: boolean
  onAccept: () => void
  onDismiss: () => void
  onChange: (hint: string) => void
  onEdit: (() => void) | null
}) {
  const [hint, setHint] = useState('')
  const line = proposalLine(p, statement)
  const said = p.kind === 'evidence' ? null : p.from.quote
  return (
    <div className={cn('rounded-[10px] border px-3 py-2.5', quiet ? 'border-border/70 bg-surface-2' : 'border-border bg-surface')}
      data-testid="record-proposal" data-intent-region="" data-kind={p.kind} data-quiet={quiet ? 'true' : undefined} aria-busy={changing || undefined}>
      <div className="flex min-w-0 items-start gap-2.5">
        <Sparkles className="mt-[3px] size-3.5 flex-none text-muted" aria-hidden />
        <div className={cn('min-w-0 flex-1 text-[13px] leading-5', changing && 'opacity-60')} data-testid="record-proposal-text">
          <span className="text-muted">{line.ask} </span>
          <em className="font-medium text-text" data-testid="record-proposal-main">{line.main}</em>
          {line.because && <span className="text-muted">{p.kind === 'decision' ? ', because ' : ' · '}{line.because}</span>}
          {/* It adds to something already decided on the card: that decision, beside it (a plain repeat is never shown). */}
          {(p.kind === 'decision' || p.kind === 'finding') && p.decided && (
            <div className="mt-0.5 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="record-proposal-decided">{decidedLine(p.decided)}</div>
          )}
          {accepting && p.kind === 'decision' ? (
            <div className="mt-0.5 text-[12px] text-muted" role="status" data-testid="decision-checking">Checking it against earlier decisions…</div>
          ) : said && (
            <div className="mt-0.5 truncate text-[12px] text-faint" title={said} data-testid="record-proposal-quote">You said “{said}”</div>
          )}
        </div>
        <div className="flex flex-none items-center gap-1">
          <Button variant="outline" size="sm" onClick={onAccept} loading={accepting} disabled={changing} data-testid="record-proposal-accept"
            data-intent={p.kind === 'decision' ? 'record.decision' : p.kind === 'evidence' ? 'record.evidence' : undefined}>
            {p.kind === 'finding' ? 'Add finding' : 'Record'}
          </Button>
          <Button variant="ghost" size="sm" onClick={onDismiss} disabled={accepting} data-testid="record-proposal-dismiss">Not now</Button>
        </div>
      </div>
      <form className="mt-1.5 flex min-w-0 items-center gap-2 pl-6" onSubmit={(e) => (e.preventDefault(), hint.trim() && (onChange(hint.trim()), setHint('')))}>
        <input value={hint} onChange={(e) => setHint(e.target.value)} disabled={changing || accepting}
          aria-label="Change it in your own words" data-testid="record-proposal-hint"
          placeholder={changing ? 'Changing it…' : p.kind === 'decision' ? 'Change it in your words, e.g. “make it 30 days”' : 'Change it in your words'}
          className="h-7 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-[12px] outline-none placeholder:text-faint hover:border-border focus-visible:border-border focus-visible:bg-bg" />
        {onEdit && (
          <button type="button" onClick={onEdit} className="flex-none cursor-pointer text-[12px] text-faint hover:text-text" data-testid="record-proposal-edit">Edit fields</button>
        )}
      </form>
    </div>
  )
}

/** The decision in the person's own words, for flow to structure: on the Decisions tab, or when the conversation
 * settled nothing. */
function SayBox({ busy, supersedes, onSay, onFields, onCancel }: {
  busy: boolean
  supersedes: RecDecision | null
  onSay: (said: string) => void
  onFields: () => void
  onCancel: () => void
}) {
  const [said, setSaid] = useState('')
  return (
    <form className="flex flex-col gap-2 rounded-[10px] border border-border bg-surface p-3" data-testid="record-say-form"
      onSubmit={(e) => (e.preventDefault(), onSay(said))}
      onKeyDown={(e) => e.key === 'Escape' && !busy && (e.stopPropagation(), onCancel())}>
      <label className="flex flex-col gap-1.5 text-[12px] font-medium text-muted">
        {supersedes ? `Settle it: say what holds now instead of “${supersedes.chosen}”` : 'Say what was decided, in your own words'}
        <input value={said} onChange={(e) => setSaid(e.target.value)} autoFocus disabled={busy} data-testid="record-say"
          placeholder="e.g. Links expire after 7 days, because people forward them outside the org"
          className="h-8 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] font-normal text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
      </label>
      <div className="flex items-center gap-2">
        {busy ? <span className="text-[12px] text-muted" role="status" data-testid="record-say-busy">Working out the decision…</span>
          : <button type="button" onClick={onFields} className="cursor-pointer text-[12px] text-faint hover:text-text" data-testid="record-say-fields">Edit fields</button>}
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>Cancel</Button>
        <Button type="submit" variant="outline" size="sm" loading={busy} disabled={!said.trim()} data-testid="record-say-submit">Next</Button>
      </div>
    </form>
  )
}

const field = 'h-8 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

/** The fields themselves: for the rare manual fix, and for a flow that cannot draft. */
function DecisionFields({ initial, title, busy, error, onSave, onCancel, className }: {
  initial: { question: string; chosen: string; why: string; quote: string | null; turn: number | null }
  title: string
  busy: boolean
  error: string | null
  onSave: (f: { question: string; chosen: string; why: string; quote: string | null; turn: number | null }) => void
  onCancel: () => void
  className?: string
}) {
  const [question, setQuestion] = useState(initial.question)
  const [chosen, setChosen] = useState(initial.chosen)
  const [why, setWhy] = useState(initial.why)
  const kept = initial.quote
  return (
    <form className={cn('flex flex-col gap-2 rounded-[10px] border border-border bg-surface p-3', className)} data-testid="record-decision-form" data-intent-region=""
      onSubmit={(e) => (e.preventDefault(), onSave({ question, chosen, why, quote: kept, turn: initial.turn }))}
      onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onCancel())}>
      <div className="text-[12px] font-medium text-muted">{title}</div>
      <label className="flex flex-col gap-1 text-[12px] text-muted">
        Decided
        <input className={field} value={question} autoFocus onChange={(e) => setQuestion(e.target.value)} placeholder="What was decided, e.g. How long a download link lasts" data-testid="decision-question" />
      </label>
      <div className="grid grid-cols-2 gap-2 narrow:grid-cols-1">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          Chosen
          <input className={field} value={chosen} onChange={(e) => setChosen(e.target.value)} placeholder="The option chosen" data-testid="decision-chosen" />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          Why
          <input className={field} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="The reason, in a line" data-testid="decision-why" />
        </label>
      </div>
      {kept && (
        <blockquote className="m-0 border-l-2 border-border pl-2.5 text-[12px] text-muted [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:3] overflow-hidden" data-testid="decision-quote" title={kept}>
          {kept}
        </blockquote>
      )}
      {error && <div className="text-[12px] text-failed" role="alert">{error}</div>}
      <div className="flex items-center justify-end gap-2">
        {/* Flow checks it against the repo's earlier decisions before it keeps it: that takes a few seconds. */}
        {busy && <span className="mr-auto text-[12px] text-muted" role="status" data-testid="decision-checking">Checking it against earlier decisions…</span>}
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="outline" size="sm" loading={busy} data-testid="decision-save" data-intent="record.decision">Record</Button>
      </div>
    </form>
  )
}
