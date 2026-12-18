// "All N tests Flow ran", a fold at the end of the Behaviour tab (design.md section 18; the Evidence tab's By test
// view, until that tab joined Behaviour on 2026-12-18): every end-to-end scenario of the card in one line - its name,
// what happened (Passed, Failed or Couldn't be tested, with why), when it ran - opening to its steps, its checks each
// with a result, its video and screenshots, the requests it made to mocks, its timings, and what it proves (RunDetail,
// which a test's line in a behaviour's row opens to as well). A case to try in plain words is "+ a behaviour to check"
// under the list (AddCase): Claude drafts it into steps and checks (POST …/scenarios/draft), and the person runs it in
// one click or corrects it in a line; kept, it runs with every later pass, marked "Added by you". Test again on one, on
// the failed ones, or on every one (Test everything again, in the tab's header): asked while the card is busy, it
// waits its turn ("Up next", with Cancel). While a pass runs, each row says how far it got, and the browser pane shows
// it live.
import { Check, ChevronRight, CircleDashed, CircleSlash, CircleX, Hand, Loader2, Play, Plus, RotateCcw, Sparkles, X } from 'lucide-react'
import { isCheckRow } from '../../../../shared/evidence'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { autoProveOf } from '../../../../shared/autoprove'
import { couldnt } from '../../../../shared/errors'
import { triedBlocker, triedForYou } from '../../../../shared/step'
import { active, toWorking } from '../../../../shared/progress'
import {
  cannotRun,
  drafts,
  addedLabel,
  failedIds,
  mockLine,
  msLabel,
  RESULT_LABEL,
  keptLine,
  resultLabel,
  staleLine,
  testRows,
  testsLine,
  type AddedCase,
  type CaseOp,
  type TestResult,
  type TestRow
} from '../../../../shared/tests'
import type { TaskStatus } from '../../../../shared/types'
import { fileUrl, flow, timeAgo } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { RowText } from '../../ui/row-text'
import { Shot } from '../../ui/shot'
import { ButtonProgress, LiveLine } from '../Progress'
import { AskButton } from './Ask'
import { RetestLink, type Retest } from './Retest'
import { VideoTile, type Media, type Zoomed } from '../Media'
import { Replay } from '../Replay'
import { ReplayBrokeNote } from './ReplayBroke'

export interface TestsProps {
  task: string
  test: TaskStatus['test']
  kind: 'build' | 'review'
  /** Runs these scenarios (null: the whole pass); null while the card cannot test now. */
  onRun: ((ids: string[] | null) => Promise<void>) | null
  /** Why Run is not offered now, in words ("Tests run once the build is done"). */
  blocked?: string | null
  onRefresh: () => void
  /** No stack to run the app in: set one up (the browser pane's setup). */
  onSetup?: () => void
  /** The card's progress (status `working`): a pass running shows how far along it is in its button. */
  working?: unknown
  /** Test again (Retest.tsx): each row's own, and whether it waits its turn. */
  retest?: Retest | null
}

const MARK: Record<TestResult, { icon: ReactNode; className: string }> = {
  pass: { icon: <Check aria-hidden />, className: 'text-ready' },
  fail: { icon: <CircleX aria-hidden />, className: 'text-failed' },
  untestable: { icon: <CircleSlash aria-hidden />, className: 'text-muted' },
  'needs-you': { icon: <Hand aria-hidden />, className: 'text-needs' },
  'not-run': { icon: <CircleDashed aria-hidden />, className: 'text-faint' },
  running: { icon: <Loader2 className="animate-spin" aria-hidden />, className: 'text-running' }
}

function Mark({ result, small }: { result: TestResult; small?: boolean }) {
  const m = MARK[result]
  return <span className={cn('flex flex-none items-center justify-center', small ? 'size-3.5 [&_svg]:size-3' : 'size-4 [&_svg]:size-3.5', m.className)} aria-hidden>{m.icon}</span>
}

/** Calls the case routes; an older flow (null) says so. */
async function caseCall(task: string, op: CaseOp): Promise<{ ok: true; item: AddedCase | null } | { ok: false; error: string }> {
  const r = await flow().cases(task, op)
  if (!r.ok) return { ok: false, error: r.error ?? 'Flow did not answer.' }
  if (r.value === null || r.value === undefined) return { ok: false, error: 'This Flow cannot add test cases yet. Update it on the machine that runs this change.' }
  return { ok: true, item: r.value.draft ?? r.value.kept ?? r.value.removed ?? null }
}

export function Tests({ task, test, kind, onRun, blocked, onRefresh, onSetup, working, retest = null, onAsk, asking, onZoom, label, open: openAt, adding = true }: TestsProps & {
  onAsk: (row: TestRow, at: Element) => void
  asking: (id: string) => boolean
  onZoom: (z: Zoomed) => void
  /** A behaviour's or decision's words, by id. */
  label: (id: string) => string | null
  /** The scenario to open (openView('behaviour', 'test:T3')). */
  open?: string | null
  /** The box to add a case, and its drafts, at the top; false where "+ a behaviour to check" holds them. */
  adding?: boolean
}) {
  // The project's own checks (lint, types, its suites) are not behaviour: never listed here (0.4.3).
  const rows = testRows(test).filter((r) => !isCheckRow(r))
  // A test Flow couldn't run that is the person's to try says so, not "Couldn't be tested" (shared/step.ts).
  const auto = autoProveOf({ test })
  const waiting = drafts(test)
  const [opened, setOpened] = useState<Set<string>>(() => new Set(openAt ? [openAt] : []))
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState<string | null>(null)
  const running = Boolean(test?.running)
  // The pass running now, as the engine reports it (lib/flowprogress.py): its button says how far along it is.
  const w = toWorking(working)
  const pass = running && active(w) && w.command === 'test' ? w : null
  const failed = failedIds(rows)
  // Test everything again's line above the list may already say the code changed: then only what rests on it.
  const stale = staleLine(rows.filter((r) => r.result !== 'not-run').map((r) => ({ fresh: r.fresh, older: r.older, title: r.name, running: r.result === 'running' })), 'result', Boolean(retest?.line))
  const noRun = cannotRun(test, kind)
  const toggle = (id: string) => setOpened((s) => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })
  const run = async (ids: string[] | null, key: string) => {
    if (!onRun) return
    setStarting(key)
    setError(null)
    try {
      await onRun(ids)
    } finally {
      setStarting(null)
    }
  }
  const done = rows.filter((r) => test?.running && (!test.running.only || test.running.only.includes(r.id)))
  const progress = test?.running ? `Testing… ${done.filter((r) => r.result !== 'running').length} of ${done.length} done` : null

  return (
    <div className="flex flex-col gap-4" data-testid="tests-view">
      {noRun && (
        <div className="flex min-w-0 items-center gap-3 rounded-[10px] border border-border bg-surface-2 px-4 py-3 text-[13px]" data-testid="tests-no-stack">
          <span className="min-w-0 flex-1">{noRun}</span>
          {onSetup && <Button variant="outline" size="sm" onClick={onSetup} data-testid="tests-setup">Set up how it runs</Button>}
        </div>
      )}
      {adding && <AddCase task={task} onDrafted={onRefresh} onError={setError} />}
      {adding && waiting.filter((d) => !d.of).map((d) => (
        <DraftCard key={d.id} task={task} d={d} label={label} canRun={Boolean(onRun) && !running} onError={setError} onRefresh={onRefresh}
          onRun={(id) => run([id], id)} />
      ))}
      {error && <p className="m-0 text-[12px] text-failed" role="alert" data-testid="tests-error">{error}</p>}
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-[12px] text-muted" data-testid="tests-summary" role={progress ? 'status' : undefined}>
          {progress ?? testsLine(test)}
          {/* Out of date, said once for the list: only the results whose code changed (staleLine), never per row. */}
          {!progress && stale && <span className="block" data-testid="tests-stale">{stale}.</span>}
          {/* What the pass is doing right now, in plain words. */}
          {pass && <LiveLine w={pass} className="mt-0.5" testid="tests-now" />}
        </span>
        {onRun && !running && failed.length > 0 && (
          <Button variant="outline" size="sm" loading={starting === 'failed'} disabled={Boolean(starting)} onClick={() => void run(failed, 'failed')} data-testid="tests-run-failed">
            <RotateCcw />Run the failed {failed.length === 1 ? 'one' : `${failed.length}`}
          </Button>
        )}
        {pass && (
          <Button variant="outline" size="sm" disabled className="relative overflow-hidden" data-testid="tests-running">
            Running<ButtonProgress w={pass} />
          </Button>
        )}
        {!onRun && blocked && !running && <span className="text-[12px] text-faint" data-testid="tests-blocked">{blocked}</span>}
      </div>
      {rows.length > 0 ? (
        <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid="tests-list">
          {rows.map((r) => (
            <Row key={r.id} task={task} r={r} yours={triedForYou(r, auto)} open={opened.has(r.id)} onToggle={() => toggle(r.id)} label={label} onZoom={onZoom}
              onAsk={onAsk} asking={asking(r.id)} checkDrafts={waiting.filter((d) => d.of === r.id)} onError={setError} onRefresh={onRefresh}
              onRun={onRun ? () => void run([r.id], r.id) : null} starting={starting === r.id} retest={retest} />
          ))}
        </div>
      ) : (
        <p className="m-0 text-[13px] text-muted" data-testid="tests-empty">
          {test?.status === 'pending' || !test ? 'The test pass has not run yet. Its scenarios show here once it has, and so do the cases you add.' : 'No scenarios yet.'}
        </p>
      )}
    </div>
  )
}

const field = 'h-8 w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

/** A case in plain words, which Claude drafts into steps and checks: "+ a behaviour to check" (Evidence.tsx). */
export function AddCase({ task, onDrafted, onError, placeholder = 'Describe a case to try, e.g. “a name with an emoji should be accepted”', label = 'Describe a case to try' }: {
  task: string
  onDrafted: () => void
  onError: (e: string | null) => void
  placeholder?: string
  label?: string
}) {
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!words.trim() || busy) return
    setBusy(true)
    onError(null)
    const r = await caseCall(task, { op: 'draft', words: words.trim() })
    setBusy(false)
    if (!r.ok) return onError(couldnt('draft the case', r.error))
    setWords('')
    onDrafted()
  }
  return (
    <form className="flex min-w-0 items-center gap-2" onSubmit={(e) => (e.preventDefault(), void submit())} data-testid="tests-add">
      <input value={words} onChange={(e) => setWords(e.target.value)} disabled={busy} aria-label={label} data-testid="tests-add-input" autoFocus
        placeholder={placeholder} className={field} />
      <Button type="submit" variant="outline" size="sm" loading={busy} disabled={!words.trim()} data-testid="tests-add-submit">
        {busy ? 'Drafting…' : <><Plus />Add</>}
      </Button>
    </form>
  )
}

/** A line to correct a draft in the person's words. */
function Correct({ task, id, placeholder, onDone, onError }: { task: string; id: string; placeholder: string; onDone: () => void; onError: (e: string | null) => void }) {
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!hint.trim()) return
    setBusy(true)
    const r = await caseCall(task, { op: 'draft', words: hint.trim(), correct: id })
    setBusy(false)
    if (!r.ok) return onError(couldnt('change the draft', r.error))
    setHint('')
    onDone()
  }
  return (
    <form className="flex min-w-0 items-center gap-2" onSubmit={(e) => (e.preventDefault(), void submit())}>
      <input value={hint} onChange={(e) => setHint(e.target.value)} disabled={busy} aria-label="Correct it in your own words" data-testid="test-draft-correct"
        placeholder={busy ? 'Changing it…' : placeholder}
        className="h-7 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-[12px] outline-none placeholder:text-faint hover:border-border focus-visible:border-border focus-visible:bg-bg" />
    </form>
  )
}

/** Claude's draft of the person's case: its steps and checks, Run it (it is kept, and runs now), Not now, a line to
 * correct it. */
export function DraftCard({ task, d, label, canRun, onRun, onError, onRefresh }: {
  task: string
  d: AddedCase
  label: (id: string) => string | null
  canRun: boolean
  onRun: (id: string) => Promise<void>
  onError: (e: string | null) => void
  onRefresh: () => void
}) {
  const [busy, setBusy] = useState<'keep' | 'drop' | null>(null)
  const keep = async (andRun: boolean) => {
    setBusy('keep')
    const r = await caseCall(task, { op: 'keep', id: d.id })
    if (!r.ok) {
      setBusy(null)
      return onError(couldnt('keep the case', r.error))
    }
    onRefresh()
    if (andRun) await onRun(d.id)
    setBusy(null)
  }
  const drop = async () => {
    setBusy('drop')
    const r = await caseCall(task, { op: 'remove', id: d.id })
    setBusy(null)
    if (!r.ok) return onError(couldnt('drop the draft', r.error))
    onRefresh()
  }
  const about = [...(d.proves ?? []), ...(d.decisions ?? [])].map((id) => label(id)).filter(Boolean)
  return (
    <div className="rounded-[10px] border border-border bg-surface px-3 py-2.5" data-testid="test-draft" data-id={d.id}>
      <div className="flex min-w-0 items-start gap-2.5">
        <Sparkles className="mt-[3px] size-3.5 flex-none text-muted" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px] leading-5">
          <div><span className="text-muted">Try this case? </span><em className="font-medium not-italic text-text" data-testid="test-draft-name">{d.name}</em></div>
          <ol className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0 text-[12px]" aria-label="Steps">
            {(d.steps ?? []).map((s, i) => (
              <li key={i} className="flex gap-2" data-testid="test-draft-step"><span className="w-4 flex-none text-right text-faint tabular-nums">{i + 1}.</span><span className="min-w-0">{s}</span></li>
            ))}
          </ol>
          <ul className="m-0 mt-1.5 flex list-none flex-col gap-0.5 p-0 text-[12px]" aria-label="Checks">
            {(d.checks ?? []).map((c, i) => (
              <li key={i} className="flex items-center gap-2" data-testid="test-draft-check"><Mark result="not-run" small /><span className="min-w-0">{c.what}</span></li>
            ))}
          </ul>
          {about.length > 0 && <div className="mt-1.5 truncate text-[12px] text-faint">About: {about.join('; ')}</div>}
          {d.asked && <div className="mt-0.5 truncate text-[12px] text-faint" title={d.asked}>You said “{d.asked}”</div>}
        </div>
        <div className="flex flex-none items-center gap-1">
          <Button variant="outline" size="sm" loading={busy === 'keep'} disabled={Boolean(busy)} onClick={() => void keep(canRun)} data-testid="test-draft-run"
            title={canRun ? 'Keep it with this change and run it now' : 'Keep it with this change: the next test pass runs it'}>
            {canRun ? <><Play />Run it</> : 'Keep it'}
          </Button>
          <Button variant="ghost" size="sm" loading={busy === 'drop'} disabled={Boolean(busy)} onClick={() => void drop()} data-testid="test-draft-dismiss">Not now</Button>
        </div>
      </div>
      <div className="mt-1 pl-6">
        <Correct task={task} id={d.id} placeholder="Correct it in your words, e.g. “use the API, not the page”" onDone={onRefresh} onError={onError} />
      </div>
    </div>
  )
}

/** One scenario: a line that opens to everything about it. */
/** A test's own media, as ←/→ in the viewer go through it: its recording, then its screenshots. */
function testMedia(task: string, r: TestRow): Media[] {
  return [...(r.video ? [{ src: fileUrl(task, r.video), video: true, caption: r.name }] : []), ...r.shots.map((p) => ({ src: fileUrl(task, p), caption: r.name }))]
}

function Row({ task, r, yours, open, onToggle, label, onZoom, onAsk, asking, checkDrafts, onError, onRefresh, onRun, starting, retest }: {
  /** Test again on this one, from its line: the link, or Up next while it waits its turn. */
  retest: Retest | null
  /** A test Flow couldn't run that is the person's to try (Your step): why in a plain line, the note in its detail. */
  yours: boolean
  task: string
  r: TestRow
  open: boolean
  onToggle: () => void
  label: (id: string) => string | null
  onZoom: (z: Zoomed) => void
  onAsk: (row: TestRow, at: Element) => void
  asking: boolean
  checkDrafts: AddedCase[]
  onError: (e: string | null) => void
  onRefresh: () => void
  onRun: (() => void) | null
  starting: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const thumb = r.shots[0] ?? null
  const state = r.result === 'running' ? 'Running…' : yours ? 'Needs you to try it' : resultLabel(r)
  const why = yours ? triedBlocker(r.why).why.replace(/[.\s]+$/, '') : r.why
  // Its replay couldn't do a step (design.md section 41): called out under its line, with Test again there.
  const broke = r.result !== 'running' ? r.replayBroke ?? null : null
  return (
    <div ref={ref} className="group/ask outline-none" data-testid="test-row" data-id={r.id} data-result={r.result} data-entity={`test:${r.id}`}
      data-ask-row={`test:${r.id}`} tabIndex={-1}>
      <div className="flex min-h-11 min-w-0 items-center gap-2.5 px-4 py-2">
        <Mark result={r.result} />
        <button type="button" onClick={onToggle} aria-expanded={open} data-testid="test-row-toggle"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:underline">
          <span className="min-w-0">
            <span className="text-[13px]"><RowText text={r.name} /></span>
            {r.addedBy && <span className="ml-2 rounded-full bg-surface-2 px-1.5 py-0.5 align-[1px] text-[11px] text-muted" data-testid="test-added"
              data-by={r.addedBy}>{addedLabel(r.addedBy)}</span>}
            <span className={cn('block truncate text-[12px] text-muted', r.result === 'fail' && !r.accepted && 'text-failed')} data-testid="test-result"
              data-accepted={r.accepted ? 'true' : undefined}
              title={r.kept ? `${state}${why ? `: ${why}` : ''}. ${keptLine(r.kept)}` : undefined}>
              {state}{why && !r.accepted ? `: ${why}` : ''}
            </span>
          </span>
          <span className="flex-1" />
        </button>
        {/* Test again from its line; open, the button below says it. Running, its mark and line say so. */}
        {retest && r.result !== 'running' && !broke && (!open || retest.state([r.id]) === 'queued') && <RetestLink retest={retest} ids={[r.id]} quietWhileTesting />}
        {r.ranAt && r.result !== 'running' && <span className="flex-none text-[12px] text-muted" title={new Date(r.ranAt).toLocaleString()} data-testid="test-ran">{timeAgo(r.ranAt)}</span>}
        {/* Its first screenshot opens full size, with the test's other media a ←/→ away; the row stays as it is. */}
        {thumb && (
          <button type="button" onClick={(e) => (e.stopPropagation(), onZoom({ src: fileUrl(task, thumb), caption: r.name, items: testMedia(task, r) }))}
            aria-label="Open the screenshot" title="Open the screenshot" data-testid="test-thumb"
            className="flex-none cursor-zoom-in rounded p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
            <img src={fileUrl(task, thumb)} alt="" crossOrigin="anonymous" className="block h-8 w-12 rounded border border-border object-cover" />
          </button>
        )}
        <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150', open && 'rotate-90')} aria-hidden onClick={onToggle} />
      </div>
      {broke && <ReplayBrokeNote task={task} scenario={r.id} c={broke} retest={retest} className="mx-4 mb-2 ml-11" />}
      {open && (
        <Detail task={task} r={r} note={yours ? r.why : null} label={label} onZoom={onZoom} checkDrafts={checkDrafts} onError={onError} onRefresh={onRefresh}
          onAsk={() => ref.current && onAsk(r, ref.current)} asking={asking} starting={starting}
          onRun={onRun && r.result !== 'running' && retest?.state([r.id]) !== 'queued' ? onRun : null} />
      )}
    </div>
  )
}

function Section({ title, children, testid }: { title: string; children: ReactNode; testid?: string }) {
  return (
    <section className="flex flex-col gap-1" data-testid={testid}>
      <h4 className="m-0 text-[11px] font-medium tracking-wide text-faint uppercase">{title}</h4>
      {children}
    </section>
  )
}

/** A test's full run, opened from its line in a behaviour's row (Evidence.tsx ProofItem): what Detail shows here, but
 * its Ask and Test again, which the line has. */
export function RunDetail({ task, r, test, label, onZoom, onRefresh }: { task: string; r: TestRow; test: TaskStatus['test']; label: (id: string) => string | null; onZoom: (z: Zoomed) => void; onRefresh: () => void }) {
  const [error, setError] = useState<string | null>(null)
  return (
    <div className="mt-2 overflow-hidden rounded-md border border-border/70 [&_[data-testid=test-detail]]:border-t-0 [&_[data-testid=test-detail]]:pl-4" data-testid="evidence-run">
      <Detail task={task} r={r} note={null} label={label} onZoom={onZoom} checkDrafts={drafts(test).filter((d) => d.of === r.id)} onError={setError} onRefresh={onRefresh}
        onAsk={null} asking={false} onRun={null} starting={false} />
      {error && <p className="m-0 px-4 pb-2 text-[12px] text-failed" role="alert">{error}</p>}
    </div>
  )
}

function Detail({ task, r, note, label, onZoom, checkDrafts, onError, onRefresh, onAsk, asking, onRun, starting }: {
  task: string
  r: TestRow
  /** Why Flow couldn't run it, as Flow wrote it, where its line says it plainly. */
  note: string | null
  label: (id: string) => string | null
  onZoom: (z: Zoomed) => void
  checkDrafts: AddedCase[]
  onError: (e: string | null) => void
  onRefresh: () => void
  /** Ask about this test; null where its line has the Ask. */
  onAsk: (() => void) | null
  asking: boolean
  onRun: (() => void) | null
  starting: boolean
}) {
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(false)
  const proves = r.proves.map((id) => ({ id, text: label(id) })).filter((x) => x.text)
  const decisions = r.decisions.map((id) => ({ id, text: label(id.split('/E')[0]) })).filter((x) => x.text)
  const remove = async () => {
    setRemoving(true)
    const res = await caseCall(task, { op: 'remove', id: r.id })
    setRemoving(false)
    if (!res.ok) return onError(couldnt('remove the case', res.error))
    onRefresh()
  }
  return (
    <div className="flex flex-col gap-3 border-t border-border/70 bg-surface-2/40 px-4 py-3 pl-[42px] text-[13px]" data-testid="test-detail">
      {r.asked && <p className="m-0 text-[12px] text-muted">You asked: “{r.asked}”</p>}
      {note && <Section title="Why it couldn’t run" testid="test-note"><p className="m-0"><RowText text={note} /></p></Section>}
      {(r.steps.length > 0 || r.did) && (
        <Section title="What it does" testid="test-steps">
          {r.steps.length > 0 ? (
            <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
              {r.steps.map((s, i) => (
                <li key={i} className="flex min-w-0 gap-2" data-testid="test-step">
                  <span className="w-4 flex-none text-right text-faint tabular-nums">{i + 1}.</span>
                  <span className="min-w-0 flex-1"><RowText text={s.text} /></span>
                  {msLabel(s.ms) && <span className="flex-none text-[12px] text-muted tabular-nums" data-testid="test-step-ms">{msLabel(s.ms)}</span>}
                </li>
              ))}
            </ol>
          ) : <p className="m-0"><RowText text={r.did!} /></p>}
        </Section>
      )}
      <Section title="What it checks" testid="test-checks">
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {r.checks.map((c, i) => <CheckLine key={i} c={c} />)}
          {checkDrafts.map((d) => <CheckDraft key={d.id} task={task} d={d} onError={onError} onRefresh={onRefresh} />)}
        </ul>
        {adding ? <AddCheck task={task} of={r.id} onDone={() => (setAdding(false), onRefresh())} onCancel={() => setAdding(false)} onError={onError} />
          : <button type="button" onClick={() => setAdding(true)} className="mt-0.5 inline-flex w-fit cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text" data-testid="test-add-check"><Plus className="size-3" aria-hidden />Add a check</button>}
      </Section>
      {(r.video || r.shots.length > 0) && (
        <Section title="What it showed" testid="test-media">
          <div className="flex flex-wrap gap-2">
            {(() => {
              const items = testMedia(task, r)
              return items.map((m) => m.video
                ? <VideoTile key={m.src} src={m.src} label={r.name} onOpen={() => onZoom({ ...m, items })} />
                : <Shot key={m.src} src={m.src} onOpen={() => onZoom({ ...m, items })} />)
            })()}
            <Replay task={task} scenario={r.id} />
          </div>
        </Section>
      )}
      {r.mocks.length > 0 && (
        <Section title="Requests to mocks" testid="test-mocks">
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-[12px] text-muted">
            {r.mocks.map((m, i) => <li key={i} data-testid="test-mock">{mockLine(m)}</li>)}
          </ul>
        </Section>
      )}
      {(proves.length > 0 || decisions.length > 0) && (
        <Section title="What it proves" testid="test-proves">
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {proves.map((p) => <li key={p.id} className="min-w-0"><RowText text={p.text!} /></li>)}
            {decisions.map((d) => <li key={d.id} className="min-w-0 text-muted">Decision: <RowText text={d.text!} /></li>)}
          </ul>
        </Section>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {onRun && <Button variant="outline" size="sm" loading={starting} onClick={onRun} data-testid="test-run-one"><RotateCcw />{r.result === 'not-run' ? 'Run it' : 'Test again'}</Button>}
        {onAsk && <AskButton onClick={onAsk} open={asking} />}
        <span className="flex-1" />
        {r.added && <Button variant="ghost" size="sm" loading={removing} onClick={() => void remove()} data-testid="test-remove"><X />Remove</Button>}
      </div>
    </div>
  )
}

/** One of a test's checks with its own result (and what it saw, when it did not pass): here, and in its run opened
 * from a behaviour's row. */
export function CheckLine({ c }: { c: TestRow['checks'][number] }) {
  return (
    <li className="flex min-w-0 items-start gap-2" data-testid="test-check" data-result={c.result}>
      <span className="mt-[3px]"><Mark result={c.result} small /></span>
      <span className="min-w-0 flex-1">
        <RowText text={c.what} />
        {c.added && <span className="ml-1.5 text-[11px] text-faint">{c.flow ? 'added by Flow' : 'added by you'}</span>}
        {c.actual && c.result !== 'pass' && <span className="block text-[12px] text-muted">Saw: <RowText text={c.actual} /></span>}
      </span>
      <span className={cn('flex-none text-[12px] text-muted', c.result === 'fail' && 'text-failed')}>{RESULT_LABEL[c.result]}</span>
    </li>
  )
}

/** "Add a check" on a scenario: one line, which Claude turns into a check that runs with the scenario. */
function AddCheck({ task, of, onDone, onCancel, onError }: { task: string; of: string; onDone: () => void; onCancel: () => void; onError: (e: string | null) => void }) {
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  const submit = async () => {
    if (!words.trim()) return
    setBusy(true)
    const r = await caseCall(task, { op: 'draft', words: words.trim(), check_of: of })
    setBusy(false)
    if (!r.ok) return onError(couldnt('draft the check', r.error))
    onDone()
  }
  return (
    <form className="mt-1 flex min-w-0 items-center gap-2" onSubmit={(e) => (e.preventDefault(), void submit())}
      onKeyDown={(e) => e.key === 'Escape' && !busy && (e.stopPropagation(), onCancel())}>
      <input ref={input} value={words} onChange={(e) => setWords(e.target.value)} disabled={busy} aria-label="What else to check" data-testid="test-add-check-input"
        placeholder="e.g. “also check that no request is sent”" className={cn(field, 'h-7 text-[12px]')} />
      <Button type="submit" variant="outline" size="sm" loading={busy} disabled={!words.trim()} data-testid="test-add-check-submit">Add</Button>
    </form>
  )
}

/** A check Claude drafted onto this scenario: Keep, Not now. */
function CheckDraft({ task, d, onError, onRefresh }: { task: string; d: AddedCase; onError: (e: string | null) => void; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false)
  const act = async (op: 'keep' | 'remove') => {
    setBusy(true)
    const r = await caseCall(task, { op, id: d.id })
    setBusy(false)
    if (!r.ok) return onError(couldnt(op === 'keep' ? 'keep the check' : 'drop the check', r.error))
    onRefresh()
  }
  return (
    <li className="flex min-w-0 items-center gap-2 rounded-md border border-dashed border-border px-2 py-1" data-testid="test-check-draft" data-id={d.id}>
      <Sparkles className="size-3 flex-none text-muted" aria-hidden />
      <span className="min-w-0 flex-1 text-[12px]"><span className="text-muted">Also check: </span>{d.what}</span>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void act('keep')} data-testid="test-check-keep">Keep</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act('remove')} data-testid="test-check-dismiss">Not now</Button>
    </li>
  )
}
