// Test again (design.md section 19, shared/retest.ts): one test, the tests behind one behaviour, or every test on the
// card, run again on the code as it is whenever the person likes. Never refused while the card is busy: it waits its
// turn ("Up next", with Cancel) and starts by itself once the card is free. Each item says it is being tested again and
// updates by itself when its result lands; Test everything again says, quietly, when the code changed since the last
// full test. The same pieces sit on build and review cards: Behaviour's rows and header, All N tests, and the Next panel
// before opening the PR, merging or posting a review.
import { Loader2, RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'
import {
  fullLabel,
  fullLine,
  fullState,
  fullStateLine,
  mayRunCode,
  outcomeOf,
  pendingAsks,
  QUEUED_TITLE,
  retestState,
  runCovers,
  type RetestAsk,
  type RetestOutcome,
  type RetestState
} from '../../../../shared/retest'
import type { TaskStatus } from '../../../../shared/types'
import { flow, timeAgo } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'

export interface Retest {
  /** Where Test again on these tests stands: being tested again, waiting its turn, or neither. */
  state: (ids: string[]) => RetestState
  /** Test everything again: being done, waiting its turn, or neither. */
  full: RetestState
  /** A run of every test is going on: the list says it once, never on every row. */
  whole: boolean
  /** "The code changed since the last full test", when it did. */
  line: string | null
  /** When every test last ran. */
  fullAt: string | null
  /** The full button's words. */
  label: string
  /** These tests again (null: every one). Resolves with what happened, or null when it could not start. */
  start: (ids: string[] | null) => Promise<RetestOutcome | null>
  /** A waiting retest out of the queue (null: every one waiting). */
  cancel: (ids: string[] | null) => Promise<void>
}

/**
 * Test again on a card. `enabled`: the card has built code to test and may run it (shared/retest.ts mayRunCode); null
 * otherwise. `onError` says why a retest could not start; `onChange` refreshes the card.
 */
export function useRetest(task: string, s: TaskStatus | null | undefined, { enabled, onError, onChange }: {
  enabled: boolean
  onError: (why: string) => void
  onChange: () => void
}): Retest | null {
  const [asked, setAsked] = useState<RetestAsk[]>([])
  // An ask leaves once the card's status has it, or after a while (refused, or over between two looks).
  const left = pendingAsks(s, asked)
  useEffect(() => {
    if (left.length !== asked.length) return setAsked(left)
    if (!asked.length) return
    const next = Math.min(...asked.map((a) => a.at)) + 20_000 - Date.now()
    const t = setTimeout(() => setAsked((a) => pendingAsks(s, a)), Math.max(0, next))
    return () => clearTimeout(t)
  }, [s, asked, left.length])
  if (!enabled || !mayRunCode(s)) return null
  const start = async (ids: string[] | null): Promise<RetestOutcome | null> => {
    const ask = { ids, at: Date.now() }
    setAsked((a) => [...a, ask])
    const drop = () => setAsked((a) => a.filter((x) => x !== ask))
    const r = await flow().retest(task, ids)
    if (!r.ok) {
      drop()
      onError(r.error ?? 'Flow did not answer.')
      return null
    }
    // A Flow without the route: the run starts as before, refused while the card is busy.
    if (r.value === null || r.value === undefined) {
      const a = await flow().action(task, 'test', ids ? { only: ids } : undefined)
      if (!a.ok) {
        drop()
        onError(a.error ?? 'Flow did not answer.')
        return null
      }
      onChange()
      return 'started'
    }
    const o = outcomeOf(r.value)
    if (o === 'running') drop()
    onChange()
    return o
  }
  const cancel = async (ids: string[] | null) => {
    setAsked((a) => a.filter((x) => (ids ? !x.ids || !x.ids.every((id) => ids.includes(id)) : false)))
    const r = await flow().retestCancel(task, ids)
    if (!r.ok) onError(r.error ?? 'Flow did not answer.')
    onChange()
  }
  return {
    state: (ids) => retestState(s, ids, left),
    full: fullState(s, left),
    whole: runCovers(s) === 'all',
    line: fullLine(s),
    fullAt: s?.test?.full?.at ?? null,
    label: fullLabel(s),
    start,
    cancel
  }
}

const quiet = 'inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted'
const link = 'cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:text-faint disabled:no-underline'

/** Waiting its turn: "Up next", with Cancel. */
export function Queued({ onCancel, className }: { onCancel: () => void; className?: string }) {
  return (
    <span className={cn(quiet, 'text-faint', className)} title={QUEUED_TITLE} data-testid="retest-queued">
      Up next
      <button type="button" className={cn(link, 'font-normal text-muted')} onClick={onCancel} data-testid="retest-cancel">Cancel</button>
    </span>
  )
}

/**
 * Test again on one item (a piece of proof, a test, a behaviour's tests): the link, "Testing again…" while its run goes
 * on, or Up next while it waits. `strong`: an outline button, where the item failed. `quietWhileTesting`: the item
 * says it is running itself (By test's rows), or a whole pass is said once at the top of the list.
 */
export function RetestLink({ retest, ids, strong, quietWhileTesting, className }: {
  retest: Retest
  ids: string[]
  strong?: boolean
  quietWhileTesting?: boolean
  className?: string
}) {
  const [starting, setStarting] = useState(false)
  if (!ids.length) return null
  const state = retest.state(ids)
  if (state === 'testing')
    return quietWhileTesting || retest.whole ? null : (
      <span role="status" className={cn(quiet, className)} data-testid="retesting"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing again…</span>
    )
  if (state === 'queued') return <Queued className={className} onCancel={() => void retest.cancel(ids)} />
  const go = () => (setStarting(true), void retest.start(ids).finally(() => setStarting(false)))
  const title = 'Flow runs this test again on the code as it is'
  return strong ? (
    <Button variant="outline" size="sm" loading={starting} onClick={go} title={title} className={className} data-testid="test-again"><RotateCcw />Test again</Button>
  ) : (
    <button type="button" disabled={starting} onClick={go} title={title} data-testid="test-again"
      className={cn(link, 'inline-flex h-7 flex-none items-center text-[12px] font-normal text-muted hover:text-text', className)}>
      {starting ? 'Starting…' : 'Test again'}
    </button>
  )
}

/**
 * Test everything again, for the whole card: every test on the code as it is, the cases the person added too. `place`:
 * the Next panel's one quiet row before the last step (when every test last ran, or that the code changed since, and
 * the link); the list's header (the button alone); or the line under that header (that the code changed since the last
 * full test, or that it waits its turn, with Cancel). While every test runs, the list's own line says so.
 */
export function FullRetest({ retest, place, className }: { retest: Retest; place: 'next' | 'header' | 'line'; className?: string }) {
  const [starting, setStarting] = useState(false)
  const state = retest.full
  const said = fullStateLine(state)
  const go = () => (setStarting(true), void retest.start(null).finally(() => setStarting(false)))
  const title = 'Flow runs every test on this change again, on the code as it is, the cases you added too'
  if (place === 'header')
    return state ? null : <Button variant="outline" size="sm" loading={starting} onClick={go} title={title} className={className} data-testid="retest-all"><RotateCcw />{retest.label}</Button>
  const queued = state === 'queued' && (
    <span className="inline-flex items-center gap-1.5 text-faint" title={QUEUED_TITLE} data-testid="retest-full-queued">
      {said}
      <button type="button" className={cn(link, 'font-normal text-muted')} onClick={() => void retest.cancel(null)} data-testid="retest-full-cancel">Cancel</button>
    </span>
  )
  if (place === 'line') {
    if (state === 'testing' || (!queued && !retest.line)) return null
    return (
      <div className={cn('flex min-w-0 items-center gap-2 px-1 text-[12px]', className)} data-testid="retest-full" data-state={state ?? undefined}>
        {queued || <span className="text-needs" data-testid="retest-line">{retest.line}.</span>}
      </div>
    )
  }
  // Before the last step, where it is a last confirmation: that the code changed since, or when every test last ran.
  const last = retest.line ?? (retest.fullAt ? `Every test last ran ${timeAgo(retest.fullAt)}` : null)
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px]', className)} data-testid="retest-full" data-state={state ?? undefined}>
      {state === 'testing' ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-muted" data-testid="retest-full-running"><Loader2 className="size-3.5 animate-spin" aria-hidden />{said}</span>
      ) : queued || (
        <>
          {last && <span className={cn('min-w-0', retest.line ? 'text-needs' : 'text-muted')} data-testid="retest-line">{last}</span>}
          <button type="button" disabled={starting} onClick={go} title={title} data-testid="retest-all"
            className={cn(link, 'inline-flex items-center gap-1 font-normal text-muted hover:text-text')}>
            <RotateCcw className="size-3" aria-hidden />{starting ? 'Starting…' : retest.label}
          </button>
        </>
      )}
    </div>
  )
}
