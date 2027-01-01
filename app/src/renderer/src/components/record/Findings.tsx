// A review card's Findings tab (design.md section 32): what Flow found and what you found, one row per problem, each
// ending as your comment on the PR or dropped. A row shows what goes wrong and who it hits; opened, the failing tests
// that show it in plain words and the walkthrough's reasoning, with the raw test lines and the code behind Details.
// Comment on it opens a line in the row for anything the comment should say, and Drop it one for why (both optional):
// Enter decides, with or without a note, and Escape leaves the row as it was. Only then does the row move on, the note
// kept with the decision. Once Flow has drafted the comment, the row shows its words and the way to Comments, where it
// is posted on its own. Nothing is decided by default; "Comment on all N clear defects" is one explicit click, with
// Undo until they go up together once drafted. Add a finding takes your own, in a line, and Flow drafts the comment
// with the others. The list is in parts (shared/findings.ts
// findingSections): Needs you first and open; Your comments, Dropped and the tidy-ups each a fold, so a decided row
// leaves the list you are going through. A review goes in rounds (design.md section 31): once anything is past your
// first review (a case you added that fails after you posted, a follow-up round's own findings), each part is in rounds,
// the newest first ("Round 2 · 5 new"), every row decided the same way at once, without waiting for the author. A
// finding a failing test shows is decided on its Doesn't work row on Behaviour, not here; while one is left there,
// Needs you says how many, with a link to each row (shared/findings.ts Left, the one count of what is left).
import { ChevronRight, MessageSquarePlus, Plus, X } from 'lucide-react'
import { Markdown } from '../Markdown'
import { MediaViewer, OpenableImage } from '../Media'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { restatedBy } from '../../../../shared/also'
import { behaviourModel, changeChoices, type ChangeChoice, type ChoiceMatches } from '../../../../shared/behaviour'
import { useDisplay } from '../../names'
import { couldnt } from '../../../../shared/errors'
import { behaviourLeftLine, byRound, carriedLine, changedLine, clearDefects, commentsWait, findingSections, findingsModel, hasRounds, likelihoodWord, noneLeftLine, otherPlaces, ownFindingOf, picturesRemovable, rowLeftLine, sameAsTitle, scenarioParts, sectionOf, stepsToReach, tallyLine, withoutPicture, type FindingRow, type FindingSection, type FindingsModel, type Left } from '../../../../shared/findings'
import { decisionRequest, EXPLAIN_SIMPLY, repliesLine, type CardRecord } from '../../../../shared/record'
import { pageEntity, pageOf } from '../../../../shared/page'
import { codeLink, picturesNotPosted, type ReviewView } from '../../../../shared/review'
import { blocked, FINDING_PICTURES, sentOf } from '../../../../shared/attachments'
import type { FindingScenario, TaskStatus } from '../../../../shared/types'
import { checkMark, EXPLAINED_LINE, NOT_CONFIRMED } from '../../../../shared/verified'
import { fileUrl, flow, WRITTEN_ONCE } from '../../api'
import { useAttachments, type Upload } from '../../attach'
import { pastedFiles, PromptInputAddFiles, PromptInputAttachments } from '../../ai-elements/prompt-input'
import { useDecideFold } from '../../decideFold'
import { useIntent, type IntentView } from '../../intent'
import type { FoldRow } from '../../../../shared/fold'
import { triageDecided } from '../../../../shared/deciding'
import type { Toast } from '../../intent'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { useWalkthrough } from '../behaviour/Behaviour'
import { useChoiceMatches } from '../behaviour/ToDecide'
import { useFocus } from './Decisions'
import { Chat } from '../Chat'
import { rowAsk, useAskedHere } from '../InlineAsk'
import type { ChooseHost } from '../SuggestedChoice'
import { cardEnded } from '../Done'
import { CodeText, Fold, Severity } from '../panels'
import { useCodePlaces } from '../CodePlaces'
import { IntentLine } from '../IntentLine'
import { NotChecked } from '../NotChecked'
import { openGithub } from '../PrChip'
import { useRowKeys } from './Ask'
import { Pictures } from './Pictures'
import { peekFocus, setFocus as focusEntity, usePublished, watchFocus } from './store'

/** The answer the record holds for a walkthrough choice: under its risk's key, in its words, or in other words that mean
 * the same (shared/behaviour.ts matchChoices, withMeaning), so a later pass that rewords the walkthrough's risks leaves
 * them answered. */
const answerOf = (m: ChoiceMatches | null, c: ChangeChoice) => {
  const s = m?.of.get(c.id)
  return s?.state === 'answered' ? s.earlier.chosen : null
}

/** The review's findings as rows (shared/findings.ts), for the tab, its count and the Next panel. */
export function useFindings(task: string, s: TaskStatus | null | undefined, v: ReviewView | null, record: CardRecord | null): FindingsModel | null {
  const { w } = useWalkthrough(task, 'review', s ?? ({} as TaskStatus), Boolean(s))
  const ended = s ? cardEnded(s) : true
  const choices = useMemo(() => (w && !ended ? changeChoices(behaviourModel(w), 'review') : []), [w, ended])
  const matches = useChoiceMatches(task, choices, record)
  const points = s?.discuss?.points
  // The findings the Behaviour page decides on its broken rows: left out here, read by that row's pane, and counted
  // with what is left, row by row.
  const page = useMemo(() => pageOf(s), [s])
  return useMemo(() => (v ? findingsModel({ v, points, choices, answered: (c) => answerOf(matches, c), under: matches?.under, covers: matches?.covers, page }) : null), [v, points, choices, matches, page])
}

/** The first row still to decide: where Go through findings goes. */
export const firstOpen = (m: FindingsModel | null) => [...(m?.rows ?? []), ...(m?.tidy ?? [])].find((r) => r.state === 'open')?.key ?? null

export function Findings({ s, v, model, record, toast, onChanged, onComments, together = null, onTogether }: {
  s: TaskStatus
  v: ReviewView
  model: FindingsModel
  record: CardRecord | null
  toast: Toast
  onChanged: () => void
  /** Opens the Comments tab, when the card has it: where each drafted comment is posted. */
  onComments?: () => void
  /** Comment on all clear defects: the decisions whose comments go up together once drafted (the card posts them). */
  together?: string[] | null
  onTogether?: (ids: string[] | null) => void
}) {
  const { displayText, displayTitle } = useDisplay()
  const task = s.task!.name
  // Decided at any step: every row here is confirmed (a review's raw candidates never reach the card), so it stays
  // decidable while a review runs again, after one stopped part-way, and once the code has moved on; what comes after
  // your review is up is decided at once, without waiting for the author (a posted comment keeps its decision).
  const editable = !cardEnded(s)
  // An older Flow (on another machine) does not keep a note on a decision: its rows decide in one click, no note.
  const notes = editable && Boolean(v.triage.notes)
  const rounds = hasRounds(model)
  const { run, forTarget } = useIntent(task, toast)
  const root = useFocus(task)
  // The row open now: the first one not decided, until the person opens or closes another (Go through findings sends
  // it to the first one again). Deciding a row folds it as it leaves Needs you, and the next one not decided opens in
  // its place and takes the keyboard, so going through the list is one click a row and the page stays where it is
  // (renderer/src/decideFold.ts).
  const fold = useDecideFold(task, [...model.rows, ...model.tidy].map((r) => foldRow(r, forTarget)), { single: true, next: true, root,
    initial: () => [peekFocus(task) ?? firstOpen(model)].filter((k): k is string => Boolean(k)) })
  const openRow = fold.toggle
  const [asking, setAsking] = useState<string | null>(null)
  // What is decided is folded away (your comments, what you dropped, as the tidy-ups are), so what still needs you is
  // the list; a part opens for a row a link goes to.
  const [folds, setFolds] = useState<Set<FindingSection>>(() => new Set(foldFor(sectionOf(model, peekFocus(task)))))
  const unfold = (sec: FindingSection | null) => sec && sec !== 'needs' && setFolds((x) => (x.has(sec) ? x : new Set([...x, sec])))
  const toggleFold = (sec: FindingSection) => setFolds((x) => {
    const next = new Set(x)
    if (!next.delete(sec)) next.add(sec)
    return next
  })
  // Opened at a row (a banner's link, Go through findings, Undo): it opens here first, in the part it is in, then
  // useFocus scrolls to it and marks it, as Decisions' rows are.
  const modelRef = useRef(model)
  modelRef.current = model
  useEffect(() => watchFocus((t) => {
    const id = t === task ? peekFocus(task) : null
    if (id) (openRow(id, true), unfold(sectionOf(modelRef.current, id)))
  }), [task, openRow])
  useRowKeys(root, (id) => setAsking((a) => (a === id ? a : id)))

  const { decide, saveNote } = useFindingDecide(task, v, notes, onChanged, toast)

  // A row undone is back in Needs you, opened there (the fold), and marked, once it shows there.
  const undone = useRef<string | null>(null)
  useLayoutEffect(() => {
    const r = undone.current && [...model.rows, ...model.tidy].find((x) => x.key === undone.current)
    if (!r || r.state !== 'open') return
    undone.current = null
    focusEntity(task, r.key)
  }, [model, task])

  const clear = clearDefects(model)
  const [bulk, setBulk] = useState<{ keys: string[]; ids: string[] } | null>(null)
  // One deliberate "send these": each is decided at once (shown so in the same frame), and their comments go up
  // together, as one review, once Flow has drafted them all (the card posts them). Undo takes it back until then. Not
  // saved: the rows are as they were, and the toast says why, with Try again.
  const commentAll = () => {
    const items = clear.map((r) => ({ key: r.key, decision: 'comment' as const, note: r.suggested }))
    const ids = clear.map((r) => r.draftId).filter((x): x is string => Boolean(x))
    setBulk({ keys: items.map((i) => i.key), ids })
    onTogether?.(ids)
    run('decide', { batch: items }, {
      target: 'comment-all', status: (x) => triageDecided(x, items),
      onAnswer: (a) => a.state === 'failed' && (setBulk(null), onTogether?.(null))
    })
  }
  const bulkRows = bulk ? [...model.rows, ...model.tidy].filter((r) => bulk.keys.includes(r.key)) : []
  const bulkUp = bulkRows.length > 0 && bulkRows.every((r) => r.comment?.posted)
  const undoAll = () => {
    if (!bulk) return
    onTogether?.(null)
    setBulk(null)
    const items = bulk.keys.map((key) => ({ key, decision: 'undecided' as const }))
    run('decide', { batch: items }, { target: 'comment-all', status: (x) => triageDecided(x, items) })
  }

  const tally = tallyLine(model.tally)
  const listed = model.rows.length + model.tidy.length > 0
  const changed = changedLine(model.changed)
  const [resolvedOpen, setResolvedOpen] = useState(false)
  const sections = findingSections(model)
  const tidyLeft = model.left.tidy
  // Your comments not on the pull request yet, those decided on Behaviour too: each goes up from its own Post on Comments.
  const toPost = [...sections.comments, ...model.claimed.filter((r) => r.state === 'comment')].filter((r) => !r.comment?.posted).length
  // Flow drafts nothing while a finding is left to decide, here or on Behaviour: a comment says it waits for them.
  const waits = commentsWait(v, model.left)
  const row = (mixed: boolean) => (r: FindingRow) => (
    <Row key={r.key} task={task} r={r} v={v} editable={editable} mixed={mixed} open={fold.isOpen(r.key)} asking={asking === r.key} replies={s.threads?.[threadKey(r)]}
      canNote={notes && r.source === 'found' && !r.carried && !r.comment?.posted} onNote={(said) => saveNote(r, said)}
      // The row asks for a note as it is decided: where the engine keeps it (a finding of Flow's, on a Flow that keeps
      // notes) and on the walkthrough's points, whose note is the comment's words or the decision's why.
      asksNote={(notes && r.source === 'found' && !r.carried) || (editable && r.source === 'point')}
      together={Boolean(together && r.draftId && together.includes(r.draftId))} waits={waits} onComments={onComments}
      onToggle={() => openRow(r.key)} onAsk={() => setAsking((a) => (a === r.key ? null : r.key))}
      onDecide={(c, note, said) => {
        undone.current = c === 'undecided' ? r.key : null
        decide(r, c, note, said)
      }} />
  )
  const box = 'divide-y divide-border rounded-[10px] border border-border bg-surface'
  // A part's rows, in rounds once there are any past the first, each round under its own small heading.
  const list = (rows: FindingRow[], mixed = false) => byRound(rows, rounds).map((g) => (
    <div key={g.round} className="flex flex-col gap-1.5" data-testid="findings-round" data-round={g.round}>
      {g.label && <h4 className="m-0 text-[12px] font-medium text-muted" data-testid="findings-round-label">{g.label}</h4>}
      <div className={box}>{g.rows.map(row(mixed))}</div>
    </div>
  ))
  return (
    <div ref={root} className="flex flex-col gap-4" data-testid="findings" data-intent-region="">
      {/* A finding of your own is your comment already: Your comments opens, so it is seen landing. */}
      {editable && <AddFinding task={task} toast={toast} onAdded={() => (unfold('comments'), onChanged())} />}
      {(tally || (editable && clear.length > 1) || bulk) && (
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2">
          {tally && <span className="min-w-0 flex-1 text-[13px] text-muted" data-testid="findings-tally">{tally}</span>}
          {!tally && <span className="flex-1" />}
          {bulk ? (
            <span className="inline-flex items-center gap-2 text-[12px] text-muted" data-testid="comment-all-done" data-up={bulkUp}>
              {bulkUp ? `Posted ${bulk.keys.length} comments together`
                : together ? `Commented on ${bulk.keys.length}. They go up together once Flow has drafted them.` : `Commented on ${bulk.keys.length}`}
              {!bulkUp && together && <Button variant="ghost" size="sm" onClick={undoAll} data-testid="comment-all-undo" data-intent="decide">Undo</Button>}
            </span>
          ) : editable && clear.length > 1 && (
            <Button variant="outline" size="sm" onClick={commentAll} data-testid="comment-all" data-intent="decide"
              title="Each gets Flow's suggested comment, and they go up together, as one review, once drafted">
              <MessageSquarePlus />Comment on all {clear.length} clear defects
            </Button>
          )}
        </div>
      )}
      {changed && <p className="m-0 text-[12px] text-muted" data-testid="findings-changed">{changed}</p>}
      {(model.rows.length > 0 || model.claimed.length > 0) && (
        <div className="flex flex-col gap-4" data-testid="findings-list">
          <section className="flex flex-col gap-2" data-testid="findings-needs">
            {sections.needs.length > 0 && (
              <>
                <h3 className="m-0 text-[12px] font-medium text-muted" data-testid="findings-needs-label">Needs you · {sections.needs.length}</h3>
                <div className="flex flex-col gap-3">{list(sections.needs)}</div>
              </>
            )}
            {/* What is left on Behaviour, where a seen failure shows it, with a link to each row; the line for nothing
                left only once nothing is, anywhere (shared/findings.ts noneLeftLine). */}
            {model.left.behaviour > 0 ? <LeftOnBehaviour task={task} left={model.left} under={sections.needs.length > 0} /> : sections.needs.length === 0 && (
              <p className="m-0 text-[13px] text-muted" data-testid="findings-needs-none">
                {noneLeftLine(model.left)}
                {!model.left.total && model.tally.comments > 0 && onComments && (
                  <>
                    {' '}
                    <Button variant="link" size="sm" className="text-[13px]" onClick={onComments} data-testid="findings-to-comments">
                      {toPost === 0 ? 'Your comments are up; their threads are on the Comments tab'
                        : `${toPost === 1 ? '1 comment' : `${toPost} comments`} still to post, each from the Comments tab`}
                    </Button>
                  </>
                )}
              </p>
            )}
          </section>
          {sections.comments.length > 0 && (
            <FoldedRows sec="comments" label={`Your comments · ${sections.comments.length}`} open={folds.has('comments')} onToggle={toggleFold}>
              <div className="flex flex-col gap-3">{list(sections.comments)}</div>
            </FoldedRows>
          )}
          {sections.dropped.length > 0 && (
            <FoldedRows sec="dropped" label={`Dropped · ${sections.dropped.length}`} open={folds.has('dropped')} onToggle={toggleFold}>
              <div className="flex flex-col gap-3">{list(sections.dropped)}</div>
            </FoldedRows>
          )}
        </div>
      )}
      {!listed && !model.claimed.length && (
        <p className="m-0 text-[13px] text-muted" data-testid="findings-none">{v.stage === 'reviewing' ? 'The reviews are still running. What they find lands here.' : 'Flow found nothing worth a comment. Anything you notice, add above.'}</p>
      )}
      {model.tidy.length > 0 && (
        <FoldedRows sec="tidy" label={`Tidy-ups · ${model.tidy.length}${tidyLeft ? ` · ${tidyLeft} to go` : ''}`} open={folds.has('tidy')} onToggle={toggleFold}>
          <div className="flex flex-col gap-3">{list(model.tidy, true)}</div>
        </FoldedRows>
      )}
      {/* What a newer review of the newer code no longer finds: off the list to decide, each saying why. */}
      {v.resolved.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="findings-resolved">
          <Fold open={resolvedOpen} onToggle={() => setResolvedOpen((x) => !x)} testid="findings-resolved-toggle">No longer found · {v.resolved.length}</Fold>
          {resolvedOpen && (
            <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-[10px] border border-border bg-surface p-0">
              {v.resolved.map((f) => (
                <li key={f.key} className="flex min-w-0 flex-col gap-0.5 px-4 py-2 text-[13px]" data-testid="finding-resolved">
                  <span className="min-w-0 text-muted [overflow-wrap:anywhere]">{displayTitle(f.title)}</span>
                  <span className="text-[12px] text-muted">{displayText(f.resolved)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  )
}

/**
 * Deciding a finding of the review (Comment on it, Drop it, Undo, a note), the same from the Findings tab and from a
 * broken row's pane on Behaviour (a finding a seen failure shows is decided there).
 */
function useFindingDecide(task: string, v: ReviewView, notes: boolean, onChanged: () => void, toast: Toast) {
  const { run } = useIntent(task, toast)
  // Every decision shows on its row the moment it is clicked (intent.ts): a finding of Flow's is laid over the card's
  // status decided (shared/deciding.ts triageDecided), so it folds and moves to its part and the counts drop in the
  // same frame; a failure puts it back, opened, saying why on the row with Try again.
  // `said`: the person's own note, given in the row as they decide (how the comment should read, why it is dropped).
  const decide = useCallback((r: FindingRow, choice: 'comment' | 'drop' | 'undecided', note = '', said = '') => {
    if (r.source === 'found') {
      // With a note, the decision and the note go together (`flow decide --said`), never one without the other.
      const withSaid = Boolean(said && notes && choice !== 'undecided')
      run('decide', withSaid ? { batch: [{ key: r.key, decision: choice, note, said }] } : { key: r.key, decision: choice, note }, {
        target: r.key, line: true, status: (x) => triageDecided(x, [{ key: r.key, decision: choice, ...(withSaid ? { said } : {}) }])
      })
    } else if (r.source === 'point' && r.choice && choice !== 'undecided') {
      const c = r.choice
      const chosen = choice === 'comment' ? 'Comment on it' : 'Drop it'
      const req = decisionRequest({ task, question: c.question, chosen, why: said, options: c.options, conversation: 'discuss', kind: 'process', subject: c.subject, covers: r.covers })
      // A comment on the walkthrough's point: noted at the line it is about, with what the person said it should say
      // (Flow drafts it with the others), and the answer recorded. The row shows it answered from the click (its
      // request's `decision`, rowState).
      run('record.decision', { decision: choice }, {
        target: r.key, line: true,
        via: async () => {
          if (choice === 'comment') {
            try {
              await flow().commentDraft(task, c.kind === 'raise' ? c.id : { quote: c.title, part: 'risk' }, said || null)
            } catch (e) {
              return { ok: false, error: String((e as Error)?.message ?? e) }
            }
          }
          if ('error' in req) return { ok: true }
          const res = await flow().recordDecision(req)
          onChanged()
          return res
        }
      })
    }
  }, [task, run, onChanged, notes])

  // The person's own note on a decision (Add a note): kept with it, only the note changes (`flow decide --said`).
  const saveNote = useCallback((r: Pick<FindingRow, 'key' | 'state'>, said: string) => {
    const decision = v.decisions.get(r.key)?.decision ?? v.followup.findings?.find((f) => f.key === r.key)?.decision ?? (r.state === 'drop' ? 'drop' : 'comment')
    run('decide', { batch: [{ key: r.key, decision, said }] }, { target: r.key, line: true, status: (x) => triageDecided(x, [{ key: r.key, decision, said }]) })
    return true
  }, [run, v])

  return { decide, saveNote }
}

/**
 * The findings the Behaviour page decides on its broken row (a seen failure shows them, `claimed_findings`): each as the
 * Findings tab has it, with Comment on it, Drop it and Ask, and the same decision code, in the row's pane. Decided, a
 * row folds where it is to its one line, saying what was decided, with Undo, and the next one still to decide opens
 * (renderer/src/decideFold.ts). Nothing for one the review does not have.
 */
export function FindingChoices({ s, v, model, keys, heading, toast, onChanged }: {
  s: TaskStatus
  v: ReviewView
  model: FindingsModel
  keys: string[]
  /** Over them, only when the review has one of them. */
  heading?: ReactNode
  toast: Toast
  onChanged: () => void
}) {
  const task = s.task!.name
  const editable = !cardEnded(s)
  const notes = editable && Boolean(v.triage.notes)
  const { decide, saveNote } = useFindingDecide(task, v, notes, onChanged, toast)
  const { forTarget } = useIntent(task)
  const [asking, setAsking] = useState<ReadonlySet<string>>(() => new Set())
  const rows = keys.map((k) => model.claimed.find((x) => x.key === k)).filter((r): r is FindingRow => Boolean(r))
  const root = useRef<HTMLDivElement>(null)
  const fold = useDecideFold(task, rows.map((r) => foldRow(r, forTarget)), { next: true, root })
  if (!rows.length) return null
  const ask = (key: string) => setAsking((a) => (a.has(key) ? new Set([...a].filter((k) => k !== key)) : new Set([...a, key])))
  return (
    <>
    {heading}
    {/* One list, as the Findings tab has it: one border round all of them and a line between each. */}
    <div ref={root} className="divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-surface">
      {rows.map((r) => (
        <div key={r.key} data-testid="pane-finding" data-key={r.key}>
          <Row task={task} r={r} v={v} editable={editable} mixed asking={asking.has(r.key)} open={fold.isOpen(r.key)} replies={s.threads?.[threadKey(r)]}
            canNote={notes && !r.carried && !r.comment?.posted} onNote={(said) => saveNote(r, said)} asksNote={notes && !r.carried}
            together={false} waits={commentsWait(v, model.left)} onToggle={() => fold.toggle(r.key)} onAsk={() => ask(r.key)}
            onDecide={(c, note, said) => decide(r, c, note, said)} />
        </div>
      ))}
    </div>
    </>
  )
}

/** What is left on Behaviour (shared/findings.ts Left): the findings a seen failure shows, each decided on its Doesn't
 * work row there, with a link to each row (its detail opens) and how many it waits on. `under`: below the rows still to
 * decide here. */
function LeftOnBehaviour({ task, left, under }: { task: string; left: Left; under: boolean }) {
  const { displayText } = useDisplay()
  const open = usePublished(task)?.open ?? null
  return (
    <div className="flex flex-col gap-1 text-[13px] text-muted" data-testid="findings-on-behaviour" data-count={left.behaviour}>
      <p className="m-0" data-testid="findings-on-behaviour-line">{behaviourLeftLine(left, under)}</p>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {left.rows.map((r) => (
          <li key={r.key} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <Button variant="link" size="sm" className="min-w-0 whitespace-normal text-left text-[13px] [overflow-wrap:anywhere]"
              onClick={() => open?.('behaviour', pageEntity(r.key))} data-testid="findings-behaviour-row" data-key={r.key}>{displayText(r.title)}</Button>
            <span className="text-[12px] text-needs" data-testid="findings-behaviour-left">{rowLeftLine(r.left)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The fold a row a link goes to is in; none for Needs you, which is always open. */
const foldFor = (sec: FindingSection | null): FindingSection[] => (sec && sec !== 'needs' ? [sec] : [])

/** Testids the e2e specs have long used for the tidy-ups' fold; the others are named after their part. */
const FOLD_TESTID: Record<Exclude<FindingSection, 'needs'>, { section: string; toggle: string }> = {
  comments: { section: 'findings-comments', toggle: 'findings-comments-toggle' },
  dropped: { section: 'findings-dropped', toggle: 'findings-dropped-toggle' },
  tidy: { section: 'tidy', toggle: 'tidy-toggle' }
}

/** A part of the list that is one line until opened. */
function FoldedRows({ sec, label, open, onToggle, children }: { sec: Exclude<FindingSection, 'needs'>; label: string; open: boolean; onToggle: (sec: FindingSection) => void; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" data-testid={FOLD_TESTID[sec].section}>
      <Fold open={open} onToggle={() => onToggle(sec)} testid={FOLD_TESTID[sec].toggle}>{label}</Fold>
      {open && children}
    </section>
  )
}

/** A row as it shows now: a walkthrough point's answer from the click (its request), before the record has it; a
 * finding of Flow's shows its decision from the click already (laid over the card's status, triageDecided). */
function shownRow(row: FindingRow, mine: IntentView | undefined): FindingRow {
  return row.source === 'point' && mine?.kind === 'record.decision' && mine.phase !== 'failed' && row.state === 'open'
    ? { ...row, state: mine.args.decision as FindingRow['state'] } : row
}

/** A row as the fold reads it (renderer/src/decideFold.ts): what it shows decided, from the click. */
function foldRow(r: FindingRow, forTarget: (key: string) => IntentView[]): FoldRow {
  const state = shownRow(r, forTarget(r.key).at(-1)).state
  return { key: r.key, decided: state === 'open' ? null : state }
}

/** A finding's thread: the one it had in triage (its key); a row of the walkthrough's or yours, its own. */
const threadKey = (r: FindingRow) => r.key

const STATE_LABEL: Record<FindingRow['state'], string> = { open: '', comment: 'Your comment', drop: 'Dropped' }

/** A row: open, what goes wrong and Comment on it or Drop it, each asking in the row for an optional note first;
 * decided, one line with Undo, and opened, the comment's words and where it is posted (Comments), or Posted with its
 * link. `mixed`: decided and undecided rows share its list (the tidy-ups), so a decided one says how. */
function Row({ task, r: row, v, editable, mixed, open, asking, replies, canNote, onNote, asksNote, together, waits, onComments, onToggle, onAsk, onDecide }: {
  task: string
  r: FindingRow
  v: ReviewView
  editable: boolean
  mixed: boolean
  open: boolean
  asking: boolean
  replies?: number
  /** Its decision takes a note of the person's own (the engine keeps them, and the row is Flow's, not posted). */
  canNote: boolean
  onNote: (said: string) => boolean
  /** Comment on it and Drop it ask for an optional note in the row before deciding. */
  asksNote: boolean
  /** Commented on with all the clear defects: it goes up with them once drafted. */
  together: boolean
  /** Findings are still to decide, so Flow drafts nothing yet (shared/findings.ts commentsWait). */
  waits: boolean
  /** Opens Comments, where the drafted comment is posted. */
  onComments?: () => void
  onToggle: () => void
  onAsk: () => void
  onDecide: (c: 'comment' | 'drop' | 'undecided', note?: string, said?: string) => void
}) {
  const { displayText, displayTitle } = useDisplay()
  const { run, forTarget } = useIntent(task)
  const mine = forTarget(row.key)
  const r = shownRow(row, mine.at(-1))
  const [editing, setEditing] = useState(false)
  const [noting, setNoting] = useState(false)
  // Comment on it or Drop it pressed: the row's line for a note, before anything is decided.
  const [choosing, setChoosing] = useState<'comment' | 'drop' | null>(null)
  const noted = r.state !== 'open' && canNote
  const go = (c: 'comment' | 'drop' | 'undecided', note?: string, said?: string) => onDecide(c, note, said)
  const choose = (c: 'comment' | 'drop') => (asksNote ? setChoosing(c) : go(c, c === 'comment' ? r.suggested : DROPPED))
  // Its thread's suggested answer, as a button under the reply (components/SuggestedChoice.tsx): the reason is the
  // person's note on it, as the row's own Comment on it and Drop it take one.
  const decideRef = useRef(onDecide)
  decideRef.current = onDecide
  const suggested = useMemo<ChooseHost | null>(() => (!editable ? null : {
    own: threadKey(r),
    targets: [{ key: threadKey(r), title: r.title, options: ['Comment on it', 'Drop it'], decided: r.state === 'comment' ? 'Comment on it' : r.state === 'drop' ? 'Drop it' : null }],
    task,
    record: (_t, option, reason) => {
      const c = option === 'Comment on it' ? 'comment' : 'drop'
      decideRef.current(c, c === 'comment' ? r.suggested : DROPPED, reason)
    }
  }), [editable, r, task])
  const likely = likelihoodWord(r.likelihood)
  // Flow's findings take Undo; yours and the walkthrough's points are kept as decided (the Comments tab holds one back).
  const undoable = r.source === 'found'
  const draftN = r.comment?.drafted ? v.drafts.find((d) => d.ids.some((id) => id === r.draftId))?.n ?? null : null
  // Before Flow has drafted it, the words it starts from change here; once drafted, on Comments, beside its Post.
  const canEdit = editable && !r.comment?.posted && !r.comment?.drafted && r.source === 'found'
  const places = useFindingPlaces(r, v)
  // Change from a conversation's "Recorded: …" (Chat.tsx Notes): the row opens where it is, with its Undo. Ask, from a
  // highlight in it or a notification of a reply: its thread, wherever the row is listed.
  const self = useRef<HTMLDivElement>(null)
  const reopen = useRef(() => {})
  reopen.current = () => void (open || onToggle())
  const ask = useRef(() => {})
  ask.current = () => void (asking || onAsk())
  useEffect(() => {
    const el = self.current
    const go = () => reopen.current()
    const asked = (e: Event) => (e.stopPropagation(), ask.current())
    el?.addEventListener('flow-change', go)
    el?.addEventListener('flow-ask', asked)
    return () => (el?.removeEventListener('flow-change', go), el?.removeEventListener('flow-ask', asked))
  }, [])
  // Its thread is in the row: where a notification of a reply in it opens.
  useAskedHere(asking ? rowAsk(task, threadKey(r), displayTitle(r.title)) : null, true)
  return (
    <div ref={self} className="group/row flex min-w-0 flex-col outline-none focus-visible:bg-hover data-[focused=true]:bg-hover data-[focused=true]:shadow-[inset_2px_0_0_var(--accent)]" data-testid="finding-row" data-entity={r.key}
      data-ask-row={r.key} data-state={r.state} data-source={r.source} data-round={r.round} data-changed={r.finding?.changed || undefined} tabIndex={0} data-intent-region="" {...places.row}>
      {/* In a narrow window the buttons go under the title rather than squeezing it to a letter a line. */}
      <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2 text-[13px]">
        <button type="button" onClick={onToggle} aria-expanded={open} data-testid="finding-open"
          className="flex min-w-0 flex-1 basis-48 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:underline">
          <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          {r.source === 'own' ? <Badge className="flex-none" data-testid="finding-yours">Yours</Badge> : <Severity s={r.severity ?? undefined} />}
          <span className={cn('min-w-0 flex-1', open ? '[overflow-wrap:anywhere]' : 'truncate', r.state !== 'open' && 'text-muted')} data-testid="finding-title">{displayTitle(r.title)}</span>
        </button>
        {/* What you attached to it, on the row: each opens full size. */}
        {r.point?.pictures && <Pictures task={task} pictures={r.point.pictures} small testid="finding-pictures" />}
        {likely && <span className="flex-none text-[12px] text-muted" data-testid="finding-likely">{likely}</span>}
        {r.unsure ? <NotChecked text={NOT_CONFIRMED} /> : r.finding && checkMark(r.finding) && <NotChecked text={checkMark(r.finding)!} />}
        {replies ? <span className="flex-none rounded-full bg-surface-2 px-2 text-[11px] font-medium leading-5 text-muted" data-testid="ask-replies">{repliesLine(replies)}</span> : null}
        {r.state !== 'open' ? (
          <>
            {(mixed || r.comment?.posted) && (
              <Badge tone={r.state === 'comment' ? 'running' : 'neutral'} className="flex-none" data-testid="finding-state">{r.comment?.posted ? 'Posted' : STATE_LABEL[r.state]}</Badge>
            )}
            {/* Decided in its own conversation: that conversation opens under the row, where it was settled. */}
            {r.inConversation && !asking && (
              <button type="button" className="flex-none text-[12px] text-muted underline-offset-2 hover:text-text hover:underline" onClick={onAsk}
                data-testid="finding-conversation">Decided in conversation</button>
            )}
            {editable && undoable && !r.comment?.posted && !r.carried && (
              <Button variant="ghost" size="sm" className="flex-none text-muted" onClick={() => go('undecided')}
                title="Back to Needs you" data-testid="finding-undo" data-intent="decide">Undo</Button>
            )}
          </>
        ) : editable && (
          <div className="flex flex-none items-center gap-1" data-testid="finding-act">
            <Button variant={choosing === 'comment' ? 'default' : 'outline'} size="sm"
              aria-expanded={asksNote ? choosing === 'comment' : undefined} onClick={() => (choosing === 'comment' ? setChoosing(null) : choose('comment'))} data-testid="finding-comment"
              data-intent={asksNote ? undefined : r.source === 'point' ? 'record.decision' : 'decide'}>Comment on it</Button>
            <Button variant={choosing === 'drop' ? 'outline' : 'ghost'} size="sm"
              aria-expanded={asksNote ? choosing === 'drop' : undefined} onClick={() => (choosing === 'drop' ? setChoosing(null) : choose('drop'))} data-testid="finding-drop"
              data-intent={asksNote ? undefined : r.source === 'point' ? 'record.decision' : 'decide'}>Drop it</Button>
          </div>
        )}
        {places.toggle}
        <Button variant="ghost" size="sm" onClick={onAsk} title="Ask about this (a)" data-testid="finding-ask"
          className={cn('flex-none', !asking && 'text-muted')}>{asking ? 'Close' : 'Ask'}</Button>
      </div>
      {places.list}
      {/* Comment on it or Drop it, before it is decided: anything the comment should say, or why it is dropped. */}
      {choosing && r.state === 'open' && (
        <div className="-mt-1 flex px-4 pb-2.5 pl-10">
          <ChooseNote key={choosing} choice={choosing} intent={r.source === 'point' ? 'record.decision' : 'decide'} onCancel={() => setChoosing(null)}
            onDecide={(said) => {
              go(choosing, choosing === 'comment' ? r.suggested : DROPPED, said)
              setChoosing(null)
            }} />
        </div>
      )}
      {/* A decision Flow did not save, or one that was not needed: why, with Try again. */}
      <IntentLine views={mine} testid="finding-line" className="-mt-1 px-4 pb-2.5 pl-10" />
      {/* The drop an earlier round made, standing for this one, with why. */}
      {r.carried && (
        <p className="m-0 -mt-1 px-4 pb-2 pl-10 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="finding-carried">{displayText(carriedLine(r.carried))}</p>
      )}
      {/* Your note on the decision, on the row as it is decided: Edit and Clear while it can change. */}
      {r.state !== 'open' && (noting ? (
        <div className="-mt-1 flex px-4 pb-2 pl-10">
          <NoteInput value={r.said ?? ''} placeholder={notePlaceholder(r.state)} autoFocus onCancel={() => setNoting(false)}
            onSave={(said) => void (onNote(said) && setNoting(false))} />
        </div>
      ) : r.said && (
        <div className="-mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 px-4 pb-2 pl-10 text-[12px] text-muted" data-testid="finding-note">
          <span className="min-w-0 [overflow-wrap:anywhere]">Your note: <span className="text-text" data-testid="finding-note-text">{displayText(r.said)}</span></span>
          {noted && (
            <span className="inline-flex flex-none items-center gap-1">
              <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setNoting(true)} data-testid="finding-note-edit">Edit</Button>
              <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => void onNote('')} data-testid="finding-note-clear" data-intent="decide">Clear</Button>
            </span>
          )}
        </div>
      ))}
      {r.state === 'drop' && open && noted && !r.said && !noting && (
        <div className="px-4 pb-2 pl-10" data-testid="finding-dropped">
          <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setNoting(true)} data-testid="finding-note-add">Add a note</Button>
        </div>
      )}
      {r.state === 'comment' && open && (
        <div className="flex min-w-0 flex-col gap-1.5 px-4 pb-3 pl-10" data-testid="finding-decided">
          {/* Its words as they go up (or went up): formatted as on Comments, never raw Markdown. */}
          {r.comment && !editing && (
            <blockquote className="m-0 min-w-0 border-l-2 border-border pl-2.5 text-[13px] text-text [overflow-wrap:anywhere] [&_p:last-child]:mb-0 [&_p]:my-1" data-testid="finding-your-comment">
              <Markdown text={r.comment.text} />
            </blockquote>
          )}
          {editing && r.comment && (
            <EditComment text={r.comment.text} onCancel={() => setEditing(false)} onKeep={(text) => {
              // The new words show at once: the drafted comment's, or the decision's own words before Flow drafts it.
              if (draftN != null) run('draft.edit', { n: draftN, body: text }, { target: `draft:${draftN}`, status: (x) => withDraftBody(x, draftN, text) })
              else onDecide('comment', text)
              setEditing(false)
            }} />
          )}
          {!editing && (
            <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted" data-testid="finding-comment-state"
              data-at={r.comment?.posted ? 'posted' : r.comment?.drafted ? 'drafted' : waits ? 'waits' : 'drafting'}>
              {r.comment?.posted ? (
                <>
                  <Badge tone="ready">Posted</Badge>
                  {r.comment.url && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => openGithub(r.comment!.url!)} data-testid="finding-comment-link">Open on GitHub</Button>}
                </>
              ) : r.comment?.drafted ? (
                // Posted from one place only: Comments, where each drafted comment has its Post.
                together ? <span>Drafted. It goes up with the other clear defects.</span> : (
                  <>
                    <span>Drafted, not posted yet.</span>
                    {onComments && <Button variant="link" size="sm" className="text-[12px]" onClick={onComments} data-testid="finding-to-post">Post it on Comments</Button>}
                  </>
                )
              ) : (
                <span>{waits ? (together ? 'Flow drafts it once every finding is decided; it goes up with the other clear defects.' : 'Flow drafts it once every finding is decided. You post it from Comments then.')
                  : together ? 'Flow is drafting it; it goes up with the other clear defects.' : 'Flow is drafting it. You post it from Comments once it is drafted.'}</span>
              )}
              {canEdit && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setEditing(true)} data-testid="finding-edit">Edit</Button>}
              {noted && !r.said && !noting && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setNoting(true)} data-testid="finding-note-add">Add a note</Button>}
            </div>
          )}
        </div>
      )}
      {open && <RowDetail task={task} r={r} />}
      {asking && (
        <div className="px-4 pb-4 pl-10">
          <div className="overflow-hidden rounded-lg border border-border [&_.convo]:h-auto [&_.convo]:min-h-0 [&_.convo:has([data-testid=turn])]:h-[300px]" data-testid="thread">
            <Chat task={task} session={`thread:${threadKey(r)}`} empty="" className="rounded-none border-0" compact autoFocus choose={suggested}
              suggestions={['Is this real?', 'Is it worth a comment?', 'What would you ask the author?', EXPLAIN_SIMPLY]} />
          </div>
        </div>
      )}
    </div>
  )
}

/** Where a finding is in the code, each place opening on GitHub, and a merged finding's other places (where the other
 * reviews found the same problem): behind the row's `</>` control, beside Ask. */
function useFindingPlaces(r: FindingRow, v: ReviewView) {
  const f = r.finding
  const onGithub = (link: string | null) => (link ? () => openGithub(link) : null)
  return useCodePlaces([
    { places: f?.file ? [{ path: f.file, line: f.line ?? null, open: onGithub(f.link ?? codeLink(v.pr, f.file, f.line)) }] : [], testid: 'finding-where' },
    { label: 'Also found at', places: (f ? otherPlaces(f) : []).map((p) => ({ path: p.file, line: p.line, open: onGithub(p.link ?? codeLink(v.pr, p.file, p.line)) })), testid: 'finding-also' }
  ], '-mt-1 px-4 pb-2.5 pl-10')
}

/** Opened: what goes wrong, then each part under a label of its own in a column beside it (who it hits, the failing
 * tests, why, the fix); each failing test a small card of what it expected and what it got. Raw lines behind Details;
 * where it is in the code is behind the row's `</>` control. */
function RowDetail({ task, r }: { task: string; r: FindingRow }) {
  const { displayText } = useDisplay()
  const [details, setDetails] = useState(false)
  const { run } = useIntent(task)
  // What you attached to a finding of your own.
  const mine = r.point?.pictures ?? []
  const f = r.finding
  const reasons = r.points.map((p) => [p.title, p.body || p.detail].filter(Boolean).join('. ')).filter(Boolean)
  // What this part of the product does, before what goes wrong: the one sentence a reader with no context lacks.
  const context = f?.context?.trim() || null
  const whatShown = Boolean(r.what) && !sameAsTitle(r.title, r.what)
  // The review's steps to reach it, when Who it hits says who and how often instead.
  const steps = stepsToReach(f)
  const raw = Boolean(f?.confirmation_evidence || steps || r.scenarios.some((x) => x.did) || r.point?.page)
  const parts = Boolean(r.who || r.scenarios.length || reasons.length || f?.fix)
  const restated = restatedBy({ choices: r.covers })
  return (
    <div className="flex min-w-0 flex-col gap-3.5 px-4 pb-4 pl-10 text-[13px]" data-testid="finding-detail">
      {f?.explained && <p className="m-0 text-[12px] text-muted" data-testid="finding-explained">{EXPLAINED_LINE}</p>}
      {(context || whatShown) && (
        <p className="m-0 leading-relaxed" data-testid="finding-what">
          {context && <span data-testid="finding-context">{displayText(context)}</span>}
          {context && whatShown && ' '}
          {whatShown && displayText(r.what ?? '')}
        </p>
      )}
      {/* The same problem in other words, folded here: this row's answer settles it too. */}
      {restated && <p className="m-0 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="finding-restated">{displayText(restated)}</p>}
      {parts && (
        <dl className="m-0 grid min-w-0 grid-cols-[96px_minmax(0,1fr)] gap-x-5 gap-y-3.5 border-t border-border pt-3.5 max-[640px]:grid-cols-1 max-[640px]:gap-y-1">
          {r.who && <Line label="Who it hits" testid="finding-who">{displayText(r.who)}</Line>}
          {r.scenarios.length > 0 && (
            <Line label={r.scenarios.length === 1 ? 'Failing test' : 'Failing tests'} testid="finding-tests">
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{r.scenarios.map((x) => <TestCard key={x.key} s={x} />)}</ul>
            </Line>
          )}
          {reasons.length > 0 && (
            <Line label="Why" testid="finding-reasons">
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{reasons.map((t, i) => <Clamped key={i} text={displayText(t)} />)}</ul>
            </Line>
          )}
          {f?.fix && <Line label="The fix" testid="finding-fix"><CodeText text={displayText(f.fix)} /></Line>}
        </dl>
      )}
      {r.point?.screenshot && (
        <OpenableImage src={fileUrl(task, `attachments/${r.point.screenshot.id}`, WRITTEN_ONCE)} alt={`Screenshot of ${r.point.page ?? 'the page'}`} testid="finding-screenshot"
          className="block max-h-56 max-w-full rounded-md border border-border object-contain" />
      )}
      {mine.length > 0 && (
        <div className="flex min-w-0 flex-col gap-1.5" data-testid="finding-detail-pictures" data-intent-region="">
          {/* Removable until its comment is posted: the models then read the finding without it. */}
          <Pictures task={task} pictures={mine} onRemove={picturesRemovable(r) ? (id) => void run('finding.picture.drop', { point: r.point!.id!, picture: id },
            { target: `picture:${id}`, status: (s) => withoutPicture(s, r.point!.id!, id) }) : undefined} />
          <p className="m-0 text-[12px] text-muted" data-testid="finding-pictures-note">
            {mine.length === 1 ? 'Flow reads this picture with your words.' : 'Flow reads these pictures with your words.'} {picturesNotPosted(mine.length, Boolean(r.comment?.posted))}
          </p>
        </div>
      )}
      {raw && (
        <div>
          <Fold open={details} onToggle={() => setDetails((x) => !x)} testid="finding-details">Details</Fold>
          {details && (
            <div className="mt-1.5 flex flex-col items-start gap-1.5 pl-4 text-[12px] text-muted" data-testid="finding-raw">
              {steps && <p className="m-0" data-testid="finding-steps">To reach it: {displayText(steps)}</p>}
              {r.scenarios.filter((x) => x.did).map((x) => <code key={x.key} className="font-mono text-[11px] [overflow-wrap:anywhere]">{x.id}: {x.did}</code>)}
              {f?.confirmation_evidence && <p className="m-0">{displayText(f.confirmation_evidence)}</p>}
              {r.point?.page && <p className="m-0">On {r.point.page}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** A label in the left column, its text beside it (above it, when narrow). */
function Line({ label, testid, children }: { label: string; testid: string; children: ReactNode }) {
  return (
    <div className="contents" data-testid={testid}>
      <dt className="pt-px text-[12px] leading-5 font-medium text-muted">{label}</dt>
      <dd className="m-0 min-w-0 leading-relaxed max-[640px]:mb-2">{children}</dd>
    </div>
  )
}

/** A failing test: its name, then what it expected and what it got, two lines each until clicked. */
function TestCard({ s }: { s: FindingScenario }) {
  const { displayText } = useDisplay()
  const [all, setAll] = useState(false)
  const p = scenarioParts(s)
  const long = p.expected.length + p.got.length > 160
  return (
    <li className="min-w-0 rounded-md border border-border px-3 py-2" data-testid="finding-test">
      <div className="flex min-w-0 items-start gap-2">
        <X className="mt-[3px] size-3.5 flex-none text-failed" strokeWidth={2.5} aria-label="Failed" />
        <span className="min-w-0 font-medium">{displayText(p.name)}</span>
      </div>
      {(p.expected || p.got) && (
        <dl className="m-0 mt-1 grid min-w-0 grid-cols-[64px_minmax(0,1fr)] gap-x-2 gap-y-0.5 pl-[22px] text-[12px] leading-[18px]">
          {p.expected && <><dt className="text-muted">Expected</dt><dd className={cn('m-0 min-w-0', !all && 'line-clamp-2')}>{displayText(p.expected)}</dd></>}
          {p.got && <><dt className="text-muted">Got</dt><dd className={cn('m-0 min-w-0', !all && 'line-clamp-2')} data-testid="finding-test-got">{displayText(p.got)}</dd></>}
        </dl>
      )}
      {long && (
        <Button variant="link" size="sm" className="mt-0.5 ml-[22px] text-[12px] text-muted" onClick={() => setAll((x) => !x)} aria-expanded={all}>
          {all ? 'Less' : 'More'}
        </Button>
      )}
    </li>
  )
}

/** A long paragraph shows three lines until More. */
function Clamped({ text }: { text: string }) {
  const [all, setAll] = useState(false)
  const long = text.length > 240
  return (
    <li className="min-w-0">
      <span className={cn(long && !all && 'line-clamp-3')}>{text}</span>
      {long && (
        <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Less' : 'More'}</Button>
      )}
    </li>
  )
}

/** What the note box asks for: how the comment should read, or why it was dropped. */
const notePlaceholder = (state: FindingRow['state']) =>
  state === 'drop' ? 'Add a note: why you dropped it (optional)' : 'Add a note: how the comment should read (optional)'

/** Your note on a decision, in a line: Enter keeps it, Escape leaves it as it was; an empty one clears it. */
function NoteInput({ value, placeholder, autoFocus, onSave, onCancel }: {
  value: string
  placeholder: string
  autoFocus?: boolean
  /** Shown at once. */
  onSave: (said: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(value)
  const changed = text.trim() !== value.trim()
  const save = () => changed && onSave(text.trim())
  return (
    <form className="flex min-w-0 flex-1 basis-56 items-center gap-1.5" data-testid="finding-note-form" onSubmit={(e) => (e.preventDefault(), save())}>
      <input value={text} onChange={(e) => setText(e.target.value)} autoFocus={autoFocus} maxLength={500}
        aria-label="Your note on the decision" placeholder={placeholder} data-testid="finding-note-input"
        onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onCancel())}
        className="h-7 w-full min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 text-[12px] text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
      {changed && <Button type="submit" variant="outline" size="sm" kbd="↵" data-testid="finding-note-save" data-intent="decide">{text.trim() ? 'Keep' : 'Clear'}</Button>}
    </form>
  )
}

/** What Drop it records as the reason when the person gives none (the engine's default from the app). */
const DROPPED = 'dropped in the app'

/** Comment on it or Drop it, pressed: a line in the row for an optional note, then Comment (or Drop). Enter decides,
 * with or without a note; Escape, or Cancel, leaves the row as it was, nothing decided. */
function ChooseNote({ choice, intent, onDecide, onCancel }: {
  choice: 'comment' | 'drop'
  /** The request it sends (data-intent). */
  intent: string
  onDecide: (said: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState('')
  return (
    <form className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5" data-testid="finding-choose" data-choice={choice}
      onSubmit={(e) => (e.preventDefault(), onDecide(text.trim()))}>
      <input value={text} onChange={(e) => setText(e.target.value)} autoFocus maxLength={500}
        aria-label={choice === 'comment' ? 'Anything the comment should say' : 'Why drop it'}
        placeholder={choice === 'comment' ? 'Anything the comment should say? (optional)' : 'Why drop it? (optional)'} data-testid="finding-choose-note"
        onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onCancel())}
        className="h-7 min-w-0 flex-1 basis-56 rounded-md border border-border bg-bg px-2.5 text-[12px] text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
      <Button type="submit" variant={choice === 'comment' ? 'default' : 'outline'} size="sm" kbd="↵" data-testid="finding-choose-go" data-intent={intent}>
        {choice === 'comment' ? 'Comment' : 'Drop'}
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel} data-testid="finding-choose-cancel">Cancel</Button>
    </form>
  )
}

function EditComment({ text, onKeep, onCancel }: { text: string; onKeep: (text: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(text)
  const keep = () => value.trim() && onKeep(value.trim())
  return (
    <div className="flex flex-col gap-2" data-testid="finding-editing">
      <textarea value={value} onChange={(e) => setValue(e.target.value)} rows={4} autoFocus aria-label="Your comment" data-testid="finding-edit-text"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), keep())
          if (e.key === 'Escape') (e.preventDefault(), onCancel())
        }}
        className="resize-y rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
      <div className="flex items-center gap-2">
        <Button variant="default" size="sm" disabled={!value.trim()} title={value.trim() ? undefined : 'Write the comment first'} onClick={keep} kbd="⌘↵" data-testid="finding-keep">Keep</Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/** A drafted comment's new words, as the row shows them the moment Keep is pressed. */
function withDraftBody(s: TaskStatus, n: number, body: string): TaskStatus {
  const c = s.comments
  return c ? { ...s, comments: { ...c, drafts: (c.drafts ?? []).map((d) => (d.n === n ? { ...d, body } : d)) } } : s
}

/** Something you noticed, in a line: it joins the list as Yours, and Flow drafts the comment with the others. Pictures
 * of what you saw go with it (pasted, dropped, or picked: the chat's own attachments, attach.ts useAttachments): every
 * model that reads the finding gets them, and none is posted. */
export function AddFinding({ task, toast, onAdded }: { task: string; toast: Toast; onAdded: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // Add pressed while a picture still uploads: the finding goes once it is in.
  const [waiting, setWaiting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [viewing, setViewing] = useState<{ src: string; name: string } | null>(null)
  const box = useRef<HTMLInputElement>(null)
  const upload = useCallback<Upload>((file) => flow().upload(task, file), [task])
  const { files, setFiles, add, remove, removeLast } = useAttachments(upload, [], FINDING_PICTURES)
  const uploading = files.some((f) => f.state === 'uploading')
  const held = blocked(files, 'add the finding', files.length === 1 ? 'the picture' : 'the pictures')
  // ⌘K's Add a finding, and the Next panel's, put the cursor here.
  useEffect(() => {
    const focus = () => box.current?.focus()
    window.addEventListener('flow-add-finding', focus)
    return () => window.removeEventListener('flow-add-finding', focus)
  }, [])
  const attach = (list: File[]) => {
    add(list)
    box.current?.focus()
  }
  const send = async () => {
    setBusy(true)
    const res = await flow().ownFinding(task, ownFindingOf(text, sentOf(files).map((f) => f.id)))
    setBusy(false)
    if (!res.ok) return toast(couldnt('add the finding', res.error))
    setText('')
    setFiles([])
    onAdded()
  }
  const submit = () => {
    if (!text.trim() || busy) return
    // An upload still running: the click is taken, and the finding goes when it is in. A picture that was not taken
    // says why under the box, with what to do.
    if (uploading) return setWaiting(true)
    if (!held) void send()
  }
  const going = useRef(send)
  going.current = send
  useEffect(() => {
    if (!waiting || uploading) return
    setWaiting(false)
    if (!files.some((f) => f.state === 'failed')) void going.current()
  }, [waiting, uploading, files])
  return (
    <form className={cn('relative flex min-w-0 flex-col gap-1.5 rounded-md', dragging && 'ring-2 ring-ring/60')} data-testid="add-finding"
      onSubmit={(e) => (e.preventDefault(), submit())}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(false)
        if (e.dataTransfer.files.length) attach([...e.dataTransfer.files])
      }}>
      <div className="flex min-w-0 items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Plus className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
          <input ref={box} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} data-testid="add-finding-text"
            aria-label="Add a finding" placeholder="Add a finding: something you noticed, in a line (a file:line if you know it)"
            onPaste={(e) => {
              const pasted = pastedFiles(e)
              if (pasted.length) (e.preventDefault(), attach(pasted))
            }}
            onKeyDown={(e) => e.key === 'Backspace' && !text && files.length > 0 && removeLast()}
            className="h-8 w-full rounded-md border border-border bg-surface pr-2.5 pl-8 text-[13px] text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
        </div>
        <PromptInputAddFiles onFiles={attach} pictures testid="add-finding-file" />
        <Button type="submit" variant="outline" loading={busy || waiting} disabled={!text.trim()} data-testid="add-finding-go">Add</Button>
      </div>
      <PromptInputAttachments files={files} onRemove={remove} onOpen={(f) => f.preview && setViewing({ src: f.preview, name: f.name })} className="" />
      {(waiting || held) && (
        <p className={cn('m-0 flex min-w-0 flex-wrap items-center gap-x-2 text-[12px]', !uploading && held ? 'text-failed' : 'text-muted')} data-testid="add-finding-note">
          <span className="min-w-0">{waiting ? `Adding it once ${files.length === 1 ? 'the picture is' : 'the pictures are'} uploaded…` : held}</span>
          {waiting && <Button type="button" variant="link" size="sm" className="text-[12px]" onClick={() => setWaiting(false)} data-testid="add-finding-wait-cancel">Cancel</Button>}
        </p>
      )}
      {files.length > 0 && !waiting && !held && (
        <p className="m-0 text-[12px] text-muted" data-testid="add-finding-pictures-note">
          {files.length === 1 ? 'Flow reads the picture with your words.' : 'Flow reads the pictures with your words.'} {picturesNotPosted(files.length)}
        </p>
      )}
      {dragging && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-bg/85 text-[13px] text-text">Drop to attach</div>
      )}
      {viewing && <MediaViewer zoom={{ src: viewing.src, caption: viewing.name }} onClose={() => setViewing(null)} />}
    </form>
  )
}
