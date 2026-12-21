// Test again (design.md section 19, shared/retest.ts): one test, the tests behind one behaviour, or every test on the
// card, run again on the code as it is whenever the person likes. Never refused while the card is busy: it waits its
// turn ("Up next", with Cancel) and starts by itself once the card is free. Each item says it is being tested again and
// updates by itself when its result lands; Test everything again says, quietly, when the code changed since the last
// full test. The same pieces sit on build and review cards: Behaviour's rows and header, All N tests, and the Next panel
// before opening the PR, merging or posting a review.
import { Loader2, Play, RotateCcw } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { IntentAnswer } from '../../../../shared/intent'
import { owedSays, runScopes, runWay, testOwed } from '../../../../shared/owes'
import { reasonLine } from '../../../../shared/reasons'
import { proveError } from '../../../../shared/record'
import {
  fullLabel,
  fullLine,
  fullState,
  fullStateLine,
  mayRunCode,
  QUEUED_TITLE,
  retestQueueOf,
  retestState,
  runCovers,
  type RetestAsk,
  type RetestOutcome,
  type RetestState
} from '../../../../shared/retest'
import type { TaskStatus } from '../../../../shared/types'
import { flow, timeAgo } from '../../api'
import { cancelSaved, useIntent, type IntentView, type Toast } from '../../intent'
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
  /** These tests again (null: every one): shown at once; resolves with what Flow did, or null when it could not. */
  start: (ids: string[] | null) => Promise<RetestOutcome | null>
  /** A waiting retest taken back (null: every one waiting). */
  cancel: (ids: string[] | null) => void
}

/** The tests a Test again asks for: null for every one. */
const idsOf = (args: Record<string, unknown>): string[] | null => (Array.isArray(args.scenarios) ? args.scenarios.map(String) : null)

/** What a Test again answer means for the row: it runs now, waits its turn, or its tests were already running. */
const outcome = (a: IntentAnswer): RetestOutcome | null =>
  a.state === 'started' || a.state === 'done' ? 'started' : a.state === 'saved' ? 'queued' : a.state === 'not_needed' ? 'running' : null

/** Whether a request for `asked` (null: every test) covers these tests (null: Test everything again). */
const covers = (asked: string[] | null, ids: string[] | null) => !asked || (ids !== null && ids.some((id) => asked.includes(id)))

/**
 * Test again on a card (the `test.again` request, renderer/src/intent.ts). `enabled`: the card has built code to test
 * and may run it (shared/retest.ts mayRunCode); null otherwise. Each click shows at once: its tests read Testing again,
 * or Up next with Cancel when Flow saved it until what runs ends. A failure says why, with Try again (`toast`; else
 * `onError`, in words).
 */
export function useRetest(task: string, s: TaskStatus | null | undefined, { enabled, onError, toast }: {
  enabled: boolean
  onError: (why: string) => void
  toast?: Toast
}): Retest | null {
  const { run, all } = useIntent(task)
  const mine = all.filter((v) => v.kind === 'test.again')
  // Asked and not answered yet, or started and not showing on the card yet: Testing again (or Up next behind a run).
  const asked: RetestAsk[] = mine.filter((v) => v.phase === 'pending' || v.phase === 'started').map((v) => ({ ids: idsOf(v.args), at: v.at }))
  // Saved until what runs ends: this window's, and any the card's owner lists (another window, the terminal).
  const saved = [...mine.filter((v) => v.phase === 'saved').map((v) => ({ id: v.id, ids: idsOf(v.args), own: v as IntentView | null })),
    ...(s?.intents ?? []).filter((i) => i.kind === 'test.again' && i.state === 'saved' && !mine.some((v) => v.id === i.id))
      .map((i) => ({ id: i.id, ids: idsOf(i.args ?? {}), own: null as IntentView | null }))]
  useOlderQueue(s, mine)
  if (!enabled || !mayRunCode(s)) return null
  // A failure is said as a toast in the test's words ("Couldn't test it again: …"), with Try again; a not needed one
  // (its tests already run) quietly.
  const start = (ids: string[] | null): Promise<RetestOutcome | null> => new Promise((answered) => {
    const v = run('test.again', ids ? { scenarios: ids } : {}, { target: ids ? `retest:${ids.join(',')}` : 'retest:all', line: true, onAnswer: (a) => {
      answered(outcome(a))
      if (a.state !== 'failed') return
      queueMicrotask(() => v.dismiss())
      if (!toast) return onError(a.reason ? reasonLine(a.reason) : a.error ?? '')
      toast(a.reason ? reasonLine(a.reason) : proveError(a.error ?? ''), 'error', { label: 'Try again', run: () => v.retry() })
    } })
  })
  const cancel = (ids: string[] | null) => {
    for (const x of saved.filter((x) => (ids ? covers(x.ids, ids) : true))) {
      if (x.own) x.own.cancel()
      else cancelSaved(task, x.id)
    }
    // An older Flow keeps its own queue of retests (status `test.retest_queue`).
    const q = retestQueueOf(s)
    if (q && (ids ? q.all || ids.some((id) => q.scenarios.includes(id)) : true))
      void flow().retestCancel(task, ids).then((r) => !r.ok && onError(r.error ?? 'Flow did not answer.'))
  }
  const state = (ids: string[]): RetestState => (saved.some((x) => covers(x.ids, ids)) ? 'queued' : retestState(s, ids, asked))
  const full: RetestState = saved.some((x) => !x.ids) ? 'queued' : fullState(s, asked)
  return {
    state,
    full,
    whole: runCovers(s) === 'all',
    line: fullLine(s),
    fullAt: s?.test?.full?.at ?? null,
    label: fullLabel(s),
    start,
    cancel
  }
}

/**
 * A Flow without an owner keeps a saved Test again in its own queue (status `test.retest_queue`), never in the card's
 * requests: one saved here is over once that queue, having held its tests, lets them go (they run, or were taken
 * back), and the queue says how it stands from then on.
 */
function useOlderQueue(s: TaskStatus | null | undefined, mine: IntentView[]) {
  const held = useRef(new Set<string>())
  useEffect(() => {
    const q = retestQueueOf(s)
    for (const v of mine) {
      if (v.phase !== 'saved') continue
      const ids = idsOf(v.args)
      if (q && (q.all || (ids !== null && ids.every((id) => q.scenarios.includes(id))))) held.current.add(v.id)
      else if (held.current.delete(v.id)) v.dismiss()
    }
  })
}

const quiet = 'inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted'
const link = 'cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:text-faint disabled:no-underline'

/** Waiting its turn: "Up next", with Cancel. */
function Queued({ onCancel, className }: { onCancel: () => void; className?: string }) {
  return (
    <span className={cn(quiet, 'text-faint', className)} title={QUEUED_TITLE} data-testid="retest-queued">
      Up next
      <button type="button" className={cn(link, 'font-normal text-muted')} onClick={onCancel} data-testid="retest-cancel" data-intent="intent.cancel">Cancel</button>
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
  if (!ids.length) return null
  const state = retest.state(ids)
  if (state === 'testing')
    return quietWhileTesting || retest.whole ? null : (
      <span role="status" className={cn(quiet, className)} data-testid="retesting"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing again…</span>
    )
  if (state === 'queued') return <Queued className={className} onCancel={() => retest.cancel(ids)} />
  // The click shows Testing again (or Up next) in the same frame: the request is on the card's requests at once.
  const go = () => void retest.start(ids)
  const title = 'Flow runs this test again on the code as it is'
  return strong ? (
    <Button variant="outline" size="sm" onClick={go} title={title} className={className} data-testid="test-again" data-intent="test.again"><RotateCcw />Test again</Button>
  ) : (
    <button type="button" onClick={go} title={title} data-testid="test-again" data-intent="test.again"
      className={cn(link, 'inline-flex h-7 flex-none items-center text-[12px] font-normal text-muted hover:text-text', className)}>
      Test again
    </button>
  )
}

/**
 * Test everything again, for the whole card: every test on the code as it is, the cases the person added too. The Next
 * panel's one quiet row before the last step: when every test last ran, or that the code changed since, and the link;
 * that it runs, or waits its turn with Cancel. The top of Behaviour has RunTests, below.
 */
export function FullRetest({ retest, className }: { retest: Retest; className?: string }) {
  const state = retest.full
  const said = fullStateLine(state)
  const go = () => void retest.start(null)
  const title = 'Flow runs every test on this change again, on the code as it is, the cases you added too'
  const queued = state === 'queued' && (
    <span className="inline-flex items-center gap-1.5 text-faint" title={QUEUED_TITLE} data-testid="retest-full-queued">
      {said}
      <button type="button" className={cn(link, 'font-normal text-muted')} onClick={() => retest.cancel(null)} data-testid="retest-full-cancel" data-intent="intent.cancel">Cancel</button>
    </span>
  )
  // Before the last step, where it is a last confirmation: that the code changed since, or when every test last ran.
  const last = retest.line ?? (retest.fullAt ? `Every test last ran ${timeAgo(retest.fullAt)}` : null)
  return (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px]', className)} data-testid="retest-full" data-state={state ?? undefined}>
      {state === 'testing' ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-muted" data-testid="retest-full-running"><Loader2 className="size-3.5 animate-spin" aria-hidden />{said}</span>
      ) : queued || (
        <>
          {last && <span className={cn('min-w-0', retest.line ? 'text-needs' : 'text-muted')} data-testid="retest-line">{last}</span>}
          <button type="button" onClick={go} title={title} data-testid="retest-all" data-intent="test.again"
            className={cn(link, 'inline-flex items-center gap-1 font-normal text-muted hover:text-text')}>
            <RotateCcw className="size-3" aria-hidden />{retest.label}
          </button>
        </>
      )}
    </div>
  )
}

/**
 * Run the tests, for the whole card (design.md section 24, "The Next panel offers what the card owes"): the end-to-end
 * pass by itself, on the code as it is, with no review run again and nothing of the walkthrough rewritten but what it
 * says from test results. One row: why the pass is owed, when it is (the engine's account, shared/owes.ts), then the
 * whole pass and each narrower one that holds something (only the ones that fail, only the ones not seen on this
 * code). Each is the `test.again` request: the click shows at once, and while something else holds the card it waits
 * its turn, said here with Cancel. `place`: the top of Behaviour (always there, quiet when nothing is owed), or the
 * Try it pane (only while a pass is owed and can start). Where something stands before a pass, the row leads to it:
 * `setUp` (no way to run it yet), or nothing at all while Run their code is what the card offers in its own notice.
 */
export function RunTests({ s, retest, place, setUp, className }: {
  s: TaskStatus
  retest: Retest | null
  place: 'behaviour' | 'pane'
  /** Set up how it runs, where the card has a way to (its pane). */
  setUp?: (() => void) | null
  className?: string
}) {
  const owed = testOwed(s)
  const way = runWay(s)
  if (!retest || way === 'run_code') return null
  if (place === 'pane' && (!owed || way !== 'tests' || retest.full === 'testing')) return null
  const line = owed ? owedSays(owed) : retest.line ? `${retest.line}.` : retest.fullAt ? `Every test last ran ${timeAgo(retest.fullAt)}.` : null
  const row = (children: ReactNode) => (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px]',
      place === 'pane' ? 'min-h-8 flex-none border-b border-border bg-surface-2 px-3 py-1' : 'rounded-[10px] border border-border px-3 py-2', className)}
      data-testid="run-tests" data-place={place} data-owed={owed?.why} data-state={retest.full ?? undefined} data-intent-region="">
      {line && <span className={cn('min-w-0 flex-1 basis-[220px]', owed || retest.line ? 'text-text' : 'text-muted')} data-testid="run-tests-line">{line}</span>}
      <span className="flex flex-none flex-wrap items-center gap-x-3 gap-y-1">{children}</span>
    </div>
  )
  if (way === 'setup')
    return place === 'behaviour' && setUp ? row(<Button variant="outline" size="sm" onClick={setUp} data-testid="run-tests-setup">Set up how it runs</Button>) : null
  const [whole, ...narrower] = runScopes(s)
  const title = 'Flow runs the tests on the code as it is. No review runs again, and your decisions on findings stay.'
  return row(
    <>
      {narrower.map((x) => {
        const state = retest.full ? null : retest.state(x.ids ?? [])
        if (state === 'testing') return <span key={x.id} role="status" className={quiet} data-testid="run-tests-scope" data-scope={x.id} data-state="testing"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing again…</span>
        if (state === 'queued') return <Queued key={x.id} onCancel={() => retest.cancel(x.ids)} />
        return (
          <button key={x.id} type="button" onClick={() => void retest.start(x.ids)} title={title} data-testid="run-tests-scope" data-scope={x.id} data-intent="test.again"
            className={cn(link, 'inline-flex h-7 flex-none items-center font-normal text-muted hover:text-text')}>
            {x.label}
          </button>
        )
      })}
      {retest.full === 'testing' ? (
        <span role="status" className={quiet} data-testid="run-tests-running"><Loader2 className="size-3.5 animate-spin" aria-hidden />{fullStateLine('testing')}</span>
      ) : retest.full === 'queued' ? (
        <span className="inline-flex items-center gap-1.5 text-faint" title={QUEUED_TITLE} data-testid="run-tests-queued">
          {fullStateLine('queued')}
          <button type="button" className={cn(link, 'font-normal text-muted')} onClick={() => retest.cancel(null)} data-testid="run-tests-cancel" data-intent="intent.cancel">Cancel</button>
        </span>
      ) : (
        <Button variant={owed ? 'default' : 'outline'} size="sm" onClick={() => void retest.start(null)} title={title} data-testid="run-tests-all" data-intent="test.again">
          {whole.label.startsWith('Run') ? <Play /> : <RotateCcw />}{whole.label}
        </Button>
      )}
    </>
  )
}
