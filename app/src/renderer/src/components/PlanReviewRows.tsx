// The plan review's findings on Decisions (design.md section 24): while the plan review asks for changes, one row per
// finding it left open, styled as the build's findings are (panels.tsx FindingRow): severity, title, what goes wrong,
// the suggested change, and Show more for the rest. Each is answered on its row, and the answer is recorded at once
// (`flow plan-answer`): Change the plan (with a line on how, or as the review suggests), Keep the plan (with a short
// reason, which the next round of the plan review reads; it counts as answered for approving too), or Ask (a thread
// about that one finding, `thread:plan-review:<id>`). Once every serious finding has an answer, Flow revises the plan
// with them in one pass and the plan review checks it again (`flow revise-plan`, started by the engine as the last
// answer lands). No chat walk-through, and no terminal command to fall back on. Model: shared/planreview.ts.
import { ChevronRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { changedLine, earlierAfter, earlierWords, planReviewSection, toLookAt, type PlanQuestionFold, type PlanReviewRow, type PlanReviewSection, type PlanSyncedRow } from '../../../shared/planreview'
import { useDisplay } from '../names'
import { planAnswered } from '../../../shared/deciding'
import { EXPLAIN_SIMPLY, repliesLine } from '../../../shared/record'
import { runs } from '../../../shared/running'
import type { TaskStatus } from '../../../shared/types'
import { checkMark } from '../../../shared/verified'
import { useDecideFold } from '../decideFold'
import { useIntent } from '../intent'
import type { Toast } from '../intent'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Chat } from './Chat'
import { rowAsk, useAskedHere } from './InlineAsk'
import { IntentLine } from './IntentLine'
import { NotChecked } from './NotChecked'
import { Fold, Section, Severity } from './panels'
import { useFocus } from './record/Decisions'
import { peekFocus, watchFocus } from './record/store'

type Answer = 'change' | 'keep'

/** What the person typed on a row before it was saved: kept across a refresh and an answer that was refused. */
const drafts = new Map<string, { answer: Answer; text: string }>()

/** The section's line under its label: where answering stands. */
/** Why an answer is Flow's own and not asked of the person (design.md section 56). */
const FLOW_SETTLES = 'As the review suggests. It changes nothing about what your software does, so Flow settles it.'

function sectionLine(p: PlanReviewSection): string {
  if (p.phase === 'settled' && !p.synced.length)
    return "Nothing to answer here: what the plan review raises, the plan's open questions already ask. Answer them and the plan review checks the plan again."
  if (p.phase === 'settled')
    return p.synced.every((x) => x.s.applied) ? 'Nothing to answer: the plan review raised only what this change already settled, and Flow brought the plan in line with it.'
      : 'Nothing to answer: the plan review raised only what this change already settled. Flow brings the plan in line with it when the plan is next revised.'
  if (p.phase === 'revising') return 'Flow is revising the plan with your answers. The plan review checks it again after.'
  if (p.phase === 'failed') return `Flow couldn't revise the plan with your answers${p.error ? `: ${p.error.replace(/[.\s]+$/, '')}` : ''}. Try again from the panel above.`
  if (p.phase === 'revised') return "Flow revised the plan with your answers, but the plan review didn't finish. Build, in the panel above, has it reviewed again."
  if (p.phase === 'answered') return 'What the plan review still raises are findings you kept. The plan is ready to build.'
  if (p.phase === 'due') return 'Every finding has your answer. Revise the plan from the panel above.'
  if (!p.needed) return 'Every finding that matters has your answer.'
  const one = p.rows.filter((r) => r.serious).length === 1
  return `Answer each one. Once the ${one ? 'serious one has' : 'serious ones have'} an answer, Flow revises the plan with ${one ? 'it' : 'them'} and the plan review checks it again.`
}

export function PlanReviewRows({ s, toast, onChanged, className }: {
  s: TaskStatus
  toast: Toast
  /** The card refreshes its status. */
  onChanged: () => void
  className?: string
}) {
  const task = s.task!.name
  const revising = runs(s).some((r) => r.command === 'revise-plan')
  const section = planReviewSection(s.plan, revising)
  const firstOpen = section?.rows.find((r) => r.serious && r.state === 'open')?.key ?? section?.rows.find((r) => r.state === 'open')?.key ?? null
  const rows = [...section?.rows ?? []].sort((a, b) => Number(b.serious) - Number(a.serious))
  const root = useFocus(task)
  // The row open now: the one a link went to, else the first one still to answer, until the person opens another.
  // Answered, it folds to its one line, and the next one still to answer opens in its place (decideFold.ts).
  const fold = useDecideFold(task, rows.map((r) => ({ key: r.key, decided: r.state === 'open' ? null : r.state })), { single: true, next: true, root,
    initial: () => {
      const f = peekFocus(task)
      const at = f?.startsWith('plan-review:') ? f : firstOpen
      return at ? [at] : []
    } })
  const openRow = fold.toggle
  useEffect(() => watchFocus((t) => {
    const f = t === task ? peekFocus(task) : null
    if (f?.startsWith('plan-review:')) openRow(f, true)
  }), [task, openRow])
  const { run } = useIntent(task, toast)
  if (!section) return null

  // The answer shows on its row the moment it is clicked (laid over the card's status, intent.ts); a failure opens the
  // row again, saying why with Try again.
  const answer = (r: PlanReviewRow, a: Answer | 'undo', text: string) => {
    run('plan.answer', { id: r.f.id, answer: a, text }, {
      target: r.key, line: true, status: (x) => planAnswered(x, r.f.id, a, text),
      onAnswer: (res) => {
        if (res.state !== 'done') return
        const v = res.result as { due?: boolean; revise?: { started?: boolean } } | null | undefined
        if (v?.due) toast(v.revise?.started ? 'Every finding has your answer. Flow is revising the plan with them.'
          : 'Every finding has your answer. Flow revises the plan with them next.', 'info')
        onChanged()
      }
    })
  }

  return (
    <Section label="Plan review" testid="plan-review-rows" className={className}
      right={<Badge tone={section.phase === 'revising' ? 'running' : section.phase === 'answered' ? 'ready' : section.needed ? 'needs' : 'neutral'} data-testid="plan-review-rows-state">
        {section.phase === 'revising' ? 'Revising the plan' : section.needed ? `${section.needed} to answer` : section.phase === 'answered' ? 'Answered'
          : section.phase === 'settled' ? 'Nothing to answer' : 'All answered'}
      </Badge>}>
      <p className="m-0 mb-2 text-[13px] text-muted" data-testid="plan-review-rows-line" role="status">{sectionLine(section)}</p>
      {changedLine(section) && <p className="m-0 mb-2 text-[13px] text-muted" data-testid="plan-review-changed">{changedLine(section)}</p>}
      {rows.length > 0 && (
        <div ref={root} className="divide-y divide-border rounded-lg border border-border bg-surface">
          {rows.map((r) => (
            <Row key={r.key} task={task} r={r} open={fold.isOpen(r.key)} editable={section.editable} replies={s.threads?.[r.key]}
              onToggle={() => openRow(r.key)} onAnswer={(a, text) => answer(r, a, text)} />
          ))}
        </div>
      )}
      {(section.questions?.length ?? 0) > 0 && <AskedByQuestions questions={section.questions!} />}
      {section.synced.length > 0 && <Settled synced={section.synced} alone={!rows.length} />}
    </Section>
  )
}

/** The findings that ask what one of the plan's open questions asks: listed under that question, never rows to answer,
 * since answering the question settles them. */
function AskedByQuestions({ questions }: { questions: PlanQuestionFold[] }) {
  const { displayText, displayTitle } = useDisplay()
  return (
    <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-[13px] text-muted" data-testid="plan-review-asked">
      {questions.map((q) => (
        <li key={q.id} className="min-w-0 [overflow-wrap:anywhere]" data-testid="plan-review-asked-item" data-question={q.id}>
          <span>The plan's open question </span><span className="text-text">“{displayText(q.question).replace(/[.\s]+$/, '')}”</span>
          <span> asks this too: {q.findings.map((f) => displayTitle(f.title ?? '') || 'a finding').join('; ')}. Answering it settles {q.findings.length === 1 ? 'it' : 'them'}.</span>
        </li>
      ))}
    </ul>
  )
}

/** Where the summary says a finding was settled, after "already settled". */
const SETTLED_IN: Record<string, string> = { discussion: 'in discussion', deviation: 'in the build', record: 'on the record', built: 'in the built code' }

/** The findings the change had already settled: one quiet line with where, folded open to list each one with its
 * source. Never a row to answer. */
function Settled({ synced, alone }: { synced: PlanSyncedRow[]; alone: boolean }) {
  const { displayText, displayTitle } = useDisplay()
  const [open, setOpen] = useState(false)
  const n = synced.length
  const places = [...new Set(synced.map((x) => SETTLED_IN[x.s.source]).filter(Boolean))]
  const where = places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}` : places[0] ?? 'already'
  const head = alone ? `${n === 1 ? 'Show the finding' : `Show the ${n} findings`}, settled ${where}`
    : `${n === 1 ? '1 more finding was' : `${n} more findings were`} settled ${where}, so ${n === 1 ? "it isn't" : "they aren't"} asked`
  return (
    <div className={cn('text-[13px] text-muted', !alone && 'mt-2')} data-testid="plan-review-settled">
      <Fold open={open} onToggle={() => setOpen((v) => !v)} testid="plan-review-settled-open">{head}</Fold>
      {open && (
        <ul className="m-0 mt-1.5 flex list-none flex-col gap-1.5 p-0 pl-4" data-testid="plan-review-settled-list">
          {synced.map((x) => (
            <li key={x.s.id} className="min-w-0 [overflow-wrap:anywhere]" data-testid="plan-review-settled-item" data-id={x.s.id} data-source={x.s.source}>
              <span className="text-text">{displayTitle(x.s.title ?? '') || 'A finding'}</span>
              <span>. {x.said}{x.s.quote ? `: ${displayText(x.s.quote).replace(/[.\s]+$/, '')}` : ''}.</span>
              {!x.s.applied && <span> {x.s.error ? "Flow couldn't bring the plan in line with it yet; it does when the plan is next revised." : 'Flow brings the plan in line with it when the plan is next revised.'}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const STATE_BADGE: Record<Exclude<PlanReviewRow['state'], 'open'>, string> = { change: 'Change the plan', keep: 'Keep the plan' }

function Row({ task, r, open, editable, replies, onToggle, onAnswer }: {
  task: string
  r: PlanReviewRow
  open: boolean
  editable: boolean
  replies?: number
  onToggle: () => void
  /** Records the answer: shown at once. */
  onAnswer: (a: Answer | 'undo', text: string) => void
}) {
  const { displayText, displayTitle } = useDisplay()
  const draftId = `${task}\0${r.key}`
  const kept = drafts.get(draftId)
  // Typing a line: how to change the plan (Change the plan) or why it stays (Keep the plan).
  const [typing, setTyping] = useState<Answer | null>(kept?.answer ?? null)
  const [text, setText] = useState(kept?.text ?? '')
  const [more, setMore] = useState(false)
  const [asking, setAsking] = useState(Boolean(replies))
  // Answered: its buttons fold away behind Change, so the row is one line of what was chosen.
  const [changing, setChanging] = useState(false)
  const start = (a: Answer | null, t = '') => {
    setTyping(a)
    setText(t)
    if (a) drafts.set(draftId, { answer: a, text: t })
    else drafts.delete(draftId)
  }
  const type = (t: string) => {
    setText(t)
    if (typing) drafts.set(draftId, { answer: typing, text: t })
  }
  // The row shows the answer at once and the field closes; what was typed is kept until then (drafts).
  const run = (a: Answer | 'undo', t: string) => {
    onAnswer(a, t)
    start(null)
    setChanging(false)
  }
  const save = () => typing === 'change' ? run('change', text.trim()) : typing === 'keep' && text.trim() && run('keep', text.trim())
  const answered = r.state !== 'open'
  const buttons = editable && (!answered || changing)
  // An answer Flow did not save: why, with Try again.
  const mine = useIntent(task).forTarget(r.key)
  const what = r.f.consequence || r.f.problem
  // Its thread is in the row: where a notification of a reply in it opens (`flow-ask`).
  const self = useRef<HTMLDivElement>(null)
  const ask = useRef(() => {})
  ask.current = () => (open || onToggle(), setAsking(true))
  useEffect(() => {
    const el = self.current
    const go = (e: Event) => (e.stopPropagation(), ask.current())
    el?.addEventListener('flow-ask', go)
    return () => el?.removeEventListener('flow-ask', go)
  }, [])
  useAskedHere(open && asking ? rowAsk(task, r.key, displayTitle(r.f.title)) : null, true)
  return (
    <div ref={self} className="min-w-0 outline-none data-[focused=true]:bg-hover" data-testid="plan-review-row" data-intent-region="" data-entity={r.key} data-id={r.f.id}
      data-state={r.state} data-serious={r.serious || undefined} tabIndex={-1}>
      <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pr-4 hover:bg-hover">
        <button type="button" onClick={onToggle} aria-expanded={open} data-testid="plan-review-row-open"
          className="flex min-h-10 min-w-0 flex-1 basis-48 cursor-pointer items-center gap-2 py-2 pl-4 text-left outline-none focus-visible:underline">
          <ChevronRight className={cn('size-3 flex-none text-faint transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <Severity s={r.f.severity} />
          <span className="min-w-0 flex-1 text-[13px] font-medium [overflow-wrap:anywhere]">{displayTitle(r.f.title) || 'A finding'}</span>
          {!open && replies ? <span className="flex-none rounded-full bg-surface-2 px-2 text-[11px] font-medium leading-5 text-muted" data-testid="ask-replies">{repliesLine(replies)}</span> : null}
        </button>
        {answered ? (
          <Badge tone="running" className="flex-none" data-testid="plan-review-row-answer">{r.from === 'earlier' ? 'Kept before' : STATE_BADGE[r.state as Answer]}</Badge>
        ) : r.serious ? <Badge tone="needs" className="flex-none">Needs you</Badge>
          // A serious one nothing checked (or left unsure) asks nothing: to look at, with its Not checked mark inside.
          : toLookAt(r.f) ? <span className="flex-none text-[12px] text-muted" data-testid="plan-review-row-look">To look at</span>
            : <span className="flex-none text-[12px] text-muted">Optional</span>}
      </div>
      {open && (
        <div className="flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4 pl-9" data-testid="plan-review-row-body">
          {/* The plan review's own claim about the plan and the code: nothing checked it after (shared/verified.ts). */}
          {checkMark(r.f) && <NotChecked line text={checkMark(r.f)!} />}
          {what && (
            <div>
              <div className="mb-0.5 text-[12px] font-medium text-muted">What goes wrong</div>
              <p className="m-0 text-[13px]">{displayText(what)}</p>
            </div>
          )}
          {r.f.suggestion && (
            <div>
              <div className="mb-0.5 text-[12px] font-medium text-muted">Suggested change</div>
              <p className="m-0 text-[13px]">{displayText(r.f.suggestion)}</p>
            </div>
          )}
          {r.repeats?.length ? (
            <p className="m-0 text-[12px] text-muted" data-testid="plan-review-row-repeats">
              The review also raised it as {r.repeats.map((x) => `“${displayTitle(x.title ?? '').replace(/[.\s]+$/, '')}”`).join(', ')}; your answer here answers {r.repeats.length === 1 ? 'that one' : 'those'} too.
            </p>
          ) : null}
          {r.from === 'earlier' && r.f.problem && r.f.problem.trim() !== '...' && (
            <div data-testid="plan-review-row-rebuttal">
              <div className="mb-0.5 text-[12px] font-medium text-muted">What the review says to your reason</div>
              <p className="m-0 text-[13px]">{displayText(r.f.problem)}</p>
            </div>
          )}
          {r.state === 'open' && r.earlier && (
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2" data-testid="plan-review-row-earlier" data-tier={r.earlier.tier ?? undefined}>
              <p className="m-0 min-w-0 text-[13px] [overflow-wrap:anywhere]">
                {earlierWords(r.earlier)}{earlierAfter(r.earlier, r.f.title)}
              </p>
              {editable && (
                <Button variant="outline" size="sm" disabled={r.earlier.answer === 'keep' && !r.earlier.text.trim()}
                  title={r.earlier.answer === 'keep' && !r.earlier.text.trim() ? 'That answer had no reason: keep the plan with one below' : undefined}
                  onClick={() => run(r.earlier!.answer, r.earlier!.text.trim())}
                  data-testid="plan-review-row-keep-earlier" data-intent="plan.answer">Keep that answer</Button>
              )}
            </div>
          )}
          {r.f.problem && r.f.consequence && r.from !== 'earlier' && (
            <div>
              <Fold open={more} onToggle={() => setMore((v) => !v)} testid="plan-review-row-more">{more ? 'Show less' : 'Show more'}</Fold>
              {more && <p className="m-0 mt-1.5 pl-4 text-[13px] text-muted" data-testid="plan-review-row-problem">{displayText(r.f.problem)}</p>}
            </div>
          )}
          {answered && (
            <div data-testid="plan-review-row-said">
              <div className="mb-0.5 text-[12px] font-medium text-muted">
                {r.by === 'flow' ? 'Flow changes the plan' : r.state === 'keep' ? (r.from === 'earlier' ? 'You kept the plan in an earlier round' : 'You keep the plan') : 'You change the plan'}
              </div>
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <p className="m-0 min-w-0 text-[13px] [overflow-wrap:anywhere]">
                  {r.text ? displayText(r.text) : r.by === 'flow' ? FLOW_SETTLES : r.state === 'change' ? 'As the review suggests.' : ''}
                </p>
                {editable && !changing && (
                  <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={() => setChanging(true)} data-testid="plan-review-row-change">Change</Button>
                )}
                {editable && r.from === 'row' && !changing && (
                  <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={() => run('undo', '')} data-testid="plan-review-row-undo" data-intent="plan.answer">Undo</Button>
                )}
              </div>
            </div>
          )}
          <IntentLine views={mine} testid="plan-review-row-line" />
          {buttons && (typing ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="plan-review-row-field" data-answer={typing}>
              <label className="text-[12px] font-medium text-muted" htmlFor={`plan-answer-${r.f.id}`}>{typing === 'keep' ? 'Why it stays' : 'How to change it'}</label>
              <input id={`plan-answer-${r.f.id}`} type="text" autoFocus value={text} className="h-7 min-w-[200px] flex-1 text-[13px]"
                placeholder={typing === 'keep' ? 'Why the plan is right as it is' : 'How to change the plan, or leave it to the suggestion'}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => (e.key === 'Enter' ? (e.preventDefault(), save()) : e.key === 'Escape' ? (e.stopPropagation(), start(null)) : undefined)} />
              <Button variant="outline" size="sm" disabled={typing === 'keep' && !text.trim()} title={typing === 'keep' && !text.trim() ? 'Say why first, in a line' : undefined}
                onClick={save} data-testid="plan-review-row-save" data-intent="plan.answer">
                {typing === 'keep' ? 'Keep the plan' : 'Change the plan'}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => start(null)}>Cancel</Button>
            </div>
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-1" data-testid="plan-review-row-buttons">
              {/* One Change the plan: its line on how starts from what the finding's thread settled, and left empty the
                  plan changes as the review suggests. */}
              <Button variant="outline" size="sm" onClick={() => start('change', r.agreed ?? '')} data-testid="plan-review-change"
                title="Change the plan, with a line on how if you want to say; Flow changes it once every serious finding has an answer">Change the plan</Button>
              <span aria-hidden className="mx-1 h-4 w-px bg-border" />
              <Button variant="ghost" size="sm" onClick={() => start('keep')} data-testid="plan-review-keep"
                title="The plan stays as it is; your reason goes to the next round of the plan review">Keep the plan</Button>
              <span className="flex-1" />
              {!asking && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setAsking(true)} data-testid="plan-review-ask">Ask</Button>}
              {changing && <Button variant="ghost" size="sm" onClick={() => setChanging(false)}>Cancel</Button>}
            </div>
          ))}
          {asking && (
            <div className="thread [&_.convo]:h-auto [&_.convo]:min-h-0 [&_.convo:has([data-testid=turn])]:h-[360px]" data-testid="plan-review-thread">
              <Chat task={task} session={`thread:${r.key}`} empty="" compact flush autoFocus={!replies} className="border-0 bg-transparent"
                suggestions={['Is this real?', 'How would you change the plan?', 'What breaks if we keep it?', EXPLAIN_SIMPLY]} />
            </div>
          )}
          {!asking && !buttons && (
            <Button variant="link" size="sm" className="self-start p-0 text-[12px] text-muted" onClick={() => setAsking(true)} data-testid="plan-review-ask">Ask about it</Button>
          )}
        </div>
      )}
    </div>
  )
}
