// Up to date with main (design.md section 36): the quiet line by the PR, "3 commits behind main · Update" or
// "Conflicts with main · Resolve", and the sheet that shows what Flow did when it brought main in: each file it
// resolved, in a sentence each, its code behind Details, then Push (or Keep it, with no PR yet) and Undo. What Flow
// deleted or marked for the person comes first. An update that stopped shows the same sheet with why it stopped and
// what it had resolved, kept: Use it, or Discard.
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { baseName, lookFirst, lookWords, notUsable, resolvedCount, waitingWords, type BaseConflict, type BaseLine, type BaseView } from '../../../shared/base'
import { Dot, type Tone } from '../ui/badge'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Confirm } from '../ui/confirm'
import { Sheet } from './behaviour/Side'
import { reasonWords, sentence } from '../../../shared/errors'

const TONE: Record<BaseLine['state'], Tone> = { current: 'ready', behind: 'neutral', conflicts: 'failed', running: 'running', waiting: 'needs', gone: 'needs' }

/** The line in the card's head row: what it says, then its one action as a quiet link. */
export function BaseLineView({ line, onAct, busy }: { line: BaseLine; onAct: () => void; busy?: boolean }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 px-1 text-[12px] text-muted" data-testid="base-line" data-state={line.state} title={line.note ?? undefined}>
      <Dot tone={TONE[line.state]} pulse={line.state === 'running'} />
      <span className="truncate" data-testid="base-line-text">{line.text}</span>
      {line.action && (
        <>
          <span aria-hidden>·</span>
          <button type="button" onClick={onAct} disabled={busy} data-testid="base-line-act" data-intent={line.action.does === 'update' ? 'start.update-base' : undefined}
            className="cursor-pointer rounded px-0.5 font-medium text-text outline-none underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default disabled:opacity-50 disabled:no-underline">
            {busy ? 'Starting…' : line.action.label}
          </button>
        </>
      )}
    </span>
  )
}

/** The last update's stop, under the head row: why it ended, once, until the next try, and what it kept to read. */
export function BaseNote({ line, onOpen }: { line: BaseLine; onOpen: () => void }) {
  if (!line.note) return null
  return (
    <p className="m-0 px-1 text-[12px] text-muted" data-testid="base-note">
      {line.note}
      {line.kept && (
        <>
          {' '}
          <button type="button" onClick={onOpen} data-testid="base-note-open"
            className="cursor-pointer rounded px-0.5 font-medium text-text outline-none underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
            See what Flow resolved
          </button>
        </>
      )}
    </p>
  )
}

/**
 * What Flow did bringing the base in, waiting for the person: what it deleted or marked for them first, then the
 * files it resolved, each in plain words (what the change did, what the base did, what Flow kept) with the code
 * behind Details, and what the merge check raised. Push sends it to the pull request (Keep it, with none open); Undo
 * puts the branch back where it was. An update that stopped says why, and shows what it had resolved, which is kept:
 * Use it puts that on the branch (it then waits for Push like any other), Discard forgets it, Resolve again starts over.
 */
export function UpdateSheet({ view, sub, onClose, onPush, onUndo, onAccept, onAgain, onFindings }: {
  view: BaseView
  sub?: string
  onClose: () => void
  onPush: () => void
  onUndo: () => void
  /** Use what a stopped update resolved. */
  onAccept: () => void
  /** Bring the base in again, from the start. */
  onAgain: () => void
  /** Opens Decisions, where the merge check's findings are. */
  onFindings: () => void
}) {
  const [undoing, setUndoing] = useState(false)
  const u = view.update
  if (!u) return null
  const base = baseName(view)
  const waiting = u.state === 'waiting' || u.state === 'push_failed'
  const kept = u.state === 'kept'
  const multi = u.repos.length > 1
  const resolved = resolvedCount(u)
  const pushError = u.repos.find((r) => r.pushError)?.pushError
  const push = u.hasPr ? (u.state === 'push_failed' ? 'Push again' : 'Push') : 'Keep it'
  const look = lookFirst(u)
  const deleted = look.filter((x) => x.deleted).length
  const cant = kept ? notUsable(u) : null
  return (
    <Sheet title={waiting ? waitingWords(u, base) : kept ? `The update from ${base} stopped` : `The update from ${base}`} sub={sub} onClose={onClose} testid="base-sheet" wide>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {kept ? (
          <p className="m-0 mb-3 text-[13px] leading-5 text-text" data-testid="base-sheet-lead">
            <span data-testid="base-stop-reason">{sentence(u.error) || 'It stopped before it finished.'}</span>
            {' '}The branch is as it was before the update, and what Flow resolved is kept. {cant ?? 'Read it, then use it or discard it.'}
          </p>
        ) : (
          <p className="m-0 mb-3 text-[13px] leading-5 text-text" data-testid="base-sheet-lead">
            {u.method === 'rebase' ? `Flow replayed the change on the latest ${base}` : `Flow merged the latest ${base} into the change`}
            {resolved ? (deleted ? ' and resolved the files both had changed.' : ' and resolved where both changed the same lines, keeping both sides.') : '.'}
            {' '}{waiting ? (u.hasPr ? 'Nothing is pushed until you say so.' : 'Nothing changes on GitHub.') : ''}
          </p>
        )}
        {pushError && <p className="m-0 mb-3 text-[12px] text-failed" role="alert" data-testid="base-push-error">The push failed{reasonWords(pushError) ? `: ${reasonWords(pushError)}` : ''}.</p>}
        {look.length > 0 && (
          <section className="mb-4 rounded-lg border border-needs/40 bg-needs/5 px-3 py-2.5" data-testid="base-look">
            <h3 className="m-0 mb-1.5 text-[13px] font-medium text-text">{lookWords(u)}. Read {look.length === 1 ? 'this' : 'these'} first.</h3>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {look.map((x) => (
                <li key={`${x.repo}:${x.file}`} className="text-[13px] leading-5" data-testid="base-look-item" data-deleted={x.deleted || undefined}>
                  <span className="font-mono text-[12px] text-text">{multi ? `${x.repo}: ` : ''}{x.file}</span>
                  <span className="text-muted"> · {x.deleted ? 'deleted' : 'look at'}</span>
                  <div className="text-text">{x.why || 'Flow gave no reason.'}</div>
                </li>
              ))}
            </ul>
          </section>
        )}
        {u.repos.map((r) => (
          <section key={r.name} className="mb-4" data-testid="base-repo" data-repo={r.name}>
            {multi && <h3 className="m-0 mb-1.5 text-[12px] font-medium text-muted">{r.name}</h3>}
            {r.conflicts.length ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {r.conflicts.map((c) => <ConflictRow key={c.file} c={c} base={r.base ?? base} />)}
              </ul>
            ) : kept ? null : (
              <p className="m-0 text-[13px] text-muted" data-testid="base-repo-clean">
                {r.commits === 1 ? '1 commit' : `${r.commits} commits`} from {r.base ?? base}, with nothing to resolve.
              </p>
            )}
          </section>
        ))}
        {u.findings > 0 && (
          <p className="m-0 mb-3 text-[13px] text-text" data-testid="base-findings">
            The merge check found {u.findings === 1 ? 'one thing' : `${u.findings} things`} to look at.{' '}
            <button type="button" className="cursor-pointer font-medium underline-offset-4 hover:underline" onClick={onFindings}>See {u.findings === 1 ? 'it' : 'them'} in Decisions</button>
          </p>
        )}
      </div>
      {waiting && (
        <div className="flex flex-none items-center gap-2 border-t border-border px-4 py-3">
          <Button variant="default" onClick={onPush} data-testid="base-push" data-intent="start.update-base-push">{push}</Button>
          <Button variant="ghost" onClick={() => setUndoing(true)} data-testid="base-undo">Undo</Button>
          <span className="min-w-0 flex-1 truncate text-right text-[12px] text-muted">
            {u.hasPr ? `Push sends it to the pull request${multi ? 's' : ''}.` : 'It stays on the branch for when the PR opens.'}
          </span>
        </div>
      )}
      {kept && (
        <div className="flex flex-none items-center gap-2 border-t border-border px-4 py-3">
          {!cant && <Button variant="default" onClick={onAccept} data-testid="base-accept" data-intent="start.update-base-accept">Use it</Button>}
          <Button variant={cant ? 'default' : 'outline'} onClick={onAgain} data-testid="base-again" data-intent="start.update-base">Resolve again</Button>
          <Button variant="ghost" onClick={() => setUndoing(true)} data-testid="base-undo">Discard</Button>
          <span className="min-w-0 flex-1 truncate text-right text-[12px] text-muted">
            {cant ? 'Resolve again starts over.' : `Use it puts it on the branch. ${u.hasPr ? 'Nothing is pushed until you say so.' : 'Nothing changes on GitHub.'}`}
          </span>
        </div>
      )}
      {undoing && kept && (
        <Confirm title="Discard what Flow resolved?" action="Discard" testid="confirm-base-undo"
          onCancel={() => setUndoing(false)} onConfirm={() => (setUndoing(false), onUndo())}>
          The branch is already as it was before the update. Only what Flow kept from it goes.
        </Confirm>
      )}
      {undoing && !kept && (
        <Confirm title="Undo the update?" action="Undo" testid="confirm-base-undo"
          onCancel={() => setUndoing(false)} onConfirm={() => (setUndoing(false), onUndo())}>
          The branch goes back to where it was before Flow brought in {base}. Your own work stays as it is.
        </Confirm>
      )}
    </Sheet>
  )
}

function ConflictRow({ c, base }: { c: BaseConflict; base: string }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="rounded-lg border border-border bg-surface px-3 py-2.5" data-testid="base-file" data-file={c.file}>
      <div className="truncate font-mono text-[12px] text-text">{c.file}{c.deleted && <span className="font-sans text-muted" data-testid="base-file-deleted"> · deleted</span>}</div>
      <dl className="m-0 mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px] leading-5">
        {c.branch && <><dt className="text-muted">The change</dt><dd className="m-0 text-text">{c.branch}</dd></>}
        {c.base && <><dt className="text-muted">{base}</dt><dd className="m-0 text-text">{c.base}</dd></>}
        {c.kept && <><dt className="text-muted">{c.deleted ? 'Why' : 'Kept'}</dt><dd className="m-0 text-text" data-testid="base-file-kept">{c.kept}</dd></>}
      </dl>
      {c.diff && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="base-file-details"
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
            <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} />Details
          </button>
          {open && <DiffText text={c.diff} />}
        </>
      )}
    </li>
  )
}

/** The resolved file's diff as git gives it (a merge's combined diff included), each line toned by its sign. */
function DiffText({ text }: { text: string }) {
  // A merge's combined diff has a sign column per parent; any other diff has one.
  const cols = /^diff --cc /m.test(text) ? 2 : 1
  return (
    <pre className="m-0 mt-1.5 max-h-[320px] overflow-auto rounded-md border border-border bg-bg py-1.5 font-mono text-[11px] leading-[1.6]" data-testid="base-file-diff">
      {text.split('\n').map((l, i) => {
        const head = /^(diff |index |--- |\+\+\+ |@@|new file|deleted file|similarity|rename )/.test(l)
        const marks = head ? '' : l.slice(0, cols)
        const tone = head ? 'text-muted' : marks.includes('+') ? 'bg-ready/10 text-text' : marks.includes('-') ? 'bg-failed/10 text-text' : 'text-text'
        return <div key={i} className={cn('px-2.5 whitespace-pre', tone)}>{l || ' '}</div>
      })}
    </pre>
  )
}
