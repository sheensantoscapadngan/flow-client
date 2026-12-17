// The build card's tabs: Plan (with the decisions), Evidence (tests and what the reviews found) and
// Activity; the changes open over the body from the `⋯` menu. Each reads only what flow wrote, with no engine IDs.
import { ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { activity, activityGroups, stageName, type ActivityItem, type ActivityLink } from '../../../shared/logic'
import type { DecisionChoice, Finding, FlowEvent, PlanReviewFinding, RunView, TaskStatus } from '../../../shared/types'
import { OUTCOME_WORDS, type PlanReviewWalk } from '../../../shared/planreview'
import { plainError } from '../../../shared/errors'
import { duration } from '../../../shared/progress'
import { clockTime, fullTime } from '../../../shared/when'
import { displayText, displayTitle } from '../../../shared/display'
import { EXPLAIN_SIMPLY, repliesLine } from '../../../shared/record'
import { fileUrl, flow, timeAgo } from '../api'
import { startPoll, windowShown } from '../../../shared/poll'
import { Badge, Dot, type Tone } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Banner, EmptyState } from '../ui/feedback'
import { Changes } from './Changes'
import { Chat } from './Chat'
import { Markdown } from './Markdown'
import { openGithub } from './PrChip'

export function useText(task: string, path: string | null, enabled = true): string | null | undefined {
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    if (!path || !enabled) return
    let alive = true
    fetch(fileUrl(task, path))
      .then((r) => (r.ok ? r.text() : null))
      .then((t) => alive && setText(t), () => alive && setText(null))
    return () => {
      alive = false
    }
  }, [task, path, enabled])
  return text
}

/** A section of a tab: a 12/500 muted label, then its content. */
export function Section({ label, right, children, className, testid }: { label: ReactNode; right?: ReactNode; children: ReactNode; className?: string; testid?: string }) {
  return (
    <section className={cn('mb-6', className)} data-testid={testid}>
      <div className="mb-2 flex min-h-5 items-center gap-2">
        <h3 className="m-0 text-[12px] font-medium text-muted">{label}</h3>
        <span className="flex-1" />
        {right}
      </div>
      {children}
    </section>
  )
}

/** Rows in one bordered box, a hairline between them. */
function Rows({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('divide-y divide-border rounded-lg border border-border bg-surface', className)}>{children}</div>
}

/** A text link that folds something open under it. */
export function Fold({ open, onToggle, children, testid }: { open: boolean; onToggle: () => void; children: ReactNode; testid?: string }) {
  return (
    <button type="button" onClick={onToggle} data-testid={testid} aria-expanded={open}
      className="inline-flex cursor-pointer items-center gap-1 text-[12px] text-muted outline-none hover:text-text focus-visible:text-text">
      <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
      {children}
    </button>
  )
}

/** A file flow wrote (the plan, the test report), folded until asked for, then read in place. */
function FileDoc({ task, path, label }: { task: string; path: string; label: string }) {
  const [open, setOpen] = useState(false)
  const text = useText(task, path, open)
  return (
    <div>
      <Fold open={open} onToggle={() => setOpen((v) => !v)} testid="file-doc">{open ? 'Hide' : label}</Fold>
      {open && (
        <div className="mt-2 rounded-lg border border-border bg-surface px-4 py-3 text-[13px]">
          {text === undefined ? <span className="text-muted">Loading…</span> : text === null ? <span className="text-muted">Not written yet.</span> : <Markdown text={text} />}
        </div>
      )}
    </div>
  )
}

const severityTone = (s?: string): Tone | null => (s === 'high' || s === 'critical' ? 'failed' : s === 'medium' ? 'needs' : null)

/** Only high and medium carry a badge; everything else is the default. */
/** A finding's severity, only when it matters: high (and critical) and medium. */
export function Severity({ s }: { s?: string }) {
  const tone = severityTone(s)
  return tone ? <Badge tone={tone} className="flex-none">{s === 'critical' ? 'Critical' : s === 'high' ? 'High' : 'Medium'}</Badge> : null
}

export function FileChip({ file, line }: { file?: string; line?: number }) {
  if (!file) return null
  return (
    <span className="inline-flex h-5 max-w-[220px] flex-none items-center truncate rounded-full border border-border px-2 font-mono text-[11px] text-muted" title={`${file}${line ? `:${line}` : ''}`}>
      {file.split('/').pop()}{line ? `:${line}` : ''}
    </span>
  )
}

// ------------------------------------------------------------------------------------------------ plan

/**
 * The plan review's findings: each one's title, severity and where it stands (Open, Changed the plan, Kept), its full
 * text folded under it. The plan's Plan review section lists every finding of the review; the card's panel, when the
 * review asks for changes, the ones it left open (PlanReviewOnCard). `answers`: the plan's answer to each, by id.
 */
export function PlanReviewFindings({ findings, answers, className }: {
  findings: PlanReviewFinding[]
  answers: Record<string, { outcome: string; text: string }>
  className?: string
}) {
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Rows className={className}>
      {findings.map((f) => {
        const said = answers[f.id]
        const outcome = said ? OUTCOME_WORDS[said.outcome] ?? 'Answered' : f.status === 'resolved' ? 'Resolved' : f.status === 'open' ? 'Open' : ''
        const shown = open === f.id
        const parts = [['The problem', f.problem], ['What goes wrong', f.consequence], ['What it suggests', f.suggestion],
          [outcome === 'Kept' ? 'Why the plan stays' : 'What changed', said?.text]] as const
        return (
          <div key={f.id} className="min-w-0" data-testid="plan-review-finding" data-id={f.id} data-outcome={outcome}>
            <button type="button" onClick={() => setOpen(shown ? null : f.id)} aria-expanded={shown} data-testid="plan-review-finding-toggle"
              className="flex min-h-10 w-full min-w-0 cursor-pointer items-start gap-2 px-4 py-2.5 text-left outline-none hover:bg-hover focus-visible:bg-hover">
              <ChevronRight className={cn('mt-[3px] size-3 flex-none text-faint transition-transform duration-150', shown && 'rotate-90')} aria-hidden />
              <Severity s={f.severity} />
              <span className="min-w-0 flex-1 text-[13px]">{displayTitle(f.title) || 'A finding'}</span>
              {outcome && <span className={cn('flex-none text-[12px]', outcome === 'Open' ? 'text-needs' : 'text-muted')}>{outcome}</span>}
            </button>
            {shown && (
              <div className="flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4 pl-9" data-testid="plan-review-finding-text">
                {parts.filter(([, text]) => text).map(([label, text]) => (
                  <div key={label}>
                    <div className="mb-0.5 text-[12px] font-medium text-muted">{label}</div>
                    <p className="m-0 text-[13px]">{displayText(text)}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      })}
    </Rows>
  )
}

/**
 * The plan review's findings on the card, under the Next panel's sentence while it asks for changes (and the banner's
 * while the plan is being changed): the open ones with where each stands. Over the chat they fold to one line, so
 * the chat keeps the room.
 */
export function PlanReviewOnCard({ walk, folded }: { walk: PlanReviewWalk; folded?: boolean }) {
  const [open, setOpen] = useState(!folded)
  if (!walk.findings.length) return null
  const n = walk.findings.length
  return (
    <div className="min-w-0" data-testid="plan-review-walk" data-state={walk.state}>
      {folded && (
        <Fold open={open} onToggle={() => setOpen((v) => !v)} testid="plan-review-walk-fold">
          {open ? 'Hide the findings' : n === 1 ? 'Show the finding' : `Show the ${n} findings`}
        </Fold>
      )}
      {open && <PlanReviewFindings findings={walk.findings} answers={walk.answers} className={folded ? 'mt-2' : undefined} />}
    </div>
  )
}

/**
 * The plan: Summary, the questions still open, What will be tested, Plan review, and a
 * link to Decisions, the one home for what was decided (P1-8). `answerAbove`: a stop card on top already asks the open
 * questions, so here they only point to it.
 */
export function PlanPanel({ s, onAnswer, answerAbove, ticket, decisions = 0, onDecisions }: { s: TaskStatus; onAnswer: (id: string, answer: string) => void; answerAbove?: boolean; ticket?: ReactNode; decisions?: number; onDecisions?: () => void }) {
  const plan = s.plan
  const task = s.task!.name
  if (!plan || !plan.exists)
    return (
      <div>
        {ticket}
        <EmptyState title="No plan yet" line="Flow writes the plan as you talk the change through in Chat." testid="plan-empty" />
      </div>
    )
  const review = plan.review
  // Settled questions are decisions now: they live in Decisions.
  const questions = (plan.open_decisions ?? []).filter((d) => !d.answer)
  const request = s.task?.request?.trim()
  return (
    <div data-testid="plan-panel">
      {ticket}
      {!plan.valid && <Banner tone="needs" className="mb-4">The plan doesn't check out yet{plan.error ? `: ${plainError(plan.error).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}` : '.'}</Banner>}
      <Section label="Summary" right={plan.approved ? <Badge tone="ready">Approved</Badge> : plan.ready ? <Badge tone="running">Ready to approve</Badge> : <Badge>Draft</Badge>}>
        {/* The sheet's title already says "The plan": a heading that only says Plan goes. */}
        {plan.title && !/^(the )?plan$/i.test(plan.title.trim()) && <h2 className="m-0 mb-1 text-[15px] font-semibold">{plan.title}</h2>}
        {request && <p className="m-0 mb-2 line-clamp-3 text-[13px] text-muted">{request}</p>}
        <FileDoc task={task} path="plan.md" label="Show full plan" />
      </Section>

      {questions.length > 0 && (
        <Section label="Questions" testid="plan-questions">
          <Rows>
            {questions.map((d) => (
              <div key={d.id} className="flex min-w-0 flex-col gap-1.5 px-4 py-3">
                <div className="text-[13px] [overflow-wrap:anywhere]">{displayText(d.question)}</div>
                {answerAbove ? (
                  <span className="text-[12px] text-muted">Answer it above.</span>
                ) : (
                  <>
                    {d.recommended && <span className="text-[12px] text-muted [overflow-wrap:anywhere]">Flow recommends {d.recommended}</span>}
                    <OpenDecisionAnswer recommended={d.recommended} onAnswer={(a) => onAnswer(d.id, a)} />
                  </>
                )}
              </div>
            ))}
          </Rows>
        </Section>
      )}

      {(plan.scenarios?.length ?? 0) > 0 && (
        <Section label="What will be tested">
          <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-[13px] marker:text-muted">
            {plan.scenarios!.map((sc, i) => <li key={sc.id}>{displayText(sc.name) || `Scenario ${i + 1}`}</li>)}
          </ol>
        </Section>
      )}

      {plan.plan_review_enabled !== false && (
        <Section label="Plan review" testid="plan-review"
          right={review?.verdict === 'approve' ? <Badge tone="ready">Approved</Badge> : review?.verdict === 'revise' ? <Badge tone="needs">Asks for changes</Badge> : undefined}>
          {!review ? (
            <p className="m-0 text-[13px] text-muted">Runs when you send the plan for review.</p>
          ) : (
            <>
              {review.current === false && <p className="m-0 mb-2 text-[12px] text-muted">The plan changed after this review.</p>}
              {review.findings.length > 0 ? (
                <PlanReviewFindings findings={review.findings} className="mb-2"
                  answers={Object.fromEntries((plan.responses ?? []).map((r) => [r.id, r]))} />
              ) : (
                <p className="m-0 mb-2 text-[13px] text-muted">Nothing to change.</p>
              )}
              <FileDoc task={task} path="plan-review.md" label="Read the whole review" />
            </>
          )}
        </Section>
      )}

      {decisions > 0 && onDecisions && (
        <button type="button" onClick={onDecisions} data-testid="plan-decisions"
          className="mt-6 flex cursor-pointer items-center gap-1 text-[13px] text-muted hover:text-text">
          {decisions} decision{decisions === 1 ? '' : 's'} · in Decisions <ChevronRight className="size-3.5" />
        </button>
      )}
    </div>
  )
}

export function OpenDecisionAnswer({ recommended, onAnswer }: { recommended: string | null; onAnswer: (a: string) => void }) {
  const [own, setOwn] = useState(false)
  const [text, setText] = useState('')
  if (own)
    return (
      <div className="flex min-w-0 items-center gap-2">
        <input type="text" autoFocus value={text} placeholder="Your answer" aria-label="Your answer" className="h-7 min-w-0 flex-1 text-[13px]"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => (e.key === 'Enter' && text.trim() ? onAnswer(text.trim()) : e.key === 'Escape' ? (e.preventDefault(), setOwn(false)) : undefined)} />
        <Button variant="outline" size="sm" disabled={!text.trim()} onClick={() => onAnswer(text.trim())}>Answer</Button>
        <Button variant="ghost" size="sm" onClick={() => setOwn(false)}>Cancel</Button>
      </div>
    )
  return (
    <div className="flex flex-wrap items-center gap-2">
      {recommended && (
        // A long recommendation is cut short; what is left wraps in a narrow pane rather than running past its edge.
        <Button variant="outline" size="sm" onClick={() => onAnswer(recommended)} title={recommended}
          className="h-auto min-h-7 max-w-full whitespace-normal py-1 text-left [overflow-wrap:anywhere]" data-testid="plan-question-use">
          Use “{recommended.length > 40 ? recommended.slice(0, 38) + '…' : recommended}”
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => setOwn(true)}>{recommended ? 'Answer differently' : 'Answer'}</Button>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ evidence

export const hasTests = (s: TaskStatus) => Boolean(s.test && s.test.status !== 'pending' && (s.test.scenarios.length || s.test.skipped))


// ------------------------------------------------------------------------------------------------ findings

const REASON: Record<string, { label: string; placeholder: string; field: string; save: string }> = {
  fix: { label: 'Say how', placeholder: 'Keep the old flag working, say', field: 'How to fix it', save: 'Fix it' },
  drop: { label: 'Drop', placeholder: "Why you're dropping it", field: 'Reason', save: 'Save' },
  note: { label: 'Note', placeholder: "Why it's only a note", field: 'Reason', save: 'Save' },
  defer: { label: 'Later', placeholder: 'Why it can wait', field: 'Reason', save: 'Save' }
}

/**
 * A finding's decision: Fix it, then Drop, Note and Later. Those three ask for a reason first, in a field
 * that appears only once one is chosen. Fix it stays one click; Say how beside it opens the same field for a line on
 * how to fix it, which the fix follows (design.md section 19), and Enter starts the fix with it.
 */
export function DecideRow({ onDecide, onFix, onAsk }: {
  onDecide: (choice: DecisionChoice, reason: string) => Promise<unknown>
  /** Fix it in one step (decided, made, checked), with the person's note on how; without it, Fix it only records
   * the decision. */
  onFix?: (note?: string) => Promise<unknown>
  onAsk?: () => void
}) {
  const [choice, setChoice] = useState<'fix' | 'drop' | 'note' | 'defer' | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const run = (what: string, p: Promise<unknown>) => {
    setBusy(what)
    void p.finally(() => setBusy(null))
  }
  const fix = (note: string) => run('fix', onFix ? onFix(note || undefined) : onDecide('fix', note))
  // How to fix it may be left empty: it is then the plain Fix it.
  const save = () => choice === 'fix' ? fix(reason.trim()) : choice && reason.trim() && run(choice, onDecide(choice, reason.trim()))
  if (choice)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="decide-reason" data-choice={choice}>
        <label className="text-[12px] font-medium text-muted" htmlFor="decide-reason">{REASON[choice].field}</label>
        <input id="decide-reason" type="text" autoFocus value={reason} placeholder={REASON[choice].placeholder} className="h-7 min-w-[200px] flex-1 text-[13px]"
          onChange={(e) => setReason(e.target.value)} disabled={Boolean(busy)}
          onKeyDown={(e) => (e.key === 'Enter' ? save() : e.key === 'Escape' ? (e.stopPropagation(), setChoice(null)) : undefined)} />
        <Button variant="outline" size="sm" disabled={choice !== 'fix' && !reason.trim()} loading={busy === choice} onClick={save}
          data-testid="decide-save">{REASON[choice].save}</Button>
        <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => setChoice(null)}>Cancel</Button>
      </div>
    )
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" data-testid="decide">
      <Button variant="outline" size="sm" loading={busy === 'fix'} disabled={Boolean(busy)}
        onClick={() => fix('')} data-testid="decide-fix">Fix it</Button>
      <Button variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => setChoice('fix')} title="Fix it, with a line on how you want it fixed"
        data-testid="decide-fix-how">{REASON.fix.label}</Button>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      {(['drop', 'note', 'defer'] as const).map((c) => (
        <Button key={c} variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => setChoice(c)} data-testid={`decide-${c}`}>{REASON[c].label}</Button>
      ))}
      {onAsk && (
        <>
          <span className="flex-1" />
          <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={onAsk}>Ask Flow</Button>
        </>
      )}
    </div>
  )
}

const LEDGER: Record<string, { tone: Tone; label: string }> = {
  applied: { tone: 'ready', label: 'Fixed' },
  fixed: { tone: 'ready', label: 'Fixed' },
  deferred: { tone: 'needs', label: 'Later' },
  rejected: { tone: 'neutral', label: 'Dropped' },
  dropped: { tone: 'neutral', label: 'Dropped' },
  out_of_scope: { tone: 'neutral', label: 'Out of scope' }
}

/** A finding's behavioural consequence: what goes wrong, for whom and when; the problem only when flow has no more. */
export const consequence = (f: Finding) => f.failure_scenario || f.consequence || f.problem || ''

/** Text whose `code` reads as code: a finding's fix, plain first, may name code after its plain sentence. */
export function CodeText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) => part.length > 2 && part.startsWith('`') && part.endsWith('`')
        ? <code key={i} className="rounded bg-surface-2 px-1 py-px font-mono text-[12px] [overflow-wrap:anywhere]">{part.slice(1, -1)}</code>
        : part)}
    </>
  )
}

/** Where in the code, folded: the place and the engine's account of the problem (design.md section 17). */
export function ShowCode({ f, url }: { f: Pick<Finding, 'file' | 'line' | 'problem'> & Partial<Finding>; url?: string | null }) {
  const [open, setOpen] = useState(false)
  if (!f.file && !(f.problem && f.problem !== consequence(f as Finding))) return null
  return (
    <div>
      <Fold open={open} onToggle={() => setOpen((v) => !v)} testid="show-code">Show code</Fold>
      {open && (
        <div className="mt-1.5 flex flex-col items-start gap-1.5 pl-4 text-[12px] text-muted">
          {f.file && (url ? (
            <button type="button" onClick={() => openGithub(url)} title="Open on GitHub" data-testid="finding-where" className="cursor-pointer hover:[&>span]:text-text">
              <FileChip file={f.file} line={f.line} />
            </button>
          ) : <FileChip file={f.file} line={f.line} />)}
          {f.problem && f.problem !== consequence(f as Finding) && <p className="m-0">{f.problem}</p>}
        </div>
      )}
    </div>
  )
}

function FindingRow({ task, f, blocking, open, typing, onToggle, onAsk, replies, decideAbove, onDecide, onFix }: {
  task: string
  f: Finding
  blocking: boolean
  open: boolean
  /** Opened by hand: the thread's box takes the cursor, so the first key types. */
  typing: boolean
  onToggle: () => void
  /** `a` on the row: open it with the cursor in the thread's box. */
  onAsk: () => void
  /** The thread's turns, for "2 replies" on the closed row. */
  replies?: number
  decideAbove: boolean
  onDecide: (key: string, c: DecisionChoice, r: string) => Promise<unknown>
  onFix: (key: string, note?: string) => Promise<unknown>
}) {
  // The finding the stop card on top asks about: one row here, pointing up; open, only its thread.
  const above = decideAbove && !f.pending_fix
  // A highlight in the row (InlineAsk) or the palette's Ask about this opens its own thread here.
  const row = useRef<HTMLDivElement>(null)
  const ask = useRef(onAsk)
  ask.current = onAsk
  useEffect(() => {
    const el = row.current
    const on = () => ask.current()
    el?.addEventListener('flow-ask', on)
    return () => el?.removeEventListener('flow-ask', on)
  }, [])
  return (
    <div ref={row} className="finding min-w-0" data-testid="finding" data-key={f.key} data-above={above || undefined}
      onKeyDown={(e) => {
        if (e.key !== 'a' || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, [contenteditable=true]')) return
        e.preventDefault()
        onAsk()
      }}>
      <div className="flex min-h-10 min-w-0 items-center gap-2 pr-4 hover:bg-hover has-[button:first-child:focus-visible]:bg-hover">
        <button type="button" onClick={onToggle} aria-expanded={open}
          className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 py-2 pl-4 text-left outline-none">
          <ChevronRight className={cn('size-3 flex-none text-faint transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <Severity s={f.severity} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{displayTitle(f.title)}</span>
          {/* What a merge from the base branch broke or left stale (`flow merge-check`), beside the reviews' own. */}
          {f.key.startsWith('merge:') && <span className="flex-none text-[12px] text-muted" data-testid="finding-source">{stageName(f.review ?? 'review-merge')}</span>}
          {!open && replies ? <span className="flex-none rounded-full bg-surface-2 px-2 text-[11px] font-medium leading-5 text-muted" data-testid="ask-replies">{repliesLine(replies)}</span> : null}
        </button>
        {f.pending_fix ? <Badge tone="running" className="flex-none">Fix pending</Badge>
          : above ? (
            <button type="button" onClick={toStop} data-testid="decide-above"
              className="flex-none cursor-pointer rounded text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
              Decide it above ↑
            </button>
          ) : blocking ? <Badge tone="needs" className="flex-none">Needs you</Badge> : null}
      </div>
      {open && (
        <div className="flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4 pl-9">
          {!above && consequence(f) && (
            <div>
              <div className="mb-0.5 text-[12px] font-medium text-muted">What goes wrong</div>
              {/* What this part of the product does first, for a reader with no context (confirm-findings). */}
              <p className="m-0 text-[13px]">
                {f.context && <span data-testid="finding-context">{displayText(f.context)} </span>}
                {displayText(consequence(f))}
              </p>
            </div>
          )}
          {!above && f.who && (
            <div data-testid="finding-who">
              <div className="mb-0.5 text-[12px] font-medium text-muted">Who it hits</div>
              <p className="m-0 text-[13px]">{displayText(f.who)}</p>
            </div>
          )}
          {f.fix && (
            <div>
              <div className="mb-0.5 text-[12px] font-medium text-muted">Suggested fix</div>
              <p className="m-0 text-[13px]"><CodeText text={displayText(f.fix)} /></p>
            </div>
          )}
          {/* A fix decided and not made yet: the line the person gave on how, which the fix follows. */}
          {f.pending_fix && f.fix_note && (
            <div data-testid="fix-note">
              <div className="mb-0.5 text-[12px] font-medium text-muted">How you want it fixed</div>
              <p className="m-0 text-[13px]">{f.fix_note}</p>
            </div>
          )}
          <ShowCode f={f} />
          <div className="thread [&_.convo]:h-auto [&_.convo]:min-h-0 [&_.convo:has([data-testid=turn])]:h-[360px]" data-testid="finding-thread">
            <Chat key={String(typing)} task={task} session={`thread:${f.key}`} empty="" compact chipsFirst autoFocus={typing} className="border-0 bg-transparent"
              suggestions={['Is this real?', 'How would you fix it?', 'What breaks if we leave it?', EXPLAIN_SIMPLY]} />
          </div>
          {!f.pending_fix && !above && <DecideRow onDecide={(c, r) => onDecide(f.key, c, r)} onFix={(note) => onFix(f.key, note)} />}
        </div>
      )}
    </div>
  )
}

/** Brings the stop card on top into view, with focus on its first choice. */
function toStop() {
  const stop = document.querySelector<HTMLElement>('[data-testid=stop]')
  if (!stop) return
  void stop.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  stop.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
}

/** What the reviews found: the open findings first (each a row that opens), then what happened to the rest. */
export function Findings({ s, onDecide, onFix, focus, decideAbove }: {
  s: TaskStatus
  onDecide: (key: string, c: DecisionChoice, r: string) => Promise<unknown>
  /** Fix it on a finding, with the person's note on how when they gave one. */
  onFix: (key: string, note?: string) => Promise<unknown>
  /** A finding to open (Ask Claude on a stop card). */
  focus?: string | null
  /** The stop card on top already decides the serious ones. */
  decideAbove?: boolean
}) {
  const open = s.findings?.open ?? []
  const blocking = new Set(s.findings?.blocking ?? [])
  const ledger = s.run?.loop?.ledger ?? []
  // One open finding opens by itself, unless the stop card on top already asks about it; so does every finding whose
  // thread already has replies.
  const [shown, setShown] = useState<Set<string>>(() => new Set([
    ...(focus ? [focus] : open.length === 1 && !(decideAbove && blocking.has(open[0].key)) ? [open[0].key] : []),
    ...open.filter((f) => (s.threads?.[f.key] ?? 0) > 0 || f.thread).map((f) => f.key)]))
  // The finding opened by hand (a click, or `a` on its row): its box takes the cursor.
  const [typing, setTyping] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => void (focus && setShown((x) => new Set([...x, focus]))), [focus])
  const toggle = (k: string, to?: boolean) => setShown((x) => {
    const next = new Set(x)
    const on = to ?? !next.has(k)
    if (on) (next.add(k), setTyping(k))
    else next.delete(k)
    return next
  })
  if (!open.length && !ledger.length && !s.findings?.error) return null
  const fixed = ledger.filter((e) => e.decision === 'applied' || e.decision === 'fixed').length
  return (
    <Section label={`Reviews${ledger.length ? ` · ${ledger.length} found, ${fixed} fixed` : ''}`} testid="findings">
      {s.findings?.error && <Banner className="mb-2">{plainError(s.findings.error)}</Banner>}
      {open.length > 0 && (
        <Rows className="mb-3">
          {[...open].sort((a, b) => Number(blocking.has(b.key)) - Number(blocking.has(a.key))).map((f) => (
            <FindingRow key={f.key} task={s.task!.name} f={f} blocking={blocking.has(f.key)} open={shown.has(f.key)} typing={typing === f.key}
              onToggle={() => toggle(f.key)} onAsk={() => toggle(f.key, true)} decideAbove={Boolean(decideAbove && blocking.has(f.key))}
              onDecide={onDecide} onFix={onFix} replies={s.threads?.[f.key]} />
          ))}
        </Rows>
      )}
      {ledger.length > 0 && (
        <>
          <Fold open={all} onToggle={() => setAll((v) => !v)} testid="ledger-toggle">{all ? 'Hide' : `What happened to each of the ${ledger.length}`}</Fold>
          {all && (
            <Rows className="mt-2">
              {ledger.map((e) => {
                const out = LEDGER[e.decision] ?? { tone: 'neutral' as Tone, label: e.decision }
                return (
                  <div key={`${e.key}-${e.round}`} className="flex min-h-8 min-w-0 items-center gap-2 px-4 py-1.5" title={e.reason || undefined}>
                    <Severity s={e.severity} />
                    <span className="min-w-0 flex-1 truncate text-[13px]">{e.title ? displayTitle(e.title) : 'A finding'}</span>
                    {e.review && <span className="flex-none text-[12px] text-muted">{stageName(e.review)}</span>}
                    <Badge tone={out.tone} className="flex-none">{out.label}</Badge>
                  </div>
                )
              })}
            </Rows>
          )}
        </>
      )}
    </Section>
  )
}

// ------------------------------------------------------------------------------------------------ activity

const TONE: Record<ActivityItem['tone'], Tone> = { info: 'neutral', good: 'ready', attention: 'needs', bad: 'failed' }

/** Where a row's link goes, from the card: what the link says ("in Evidence") and how to go there. A place the card
 * does not have is left out, and its rows do not link. */
export type ActivityLinks = Partial<Record<ActivityLink, { label: string; open: () => void }>>

/** What happened on the card, newest first, grouped by stage; each group's label carries its time. `planReview`: the
 * plan review's one line (P1-8); `links`: where rows about the plan, decisions, tests, the write-up and findings go. */
export function Activity({ task, kind = 'build', planReview, links, rounds }: { task: string; kind?: 'build' | 'review'; planReview?: string | null; links?: ActivityLinks; /** The review-fix loop's rounds (status run.loop.history). */ rounds?: RunView['loop']['history'] }) {
  const [events, setEvents] = useState<FlowEvent[]>([])
  useEffect(() => {
    let alive = true
    let last = 0
    let all: FlowEvent[] = []
    const add = (ev: FlowEvent[]) => {
      const fresh = ev.filter((e) => e.seq > last)
      if (!alive || !fresh.length) return
      all = [...all, ...fresh]
      last = fresh[fresh.length - 1].seq
      setEvents(all)
    }
    // Never two at once, and slower while Flow is slow or away (shared/poll.ts).
    const poll = startPoll(() => flow().events(task, last).then(add), { every: 2000, active: windowShown })
    // What happened while the Mac slept (or the card's machine was away) comes in as soon as it is back.
    const off = flow().onCaughtUp((c) => add(c.cards.find((x) => x.task === task)?.events ?? []))
    return () => {
      alive = false
      poll.stop()
      off()
    }
  }, [task])
  const groups = activityGroups(activity(events), kind, rounds)
  // A stop that work went on after was settled: history, not something that needs the person now (the Next panel says that).
  const last = Math.max(0, ...groups.flatMap((g) => g.items).filter((x) => x.tone !== 'attention').map((x) => x.seq))
  const settled = (it: ActivityItem) => it.tone === 'attention' && it.seq < last
  if (!groups.length) return <EmptyState title="Nothing yet" line={`What Flow does on this ${kind === 'review' ? 'review' : 'change'} shows here.`} testid="activity-empty" />
  // Every row says when it happened, in one column at the right: as wide as the widest time, so they line up.
  const now = Date.now()
  const widest = groups.flatMap((g) => g.items.flatMap((it) => [it, ...(it.children ?? [])]))
    .map((it) => clockTime(it.at, { now })).reduce((a, b) => (b.length > a.length ? b : a), '')
  const row = (it: ActivityItem) => ({ it, now, widest, links, settled: settled(it), planReview })
  return (
    <div data-testid="activity">
      {groups.map((g, i) => (
        <Section key={i} label={<span title={whenTip(g.at)} data-testid="activity-group">{g.label} · {clockTime(g.at, { now })}</span>} className="mb-4">
          <Rows>
            {g.items.map((it) => it.children ? <Opens key={it.seq} {...row(it)} /> : <Row key={it.seq} {...row(it)} />)}
          </Rows>
        </Section>
      ))}
    </div>
  )
}

interface RowProps {
  it: ActivityItem
  now: number
  widest: string
  links?: ActivityLinks
  /** A stop work went on after: said as past ("Asked you"), with no way to Decisions as if it still needed you. */
  settled?: boolean
  planReview?: string | null
  /** A row inside an opened one: smaller and indented. */
  inner?: boolean
}

/** One thing that happened: what it came to, a link to where it lives, how long it took, and when. */
function Row({ it, now, widest, links, settled, planReview, inner }: RowProps) {
  const text = it.stage === 'plan-review' && it.tone === 'good' && planReview ? planReview : settled ? it.text.replace(/^Needs you\b/, 'Asked you') : it.text
  return (
    <div className={cn('flex min-w-0 items-center gap-2.5', inner ? 'min-h-7 py-1 pr-4 pl-10 text-[12px] text-muted' : 'min-h-8 px-4 py-1.5 text-[13px]')}
      data-testid={inner ? 'activity-inner' : 'activity-item'} data-settled={settled || undefined}>
      <Dot tone={settled ? 'neutral' : TONE[it.tone]} />
      <span className="min-w-0 flex-1">
        {text}
        {it.detail && <ActivityDetail text={it.detail} />}
      </span>
      {!settled && <GoTo it={it} links={links} />}
      {it.took != null && <span className="flex-none text-[12px] text-faint tabular-nums" data-testid="activity-took">took {duration(it.took)}</span>}
      <When at={it.at} now={now} widest={widest} />
    </div>
  )
}

/** The way to where a row's thing lives ("in Evidence ›"), when the card has that place. */
function GoTo({ it, links }: { it: ActivityItem; links?: ActivityLinks }) {
  const to = it.decides ? 'decisions' : it.link
  const place = to && links?.[to]
  if (!place) return null
  return (
    <button type="button" onClick={place.open} data-testid="activity-link" data-to={to}
      className="flex flex-none cursor-pointer items-center gap-0.5 text-[12px] text-muted hover:text-text">
      {place.label} <ChevronRight className="size-3" />
    </button>
  )
}

/** The whole date and how long ago, for a time's tooltip. */
const whenTip = (at: string) => [fullTime(at), timeAgo(at)].filter(Boolean).join(' · ')

/** When a row happened, at its right end: the clock time, with the date when it was not today. An invisible copy of
 *  the widest time in the list holds the column's width, so the times and what sits before them line up. */
function When({ at, now, widest }: { at: string; now: number; widest: string }) {
  const d = new Date(at)
  return (
    <span className="grid flex-none text-right text-[12px] text-muted tabular-nums" title={whenTip(at)} data-testid="activity-when">
      <span className="invisible col-start-1 row-start-1" aria-hidden>{widest}</span>
      <time className="col-start-1 row-start-1" dateTime={Number.isNaN(d.getTime()) ? undefined : d.toISOString()}>{clockTime(at, { now })}</time>
    </span>
  )
}

/** More about a row, only when asked for: a quiet Details that opens to one line (which tool a step ran on). */
function ActivityDetail({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="activity-detail-toggle"
        className="ml-1.5 cursor-pointer rounded px-0.5 text-[12px] text-muted underline decoration-border-strong underline-offset-2 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        Details
      </button>
      {open && <span className="mt-0.5 block text-[12px] text-muted" data-testid="activity-detail">{text}</span>}
    </>
  )
}

/** A row that opens in place to the rows it stands for: a round of reviews (a chevron), or the group's background work
 * (a quiet "Flow kept Behaviour up to date 3 times · Show"). */
function Opens({ it, now, widest, links }: RowProps) {
  const [open, setOpen] = useState(false)
  const toggle = { onClick: () => setOpen((v) => !v), 'aria-expanded': open }
  return (
    <div data-testid="activity-item" data-reviews={it.folded ? undefined : it.children!.length} data-folded={it.folded ? it.children!.length : undefined}>
      {it.folded ? (
        <div className="flex min-h-8 min-w-0 items-center gap-2.5 px-4 py-1.5 text-[13px] text-muted">
          <Dot tone="neutral" />
          <span className="min-w-0 flex-1">
            {it.text} ·{' '}
            <button type="button" {...toggle} data-testid="activity-show"
              className="cursor-pointer rounded px-0.5 underline decoration-border-strong underline-offset-2 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
              {open ? 'Hide' : 'Show'}
            </button>
          </span>
          <When at={it.at} now={now} widest={widest} />
        </div>
      ) : (
        <div className="flex min-h-8 min-w-0 items-center gap-2.5 pr-4 text-[13px] hover:bg-hover">
          <button type="button" {...toggle} className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1.5 pl-4 text-left">
            <Dot tone={TONE[it.tone]} />
            <span className="min-w-0 flex-1">
              {it.text}
              <ChevronRight className={cn('ml-1 inline size-3.5 align-[-2px] text-faint transition-transform duration-150', open && 'rotate-90')} />
            </span>
          </button>
          <GoTo it={it} links={links} />
          <When at={it.at} now={now} widest={widest} />
        </div>
      )}
      {open && (
        <div className="pb-1.5" data-testid={it.folded ? 'activity-folded' : 'activity-reviews'}>
          {[...it.children!].reverse().map((c) => <Row key={c.seq} it={c} now={now} widest={widest} links={links} inner />)}
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ changes

/** The branch's changes, full width over the card's body (View changes in the `⋯` menu): components/Changes.tsx. */
export { Changes }

/** The diff in place (a review card's Code tab until it moves to the `⋯` menu too). */
export function Code({ task }: { task: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <EmptyState title="The changes" line="Every line this branch changes." action={<Button onClick={() => setOpen(true)}>View changes</Button>} />
      {open && <Changes task={task} onClose={() => setOpen(false)} />}
    </>
  )
}
