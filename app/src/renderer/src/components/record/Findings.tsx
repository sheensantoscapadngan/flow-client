// A review card's Findings tab (design.md section 32): what Flow found and what you found, one row per problem, each
// ending as your comment on the PR or dropped. A row shows what goes wrong and who it hits; opened, the failing tests
// that show it in plain words and the walkthrough's reasoning, with the raw test lines and the code behind Details.
// Comment on it takes effect at once with Flow's suggested words (Edit changes them, Undo takes it back); Drop it the
// same. Nothing is decided by default; "Comment on all N clear defects" is one explicit click, with Undo. Add a finding
// takes your own, in a line, and Flow drafts the comment with the others. The list is in parts (shared/findings.ts
// findingSections): Needs you first and open; Your comments, Dropped and the tidy-ups each a fold, so a decided row
// leaves the list you are going through. A review goes in rounds (design.md section 31): once anything is past your
// first review (a case you added that fails after you posted, a follow-up round's own findings), each part is in rounds,
// the newest first ("Round 2 · 5 new"), every row decided the same way at once, without waiting for the author.
import { ChevronRight, MessageSquarePlus, Plus, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { behaviourModel, changeChoices, matchChoices, type ChangeChoice, type ChoiceMatches } from '../../../../shared/behaviour'
import { displayText, displayTitle } from '../../../../shared/display'
import { couldnt } from '../../../../shared/errors'
import { byRound, carriedLine, clearDefects, findingSections, findingsModel, hasRounds, likelihoodWord, nextOpen, otherPlaces, ownFindingOf, sameAsTitle, scenarioParts, sectionOf, stepsToReach, tallyLine, type FindingRow, type FindingSection, type FindingsModel } from '../../../../shared/findings'
import { decisionRequest, EXPLAIN_SIMPLY, repliesLine, type CardRecord } from '../../../../shared/record'
import { codeLink, type ReviewView } from '../../../../shared/review'
import type { FindingScenario, TaskStatus } from '../../../../shared/types'
import { checkMark, EXPLAINED_LINE, NOT_CONFIRMED } from '../../../../shared/verified'
import { fileUrl, flow } from '../../api'
import type { Toast } from '../../starting'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { useWalkthrough } from '../behaviour/Behaviour'
import { useFocus } from './Decisions'
import { Chat } from '../Chat'
import { cardEnded } from '../Done'
import { CodeText, FileChip, Fold, Severity } from '../panels'
import { NotChecked } from '../NotChecked'
import { openGithub } from '../PrChip'
import { useRowKeys } from './Ask'
import { peekFocus, setFocus as focusEntity, watchFocus } from './store'

/** The answer the record holds for a walkthrough choice: under its risk's key, or in its words (shared/behaviour.ts
 * matchChoices), so a later pass that rewords the walkthrough's risks leaves them answered. */
const answerOf = (m: ChoiceMatches | null, c: ChangeChoice) => {
  const s = m?.of.get(c.id)
  return s?.state === 'answered' ? s.earlier.chosen : null
}

/** The review's findings as rows (shared/findings.ts), for the tab, its count and the Next panel. */
export function useFindings(task: string, s: TaskStatus | null | undefined, v: ReviewView | null, record: CardRecord | null): FindingsModel | null {
  const { w } = useWalkthrough(task, 'review', s ?? ({} as TaskStatus), Boolean(s))
  const ended = s ? cardEnded(s) : true
  const choices = useMemo(() => (w && !ended ? changeChoices(behaviourModel(w, null), 'review') : []), [w, ended])
  const matches = useMemo(() => (record ? matchChoices(choices, record.decisions, record.choices) : null), [choices, record])
  const points = s?.discuss?.points
  return useMemo(() => (v ? findingsModel({ v, points, choices, answered: (c) => answerOf(matches, c), under: matches?.under }) : null), [v, points, choices, matches])
}

/** The first row still to decide: where Go through findings goes. */
export const firstOpen = (m: FindingsModel | null) => [...(m?.rows ?? []), ...(m?.tidy ?? [])].find((r) => r.state === 'open')?.key ?? null

export function Findings({ s, v, model, record, toast, onChanged, onComments }: {
  s: TaskStatus
  v: ReviewView
  model: FindingsModel
  record: CardRecord | null
  toast: Toast
  onChanged: () => void
  /** Opens the Comments tab, when the card has it: where your comments are once nothing needs you. */
  onComments?: () => void
}) {
  const task = s.task!.name
  // Decided at any step once Flow's review is in: what comes after your review is up is decided at once, without
  // waiting for the author (a posted comment keeps its decision).
  const editable = !cardEnded(s) && v.stage !== 'reviewing'
  // An older Flow (on another machine) does not keep a note on a decision: no Add a note there.
  const notes = editable && Boolean(v.triage.notes)
  // The row just commented on or dropped, for the line that offers a note on it.
  const [just, setJust] = useState<{ key: string; choice: 'comment' | 'drop'; title: string } | null>(null)
  const rounds = hasRounds(model)
  // The row open now: the first one not decided, until the person opens or closes another (Go through findings sends
  // it to the first one again).
  const [open, setOpen] = useState<string | null>(() => peekFocus(task) ?? firstOpen(model))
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
    if (id) (setOpen(id), unfold(sectionOf(modelRef.current, id)))
  }), [task])
  const root = useFocus(task)
  useRowKeys(root, (id) => setAsking((a) => (a === id ? a : id)))

  const decide = useCallback(async (r: FindingRow, choice: 'comment' | 'drop' | 'undecided', note = '') => {
    if (r.source === 'found') {
      const res = await flow().decide(task, r.key, choice, note)
      if (!res.ok) return toast(couldnt(choice === 'undecided' ? 'undo it' : 'save the decision', res.error))
      // The one-click path stays one click: the row moves on at once, and a line to add a note waits at the top.
      setJust(choice === 'undecided' || !notes || r.carried ? null : { key: r.key, choice, title: r.title })
    } else if (r.source === 'point' && r.choice) {
      const c = r.choice
      if (choice === 'comment') {
        // A comment on the walkthrough's point: noted at the line it is about; Flow drafts it with the others.
        try {
          await flow().commentDraft(task, c.kind === 'raise' ? c.id : { quote: c.title, part: 'risk' }, null)
        } catch (e) {
          return toast(couldnt('add the comment', e))
        }
      }
      if (choice !== 'undecided') {
        const req = decisionRequest({ task, question: c.question, chosen: choice === 'comment' ? 'Comment on it' : 'Drop it', why: '', options: c.options, conversation: 'discuss', kind: 'process', subject: c.subject })
        if (!('error' in req)) {
          const res = await flow().recordDecision(req)
          if (!res.ok) toast(couldnt('record that', res.error))
        }
      }
    }
    onChanged()
  }, [task, toast, onChanged, notes])

  // The person's own note on a decision (Add a note): kept with it, only the note changes (`flow decide --said`).
  const saveNote = useCallback(async (r: Pick<FindingRow, 'key' | 'state'>, said: string) => {
    const decision = v.decisions.get(r.key)?.decision ?? v.followup.findings?.find((f) => f.key === r.key)?.decision ?? (r.state === 'drop' ? 'drop' : 'comment')
    const res = await flow().decideBatch(task, [{ key: r.key, decision, said }])
    if (!res.ok) return (toast(couldnt('save the note', res.error)), false)
    onChanged()
    return true
  }, [task, v, toast, onChanged])

  // Where to land once a decision shows: a row decided leaves Needs you, and the next one not decided opens in its
  // place and takes the keyboard (going through the list is one click per row, the page left where it is); a row
  // undone is back in Needs you, opened and marked there. Waits for the row to move, so nothing shifts twice.
  const landing = useRef<{ key: string; until: 'decided' | 'open'; go: string | null } | null>(null)
  useLayoutEffect(() => {
    const l = landing.current
    const r = l && [...model.rows, ...model.tidy].find((x) => x.key === l.key)
    if (!l || !r || (l.until === 'open') !== (r.state === 'open')) return
    landing.current = null
    if (l.until === 'open') return focusEntity(task, r.key)
    setOpen(l.go)
    const el = l.go ? root.current?.querySelector<HTMLElement>(`[data-entity="${CSS.escape(l.go)}"]`) : null
    if (!el) return
    el.focus({ preventScroll: true })
    el.firstElementChild?.scrollIntoView({ block: 'nearest' })
  }, [model, task, root])

  const clear = clearDefects(model)
  const [bulk, setBulk] = useState<{ keys: string[]; busy: boolean } | null>(null)
  const commentAll = async () => {
    const items = clear.map((r) => ({ key: r.key, decision: 'comment' as const, note: r.suggested }))
    setBulk({ keys: items.map((i) => i.key), busy: true })
    setJust(null)
    const res = await flow().decideBatch(task, items)
    if (!res.ok) (toast(couldnt('comment on them', res.error)), setBulk(null))
    else setBulk({ keys: items.map((i) => i.key), busy: false })
    onChanged()
  }
  const undoAll = async () => {
    if (!bulk) return
    setBulk({ ...bulk, busy: true })
    const res = await flow().decideBatch(task, bulk.keys.map((key) => ({ key, decision: 'undecided' as const })))
    if (!res.ok) toast(couldnt('undo it', res.error))
    setBulk(null)
    onChanged()
  }

  const tally = tallyLine(model.tally)
  const sections = findingSections(model)
  // Gone once it is taken back (Undo) or no longer on the list.
  const justRow = just ? [...model.rows, ...model.tidy].find((r) => r.key === just.key && r.state !== 'open') ?? null : null
  const tidyLeft = model.tidy.filter((r) => r.state === 'open').length
  const row = (mixed: boolean) => (r: FindingRow) => (
    <Row key={r.key} task={task} r={r} v={v} editable={editable} mixed={mixed} open={open === r.key} asking={asking === r.key} replies={s.threads?.[threadKey(r)]}
      canNote={notes && r.source === 'found' && !r.carried && !r.comment?.posted} onNote={(said) => saveNote(r, said)}
      onToggle={() => setOpen((o) => (o === r.key ? null : r.key))} onAsk={() => setAsking((a) => (a === r.key ? null : r.key))}
      onDecide={async (c, note) => {
        landing.current = c === 'undecided' ? { key: r.key, until: 'open', go: null } : r.state === 'open' ? { key: r.key, until: 'decided', go: nextOpen(model, r.key)?.key ?? null } : null
        await decide(r, c, note)
      }} toast={toast} onChanged={onChanged} />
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
    <div ref={root} className="flex flex-col gap-4" data-testid="findings">
      {/* A finding of your own is your comment already: Your comments opens, so it is seen landing. */}
      {editable && <AddFinding task={task} toast={toast} onAdded={() => (unfold('comments'), onChanged())} />}
      {(tally || (editable && clear.length > 1) || bulk) && (
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-2">
          {tally && <span className="min-w-0 flex-1 text-[13px] text-muted" data-testid="findings-tally">{tally}</span>}
          {!tally && <span className="flex-1" />}
          {bulk && !bulk.busy ? (
            <span className="inline-flex items-center gap-2 text-[12px] text-muted" data-testid="comment-all-done">
              Commented on {bulk.keys.length}
              <Button variant="ghost" size="sm" onClick={() => void undoAll()} data-testid="comment-all-undo">Undo</Button>
            </span>
          ) : editable && clear.length > 1 && (
            <Button variant="outline" size="sm" loading={bulk?.busy} onClick={() => void commentAll()} data-testid="comment-all"
              title="Each gets Flow's suggested comment, which you can edit">
              <MessageSquarePlus />Comment on all {clear.length} clear defects
            </Button>
          )}
        </div>
      )}
      {model.rows.length > 0 && (
        <div className="flex flex-col gap-4" data-testid="findings-list">
          <section className="flex flex-col gap-2" data-testid="findings-needs">
            {justRow && just && (
              <NoteStrip key={just.key} choice={just.choice} title={justRow.title} said={justRow.said}
                onSave={async (said) => (await saveNote(justRow, said)) && setJust(null)} onClose={() => setJust(null)} />
            )}
            {sections.needs.length > 0 ? (
              <>
                <h3 className="m-0 text-[12px] font-medium text-muted" data-testid="findings-needs-label">Needs you · {sections.needs.length}</h3>
                <div className="flex flex-col gap-3">{list(sections.needs)}</div>
              </>
            ) : (
              <p className="m-0 text-[13px] text-muted" data-testid="findings-needs-none">
                {tidyLeft ? 'Only the tidy-ups below are left.' : 'All decided.'}
                {!tidyLeft && model.tally.comments > 0 && onComments && (
                  <>
                    {' '}
                    <Button variant="link" size="sm" className="text-[13px]" onClick={onComments} data-testid="findings-to-comments">
                      Your {model.tally.comments === 1 ? 'comment is' : `${model.tally.comments} comments are`} on the Comments tab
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
      {!model.rows.length && !model.tidy.length && (
        <p className="m-0 text-[13px] text-muted" data-testid="findings-none">{v.stage === 'reviewing' ? 'The reviews are still running. What they find lands here.' : 'Flow found nothing worth a comment. Anything you notice, add above.'}</p>
      )}
      {model.tidy.length > 0 && (
        <FoldedRows sec="tidy" label={`Tidy-ups · ${model.tidy.length}${tidyLeft ? ` · ${tidyLeft} to go` : ''}`} open={folds.has('tidy')} onToggle={toggleFold}>
          <div className="flex flex-col gap-3">{list(model.tidy, true)}</div>
        </FoldedRows>
      )}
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

/** A finding's thread: the one it had in triage (its key); a row of the walkthrough's or yours, its own. */
const threadKey = (r: FindingRow) => r.key

const STATE_LABEL: Record<FindingRow['state'], string> = { open: '', comment: 'Your comment', drop: 'Dropped' }

/** A row: open, what goes wrong and Comment on it or Drop it; decided, one line with Undo, and opened, the comment
 * that goes up with Edit. `mixed`: decided and undecided rows share its list (the tidy-ups), so a decided one says how. */
function Row({ task, r, v, editable, mixed, open, asking, replies, canNote, onNote, onToggle, onAsk, onDecide, toast, onChanged }: {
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
  onNote: (said: string) => Promise<boolean>
  onToggle: () => void
  onAsk: () => void
  onDecide: (c: 'comment' | 'drop' | 'undecided', note?: string) => Promise<void>
  toast: Toast
  onChanged: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [noting, setNoting] = useState(false)
  const noted = r.state !== 'open' && canNote
  const go = async (c: 'comment' | 'drop' | 'undecided', note?: string) => {
    setBusy(c)
    await onDecide(c, note)
    setBusy(null)
  }
  const likely = likelihoodWord(r.likelihood)
  // Flow's findings take Undo; yours and the walkthrough's points are kept as decided (the Comments tab holds one back).
  const undoable = r.source === 'found'
  const draftN = r.comment?.drafted ? v.drafts.find((d) => d.ids.some((id) => id === r.draftId))?.n ?? null : null
  const canEdit = editable && !r.comment?.posted && (r.source === 'found' || draftN != null)
  return (
    <div className="group/row flex min-w-0 flex-col outline-none focus-visible:bg-hover data-[focused=true]:bg-hover data-[focused=true]:shadow-[inset_2px_0_0_var(--accent)]" data-testid="finding-row" data-entity={r.key}
      data-ask-row={r.key} data-state={r.state} data-source={r.source} data-round={r.round} tabIndex={0}>
      {/* In a narrow window the buttons go under the title rather than squeezing it to a letter a line. */}
      <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-2 text-[13px]">
        <button type="button" onClick={onToggle} aria-expanded={open} data-testid="finding-open"
          className="flex min-w-0 flex-1 basis-48 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:underline">
          <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          {r.source === 'own' ? <Badge className="flex-none" data-testid="finding-yours">Yours</Badge> : <Severity s={r.severity ?? undefined} />}
          <span className={cn('min-w-0 flex-1', open ? '[overflow-wrap:anywhere]' : 'truncate', r.state !== 'open' && 'text-muted')} data-testid="finding-title">{displayTitle(r.title)}</span>
        </button>
        {likely && <span className="flex-none text-[12px] text-muted" data-testid="finding-likely">{likely}</span>}
        {r.unsure ? <NotChecked text={NOT_CONFIRMED} /> : r.finding && checkMark(r.finding) && <NotChecked text={checkMark(r.finding)!} />}
        {replies ? <span className="flex-none rounded-full bg-surface-2 px-2 text-[11px] font-medium leading-5 text-muted" data-testid="ask-replies">{repliesLine(replies)}</span> : null}
        {r.state !== 'open' ? (
          <>
            {(mixed || r.comment?.posted) && (
              <Badge tone={r.state === 'comment' ? 'running' : 'neutral'} className="flex-none" data-testid="finding-state">{r.comment?.posted ? 'Posted' : STATE_LABEL[r.state]}</Badge>
            )}
            {editable && undoable && !r.comment?.posted && !r.carried && (
              <Button variant="ghost" size="sm" className="flex-none text-muted" disabled={busy !== null} loading={busy === 'undecided'} onClick={() => void go('undecided')}
                title="Back to Needs you" data-testid="finding-undo">Undo</Button>
            )}
          </>
        ) : editable && (
          <div className="flex flex-none items-center gap-1" data-testid="finding-act">
            <Button variant="outline" size="sm" loading={busy === 'comment'} disabled={busy !== null} onClick={() => void go('comment', r.suggested)} data-testid="finding-comment">Comment on it</Button>
            <Button variant="ghost" size="sm" loading={busy === 'drop'} disabled={busy !== null} onClick={() => void go('drop', 'dropped in the app')} data-testid="finding-drop">Drop it</Button>
          </div>
        )}
        <Button variant="ghost" size="sm" onClick={onAsk} title="Ask about this (a)" data-testid="finding-ask"
          className={cn('flex-none', !asking && 'text-muted')}>{asking ? 'Close' : 'Ask'}</Button>
      </div>
      {/* The drop an earlier round made, standing for this one, with why. */}
      {r.carried && (
        <p className="m-0 -mt-1 px-4 pb-2 pl-10 text-[12px] text-muted [overflow-wrap:anywhere]" data-testid="finding-carried">{displayText(carriedLine(r.carried))}</p>
      )}
      {/* Your note on the decision, on the row as it is decided: Edit and Clear while it can change. */}
      {r.state !== 'open' && (noting ? (
        <div className="-mt-1 flex px-4 pb-2 pl-10">
          <NoteInput value={r.said ?? ''} placeholder={notePlaceholder(r.state)} autoFocus onCancel={() => setNoting(false)}
            onSave={async (said) => void ((await onNote(said)) && setNoting(false))} />
        </div>
      ) : r.said && (
        <div className="-mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 px-4 pb-2 pl-10 text-[12px] text-muted" data-testid="finding-note">
          <span className="min-w-0 [overflow-wrap:anywhere]">Your note: <span className="text-text" data-testid="finding-note-text">{displayText(r.said)}</span></span>
          {noted && (
            <span className="inline-flex flex-none items-center gap-1">
              <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setNoting(true)} data-testid="finding-note-edit">Edit</Button>
              <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => void onNote('')} data-testid="finding-note-clear">Clear</Button>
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
          {r.comment && !editing && (
            <blockquote className="m-0 border-l-2 border-border pl-2.5 text-[13px] whitespace-pre-wrap text-text" data-testid="finding-your-comment">
              {displayText(r.comment.text)}
            </blockquote>
          )}
          {editing && r.comment && (
            <EditComment text={r.comment.text} onCancel={() => setEditing(false)} onKeep={async (text) => {
              if (draftN != null) {
                const res = await flow().editDraft(task, draftN, text)
                if (!res.ok) return void toast(couldnt('save the comment', res.error))
                onChanged()
              } else await onDecide('comment', text)
              setEditing(false)
            }} />
          )}
          {!editing && (!r.comment?.posted || canEdit) && (
            <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-muted">
              {!r.comment?.posted && <span>{r.comment?.drafted ? 'Drafted. It goes up when you post your review.' : r.source === 'found' ? 'Flow drafts it with your other comments.' : 'Flow drafts it with your other comments; you read them all before anything goes up.'}</span>}
              {canEdit && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setEditing(true)} data-testid="finding-edit">Edit</Button>}
              {noted && !r.said && !noting && <Button variant="link" size="sm" className="text-[12px] text-muted" onClick={() => setNoting(true)} data-testid="finding-note-add">Add a note</Button>}
            </div>
          )}
        </div>
      )}
      {open && <RowDetail task={task} r={r} v={v} />}
      {asking && (
        <div className="px-4 pb-4 pl-10">
          <div className="overflow-hidden rounded-lg border border-border [&_.convo]:h-auto [&_.convo]:min-h-0 [&_.convo:has([data-testid=turn])]:h-[300px]" data-testid="thread">
            <Chat task={task} session={`thread:${threadKey(r)}`} empty="" className="rounded-none border-0" compact autoFocus
              suggestions={['Is this real?', 'Is it worth a comment?', 'What would you ask the author?', EXPLAIN_SIMPLY]} />
          </div>
        </div>
      )}
    </div>
  )
}

/** Opened: what goes wrong, then each part under a label of its own in a column beside it (who it hits, the failing
 * tests, why, the fix); each failing test a small card of what it expected and what it got. Raw lines and code behind
 * Details. */
function RowDetail({ task, r, v }: { task: string; r: FindingRow; v: ReviewView }) {
  const [details, setDetails] = useState(false)
  const f = r.finding
  const reasons = r.points.map((p) => [p.title, p.body || p.detail].filter(Boolean).join('. ')).filter(Boolean)
  const url = f ? f.link ?? codeLink(v.pr, f.file, f.line) : null
  // What this part of the product does, before what goes wrong: the one sentence a reader with no context lacks.
  const context = f?.context?.trim() || null
  const whatShown = Boolean(r.what) && !sameAsTitle(r.title, r.what)
  // The review's steps to reach it, when Who it hits says who and how often instead.
  const steps = stepsToReach(f)
  const raw = Boolean(f?.file || f?.confirmation_evidence || steps || r.scenarios.some((x) => x.did) || r.point?.page)
  // A merged finding's other places: where the other reviews found the same problem.
  const also = f ? otherPlaces(f) : []
  const parts = Boolean(r.who || r.scenarios.length || reasons.length || f?.fix)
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
        <img src={fileUrl(task, `attachments/${r.point.screenshot.id}`)} alt={`Screenshot of ${r.point.page ?? 'the page'}`} data-testid="finding-screenshot"
          className="max-h-56 max-w-full self-start rounded-md border border-border object-contain" />
      )}
      {raw && (
        <div>
          <Fold open={details} onToggle={() => setDetails((x) => !x)} testid="finding-details">Details</Fold>
          {details && (
            <div className="mt-1.5 flex flex-col items-start gap-1.5 pl-4 text-[12px] text-muted" data-testid="finding-raw">
              {f?.file && (url ? (
                <button type="button" onClick={() => openGithub(url)} title="Open on GitHub" data-testid="finding-where" className="cursor-pointer hover:[&>span]:text-text">
                  <FileChip file={f.file} line={f.line} />
                </button>
              ) : <FileChip file={f.file} line={f.line} />)}
              {also.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="finding-also">
                  <span>Also found at</span>
                  {also.map((p) => <FileChip key={`${p.file}:${p.line}`} file={p.file} line={p.line ?? undefined} />)}
                </div>
              )}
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
  onSave: (said: string) => Promise<void>
  onCancel: () => void
}) {
  const [text, setText] = useState(value)
  const [busy, setBusy] = useState(false)
  const changed = text.trim() !== value.trim()
  const save = async () => {
    if (busy || !changed) return
    setBusy(true)
    await onSave(text.trim())
    setBusy(false)
  }
  return (
    <form className="flex min-w-0 flex-1 basis-56 items-center gap-1.5" data-testid="finding-note-form" onSubmit={(e) => (e.preventDefault(), void save())}>
      <input value={text} onChange={(e) => setText(e.target.value)} disabled={busy} autoFocus={autoFocus} maxLength={500}
        aria-label="Your note on the decision" placeholder={placeholder} data-testid="finding-note-input"
        onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onCancel())}
        className="h-7 w-full min-w-0 flex-1 rounded-md border border-border bg-bg px-2.5 text-[12px] text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
      {changed && <Button type="submit" variant="outline" size="sm" loading={busy} kbd="↵" data-testid="finding-note-save">{text.trim() ? 'Keep' : 'Clear'}</Button>}
    </form>
  )
}

/** Right after Comment on it or Drop it: the row has moved on, and this line offers a note on it without asking for
 * one. Gone once kept, closed, or the next row is decided. */
function NoteStrip({ choice, title, said, onSave, onClose }: {
  choice: 'comment' | 'drop'
  title: string
  said: string | null
  onSave: (said: string) => Promise<unknown>
  onClose: () => void
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-[10px] border border-border bg-surface px-3 py-2 text-[12px]" data-testid="finding-note-strip" data-choice={choice}>
      {/* In a narrow window the box goes under the title rather than squeezing both. */}
      <span className="min-w-0 flex-1 basis-56 truncate text-muted">
        {choice === 'comment' ? 'Commented on ' : 'Dropped '}<span className="text-text">{displayTitle(title)}</span>
      </span>
      <div className="flex min-w-0 flex-1 basis-72 items-center gap-1.5">
        <NoteInput value={said ?? ''} placeholder={notePlaceholder(choice)} onCancel={onClose} onSave={async (x) => void (await onSave(x))} />
        <button type="button" onClick={onClose} aria-label="No note" title="No note" data-testid="finding-note-strip-close"
          className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-md text-faint outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  )
}

function EditComment({ text, onKeep, onCancel }: { text: string; onKeep: (text: string) => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState(text)
  const [busy, setBusy] = useState(false)
  const keep = async () => {
    if (!value.trim()) return
    setBusy(true)
    await onKeep(value.trim())
    setBusy(false)
  }
  return (
    <div className="flex flex-col gap-2" data-testid="finding-editing">
      <textarea value={value} onChange={(e) => setValue(e.target.value)} rows={4} autoFocus aria-label="Your comment" data-testid="finding-edit-text"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), void keep())
          if (e.key === 'Escape') (e.preventDefault(), onCancel())
        }}
        className="resize-y rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60" />
      <div className="flex items-center gap-2">
        <Button variant="default" size="sm" loading={busy} disabled={!value.trim()} onClick={() => void keep()} kbd="⌘↵" data-testid="finding-keep">Keep</Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

/** Something you noticed, in a line: it joins the list as Yours, and Flow drafts the comment with the others. */
export function AddFinding({ task, toast, onAdded }: { task: string; toast: Toast; onAdded: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLInputElement>(null)
  // ⌘K's Add a finding, and the Next panel's, put the cursor here.
  useEffect(() => {
    const focus = () => box.current?.focus()
    window.addEventListener('flow-add-finding', focus)
    return () => window.removeEventListener('flow-add-finding', focus)
  }, [])
  const add = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    const res = await flow().ownFinding(task, ownFindingOf(text))
    setBusy(false)
    if (!res.ok) return toast(couldnt('add the finding', res.error))
    setText('')
    onAdded()
  }
  return (
    <form className="flex min-w-0 items-center gap-2" data-testid="add-finding" onSubmit={(e) => (e.preventDefault(), void add())}>
      <div className="relative min-w-0 flex-1">
        <Plus className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
        <input ref={box} value={text} onChange={(e) => setText(e.target.value)} disabled={busy} data-testid="add-finding-text"
          aria-label="Add a finding" placeholder="Add a finding: something you noticed, in a line (a file:line if you know it)"
          className="h-8 w-full rounded-md border border-border bg-surface pr-2.5 pl-8 text-[13px] text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
      </div>
      <Button type="submit" variant="outline" loading={busy} disabled={!text.trim()} data-testid="add-finding-go">Add</Button>
    </form>
  )
}
