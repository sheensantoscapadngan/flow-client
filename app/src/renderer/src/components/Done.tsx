// A card's end (design.md section 23): the strip under a card's header that merges its PR when GitHub says it can, or
// marks the card done; the confirm both go through; and the quiet line a done card keeps: what was removed and the
// space freed, or why a worktree stays, with Delete anyway and Reopen.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { canReopen, endOffer, endWords, hasFolder, isDone, METHOD_LABEL, progressOf, stepWords, type DoneView, type MergeMethod, type MergeReadiness } from '../../../shared/done'
import { summarize } from '../../../shared/logic'
import { runsNow } from '../../../shared/running'
import type { StreamLine, TaskStatus, TaskSummary } from '../../../shared/types'
import { flow, timeAgo } from '../api'
import { useIntent } from '../intent'
import { plainError } from '../../../shared/errors'
import { Button } from '../ui/button'
import { Dot } from '../ui/badge'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import type { Toast } from '../intent'
import type { MenuItem } from '../ui/menu'
import type { RecordSummary } from '../../../shared/record'
import { MERGE_WAIT, mergeAfterCheck } from '../../../shared/waiting'
import { useCardEngine } from './Machines'

type Ending = Pick<TaskSummary, 'name' | 'kind' | 'title' | 'pr' | 'repos' | 'done' | 'running' | 'settingUp'>

/** What a merge check says for the card, asked when the strip shows an open PR. */
export function useReadiness(name: string, ask: boolean) {
  const [ready, setReady] = useState<MergeReadiness | null>(null)
  const [error, setError] = useState<string | null>(null)
  const check = useCallback((fresh = false) => {
    void flow().mergeCheck(name, fresh).then((r) => {
      if (r.ok && r.value) {
        setReady(r.value)
        setError(null)
      } else setError(r.error ?? 'GitHub did not answer.')
    })
  }, [name])
  useEffect(() => {
    if (ask) check()
  }, [ask, check])
  return { ready, error, check }
}

/** The strip under a card's header for its end. It shows only when there is something to do or to know: Merge (when
 * GitHub says the person can merge now; on a review only then) with Mark done beside it, Mark done on a PR merged on
 * GitHub, the cleanup's progress, and once done its line with Delete anyway and Reopen. An open PR that can't merge yet
 * shows nothing here: its review is still the card's work, and Mark done waits in ⋯ (useMarkDone). Nor does one closed
 * without merging, whose Next panel offers Mark done (shared/stages.ts closedView). */
export function EndStrip({ t, stale, onChanged, toast }: { t: Ending; stale?: boolean; onChanged: () => void; toast: Toast }) {
  const offer = endOffer(t)
  const { ready } = useReadiness(t.name, offer.kind === 'open')
  const [dialog, setDialog] = useState<'merge' | 'done' | 'force' | null>(null)
  const { run, all } = useIntent(t.name, toast)
  const reopening = all.some((v) => v.kind === 'done.reopen' && v.phase === 'pending')
  const review = t.kind === 'review'
  const mergeable = Boolean(ready?.ready && (!review || ready.canMerge))
  if (offer.kind === 'none' || (offer.kind === 'open' && !mergeable)) return null
  const done = t.done
  // Says Reopening at once; a failure says why with Try again (the toast).
  const reopen = () => run('done.reopen', {}, { onAnswer: (a) => {
    if (a.state === 'failed') return
    toast('Reopened. Its worktree comes back when you start work.', 'info')
    onChanged()
  } })
  let words: React.ReactNode = null
  let actions: React.ReactNode = null
  if (offer.kind === 'done' && done) {
    const running = stepWords(done)
    words = running ? <><Dot tone="running" pulse />{running}</>
      : done.state === 'failed' ? <span className="text-failed">Cleanup stopped: {done.error ?? 'it did not finish'}</span>
        // How it ended, then what the cleanup did ("Merged 2h ago · Removed the worktree…"): the header's stepper is
        // all done, so this line says the rest (design.md section 24).
        : <span className="min-w-0" data-testid="end-line"><span className="text-text">{endWords(t, timeAgo)}</span> · {[done.line, done.kept].filter(Boolean).join('. ')}</span>
    actions = running ? null : (
      <>
        {done.state === 'failed' && <Button size="sm" onClick={() => setDialog('done')} data-testid="done-retry">Try again</Button>}
        {done.kept && done.canForce && <Button size="sm" onClick={() => setDialog('force')} data-testid="done-force">Delete anyway</Button>}
        {canReopen(t) && <Button variant="ghost" size="sm" loading={reopening} onClick={() => !reopening && void reopen()} data-testid="done-reopen" data-intent="done.reopen">Reopen</Button>}
      </>
    )
  } else if (offer.kind === 'closed') {
    words = <span>{offer.state === 'merged' ? 'Merged on GitHub.' : 'Closed on GitHub without merging.'} Marking it done removes its worktree and test files; the record stays.</span>
    actions = <Button variant="default" size="sm" onClick={() => setDialog('done')} data-testid="mark-done">Mark done</Button>
  } else if (offer.kind === 'open') {
    // Only Merge is filled: Mark done leaves the PR open, so it is never the strong choice.
    words = <span>Approved, checks pass, no conflicts.</span>
    actions = (
      <>
        <Button variant="outline" size="sm" onClick={() => setDialog('done')} data-testid="mark-done">Mark done</Button>
        <Button variant="default" size="sm" onClick={() => setDialog('merge')} data-testid="merge">Merge</Button>
      </>
    )
  }
  return (
    <>
      <div className="mb-3 flex min-h-10 min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface px-3 py-2 text-[12px] text-muted"
        data-testid="end-strip" data-offer={offer.kind}>
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{words}</div>
        {!stale && <div className="flex flex-none items-center gap-2">{actions}</div>}
      </div>
      {dialog && <FinishDialog t={t} mode={dialog} onClose={() => setDialog(null)} toast={toast} onFinished={onChanged} />}
    </>
  )
}

/** The card is in Done: its PRs merged, or marked done. */
export const cardEnded = (s: TaskStatus) => {
  const t = summarize(s)
  return Boolean(t && isDone(t))
}

/** The card still has a folder of its own (shared/done.ts hasFolder), so terminals of its own. */
export const cardHasFolder = (s: TaskStatus) => {
  const t = summarize(s)
  return !t || hasFolder(t)
}

/** Mark done for a card whose PR is open or was closed without merging, in its ⋯ menu (`item`), with the confirm it
 * opens (`dialog`): for an open one it says the PR stays open, and why it can't merge yet. */
export function useMarkDone(s: TaskStatus | undefined, onChanged: () => void, toast: Toast): { item: MenuItem | null; dialog: React.ReactNode } {
  const t = useMemo(() => (s ? summarize(s) : null), [s])
  const [open, setOpen] = useState(false)
  const item = t && !isDone(t) && ['open', 'closed'].includes(endOffer(t).kind) ? { label: 'Mark done…', onSelect: () => setOpen(true), testid: 'menu-mark-done' } : null
  const dialog = open && t ? <FinishDialog t={t} mode="done" onClose={() => setOpen(false)} onFinished={onChanged} toast={toast} /> : null
  return { item, dialog }
}

/** A done card's record line asks for nothing: what was open or in conflict when it ended is no one's to settle. */
export const settledSummary = (sum: RecordSummary): RecordSummary => ({ ...sum, open: 0, conflicts: 0, followed: null })

/** A done card's stage line, "Done · Merged 2h ago"; null on a card not done. */
export const cardEndLine = (s: TaskStatus): string | null => {
  const t = summarize(s)
  return t && isDone(t) ? `Done · ${endWords(t, timeAgo)}` : null
}

/** A card's strip, from its status. */
export function CardEnd({ s, ...rest }: { s: TaskStatus; stale?: boolean; onChanged: () => void; toast: Toast }) {
  const t = useMemo(() => summarize(s), [s])
  return t ? <EndStrip t={t} {...rest} /> : null
}

type Run = { label: string; n?: number; of?: number; detail?: string }

/**
 * The confirm a card's end goes through: Merge (with the method, the PRs in the order they merge), Mark done (saying
 * the PR stays open when it is), or Delete anyway (what is lost). Once confirmed it shows the work as it goes ("Stopping
 * the review…", then the cleanup's steps), then closes on the result. It can be closed meanwhile: the work goes on, the
 * card's strip shows it, and how it ended is a toast.
 */
export function FinishDialog({ t, mode, onClose, onFinished, onMerged, toast }: {
  t: Ending
  mode: 'merge' | 'done' | 'force'
  onClose: () => void
  onFinished: () => void
  /** Merged and cleaned up with the confirm still open: said by the caller, in place of the toast. */
  onMerged?: () => void
  toast?: Toast
}) {
  // What Flow does on the card is stopped first; an older Flow waits for it to end, and says nothing while it does.
  const stops = useCardEngine(t.name).has('endsWork')
  const working = runsNow(t)
  const now = endOffer(t)
  const { ready, error: checkError, check } = useReadiness(t.name, false)
  const review = t.kind === 'review'
  const merging = mode === 'merge'
  const [method, setMethod] = useState<MergeMethod | null>(null)
  const [run, setRun] = useState<Run | null>(null)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  useEffect(() => () => {
    live.current = false
  }, [])
  // The cleanup under way changes the card under the confirm: what it was confirmed on is what it goes on showing.
  const asked = useRef(now)
  if (!run) asked.current = now
  const open = asked.current.kind === 'open'
  useEffect(() => {
    if (open && mode !== 'force') check(true)
  }, [open, mode, check])
  useEscape(onClose)
  const go = async () => {
    setError(null)
    setRun({ label: working && !stops ? WAITS_FOR_WORK : merging ? 'Merging…' : working ? 'Stopping what runs on it…' : 'Starting…' })
    let finished: DoneView | null = null
    let failure: string | null = null
    let merged = false
    const onLine = (l: StreamLine) => {
      const p = progressOf(l)
      if (p && 'merged' in p) merged = true
      if (!live.current) {
        // Closed meanwhile: only how it ends is still said.
      } else if (p && 'merging' in p) setRun({ label: `Merging ${p.merging}…` })
      else if (p && 'merged' in p) setRun({ label: `Merged ${p.merged}` })
      else if (p && 'label' in p) setRun({ label: `${p.label}…`, n: p.n, of: p.of, detail: p.detail ?? undefined })
      if (l.type === 'flow' && l.event === 'done' && l.done && typeof l.done === 'object') finished = l.done as DoneView
      if (l.type === 'flow' && l.event === 'exit' && l.code) failure = lastLine(String(l.error ?? '')) || 'It did not finish.'
    }
    const r = merging ? await flow().merge(t.name, method ?? ready?.method ?? null, onLine)
      : await flow().markDone(t.name, mode === 'force', onLine)
    onFinished()
    if (!r.ok || failure) {
      const why = plainError(r.error ?? failure)
      // Merged, and only the cleanup stopped: there is nothing left to merge, and the card's strip has Try again.
      if (live.current && !merged) {
        setRun(null)
        setError(why)
        return
      }
      toast?.(merged ? `Merged, but the cleanup stopped: ${why}` : why, 'error')
      if (live.current) onClose()
      return
    }
    if (merging && onMerged && live.current) {
      onMerged()
      onClose()
      return
    }
    const d = finished as DoneView | null
    const line = (d as { line?: string } | null)?.line
    toast?.([merging ? 'Merged.' : 'Done.', line, (d as { kept?: string } | null)?.kept].filter(Boolean).join(' '), 'info')
    if (live.current) onClose()
  }
  const checking = open && mode !== 'force' && !ready && !checkError
  // Merge clicked while GitHub is asked whether it can merge: taken at once, it merges once the check says it can, or
  // says plainly why not (shared/waiting.ts). Mark done needs nothing from the check: it goes at once.
  const [waiting, setWaiting] = useState(false)
  useEffect(() => {
    if (!waiting || checking) return
    setWaiting(false)
    const after = mergeAfterCheck(ready, checkError, review)
    if (after.go) void go()
    else setError(after.why)
  }, [waiting, checking]) // eslint-disable-line react-hooks/exhaustive-deps
  const click = () => {
    if (run || waiting) return
    if (checking && merging) {
      setError(null)
      return setWaiting(true)
    }
    void go()
  }
  const prs = ready?.prs ?? []
  const title = mode === 'force' ? 'Delete anyway?' : merging ? 'Merge and finish?' : 'Mark done?'
  const removes = 'removes its worktree, its branch, its stack and data, and test files. The record stays: behaviours, decisions, findings, the walkthrough, the chat and the evidence.'
  const what = !working ? `Flow then ${removes}` : stops ? `Flow then stops what it is doing on it and ${removes}` : `Flow waits for what it is doing on it to finish, then ${removes}`
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="alertdialog" aria-label={title} className="dialog w-[460px] max-w-[calc(100vw-32px)]" data-testid="finish-dialog" data-mode={merging ? 'merge' : mode} data-intent-region="">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        <div className="flex flex-col gap-2 text-[13px] text-muted">
          {mode === 'force' ? (
            <>
              <p className="m-0">{t.done?.kept}.</p>
              <p className="m-0 text-text">Deleting removes that work for good. Nothing else changes: the record stays.</p>
            </>
          ) : checking && merging ? (
            <p className="m-0" data-testid="merge-checking">Checking with GitHub whether it can merge…</p>
          ) : merging ? (
            <>
              <p className="m-0">
                {prs.length > 1 ? `Merges ${prs.map((p) => `${p.repo}#${p.number}`).join(', then ')}` : `Merges ${prs[0] ? `${prs[0].repo}#${prs[0].number}` : 'the PR'}`}{' '}
                with your GitHub account, as GitHub’s branch rules allow.
              </p>
              {(ready?.methods.length ?? 0) > 1 && (
                <label className="flex items-center gap-2 text-[12px]">
                  <span>Method</span>
                  <select className="h-7 rounded-md border border-border bg-surface px-2 text-[12px] text-text" value={method ?? ready?.method ?? ''}
                    onChange={(e) => setMethod(e.target.value as MergeMethod)} disabled={Boolean(run)} data-testid="merge-method">
                    {ready!.methods.map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
                  </select>
                </label>
              )}
              <p className="m-0">{what}</p>
            </>
          ) : (
            <>
              {open && <p className="m-0 text-text" data-testid="still-open">The PR is still open{ready?.why && !(review && !ready.canMerge) ? `: ${lowerFirst(ready.why)}` : ''}. It stays open on GitHub.</p>}
              {checkError && open && <p className="m-0">GitHub didn’t say whether it can merge ({checkError}).</p>}
              <p className="m-0">{what}</p>
              <p className="m-0">Work not committed or not pushed keeps its worktree; the change says so.</p>
            </>
          )}
          {run && (
            <div className="flex flex-col gap-1.5 pt-1" data-testid="finish-progress" aria-live="polite">
              <span className="text-text">{run.label}{run.n ? ` ${run.n} of ${run.of}` : ''}</span>
              {run.detail && <span className="text-[12px] text-faint" data-testid="finish-detail">{run.detail}</span>}
              <span className="h-1 overflow-hidden rounded-full bg-hover" aria-hidden>
                <span className={cn('block h-full rounded-full bg-primary transition-[width] duration-300', !run.n && 'w-1/6 animate-pulse')}
                  style={run.n && run.of ? { width: `${(run.n / run.of) * 100}%` } : undefined} />
              </span>
            </div>
          )}
          {waiting && (
            <p className="m-0 flex flex-wrap items-center gap-x-2" role="status" data-testid="merge-waiting">
              <span className="text-text">{MERGE_WAIT}</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-[13px]" onClick={() => setWaiting(false)} data-testid="merge-waiting-cancel">Cancel</Button>
            </p>
          )}
          {error && <p className="m-0 text-failed" data-testid="finish-error">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} data-testid="finish-close">{error || run ? 'Close' : 'Cancel'}</Button>
          <Button variant="default" autoFocus loading={Boolean(run)} data-phase={waiting ? 'saved' : undefined}
            onClick={click} data-testid="finish-ok" data-intent={merging ? 'done.merge' : 'done.mark'}>
            {mode === 'force' ? 'Delete anyway' : merging ? 'Merge' : 'Mark done'}
          </Button>
        </div>
      </div>
    </div>
  )
}

const WAITS_FOR_WORK = 'Waiting for what Flow is doing on it to finish…'
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const lastLine = (s: string) => (s.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '').replace(/^flow: /, '')

/** Clears the browser pane's profile of each slot a done card gave back, once (the engine is told it is done). */
export function useClearDoneProfiles(tasks: TaskSummary[] | undefined) {
  const asked = useRef(new Set<string>())
  useEffect(() => {
    for (const t of tasks ?? []) {
      for (const b of t.done?.browser ?? []) {
        const key = `${t.name}\u0000${b.stack}\u0000${b.slot}`
        if (asked.current.has(key)) continue
        asked.current.add(key)
        void flow().clearSlotProfile(b.stack, b.slot).then((r) => (r.ok ? flow().doneBrowser(t.name, b.stack, b.slot) : null))
      }
    }
  }, [tasks])
}

