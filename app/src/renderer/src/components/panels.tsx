// The build card's panels: the plan (with the decisions) and the findings; the changes open over the body from the
// `⋯` menu. Each reads only what flow wrote, with no engine IDs.
import { ChevronRight, CircleCheck } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { stageName } from '../../../shared/logic'
import { alsoFoundBy, restatedBy } from '../../../shared/also'
import type { DecisionChoice, Finding, PlanReviewFinding, TaskStatus } from '../../../shared/types'
import { OUTCOME_WORDS } from '../../../shared/planreview'
import { plainError } from '../../../shared/errors'
import { useDisplay } from '../names'
import { answeredAlreadyLine, answeredLine, EXPLAIN_SIMPLY, repliesLine } from '../../../shared/record'
import { findingChoice, fixesWaiting, fixHow, fixHowSource, rowDraft } from '../../../shared/deciding'
import { findingDecided, restates } from '../../../shared/decided'
import { LEDGER_FOLD, ledgerSummary, ledgerTotals, reviewsLabelFor, screenedLine } from '../../../shared/ledger'
import { buildFindings } from '../../../shared/rungate'
import { buildLeft } from '../../../shared/findings'
import { pageOf } from '../../../shared/page'
import { checkMark, EXPLAINED_LINE } from '../../../shared/verified'
import { ASKED_AGAIN, decidedBeforeFold, decidedBeforeLabel, earlierLine, earlierWhyLine, EARLY_MARK, EARLY_TITLE } from '../../../shared/earlier'
import { fileUrl, READ_EACH_TIME } from '../api'
import { useDecideFold } from '../decideFold'
import { useIntent } from '../intent'
import { Badge, type Tone } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Banner, EmptyState } from '../ui/feedback'
import { Changes } from './Changes'
import { useCodePlaces } from './CodePlaces'
import { Chat } from './Chat'
import { rowAsk, useAskedHere } from './InlineAsk'
import { IntentLine } from './IntentLine'
import { Markdown } from './Markdown'
import { NotChecked } from './NotChecked'

export function useText(task: string, path: string | null, enabled = true): string | null | undefined {
  const [text, setText] = useState<string | null>()
  useEffect(() => {
    if (!path || !enabled) return
    let alive = true
    fetch(fileUrl(task, path, READ_EACH_TIME))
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

// ------------------------------------------------------------------------------------------------ plan

/**
 * The plan review's findings: each one's title, severity and where it stands (Open, Changed the plan, Kept), its full
 * text folded under it: the plan's Plan review section, every finding of the review, to read. While the review asks
 * for changes they are answered on Decisions (components/PlanReviewRows.tsx). `answers`: the plan's answer to each, by id.
 */
export function PlanReviewFindings({ findings, answers, className }: {
  findings: PlanReviewFinding[]
  answers: Record<string, { outcome: string; text: string; by?: 'flow' }>
  className?: string
}) {
  const { displayText, displayTitle } = useDisplay()
  const [open, setOpen] = useState<string | null>(null)
  return (
    <Rows className={className}>
      {findings.map((f) => {
        const said = answers[f.id]
        // One Flow settled itself, because it changes nothing about what the software does, says so (bin/flow flow_settles).
        const outcome = said ? said.by === 'flow' && OUTCOME_WORDS[said.outcome] === 'Changed the plan' ? 'Flow changed the plan' : OUTCOME_WORDS[said.outcome] ?? 'Answered' : f.status === 'resolved' ? 'Resolved' : f.status === 'open' ? 'Open' : ''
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
                {checkMark(f) && <NotChecked line text={checkMark(f)!} />}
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
 * The plan: Summary, the questions still open, What will be tested, Plan review, and a
 * link to Decisions, the one home for what was decided (P1-8). `answerAbove`: a stop card on top already asks the open
 * questions, so here they only point to it.
 */
export function PlanPanel({ s, onAnswer, answerAbove, ticket, decisions = 0, onDecisions }: { s: TaskStatus; onAnswer: (id: string, answer: string) => void; answerAbove?: boolean; ticket?: ReactNode; decisions?: number; onDecisions?: () => void }) {
  const { displayText } = useDisplay()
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
  // Settled questions are decisions now: they live in Decisions. One already answered on this card another way says
  // so once, quietly, and is not asked (answeredLine).
  const questions = (plan.open_decisions ?? []).filter((d) => !d.answer)
  const answered = (plan.open_decisions ?? []).filter((d) => d.answer && d.answered_by)
  const request = s.task?.request?.trim()
  return (
    <div data-testid="plan-panel">
      {ticket}
      {!plan.valid && <Banner tone="needs" className="mb-4">The plan doesn't check out yet{plan.error ? `: ${plainError(plan.error).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}` : '.'}</Banner>}
      <Section label="Summary" right={plan.approved ? <Badge tone="ready">Nothing to change</Badge> : plan.ready ? <Badge tone="running">Ready to approve</Badge> : <Badge>Draft</Badge>}>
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
                    {/* Alike something answered on this card already: that answer, kept in one click. */}
                    {d.earlier?.answer && (
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted" data-testid="plan-question-earlier">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{answeredAlreadyLine(d.earlier)}</span>
                        <button type="button" className="flex-none cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline"
                          onClick={() => onAnswer(d.id, d.earlier!.answer!)} data-testid="plan-question-use-earlier">Use this answer</button>
                      </div>
                    )}
                    {d.recommended && <span className="text-[12px] text-muted [overflow-wrap:anywhere]">Flow recommends {d.recommended}</span>}
                    <OpenDecisionAnswer recommended={d.recommended} onAnswer={(a) => onAnswer(d.id, a)} />
                  </>
                )}
              </div>
            ))}
          </Rows>
        </Section>
      )}
      {answered.length > 0 && (
        <div className="mb-4 flex flex-col gap-1" data-testid="plan-questions-answered">
          {answered.map((d) => (
            <div key={d.id} className="flex min-w-0 items-start gap-2 text-[12px] text-muted" data-testid="plan-question-answered">
              <CircleCheck className="mt-px size-3.5 flex-none text-ready" aria-hidden />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{answeredLine(d)}</span>
            </div>
          ))}
        </div>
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
          right={review?.verdict === 'approve' ? <Badge tone="ready">Nothing to change</Badge> : review?.verdict === 'revise' ? <Badge tone="needs">Asks for changes</Badge> : undefined}>
          {!review ? (
            <p className="m-0 text-[13px] text-muted">Runs when you press Build.</p>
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

/**
 * A finding's choices on the person's own change. Each opens one line in the row, and Enter (or its button) records
 * it: Fix it with a line on how, which the fix follows; Drop with a note on why; Later with why it can wait. Only
 * Later needs its line: an empty line is the plain Fix it or Drop (design.md section 19).
 */
const CHOICES: Record<RowChoice, { label: string; field: string; placeholder: string; save: string; needs: boolean }> = {
  fix: { label: 'Fix it', field: 'How to fix it', placeholder: 'Anything on how to fix it? Optional', save: 'Fix it', needs: false },
  drop: { label: 'Drop', field: 'Note', placeholder: 'Why it can stay as it is? Optional', save: 'Drop', needs: false },
  defer: { label: 'Later', field: 'Reason', placeholder: 'Why it can wait', save: 'Save', needs: true }
}

type RowChoice = 'fix' | 'drop' | 'defer'

/** A choice kept from before Drop and Note were one (a draft, a save that failed): a note is a drop now. */
const rowChoice = (c: string | null | undefined): RowChoice | null =>
  c === 'fix' || c === 'drop' || c === 'defer' ? c : c === 'note' ? 'drop' : null

/**
 * A finding's decision: Fix it, Drop and Later, each opening its line in the row (CHOICES); Enter records it. Each
 * only records the choice: the fixes start once every serious finding is decided (Card.tsx). What is typed is kept
 * (shared/deciding.ts rowDraft) until it is saved, so a refresh or a save that fails never loses it.
 */
export function DecideRow({ draftId, failed, onDecide, onAsk, onCancel }: {
  /** Where the row's typing is kept until it is saved: the task and the finding. */
  draftId: string
  /** The decision clicked here that Flow did not save (its request failed): the line opens again with it. */
  failed?: { choice: string; reason: string } | null
  /** Records the choice; true once saved. */
  onDecide: (choice: DecisionChoice, reason: string) => Promise<boolean>
  onAsk?: () => void
  /** Changing a decision made before: Cancel leaves it as it was. */
  onCancel?: () => void
}) {
  const kept = rowDraft.get(draftId) ?? failed ?? null
  const field = useId()
  const [choice, setChoice] = useState<RowChoice | null>(rowChoice(kept?.choice))
  const [reason, setReason] = useState(kept?.reason ?? '')
  const open = (c: RowChoice | null, r = '') => {
    setChoice(c)
    setReason(r)
    rowDraft.set(draftId, c ? { choice: c, reason: r } : null)
  }
  const type = (r: string) => {
    setReason(r)
    if (choice) rowDraft.set(draftId, { choice, reason: r })
  }
  // The row shows it decided at once (the card lays the decision over its status); not saved, the row comes back with
  // the line open on what was typed (`failed`), and the card says why, with Try again.
  const run = (c: RowChoice, r: string) => void onDecide(c, r).then((ok) => ok && open(null))
  const short = choice !== null && CHOICES[choice].needs && !reason.trim()
  // Enter records it and goes no further (its default prevented): the row folds and the next one takes the keyboard in
  // that same keystroke, and an Enter let through would press the next row's own button, its title, closing it again.
  const save = () => choice && !short && run(choice, reason.trim())
  if (choice)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="decide-reason" data-choice={choice}>
        <label className="text-[12px] font-medium text-muted" htmlFor={field}>{CHOICES[choice].field}</label>
        <input id={field} type="text" autoFocus value={reason} placeholder={CHOICES[choice].placeholder} className="h-7 min-w-[200px] flex-1 text-[13px]"
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => (e.key === 'Enter' ? (e.preventDefault(), save()) : e.key === 'Escape' ? (e.stopPropagation(), open(null)) : undefined)} />
        <Button variant="outline" size="sm" disabled={short} onClick={save} title={short ? 'Say why first, in a line' : undefined}
          data-testid="decide-save" data-intent="decide">{CHOICES[choice].save}</Button>
        <Button variant="ghost" size="sm" onClick={() => open(null)}>Cancel</Button>
      </div>
    )
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" data-testid="decide">
      <Button variant="outline" size="sm" onClick={() => open('fix')} title="Fix it, with a line on how if you want to say"
        data-testid="decide-fix">{CHOICES.fix.label}</Button>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      {(['drop', 'defer'] as const).map((c) => (
        <Button key={c} variant="ghost" size="sm" onClick={() => open(c)} data-testid={`decide-${c}`}>{CHOICES[c].label}</Button>
      ))}
      {onCancel && <Button variant="ghost" size="sm" onClick={onCancel} data-testid="decide-cancel">Cancel</Button>}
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

/** The review's own account of the problem, where it says more than what goes wrong: folded under Details. */
function Account({ f }: { f: Finding }) {
  const [open, setOpen] = useState(false)
  if (!f.problem || f.problem === consequence(f)) return null
  return (
    <div>
      <Fold open={open} onToggle={() => setOpen((v) => !v)} testid="finding-account">Details</Fold>
      {open && <p className="m-0 mt-1.5 pl-4 text-[12px] text-muted">{f.problem}</p>}
    </div>
  )
}

/**
 * "How you want it fixed" on a finding's row: the line the fix follows, in the person's words or as its thread settled
 * it (shared/deciding.ts fixHow). With `onSave` (a fix that waits), Change edits it in place, and the line saved is
 * the fix's line on how (Fix it's own).
 */
function FixHow({ how, draftId, onSave }: {
  how: { text: string; from: 'you' | 'thread' }
  draftId: string
  onSave: ((text: string) => Promise<boolean>) | null
}) {
  const kept = rowDraft.get(draftId)
  const [text, setText] = useState<string | null>(kept ? kept.reason : null)
  const edit = (t: string | null) => {
    setText(t)
    rowDraft.set(draftId, t === null ? null : { choice: 'fix', reason: t })
  }
  const save = () => {
    if (!onSave || !text?.trim()) return
    void onSave(text.trim()).then((ok) => ok && edit(null))
  }
  return (
    <div data-testid="fix-note" data-from={how.from}>
      <div className="mb-0.5 text-[12px] font-medium text-muted"><label htmlFor={text === null ? undefined : 'fix-how-edit'}>{onSave ? 'How you want it fixed' : 'How it would be fixed'}</label></div>
      {text === null ? (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <p className="m-0 min-w-0 text-[13px] [overflow-wrap:anywhere]" data-testid="fix-how-text">{how.text}</p>
          {onSave && <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={() => edit(how.text)} data-testid="fix-how-change">Change</Button>}
        </div>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <input id="fix-how-edit" type="text" autoFocus value={text} className="h-7 min-w-[200px] flex-1 text-[13px]"
            onChange={(e) => edit(e.target.value)}
            onKeyDown={(e) => (e.key === 'Enter' ? (e.preventDefault(), save()) : e.key === 'Escape' ? (e.stopPropagation(), edit(null)) : undefined)} />
          <Button variant="outline" size="sm" disabled={!text.trim()} title={text.trim() ? undefined : 'Type how first, in a line'} onClick={save}
            data-testid="fix-how-save" data-intent="decide">Save</Button>
          <Button variant="ghost" size="sm" onClick={() => edit(null)}>Cancel</Button>
        </div>
      )}
      {how.from === 'thread' && <p className="m-0 mt-0.5 text-[12px] text-muted">{fixHowSource(how.from)}</p>}
    </div>
  )
}

/**
 * A finding as a row that opens: what goes wrong, its thread, and its choices. Decided, it folds to its one line
 * (renderer/src/decideFold.ts), which says what was chosen (Fix pending, Won’t fix, …) with Change beside it: the row
 * opens again on its choices, and the newest decision replaces the one before. A decision Flow did not save opens it
 * again, saying why with Try again, the choice and what was typed still there.
 */
function FindingRow({ task, f, blocking, early, open, typing, onToggle, onAsk, replies, onDecide }: {
  task: string
  f: Finding
  blocking: boolean
  /** The reviews still run: it may be decided, but needs nobody yet. */
  early: boolean
  open: boolean
  /** Opened by hand: the thread's box takes the cursor, so the first key types. */
  typing: boolean
  onToggle: () => void
  /** `a` on the row: open it with the cursor in the thread's box. */
  onAsk: () => void
  /** The thread's turns, for "2 replies" on the closed row. */
  replies?: number
  /** Records a decision on it; true once saved. */
  onDecide: (key: string, c: DecisionChoice, r: string) => Promise<boolean>
}) {
  const { displayText, displayTitle } = useDisplay()
  // Decided: a fix waits to be made, or it was decided otherwise (shown the moment it is clicked: the decision's
  // overlay, intent.ts).
  const chosen = findingChoice(f)
  const decided = chosen !== null
  // A fix made: settled, nothing left to choose; opened, the finding as it was.
  const made = Boolean(f.decided?.made)
  // Change on the decided line: its choices again, until one is made or Cancel.
  const [changing, setChanging] = useState(false)
  useEffect(() => setChanging(false), [chosen])
  const how = fixHow(f)
  const mark = checkMark(f)
  // A decision on it Flow did not save: what was chosen and typed, for the field to open on again, and why, on the row.
  const mine = useIntent(task).forTarget(f.key)
  const last = mine.at(-1)
  const failedDecision = last?.kind === 'decide' && last.phase === 'failed'
    ? { choice: String(last.args.decision), reason: String(last.args.note ?? '') } : null
  const reason = f.decided?.reason && !restates(f.decided.reason, f.title) ? f.decided.reason : null
  // A highlight in the row (InlineAsk) or the palette's Ask about this opens its own thread here.
  const row = useRef<HTMLDivElement>(null)
  const ask = useRef(onAsk)
  ask.current = onAsk
  // Change from a conversation's "Recorded: …" (Chat.tsx Notes): the row opens on its choices, as its own Change does.
  const change = useRef(() => {})
  change.current = () => (open || onToggle(), !made && setChanging(true))
  // Its thread is in the row while it is open: where a notification of a reply in it opens.
  useAskedHere(open ? rowAsk(task, f.key, displayTitle(f.title)) : null, true)
  // Where it is in the code, behind its `</>` control beside the row's marks.
  const places = useCodePlaces([{ places: f.file ? [{ path: f.file, line: f.line ?? null }] : [] }], 'px-4 pb-2 pl-9')
  useEffect(() => {
    const el = row.current
    const on = (e: Event) => (e.stopPropagation(), ask.current())
    const again = () => change.current()
    el?.addEventListener('flow-ask', on)
    el?.addEventListener('flow-change', again)
    return () => (el?.removeEventListener('flow-ask', on), el?.removeEventListener('flow-change', again))
  }, [])
  return (
    <div ref={row} className="finding min-w-0" data-testid="finding" data-intent-region="" data-key={f.key} data-entity={f.key} data-decided={chosen ?? undefined} {...places.row}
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
          {/* The confirmation's plain title; the review's own words on hover, and in the open row. */}
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium" data-testid="finding-title"
            title={f.review_title && f.review_title !== f.title ? `The review's words: ${f.review_title}` : undefined}>{displayTitle(f.title)}</span>
          {/* Asked again with an earlier answer beside it (tier c): never "Decided before", a carried row's word. */}
          {f.earlier && !decided && <span className="flex-none text-[12px] text-muted" data-testid="finding-asked-again">{ASKED_AGAIN}</span>}
          {/* What a merge from the base branch broke or left stale (`flow merge-check`), beside the reviews' own. */}
          {f.key.startsWith('merge:') && <span className="flex-none text-[12px] text-muted" data-testid="finding-source">{stageName(f.review ?? 'review-merge')}</span>}
          {/* Nothing checked it against the code (shared/verified.ts): it says so, and needs nobody for it. */}
          {mark && <NotChecked text={mark} />}
          {!open && replies ? <span className="flex-none rounded-full bg-surface-2 px-2 text-[11px] font-medium leading-5 text-muted" data-testid="ask-replies">{repliesLine(replies)}</span> : null}
        </button>
        {f.pending_fix ? <Badge tone="running" className="flex-none" data-testid="finding-fix-pending">Fix pending</Badge>
          : f.decided ? <Badge tone={made ? 'ready' : 'neutral'} className="flex-none" data-testid="finding-decided">{findingDecided(f.decided)}</Badge>
          : early ? <span title={EARLY_TITLE}><Badge tone="neutral" className="flex-none" data-testid="finding-early">{EARLY_MARK}</Badge></span>
          : blocking ? <Badge tone="needs" className="flex-none">Needs you</Badge> : null}
        {/* Decided in its own conversation: opening the row shows that conversation, where it was settled. */}
        {decided && f.decided_in === 'thread' && !open && (
          <button type="button" className="flex-none text-[12px] text-muted underline-offset-2 hover:text-text hover:underline" onClick={onToggle}
            data-testid="finding-conversation">Decided in conversation</button>
        )}
        {decided && !made && !changing && (
          <Button variant="ghost" size="sm" className="flex-none text-muted" onClick={() => (open || onToggle(), setChanging(true))}
            title="Decide it again: the newest decision is the one that counts" data-testid="finding-change">Change</Button>
        )}
        {places.toggle}
      </div>
      {places.list}
      {open && (
        <div className="flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4 pl-9">
          {early && !decided && <p className="m-0 text-[12px] text-muted" data-testid="finding-early-line">{EARLY_TITLE}</p>}
          {f.explained && <p className="m-0 text-[12px] text-muted" data-testid="finding-explained">{EXPLAINED_LINE}</p>}
          {/* Decided under the key an earlier check gave it; the code there changed since, so it is asked again. */}
          {f.earlier && !decided && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1" data-testid="finding-earlier">
              <div className="min-w-0 flex-1">
                <p className="m-0 text-[13px] [overflow-wrap:anywhere]" data-testid="finding-earlier-line">{displayText(earlierLine(f.earlier))}</p>
                {earlierWhyLine(f.earlier) && (
                  <p className="m-0 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="finding-earlier-why" data-why={f.earlier.why ?? undefined}>{earlierWhyLine(f.earlier)}</p>
                )}
              </div>
              <Button variant="outline" size="sm" data-testid="finding-keep-earlier"
                onClick={() => void onDecide(f.key, f.earlier!.choice, f.earlier!.reason ?? '')}>Keep that decision</Button>
            </div>
          )}
          {consequence(f) && (
            <div>
              <div className="mb-0.5 text-[12px] font-medium text-muted">What goes wrong</div>
              {/* What this part of the product does first, for a reader with no context (confirm-findings). */}
              <p className="m-0 text-[13px]">
                {f.context && <span data-testid="finding-context">{displayText(f.context)} </span>}
                {displayText(consequence(f))}
              </p>
            </div>
          )}
          {f.who && (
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
          {/* How the fix will be made, before the fixes start: the person's line, or what the finding's thread settled
              (the newer). While a fix waits, it can be changed here: it becomes the fix's line on how. */}
          {how && !made && (f.pending_fix || how.from === 'thread') && (
            <FixHow how={how} draftId={`${task}\0how\0${f.key}`} onSave={f.pending_fix ? (text) => onDecide(f.key, 'fix', text) : null} />
          )}
          <Account f={f} />
          {/* The same problem from other sources, folded here (bin/flow fold_sources), and the walkthrough's risks and
              points that restate it (fold_choices): said once, decided with this row. */}
          {(alsoFoundBy(f) || restatedBy(f)) && (
            <div className="flex flex-col gap-0.5 text-[12px] text-muted [overflow-wrap:anywhere]">
              {alsoFoundBy(f) && <p className="m-0" data-testid="finding-found-by">{alsoFoundBy(f)}</p>}
              {restatedBy(f) && <p className="m-0" data-testid="finding-restated">{restatedBy(f)}</p>}
            </div>
          )}
          {f.review_title && f.review_title !== f.title && (
            <p className="m-0 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="finding-review-title">The review's words: {f.review_title}</p>
          )}
          <div className="thread [&_.convo]:h-auto [&_.convo]:min-h-0 [&_.convo:has([data-testid=turn])]:h-[360px]" data-testid="finding-thread">
            <Chat key={String(typing)} task={task} session={`thread:${f.key}`} empty="" compact flush autoFocus={typing} className="border-0 bg-transparent"
              suggestions={['Is this real?', 'How would you fix it?', 'What breaks if we leave it?', EXPLAIN_SIMPLY]} />
          </div>
          {reason && (
            <div data-testid="finding-decided-why">
              <div className="mb-0.5 text-[12px] font-medium text-muted">{made ? 'How you wanted it fixed' : 'Your reason'}</div>
              <p className="m-0 text-[13px] [overflow-wrap:anywhere]">{displayText(reason)}</p>
            </div>
          )}
          <IntentLine views={mine} testid="finding-line" />
          {(!decided || changing || failedDecision) && (
            <DecideRow draftId={`${task}\0${f.key}`} failed={failedDecision} onDecide={(c, r) => onDecide(f.key, c, r)}
              onCancel={decided && changing ? () => setChanging(false) : undefined} />
          )}
        </div>
      )}
    </div>
  )
}

/** A build card's findings as the fold reads them (renderer/src/decideFold.ts): each with what was decided on it. */
const foldRows = (fs: Finding[]) => fs.map((f) => ({ key: f.key, decided: findingChoice(f) }))

/**
 * The findings the Behaviour page decides on its Doesn't work row (a seen failure shows them, `claimed_findings`), on a
 * build: each as Decisions would list it, with the same choices and decision code, in the row's pane (the build's half
 * of ProofSetup.finding; a review's is record/Findings.tsx FindingChoices). Each one still to decide is open; decided,
 * it folds where it is to its one line, saying what was decided, and the next one still to decide opens. A fix made
 * stays too, folded, saying so ("Changed in the code"): the failure that showed it says what became of it until the
 * tests run again. `heading` over them, and nothing at all once the card has none of them.
 */
export function ClaimedFindings({ s, keys, heading, onDecide }: {
  s: TaskStatus
  keys: string[]
  heading?: ReactNode
  onDecide: (key: string, c: DecisionChoice, r: string) => Promise<boolean>
}) {
  const all = [...(s.findings?.open ?? []), ...(s.findings?.decided ?? [])]
  const rows = keys.map((k) => all.find((f) => f.key === k)).filter((f): f is Finding => Boolean(f))
  const root = useRef<HTMLDivElement>(null)
  const fold = useDecideFold(s.task!.name, foldRows(rows), { next: true, root, initial: () => rows.filter((f) => !findingChoice(f)).map((f) => f.key) })
  if (!rows.length) return null
  return (
    <>
    {heading}
    {/* One list, as Decisions has it: one border round all of them and a line between each. */}
    <div ref={root}>
      <Rows>
        {rows.map((f) => (
          <div key={f.key} data-testid="pane-finding" data-key={f.key}>
            <FindingRow task={s.task!.name} f={f} blocking={(s.findings?.blocking ?? []).includes(f.key)} early={false} open={fold.isOpen(f.key)} typing={false}
              onToggle={() => fold.toggle(f.key)} onAsk={() => fold.toggle(f.key, true)} onDecide={onDecide} replies={s.threads?.[f.key]} />
          </div>
        ))}
      </Rows>
    </div>
    </>
  )
}

/**
 * What the reviews found: the findings still to decide first (each a row that opens), then those decided (a fix
 * waiting, or dropped, a note, later), then what happened to the rest. Deciding a row folds it where it is to its one
 * line, which says what was decided, and the next one still to decide opens (renderer/src/decideFold.ts).
 */
export function Findings({ s, onDecide, onFixNow }: {
  s: TaskStatus
  /** Records a decision (Fix it records the choice only); true once saved. */
  onDecide: (key: string, c: DecisionChoice, r: string) => Promise<boolean>
  /** Make the fixes now: the fixes chosen so far, before the rest are decided. Absent while Flow works on the card. */
  onFixNow?: () => void
}) {
  const { displayTitle } = useDisplay()
  const task = s.task!.name
  // Only what was checked against the code; one line for the candidates still waiting for it (shared/rungate.ts).
  // Early ones (the reviews still run) need nobody yet; ones found again and decided before list apart.
  const { open, decided: apart, line, early, carried } = buildFindings(s)
  const [before, setBefore] = useState(false)
  const blocking = new Set(s.findings?.blocking ?? [])
  // Each finding Flow's own rounds saw, once, without the ones the check set aside (shared/ledger.ts).
  const summary = ledgerSummary(s.run?.loop?.ledger ?? [])
  const { rows: ledger, screened } = summary
  // By what needs you as the list first shows; after that, a row keeps its place when it is decided (useDecideFold).
  const todo = open.filter((f) => !f.pending_fix).sort((a, b) => Number(blocking.has(b.key)) - Number(blocking.has(a.key)))
  const listed = [...todo, ...open.filter((f) => f.pending_fix), ...apart]
  // One finding still to decide opens by itself; so does every one whose thread already has replies.
  const root = useRef<HTMLDivElement>(null)
  const fold = useDecideFold(task, foldRows(listed), { next: true, root, initial: () => [
    ...(todo.length === 1 ? [todo[0].key] : []), ...todo.filter((f) => (s.threads?.[f.key] ?? 0) > 0 || f.thread).map((f) => f.key)] })
  const byKey = new Map(listed.map((f) => [f.key, f]))
  // The finding opened by hand (a click, or `a` on its row): its box takes the cursor.
  const [typing, setTyping] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const toggle = (k: string, to?: boolean) => {
    if (to ?? !fold.isOpen(k)) setTyping(k)
    fold.toggle(k, to)
  }
  if (!open.length && !apart.length && !ledger.length && !s.findings?.error && !line && !carried.length) return null
  // Fixes chosen while others still need a decision: they start by themselves once those are decided, or now.
  const waiting = fixesWaiting(s)
  const fixNow = onFixNow && waiting ? (
    <Button variant="outline" size="sm" onClick={onFixNow} data-testid="fix-now">{waiting === 1 ? 'Make the fix now' : `Make the ${waiting} fixes now`}</Button>
  ) : undefined
  return (
    <Section label={reviewsLabelFor(s, open, blocking, buildLeft(s, pageOf(s)).findings, Boolean(line || s.findings?.error), early)} testid="findings" right={fixNow}>
      {s.findings?.error && <Banner className="mb-2">{plainError(s.findings.error)}</Banner>}
      {line && <p className="m-0 mb-3 text-[12px] text-muted" role="status" data-testid="findings-checking">{line}</p>}
      {listed.length > 0 && (
        <div ref={root}>
          <Rows className="mb-3">
            {fold.order.map((k) => byKey.get(k)).filter((f): f is Finding => Boolean(f)).map((f) => (
              <FindingRow key={f.key} task={task} f={f} blocking={blocking.has(f.key)} early={early} open={fold.isOpen(f.key)} typing={typing === f.key}
                onToggle={() => toggle(f.key)} onAsk={() => toggle(f.key, true)} onDecide={onDecide} replies={s.threads?.[f.key]} />
            ))}
          </Rows>
        </div>
      )}
      {/* A later check worded these anew; what was decided on them stands, the code there unchanged. */}
      {carried.length > 0 && (
        <div className="mb-3" data-testid="findings-carried">
          <Fold open={before} onToggle={() => setBefore((v) => !v)} testid="carried-toggle">{before ? 'Hide' : decidedBeforeFold(carried.length)}</Fold>
          {before && (
            <Rows className="mt-2">
              {carried.map((f) => (
                <div key={f.key} className="flex min-h-8 min-w-0 items-center gap-2 px-4 py-1.5" data-testid="finding-carried" data-key={f.key}
                  title={f.review_title && f.review_title !== f.title ? `The review's words: ${f.review_title}` : undefined}>
                  <Severity s={f.severity} />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{displayTitle(f.title)}</span>
                  <span className="flex-none text-[12px] text-muted">{decidedBeforeLabel(f.earlier)}</span>
                </div>
              ))}
            </Rows>
          )}
        </div>
      )}
      {ledger.length > 0 && (
        <>
          <Fold open={all} onToggle={() => setAll((v) => !v)} testid="ledger-toggle">{all ? 'Hide' : LEDGER_FOLD}</Fold>
          {all && <p className="m-0 mt-2 px-4 text-[12px] text-muted" data-testid="ledger-totals">{ledgerTotals(summary)}</p>}
          {all && (
            <Rows className="mt-2">
              {ledger.map((e) => {
                const out = LEDGER[e.decision] ?? { tone: 'neutral' as Tone, label: e.decision }
                return (
                  <div key={e.key} className="flex min-h-8 min-w-0 items-center gap-2 px-4 py-1.5" title={e.reason || undefined}>
                    <Severity s={e.severity} />
                    <span className="min-w-0 flex-1 truncate text-[13px]">{e.title ? displayTitle(e.title) : 'A finding'}</span>
                    {e.review && <span className="flex-none text-[12px] text-muted">{stageName(e.review)}</span>}
                    <Badge tone={out.tone} className="flex-none">{out.label}</Badge>
                  </div>
                )
              })}
            </Rows>
          )}
          {all && screened > 0 && (
            <p className="m-0 mt-2 px-4 text-[12px] text-muted" data-testid="ledger-screened">{screenedLine(screened)}</p>
          )}
        </>
      )}
    </Section>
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
