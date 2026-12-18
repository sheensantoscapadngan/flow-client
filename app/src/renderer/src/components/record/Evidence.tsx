// The Evidence view (design.md section 19): all the proof, and why anyone should believe each behaviour holds, in one
// list. The code checks (lint, format, type check, CI) are its first line, opening to each check; then one card per
// behaviour, each read like a behaviour on Behaviour (Mark read, the tab's progress and Next unread; shared/evidence.ts);
// then, only when there is any, the proof tied to no behaviour under a quiet divider; and last one fold, closed,
// "Everything the tests captured" (behaviour/Captured.tsx). Each behaviour card Each shows what proves it (a test with its video and screenshots, Codex's check, a contract
// beside its sibling, CI, or what you saw yourself) and how fresh it is; stale proof says so. A row found only in
// the code shows that code, the line that says it with the words marked, and a screenshot a test took of its screen,
// never a bare claim (CodeProof.tsx); Flow shows such rows working in the app by itself once the code settles, and they
// say "Flow is capturing this" meanwhile (ShowIt.tsx). The gaps lead each
// group: "Not proven: …" with Prove it, which reruns just that behaviour's tests. Each piece of proof shows once, under
// the first behaviour it proves; later rows name it on one line, "Also shown by: …", each name opening it right there
// and closing again, read marks untouched (2026-12-14). A failing test says, in plain words, what
// should have happened, what did and why, with the finding that covers it; the raw lines are under Details. Proof of a facet only (a route, a rule
// underneath) shows under the behaviour the facet belongs to, or under the facet when none counts. "Add what you saw" records your own
// observation, with a screenshot from the browser pane. By test (Tests.tsx) lists the same proof by scenario: each
// end-to-end test with its steps, checks and result, the cases the person adds in plain words, and Run.
import { Camera, Check, ChevronRight, CircleDashed, CircleX, Clock, ExternalLink, Eye, FileCheck, FlaskConical, Hand, ImagePlus, Loader2, ShieldCheck, UserRound, Workflow, X } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  askKey,
  behaviourParts,
  behaviourTitle,
  isUnderneath,
  underneathLine,
  evidenceModel,
  provePlan,
  evidenceRequest,
  KIND_LABEL,
  facetEvidence,
  provenBy,
  scenariosFor,
  type CardRecord,
  type EvidenceGroup,
  type EvidenceKind,
  type EvidenceResult,
  type EvidenceState,
  type RecBehaviour,
  type RecEvidence
} from '../../../../shared/record'
import { changedLine, checksChanged, checksLine, evidenceReadItems, looseProof, partWords, screenParts } from '../../../../shared/evidence'
import type { ReadItem } from '../../../../shared/readmarks'
import { couldnt } from '../../../../shared/errors'
import { plainText } from '../../../../shared/display'
import { fileUrl, flow, timeAgo } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { RowText } from '../../ui/row-text'
import { Shot } from '../../ui/shot'
import { EmptyState } from '../../ui/feedback'
import { sendTurn } from '../Chat'
import { RanAgainst } from '../RepoChips'
import { AskButton, Replies, useAskThread, useRowKeys } from './Ask'
import { useFocus } from './Decisions'
import { useInlineAsk } from '../InlineAsk'
import { peekFocus, usePublished, watchFocus } from './store'
import { Tests, type TestsProps } from './Tests'
import { useWaitingForShot, waitForShot } from './store'
import { ProposalIcon } from './RecordDecision'
import { MediaViewer, VideoTile, type Media, type Zoomed } from '../Media'
import { Captured } from '../behaviour/Captured'
import { BehaviourTitle } from '../behaviour/RowTitle'
import { labelLine } from '../../../../shared/rowlabel'
import { Exchanges } from '../Exchange'
import { ReadBar, useReadMarks, useReadRow } from './ReadMark'
import { BackTo } from './BackTo'
import { autoProveOf, autoSoonTitle, proofRun, rowRun, rowSlot, runLine, type RowRun, type RowSlot } from '../../../../shared/autoprove'
import { keptLine, staleLine, testRows } from '../../../../shared/tests'
import { capturing, gathers, offersShow, PROOF_LABEL, proofKind, saysCodeCheck, type ProofKind } from '../../../../shared/showit'
import { alsoShownBy, failWords, findingFor, shownByName, watchable } from '../../../../shared/proofrow'
import type { Finding } from '../../../../shared/types'
import { GatherLine, ScenariosCtx, Seen, ShowItSlot, useScenarioChecks, useShowIt, WhyLine, type ShowIt } from './ShowIt'
import { CodeProof } from './CodeProof'
import { CodeSheet } from '../behaviour/Side'
import type { CodeRef } from '../../../../shared/behaviour'
import { FullRetest, Queued, RetestLink, type Retest } from './Retest'
import type { TaskStatus } from '../../../../shared/types'
import type { EvidenceProposal } from '../../../../shared/draft'

export interface EvidenceProps {
  task: string
  record: CardRecord
  /** Runs the tests for a behaviour; null while the card cannot test (still planning, or a run holds it). */
  onProve: ((b: RecBehaviour) => Promise<void>) | null
  /** A test run started here (shared/autoprove.ts proofRun): the scenarios it asked for (null: all) and the behaviour
   * whose Prove it started it. That row spins; the others its tests prove say quietly that the run rechecks them. */
  proving?: { ids: string[] | null; behaviour: string | null } | null
  /** Opens Your step, for a behaviour whose test waits on a step only the person can do. */
  onStep?: () => void
  /** Opens the browser pane, for a screenshot of what you saw. */
  onPane?: () => void
  /** Whether there is anything built to see: a card still being planned or built has nothing, so no Add what you saw. */
  built?: boolean
  /** The conversation an observation goes to where flow cannot record it yet. */
  session: string
  onRecorded?: () => void
  /** Checks the code again (writes the walkthrough for this code, which Codex checks); null where it cannot. */
  onCheck?: (() => Promise<unknown>) | null
  /** The card's threads and their turns (status `threads`): "2 replies" on a row that has one. */
  threads?: Record<string, number>
  /** A check of the code is running. */
  checking?: boolean
  /** Flow had no way to run the app: the count says not tested rather than not proven. */
  untested?: boolean
  /** By test: the card's end-to-end tests, the cases the person adds, and Run (absent: no switch). */
  tests?: Omit<TestsProps, 'task'>
  /** The card: which tests are code checks (its test pass), and what the tests captured (its walkthrough). */
  change?: { s: TaskStatus; kind: 'build' | 'review' }
  /** Test again (Retest.tsx): on each behaviour's tests, each test, and every test at once; null where the card cannot
   * test now. */
  retest?: Retest | null
}

/** Test again for the pieces of proof that are tests, wherever they show. */
const RetestCtx = createContext<Retest | null>(null)

/** Opened at 'tests' or 'test:T3' (openView('evidence', 'test:T3')): By test, with that scenario open. */
function testFocus(task: string): { view: 'behaviour' | 'test'; open: string | null } {
  const f = peekFocus(task)
  if (f === 'tests') return { view: 'test', open: null }
  if (f?.startsWith('test:')) return { view: 'test', open: f.slice('test:'.length) }
  return { view: 'behaviour', open: null }
}

// What kind of evidence it is, never an action: nothing here may read as a button (a play triangle did, ux feedback).
const KIND_ICON: Record<EvidenceKind, ReactNode> = {
  scenario: <FlaskConical aria-hidden />,
  codex: <ShieldCheck aria-hidden />,
  contract: <FileCheck aria-hidden />,
  observation: <UserRound aria-hidden />,
  ci: <Workflow aria-hidden />
}

// How a behaviour is known (shared/showit.ts): only read in the code is not "Proven"; it is quieter than shown working.
const STATE_MARK: Record<ProofKind, { icon: ReactNode; className: string }> = {
  shown: { icon: <Check aria-hidden />, className: 'text-muted [&_svg]:text-ready' },
  tested: { icon: <Check aria-hidden />, className: 'text-muted [&_svg]:text-ready' },
  code: { icon: <FileCheck aria-hidden />, className: 'bg-transparent font-normal text-muted ring-1 ring-inset ring-border [&_svg]:text-faint' },
  stale: { icon: <Clock aria-hidden />, className: 'bg-needs-soft text-needs' },
  fails: { icon: <CircleX aria-hidden />, className: 'bg-failed-soft text-failed' },
  unproven: { icon: <CircleDashed aria-hidden />, className: 'text-muted [&_svg]:text-faint' }
}

function StateMark({ state, items, untested, soon, yours }: { state: EvidenceState; items: RecEvidence[]; untested?: boolean; soon?: boolean; yours?: boolean }) {
  const kind = proofKind(state, items)
  const s = STATE_MARK[kind]
  // Flow tests it by itself: nothing is asked of the person, so the chip is quiet and says so only in its tooltip.
  const quiet = soon && (state === 'stale' || state === 'unproven') ? state : null
  // Not proven, and the person's to try (Your step): the chip says so, not only that nothing proves it.
  const mine = yours && !quiet && (state === 'stale' || state === 'unproven')
  return (
    <span className={cn('inline-flex h-5 flex-none items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium [&_svg]:size-3', quiet ? 'text-muted [&_svg]:text-faint' : mine ? 'bg-needs-soft text-needs' : s.className)}
      title={quiet ? autoSoonTitle(quiet) : kind === 'shown' || kind === 'tested' ? `By ${provenBy(items)}` : undefined}
      data-testid="evidence-state" data-state={state} data-proof={kind} data-auto={quiet ? 'soon' : undefined} data-yours={mine ? '' : undefined}>
      {/* No way to run it: what has no proof was not tested, which is not failing to prove it. */}
      {mine ? <><Hand aria-hidden />Needs you</> : <>{s.icon}{kind === 'unproven' && untested ? 'Not tested by Flow' : PROOF_LABEL[kind]}</>}
    </span>
  )
}

/** Ask about this on a piece of evidence: whether its thread is open, its replies, and what opens it. */
const AskCtx = createContext<((e: RecEvidence) => { open: boolean; replies: number | undefined; onAsk: () => void }) | null>(null)

/** The finding that says why a failing test failed, where one does, and what opens it in Decisions. */
const FindingCtx = createContext<(e: RecEvidence) => { f: Finding; open: () => void } | null>(() => null)

/** Scrolls to a finding's row once Decisions shows it, and marks it for a moment. */
function goToFinding(key: string, tries = 30) {
  const el = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
  if (!el) return void (tries > 0 && requestAnimationFrame(() => goToFinding(key, tries - 1)))
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  el.dataset.focused = 'true'
  setTimeout(() => delete el.dataset.focused, 1600)
}

export function Evidence({ task, record, onProve, proving = null, onStep, onPane, built = true, session, onRecorded, untested, onCheck = null, checking = false, threads, tests, change, retest = null }: EvidenceProps) {
  const [{ view, open: openTest }, setView] = useState(() => testFocus(task))
  const groups = evidenceModel(record)
  // Proof no behaviour claims: the code checks are the list's first line; anything else is a row of its own.
  const scenarios = change?.s.test?.scenarios ?? tests?.test?.scenarios
  const { checks, other: loose } = useMemo(() => looseProof(record, scenarios), [record, scenarios])
  // Each row read as on Behaviour: its mark, the tab's progress, Next unread (design.md section 28). On a review the
  // marks stay (a row whose result changed in a later round says so), but they are not part of what stands before
  // posting (reading.ts).
  const reads = useMemo(() => evidenceReadItems(record, checks), [record, checks])
  const readOf = (key: string) => reads.find((r) => r.key === key) ?? null
  // Proof that ran (tests, what was seen, CI); a check of the code already says once under its behaviour that the
  // code changed after it was checked (prove-stays), and is never named by the walkthrough part it read. When Test
  // everything again's line already says the code changed, it adds only what rests on it: one sentence, not two.
  const saidChanged = Boolean(retest?.line)
  const staleProof = useMemo(() => staleLine(record.evidence.filter((e) => e.kind !== 'codex' && e.kind !== 'contract')
    .map((e) => ({ fresh: e.fresh, older: e.older, title: e.title })), 'result', saidChanged), [record, saidChanged])
  // Proof of a facet only: under its behaviour, else a group of its own (never dropped).
  const facetProof = facetEvidence(record)
  const orphans = facetProof.filter((f) => !f.owner)
  const root = useFocus(task)
  // Ask about this on any piece of evidence: its own thread, from a click or `a` on the row in focus.
  const asking = useAskThread(task, session === 'plan' ? 'plan' : 'discuss', record)
  const inline = useInlineAsk()
  useRowKeys(root, (id, row) => {
    const e = record.evidence.find((x) => x.id === id)
    if (e) asking.ask({ kind: 'evidence', e }, row)
  })
  const askOf = (e: RecEvidence) => ({
    open: asking.asking === askKey(task, e.id),
    replies: threads?.[askKey(task, e.id)],
    onAsk: () => asking.ask({ kind: 'evidence', e })
  })
  const [adding, setAdding] = useState(false)
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  // The code a row found only in the code points to, open in the side sheet.
  const [code, setCode] = useState<CodeRef | null>(null)
  const all = groups.flatMap((g) => g.groups)
  // The rows and a screen's parts inside them (its words, states and waits): each its own proof, tests and Show it working.
  const every = all.flatMap((x) => [x, ...x.parts])
  // Each piece of proof lives under the first behaviour it proves, then under the first of a screen's parts.
  const home = new Map<string, string>()
  for (const x of all) for (const e of x.items) if (!home.has(e.id)) home.set(e.id, x.b.id)
  for (const x of all) for (const p of x.parts) for (const e of p.items) if (!home.has(e.id)) home.set(e.id, p.b.id)

  // A scenario asked about is the same thread as its evidence (test:T1); a case not run yet has a thread of its own.
  const askTest = (r: { id: string; name: string }, at: Element) => {
    const e = record.evidence.find((x) => x.id === `test:${r.id}`)
    if (e) asking.ask({ kind: 'evidence', e }, at)
    else inline?.open(at, { key: askKey(task, `test:${r.id}`), task, quote: { text: r.name, where: 'Evidence · By test', about: null, item: null } })
  }
  const label = (id: string) => {
    const b = record.behaviours.find((x) => x.id === id)
    if (b) return behaviourTitle(b)
    const d = record.decisions.find((x) => x.id === id)
    return d ? `${d.title}${d.chosen ? `: ${d.chosen}` : ''}` : null
  }
  const empty = !all.length && !loose.length && !checks.length && !facetProof.length
  // One row, or (`nested`) one of a screen's parts inside its row: the same proof, tests and Show it working, read
  // with the screen's row rather than marked on its own.
  const rowOf = (x: EvidenceGroup, nested: boolean): ReactNode => {
    const plan = provePlan(record, x.b)
    const scenarios = scenariosOf.get(x.b.id) ?? []
    return (
      <Behaviour key={x.b.id} task={task} g={x} home={home} facetProof={nested ? [] : facetProof.filter((f) => f.owner === x.b.id)} onProve={onProve} onZoom={setZoom} plan={plan} onCheck={onCheck} checking={checking}
        record={record} onCode={setCode} nested={nested} renderPart={(p) => rowOf(p, true)}
        run={rowRun(run, x.b.id, scenarios)} busy={Boolean(run) || Boolean(show.run)} onStep={onStep} untested={untested} retest={retest} scenarios={scenarios}
        read={nested ? null : readOf(`e:${x.b.id}`)} show={change && built && offersShow(kind, proofOf.get(x.b.id)!) ? show : null}
        slot={rowSlot({ id: x.b.id, state: x.state, scenarios, tests: rowsByTest, rerun: Boolean(plan.tests.length || !plan.stays.length), auto })} />
    )
  }
  // The test run going on (a click here, Flow's own, or a whole pass) and what each row offers instead of a button.
  const auto = change ? autoProveOf(change.s) : null
  const testView = tests?.test ?? change?.s.test
  const rowsByTest = testRows(testView)
  const scenariosOf = new Map(every.map((x) => [x.b.id, scenariosFor(record, x.b)]))
  // Show it working (shared/showit.ts): a row's tests are its own and the cases kept for it. While it runs, it is the
  // run the rows and the top line speak of.
  const kind = change?.kind ?? tests?.kind ?? 'build'
  const kept = testView?.added?.scenarios ?? []
  const showScenarios = (id: string) => [...(scenariosOf.get(id) ?? []), ...kept.filter((c) => c.proves?.includes(id)).map((c) => c.id)]
  const proofOf = new Map(every.map((x) => [x.b.id, proofKind(x.state, x.items)] as const))
  const gatherIds = change && built ? every.filter((x) => gathers(kind, proofOf.get(x.b.id)!)).map((x) => x.b.id) : []
  const show = useShowIt(task, change?.s, showScenarios)
  const run = show.run ? null : proofRun(testView?.running, proving, auto)
  const line = runLine(run, every.map((x) => ({ id: x.b.id, scenarios: scenariosOf.get(x.b.id) ?? [] })))
  const checksOf = useScenarioChecks(change?.s ?? (tests?.test ? { test: tests.test } as TaskStatus : null))
  // A failing test's finding: one the review found where the test points, opened in Decisions.
  const pub = usePublished(task)
  const findingOf = (e: RecEvidence) => {
    if (e.kind !== 'scenario' || e.result !== 'fails') return null
    const f = findingFor(change?.s.findings?.open, testView?.scenarios?.find((x) => x.id === e.scenario))
    return f && { f, open: () => (pub?.open?.('decisions', f.key), goToFinding(f.key)) }
  }
  // A scenario of the change that fits no behaviour: "Also tested", failures first, never folded away.
  const alsoTested = loose.filter((e) => e.kind === 'scenario').sort((a, b) => Number(b.result === 'fails') - Number(a.result === 'fails'))
  const untied = loose.filter((e) => e.kind !== 'scenario')
  // Nothing built and nothing recorded yet: the behaviours are Behaviour's to list; here there is no proof to show.
  const unbuilt = !built && !record.evidence.length && !empty

  const captured = change && <Captured task={task} kind={change.kind} s={change.s} session={session === 'plan' ? 'plan' : 'discuss'} />
  if (empty && !tests && !change)
    return (
      <div ref={root} data-testid="evidence-view">
        <EmptyState title="Nothing to prove yet" line="Once the plan names what the change will do, each behaviour and what proves it shows here." testid="evidence-empty" />
      </div>
    )

  // Test everything again, in the list's header: every test on the code as it is, the cases the person added too.
  const full = retest && (testView?.scenarios?.length || testView?.added?.scenarios.length) ? <FullRetest retest={retest} place="header" /> : null
  const fullLine = full && retest && <FullRetest retest={retest} place="line" />
  const switcher = tests && (
    <div className="segmented small" role="radiogroup" aria-label="Show the evidence" data-testid="evidence-switch">
      {(['behaviour', 'test'] as const).map((v) => (
        <button key={v} type="button" role="radio" aria-checked={view === v} className={view === v ? 'on' : ''}
          onClick={() => setView({ view: v, open: null })} data-testid={`evidence-by-${v}`}>{v === 'behaviour' ? 'By behaviour' : 'By test'}</button>
      ))}
    </div>
  )

  if (tests && view === 'test')
    return (
      <div ref={root} className="flex flex-col gap-4" data-testid="evidence-view" data-view="test">
        <BackTo task={task} here="evidence" />
        <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
          {switcher}
          <span className="flex-1" />
          {full}
        </div>
        {fullLine}
        <Tests task={task} {...tests} retest={retest} onAsk={askTest} asking={(id) => asking.asking === askKey(task, `test:${id}`)} onZoom={setZoom} label={label} open={openTest} />
        {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
        {asking.sheet}
      </div>
    )

  return (
    <AskCtx.Provider value={askOf}>
    <RetestCtx.Provider value={retest}>
    <FindingCtx.Provider value={findingOf}>
    <ScenariosCtx.Provider value={checksOf}>
    <div ref={root} className="flex flex-col gap-6" data-testid="evidence-view" data-view="behaviour">
      <BackTo task={task} here="evidence" />
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        {switcher}
        {/* No count of what is proven here: the header says it, and each behaviour its own (QA, 2026-12-13). What is
            read is the tab's own progress. */}
        {!unbuilt && <ReadBar task={task} tab="evidence" items={reads} />}
        <span className="flex-1" />
        {!unbuilt && full}
        {!adding && built && <Button variant="outline" size="sm" onClick={() => setAdding(true)} data-testid="add-observation"><Eye />Add what you saw</Button>}
      </div>
      {empty && <EmptyState title="Nothing to prove yet" line="Once the plan names what the change will do, each behaviour and what proves it shows here." testid="evidence-empty" />}
      {unbuilt && <EmptyState title="Nothing to prove yet" line="Flow tests the change once it is built. What proves each behaviour shows here." testid="evidence-unbuilt" />}
      {adding && (
        <AddObservation task={task} behaviours={all.map((g) => g.b)} session={session} onPane={onPane}
          onClose={() => setAdding(false)} onRecorded={() => (setAdding(false), onRecorded?.())} />
      )}
      {/* One list, in the record's order: never headed by the kind of question a behaviour answers (QA, 2026-12-13).
          The code checks lead it, in one line; they show nowhere else. */}
      {(all.length > 0 || checks.length > 0) && !unbuilt && (
        <section className="flex flex-col gap-2" data-testid="evidence-group">
          {/* Test everything again's line: the code changed since the last full test, or it waits its turn. */}
          {fullLine}
          {/* Out of date, said once for the tab: only what rests on code that changed (staleLine), never a chip per row. */}
          {staleProof && <p className="m-0 px-1 text-[12px] text-muted" data-testid="evidence-stale">{staleProof}.</p>}
          {checks.length > 0 && <CodeChecks task={task} checks={checks} kind={change?.kind ?? tests?.kind ?? 'build'} read={readOf('e:checks')} onZoom={setZoom} />}
          {/* A run nobody clicked a row for (a whole pass, Flow's own): one line here, never a spinner on every row. */}
          {line && (
            <div role="status" className="flex items-center gap-2 px-1 text-[12px] text-muted" data-testid="evidence-run-line">
              <Loader2 className="size-3.5 flex-none animate-spin" aria-hidden />{line}
            </div>
          )}
          {/* Real evidence for what is only read in the code: one quiet button, or the one line while it runs. */}
          {change && built && !line && <GatherLine task={task} show={show} ids={gatherIds} onPane={onPane} />}
          {all.map((x) => rowOf(x, false))}
        </section>
      )}
      {/* The change's tests that fit no behaviour: what they saw in plain words, a failure first and in view. */}
      {alsoTested.length > 0 && (
        <section className="flex flex-col gap-2" data-testid="evidence-also-tested">
          <div className="flex items-center gap-3 text-[12px] text-muted" role="separator">
            <span>Also tested</span>
            <span className="h-px flex-1 bg-border" aria-hidden />
          </div>
          <div className="divide-y divide-border rounded-[10px] border border-border bg-surface">
            {alsoTested.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={setZoom} />)}
          </div>
        </section>
      )}
      {/* Proof tied to no behaviour, only when there is any: under a quiet divider, each a row of its own. */}
      {(orphans.length > 0 || untied.length > 0) && (
        <section className="flex flex-col gap-2" data-testid="evidence-untied">
          <div className="flex items-center gap-3 text-[12px] text-muted" role="separator" data-testid="evidence-untied-divider">
            <span>Not tied to one behaviour</span>
            <span className="h-px flex-1 bg-border" aria-hidden />
          </div>
          {orphans.map((f) => (
            <div key={f.facet.id} className="rounded-[10px] border border-border bg-surface" data-testid="evidence-facet-group" data-entity={f.facet.id}>
              <div className="px-4 pt-2.5 text-[12px] text-muted"><BehaviourTitle b={f.facet} plain /></div>
              <div className="divide-y divide-border">
                {f.items.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={setZoom} />)}
              </div>
            </div>
          ))}
          {untied.length > 0 && (
            <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid="evidence-loose">
              {untied.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={setZoom} />)}
            </div>
          )}
        </section>
      )}
      {captured}
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
      {code && <CodeSheet key={code.repo + ':' + code.path} task={task} at={code} onClose={() => setCode(null)} />}
      {asking.sheet}
    </div>
    </ScenariosCtx.Provider>
    </FindingCtx.Provider>
    </RetestCtx.Provider>
    </AskCtx.Provider>
  )
}

function Behaviour({ task, g, home, facetProof, onProve, run, busy, slot, onStep, onZoom, plan, onCheck, checking, untested, read, show, retest, scenarios, record, onCode, nested = false, renderPart }: {
  task: string
  /** One of a screen's parts (its words, a state, a wait) inside the screen's row: one line that opens in place, no
   * mark of its own (it is read with the screen). */
  nested?: boolean
  /** A part of this screen's row, drawn as a row of its own kind (`nested`). */
  renderPart: (p: EvidenceGroup) => ReactNode
  /** The card's record: what a row found only in the code shows of it (CodeProof.tsx). */
  record: CardRecord
  /** Opens a line of code in the side sheet. */
  onCode: (ref: CodeRef) => void
  /** Test again on the behaviour's tests (`scenarios`); null where the card cannot test now. */
  retest: Retest | null
  scenarios: string[]
  /** Show it working (ShowIt.tsx), where the row offers it; null where it does not. */
  show: ShowIt | null
  /** The row as it is read: its Mark read, and folded to its line once read. */
  read: ReadItem | null
  untested?: boolean
  /** Proof of one of its facets only, each with the facet it is about. */
  facetProof: ReturnType<typeof facetEvidence>
  onCheck: EvidenceProps['onCheck']
  checking: boolean
  g: EvidenceGroup
  /** What Prove it reruns (its tests), and what it cannot redo. */
  plan: ReturnType<typeof provePlan>
  /** Where each piece of proof shows in full. */
  home: Map<string, string>
  onProve: EvidenceProps['onProve']
  /** What this row shows of the test run going on (shared/autoprove.ts rowRun). */
  run: RowRun
  /** A test run is going on: Prove it and Try again wait their turn, never refused. */
  busy: boolean
  /** What the row offers where Prove it was (shared/autoprove.ts rowSlot). */
  slot: RowSlot | null
  onStep?: () => void
  onZoom: (z: Zoomed) => void
}) {
  const [starting, setStarting] = useState(false)
  // A check of the code is not a row of its own: its title is the walkthrough part it read, and its claim counts are
  // the engine's. It is a line under the title, with what is shown in full under another behaviour
  // that you cannot watch. What you can watch shown under another row is one line, "Also shown by", each name opening
  // it in place (P2-7; 2026-12-14).
  const own = g.items.filter((e) => home.get(e.id) === g.b.id && e.kind !== 'codex')
  const also = alsoShownBy(g.items, home, g.b.id)
  // The tests shown in full under this row: each has its own Test again, so a proven row need not say it again.
  const ownTests = new Set(own.map((e) => e.scenario).filter((x): x is string => Boolean(x)))
  // Marked read, it folds to its title, dimmed, its status still in view; a click opens it again, still read. Opened at
  // it, or at proof shown only inside it, from anywhere, it opens too, still read.
  const inside = [...own, ...facetProof.flatMap((f) => f.items)].map((e) => e.id).concat(g.parts.flatMap((p) => [p.b.id, ...p.items.map((e) => e.id)]))
  const r = useReadRow(task, read, inside)
  // A screen's part is one line until opened; opened at it from anywhere (a chip on Behaviour, Next unread), it opens.
  const [opened, setOpened] = useState(false)
  const partIds = useMemo(() => [g.b.id, ...g.items.map((e) => e.id)].join('\n'), [g.b.id, g.items])
  useEffect(() => {
    if (!nested) return
    const ids = new Set(partIds.split('\n'))
    const look = () => {
      const id = peekFocus(task)
      if (id && ids.has(id)) setOpened(true)
    }
    look()
    return watchFocus((t) => t === task && requestAnimationFrame(look))
  }, [nested, task, partIds])
  const folded = r.collapsed || (nested && !opened)
  const start = () => (setStarting(true), void onProve!(g.b).finally(() => setStarting(false)))
  const waitWhy = busy ? 'A test run is going on; this one starts after it' : undefined
  // Asked while the card was busy: it waits its turn, with Cancel.
  const queued = !run && retest?.state(scenarios) === 'queued'
  const quiet = 'inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted'
  const link = 'cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:text-faint disabled:no-underline'
  const retry = onProve && <button type="button" className={link} disabled={starting} title={waitWhy} onClick={start} data-testid="prove-retry">{starting ? 'Starting…' : 'Try again'}</button>
  // The status and button slot: the spinner only where Prove it was clicked; the rows the same test proves say it
  // quietly; where Flow could not prove it, the row says why (under its title) instead of a button. Where Flow will
  // prove it by itself, the row offers nothing and its state chip is quiet (design.md section 30).
  const selfTested = run === 'auto' || (!run && slot?.kind === 'auto')
  const prove = run === 'clicked'
    ? <span role="status" className={quiet} data-testid="proving"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing it again…</span>
    : run === 'auto' ? <span role="status" className={quiet} data-testid="proving-auto"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing…</span>
    : run === 'also' ? <span className={cn(quiet, 'text-faint')} data-testid="also-rechecked" title="The test that shows this is part of the run going on">Also rechecked by this run</span>
    : queued && retest ? <Queued onCancel={() => void retest.cancel(scenarios)} />
    // Nothing to rerun when all that is out of date is a code check or CI: the row says so instead.
    : slot?.kind === 'prove' && onProve
      ? <Button variant="outline" size="sm" loading={starting} title={waitWhy}
          onClick={start} data-testid="prove-it">{plan.stays.length || g.items.some((e) => e.kind === 'scenario') ? 'Test again' : 'Prove it'}</Button>
    // A test Flow couldn't run: Try again is Flow's other go, beside the line that hands it to the person.
    : slot?.kind === 'retry' || slot?.kind === 'try-it' ? retry
    // Any other row with tests behind it: Test again, whenever the person likes; a button where it fails. A row that
    // offers Show it working has that instead: it runs the behaviour's test again, in the app, with video.
    : retest && scenarios.length && !show && (g.state !== 'proven' || scenarios.some((id) => !ownTests.has(id)))
      ? <RetestLink retest={retest} ids={scenarios} strong={g.state === 'fails'} quietWhileTesting />
    : null
  // What the person can do where Flow could not prove it: a line under the title that opens Your step (what to do,
  // where, It worked / It didn't), in place of asking for a click. Never a dead end.
  const said = run ? null : slot?.kind === 'needs-you' || slot?.kind === 'try-it'
    ? <button type="button" onClick={() => onStep?.()} className={cn(link, 'text-left text-needs')} data-testid={slot.kind === 'try-it' ? 'prove-try-it' : 'prove-needs-you'}>{slot.text}</button>
    : show?.failed?.row === g.b.id ? <WhyLine why={show.failed.why} task={task} />
    : null
  // Show it working, while its own run goes on or while it waits its turn, comes before what a test run says of the row.
  const showing = show?.run?.behaviours.includes(g.b.id) || show?.queued.includes(g.b.id) || capturing(show?.auto ?? null, g.b.id)
  const showSlot = show && <ShowItSlot id={g.b.id} fails={g.state === 'fails'} show={show} />
  const checked = g.items.filter((e) => e.kind === 'codex' || (home.get(e.id) !== g.b.id && !watchable(e)))
  // "Checked against the code" only where it is news: never beside a test that ran, nor where the chip says it.
  const kinds = [...new Set(checked.map((e) => e.kind))].filter((k) => k !== 'codex' || saysCodeCheck(g.state, g.items))
  // A title that already says the outcome (a test standing in for a behaviour, a state by what it shows) does not say
  // it twice.
  const after = g.b.after && !behaviourTitle(g.b).toLowerCase().includes(plainText(g.b.after).toLowerCase()) ? g.b.after : null
  // A code check by its result alone: its title is the walkthrough part it read. Out of date, it is the
  // line above instead. Other kinds by name.
  const result = (e: RecEvidence) => (e.result === 'fails' ? ' (fails)' : e.result === 'unsure' ? ' (not confirmed)' : '')
  const checkWords = (k: EvidenceKind) => {
    const of = checked.filter((e) => e.kind === k && (k !== 'codex' || e.fresh))
    if (!of.length) return null
    if (k === 'codex') return `${KIND_LABEL[k]}${of.some((e) => e.result === 'fails') ? ': it fails' : of.some((e) => e.result === 'unsure') ? ': not confirmed' : ''}`
    return `${KIND_LABEL[k]}: ${of.map((e) => `‘${plainText(e.title)}’${!e.fresh ? ' (out of date)' : result(e)}`).join(', ')}`
  }
  const checkedLine = kinds.map(checkWords).filter(Boolean).join(' · ')
  const recheck = onCheck && plan.stays.some((e) => e.kind === 'codex')
  // Found only in the code: the row shows that code (and a screenshot of its screen), never only says so.
  const codeOnly = proofKind(g.state, g.items) === 'code'
  // A screen's part, folded: one line, where it is and its words, its state; a click opens the rest in place.
  const words = nested ? partWords(g.b) : null
  const title = words?.words
    ? <><span className="text-muted">{words.where}</span> <span>“{words.words}”</span></>
    : <BehaviourTitle b={g.b} plain />
  const toggle = nested ? () => setOpened((o) => !o) : undefined
  return (
    <div className={cn(nested
      ? 'transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60'
      : 'rounded-[10px] border border-border bg-surface transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60', r.collapsed && 'cursor-pointer')}
      data-entity={g.b.id} data-testid="evidence-behaviour" data-state={g.state} data-part={nested ? g.b.kind ?? '' : undefined}
      data-open={nested ? String(opened) : undefined} {...r.props}>
      {/* The title, then what it offers, its state and Mark read beside it, and under the title what proves it. In a
          narrow column (the browser pane open beside the card) the title takes the whole width and the rest is one
          line under it, lined up with it, then what proves it, the whole width too. */}
      <div className={cn('grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 narrow:grid-cols-1 narrow:gap-y-1', nested ? 'py-1.5 pr-4 pl-3' : 'px-4', !nested && (r.collapsed ? 'py-2' : 'py-3'))} data-testid="evidence-head">
        <div className={cn('col-start-1 row-start-1 min-w-0', nested ? 'text-[12.5px]' : 'text-[13px] font-medium')}>
          {/* The state chip says "Not proven"; the title does not say it again. */}
          {nested
            ? <button type="button" onClick={toggle} aria-expanded={opened} data-testid="evidence-part-toggle"
                className="flex min-h-6 w-full min-w-0 cursor-pointer items-start gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                <ChevronRight className={cn('mt-1 size-3 flex-none text-muted transition-transform duration-150', opened && 'rotate-90')} aria-hidden />
                <span data-testid="evidence-title" className="min-w-0">{title}</span>
              </button>
            : <span data-testid="evidence-title" className={cn(r.collapsed && 'line-clamp-1 font-normal text-muted')}>{title}</span>}
          {r.changes && <div className="font-normal">{r.changes}</div>}
        </div>
        <div className={cn('col-start-2 row-span-2 row-start-1 flex max-w-full min-w-0 flex-wrap items-start gap-2 empty:hidden narrow:col-start-1 narrow:items-center narrow:[&>span]:mt-0 narrow:row-span-1 narrow:row-start-2', nested && 'narrow:pl-[18px]')} data-testid="evidence-status">
          {/* Folded, a part says only what goes on with it (Testing…, Up next, Flow is capturing this); opened, what it offers. */}
          {!r.collapsed && (folded ? (showing ? showSlot : null) : (showing ? showSlot : prove ?? showSlot))}
          <StateMark state={g.state} items={g.items} untested={untested} soon={selfTested} yours={!run && (slot?.kind === 'needs-you' || slot?.kind === 'try-it')} />
          {r.mark && <span className="-mt-0.5 flex-none">{r.mark}</span>}
        </div>
        {!folded && <div className={cn('col-start-1 min-w-0', nested ? 'pl-[18px] text-[12.5px]' : 'text-[13px]')} data-testid="evidence-detail">
          {plan.line && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] font-normal text-needs" data-testid="prove-stays">
              <span>{plan.line}</span>
              {recheck && (checking
                ? <span role="status" className="inline-flex items-center gap-1 text-muted" data-testid="checking"><Loader2 className="size-3 animate-spin" aria-hidden />Checking again…</span>
                : <button type="button" onClick={() => void onCheck!()} data-testid="check-again"
                    className="cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline">Check again</button>)}
            </div>
          )}
          {checkedLine && <div className="mt-1 text-[12px] font-normal text-muted" data-testid="also-checked">{checkedLine}</div>}
          {said && <div className="mt-1 text-left text-[12px] font-normal text-muted" data-testid="prove-said">{said}</div>}
          {(g.b.before || after) && !words?.words && (
            <div className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-[12px] font-normal">
              {g.b.before && <><span className="text-muted">Before</span><span className="text-muted"><RowText text={g.b.before} /></span></>}
              {after && <><span className="text-muted">{g.b.before ? 'Now' : 'After'}</span><span><RowText text={after} /></span></>}
            </div>
          )}
          <Facets facets={g.facets} />
        </div>}
      </div>
      {!folded && (own.length + also.length + facetProof.length > 0 || codeOnly) && (
        <div className={cn('divide-y divide-border', nested ? 'mr-4 mb-2 ml-[30px] rounded-md border border-border' : 'border-t border-border')}>
          {codeOnly && <CodeProof task={task} b={g.b} record={record} onOpen={onCode} onZoom={(src, items) => onZoom({ ...(items.find((m) => m.src === src) ?? { src }), items })} />}
          {own.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={onZoom} soon={selfTested} />)}
          {also.length > 0 && <AlsoShownBy task={task} items={also} onZoom={onZoom} />}
          {facetProof.map((f) => (
            <div key={f.facet.id} data-testid="evidence-facet-proof" data-entity={f.facet.id}>
              <div className="px-4 pt-2.5 text-[12px] text-muted"><BehaviourTitle b={f.facet} plain /></div>
              {f.items.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={onZoom} />)}
            </div>
          ))}
        </div>
      )}
      {/* A screen's words, states and waits: inside its row, a line each, by kind (2026-12-15). */}
      {!r.collapsed && g.parts.length > 0 && (
        <div className="border-t border-border pb-1" data-testid="evidence-parts">
          {screenParts(g.parts).map((k) => (
            <div key={k.kind} data-testid="evidence-parts-group" data-kind={k.kind}>
              <div className="px-4 pt-2.5 pb-0.5 text-[12px] font-medium text-muted" data-testid="evidence-parts-label">{k.label}</div>
              {k.parts.map((p) => renderPart(p))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * What a behaviour changes underneath (routes, tables, migrations): one sentence, its rows folded under it (QA fresh
 * P7). Where it shows (its screens, states, waits) is Behaviour's to say: here it read the same on every row and said
 * nothing about the proof (2026-12-14).
 */
function Facets({ facets }: { facets: RecBehaviour[] }) {
  const under = facets.filter(isUnderneath)
  const line = underneathLine(under)
  return line ? <FacetFold label={line} facets={under} testid="evidence-underneath" /> : null
}

function FacetFold({ label, facets, testid }: { label: string; facets: RecBehaviour[]; testid: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="mt-1 text-[12px] font-normal" data-testid={testid}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid={`${testid}-toggle`}
        className="cursor-pointer text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:underline">
        {label}
      </button>
      {open && (
        <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 p-0">
          {facets.map((f) => <li key={f.id} className="text-muted" data-testid="evidence-facet" data-entity={f.id}><BehaviourTitle b={f} plain /></li>)}
        </ul>
      )}
    </div>
  )
}

const RESULT: Record<EvidenceResult, string> = { holds: 'holds', fails: 'fails', unsure: 'not confirmed' }

/**
 * The code checks, one line at the list's top: "Code checks · lint, format and type check, all passed". A failure says
 * which in plain words and opens it at first; each check's row has what it printed and Ask. Read like a behaviour, its
 * mark holds each check's result, so when one changes it says which ("Changed since your last round: lint now fails").
 */
function CodeChecks({ task, checks, kind, read, onZoom }: { task: string; checks: RecEvidence[]; kind: 'build' | 'review'; read: ReadItem | null; onZoom: (z: Zoomed) => void }) {
  const r = useReadRow(task, read)
  const { marks } = useReadMarks(task)
  const line = checksLine(checks)
  const [opened, setOpen] = useState(line.state === 'failed')
  const open = opened && !r.collapsed
  const changed = r.state === 'changed' && read ? changedLine(checksChanged(marks?.[read.key], checks), kind) : null
  return (
    <div className={cn('rounded-[10px] border border-border bg-surface transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60', r.collapsed && 'cursor-pointer')}
      data-testid="code-checks" data-entity="code-checks" data-state={line.state} data-open={open ? '' : undefined} {...r.props}>
      <div className="flex min-w-0 items-center gap-2 px-4 py-1.5">
        <button type="button" aria-expanded={open} data-testid="code-checks-toggle"
          onClick={() => (r.collapsed ? (r.expand(), setOpen(true)) : setOpen((v) => !v))}
          className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
          <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <span className={cn('min-w-0 flex-1 truncate', r.collapsed ? 'text-muted' : 'font-medium')}>
            The project’s own checks
            <span className={cn('font-normal', line.state === 'failed' ? 'text-failed' : line.state === 'passed' ? 'text-muted' : 'text-needs')} data-testid="code-checks-line"> · {line.text}</span>
          </span>
        </button>
        {r.mark}
      </div>
      {changed && <div className="-mt-1 px-4 pb-2 pl-9 text-[12px] text-needs" data-testid="code-checks-changed">{changed}</div>}
      {open && (
        <div className="divide-y divide-border border-t border-border">
          {checks.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={onZoom} printed />)}
        </div>
      )}
    </div>
  )
}

/**
 * Proof shown in full under another behaviour that this one rests on too: one line naming each, "Also shown by: Empty
 * name, v1 · Disallowed character". A name opens that proof right here, the same as under its own row (what it did,
 * what it saw, its video and screenshots), and closes again; nothing jumps, and no read mark changes.
 */
function AlsoShownBy({ task, items, onZoom }: { task: string; items: RecEvidence[]; onZoom: (z: Zoomed) => void }) {
  const [open, setOpen] = useState<string[]>([])
  const toggle = (id: string) => setOpen((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))
  return (
    <div data-testid="evidence-also">
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 px-4 py-1.5 text-[12px] text-muted" data-testid="evidence-also-line">
        <span>Also shown by:</span>
        {items.map((e, i) => {
          const on = open.includes(e.id)
          return (
            <span key={e.id} className="inline-flex min-w-0 items-center gap-1.5">
              {i > 0 && <span aria-hidden className="text-faint">·</span>}
              <button type="button" onClick={() => toggle(e.id)} aria-expanded={on} data-testid="evidence-also-name" data-kind={e.kind} data-id={e.id}
                className={cn('inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60', on ? 'font-medium text-text' : 'text-muted')}>
                <ChevronRight className={cn('size-3 flex-none transition-transform duration-150', on && 'rotate-90')} aria-hidden />
                <RowText text={shownByName(e)} />
              </button>
            </span>
          )
        })}
      </div>
      {items.filter((e) => open.includes(e.id)).map((e) => (
        <div key={e.id} className="border-t border-border bg-surface-2/40" data-testid="evidence-also-peek" data-id={e.id}>
          <ProofItem task={task} e={e} onZoom={onZoom} />
        </div>
      ))}
    </div>
  )
}

// The one media viewer and the inline recording are Media.tsx's; named here too for the record's other views.
export { MediaViewer as Zoom, VideoTile, posterOf, type Zoomed } from '../Media'

/** `soon`: Flow tests its behaviour again by itself, so out of date is quiet here, not amber (design.md section 30).
 * `printed`: one of the project's own checks, opened from their line: what it printed is the point, shown as is.
 * Shown in a Behaviour row (behaviour/Layers.tsx), it says its result even when it holds (`result`), with what it
 * checked under what it saw (`below`); there the row's own Ask is the one, so it has none (no AskCtx), and it is no
 * ask row either: a highlight in it opens the thread of the behaviour it sits in (InlineAsk), as any passage would. */
export function ProofItem({ task, e, onZoom, soon = false, printed, result = false, below }: { task: string; e: RecEvidence; onZoom: (z: Zoomed) => void; soon?: boolean; printed?: boolean; result?: boolean; below?: ReactNode }) {
  const images = e.media.filter((m) => m.kind === 'image')
  const video = e.media.find((m) => m.kind === 'video')
  // ←/→ in the viewer go through this piece of proof's own media: its recording, then its screenshots.
  const items: Media[] = [...(video ? [{ src: fileUrl(task, video.path), video: true }] : []), ...images.map((m) => ({ src: fileUrl(task, m.path) }))]
  const open = (src: string) => onZoom({ ...items.find((m) => m.src === src)!, items })
  const link = e.url ?? e.media.find((m) => m.kind === 'link')?.path ?? null
  const ask = useContext(AskCtx)?.(e) ?? null
  const retest = useContext(RetestCtx)
  const failed = !printed && e.kind === 'scenario' && e.result === 'fails' && e.fresh
  return (
    <div className="group/ask flex min-w-0 gap-2.5 px-4 py-2.5 outline-none transition-colors duration-150 focus-visible:bg-hover data-[focused=true]:bg-hover" data-testid="evidence-item" data-kind={e.kind} data-fresh={e.fresh}
      tabIndex={0} data-ask-row={ask ? e.id : undefined} data-entity={e.id}>
      <span className={cn('mt-0.5 flex size-4 flex-none items-center justify-center text-muted [&_svg]:size-3.5', e.result === 'fails' && 'text-failed')} title={KIND_LABEL[e.kind]} aria-label={KIND_LABEL[e.kind]}>{KIND_ICON[e.kind]}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13px]">
          <span className="min-w-0">{e.kind === 'observation' ? 'You saw' : <RowText text={e.title} />}</span>
          <RanAgainst apps={e.apps} />
          {/* What it is, and its result only when that is news: the behaviour's chip already says it is proven, and
              "You saw" already says who. */}
          {(e.kind !== 'observation' || result || (e.fresh && e.result !== 'holds')) && (
            <span className="text-[12px] text-muted" data-testid="evidence-meta">
              {e.kind !== 'observation' && KIND_LABEL[e.kind]}
              {(result || (e.fresh && e.result !== 'holds')) && <>{e.kind !== 'observation' && ' · '}<span className={cn(e.result === 'fails' && 'text-failed', e.result === 'unsure' && 'text-needs')} data-testid="evidence-result">{RESULT[e.result]}</span></>}
            </span>
          )}
        </div>
        {failed ? <Failed e={e} /> : <Seen e={e} printed={printed} />}
        {below}
        {(video || images.length > 0) && (
          <div className="mt-2 flex flex-wrap gap-2">
            {video && <VideoTile src={fileUrl(task, video.path)} onOpen={() => open(fileUrl(task, video.path))} />}
            {images.slice(0, 4).map((m) => (
              <Shot key={m.path} src={fileUrl(task, m.path)} onOpen={() => open(fileUrl(task, m.path))} />
            ))}
            {images.length > 4 && <span className="self-center text-[12px] text-muted">+{images.length - 4}</span>}
          </div>
        )}
        {/* An API or command-line test has no screen to picture: what Flow sent and what came back stands in. */}
        {e.exchanges && e.exchanges.length > 0 && <Exchanges items={e.exchanges} max={2} className="mt-2" />}
      </div>
      <div className="flex flex-none flex-col items-end gap-1 text-[12px]">
        <div className="flex items-center gap-1">
          {/* A test, run again on the code as it is: this one alone. */}
          {retest && e.kind === 'scenario' && e.scenario && !printed && <RetestLink retest={retest} ids={[e.scenario]} className="h-6" />}
          {ask && <Replies n={ask.replies} onClick={ask.onAsk} />}
          {ask && <AskButton onClick={ask.onAsk} open={ask.open} />}
        </div>
        {/* When it was taken, and nothing more: out of date is said once for the tab (staleLine), never a chip per row.
            Why, for one that rests on code that changed or was kept from an earlier commit, is in its tooltip. */}
        {e.at && (
          <span className="text-muted" data-testid={e.fresh ? undefined : 'stale'} data-kept={e.kept ? 'true' : undefined}
            title={[new Date(e.at).toLocaleString(), e.kept && `${keptLine(e.kept)}.`, !e.fresh && `The code it rests on changed after this was checked.${soon ? ' Flow tests it again by itself.' : ''}`].filter(Boolean).join(' ')}>
            {timeAgo(e.at)}
          </span>
        )}
        {link && /^https:\/\/github\.com\//.test(link) && (
          <button type="button" className="inline-flex cursor-pointer items-center gap-1 text-muted hover:text-text" onClick={() => void flow().openGithub(link)}>
            Open<ExternalLink className="size-3" aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * A failing test in plain words, first: what should have happened, what did, and why when it is known, with the finding
 * that covers it. Status codes, function names and the like are under Details, so the row never reads
 * as cryptic (2026-12-14).
 */
function Failed({ e }: { e: RecEvidence }) {
  const checks = useContext(ScenariosCtx).get(e.scenario ?? '')
  const finding = useContext(FindingCtx)(e)
  const w = failWords(e, checks)
  const [open, setOpen] = useState(false)
  const row = (label: string, text: string, testid: string, strong?: boolean) => (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className={cn('m-0 min-w-0', strong ? 'text-text' : 'text-muted')} data-testid={testid}><RowText text={text} /></dd>
    </>
  )
  return (
    <div className="mt-1 text-[12px]" data-testid="evidence-failed">
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        {w.expected && row('Expected', w.expected, 'failed-expected')}
        {w.happened && row('What happened', w.happened, 'failed-happened', true)}
        {w.why && row('Why', w.why, 'failed-why')}
      </dl>
      {finding && (
        <p className="m-0 mt-1 text-muted" data-testid="failed-finding">
          This is finding:{' '}
          <button type="button" onClick={finding.open} className="cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline">
            <RowText text={plainText(finding.f.title)} />
          </button>
        </p>
      )}
      {w.raw && (
        <>
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="evidence-details"
            className="mt-0.5 cursor-pointer text-faint underline-offset-2 outline-none hover:text-text hover:underline focus-visible:underline">
            {open ? 'Hide details' : 'Details'}
          </button>
          {open && <pre className="m-0 mt-1 whitespace-pre-wrap break-words rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] text-muted" data-testid="evidence-raw">{w.raw}</pre>}
        </>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ add what you saw

const field = 'w-full min-w-0 rounded-md border border-border bg-bg px-2.5 text-[13px] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60'

function AddObservation({ task, behaviours, session, onPane, onClose, onRecorded }: {
  task: string
  behaviours: RecBehaviour[]
  session: string
  onPane?: () => void
  onClose: () => void
  onRecorded: () => void
}) {
  const [proves, setProves] = useState(behaviours[0]?.id ?? '')
  const [result, setResult] = useState<EvidenceResult>('holds')
  const [observed, setObserved] = useState('')
  const [shot, setShot] = useState<{ file: File; url: string; path?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Flow works out which behaviour it shows and whether it holds (POST …/record/draft); the person confirms it. The
  // fields are for picking it by hand, and for a flow that cannot draft.
  const [editing, setEditing] = useState(false)
  const [proposal, setProposal] = useState<EvidenceProposal | null>(null)
  const waiting = useWaitingForShot(task)
  const pick = useRef<HTMLInputElement>(null)

  useEffect(() => () => waitForShot(task, null), [task])
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot])

  const fromPane = () => {
    waitForShot(task, (file, path) => setShot({ file, url: URL.createObjectURL(file), path }))
    onPane?.()
  }

  /** Record: what it shows, worked out from what was seen, to confirm; with the fields open, as they say. */
  const next = async () => {
    setError(null)
    if (editing || proposal) return save()
    if (!observed.trim()) return setError('Say what you saw.')
    setBusy(true)
    const r = await flow().draftRecord(task, { session, item: { observed, source: shot ? 'screenshot' : null } })
    setBusy(false)
    const p = r.ok && r.value ? r.value.proposals.find((x): x is EvidenceProposal => x.kind === 'evidence') : null
    if (p) {
      setProposal(p)
      setProves(p.about[0])
      return setResult(p.result)
    }
    setEditing(true)
    if (!r.ok) setError(couldnt('work out what it shows', r.error))
    else if (r.value) setError("Flow couldn't tell which behaviour this shows. Pick it above.")
  }

  const save = async () => {
    setError(null)
    const pre = evidenceRequest({ task, proves: proves ? [proves] : [], result, observed })
    if ('error' in pre) return setError(pre.error)
    setBusy(true)
    let screenshot: string | null = null
    let attachment = null
    if (shot) {
      const up = await flow().upload(task, { name: shot.file.name, type: shot.file.type, bytes: await shot.file.arrayBuffer() })
      if (!up.ok || !up.value) {
        setBusy(false)
        return setError(couldnt('keep the screenshot', up.error))
      }
      attachment = up.value
      // POST /api/evidence takes the attachment's id.
      screenshot = up.value.id
    }
    const req = { ...pre, screenshot }
    const r = await flow().addEvidence(req)
    setBusy(false)
    if (!r.ok) return setError(couldnt('record what you saw', r.error))
    if (r.value?.recorded === false) {
      // Flow without the record's route: the observation goes to the conversation, with the screenshot.
      const b = behaviours.find((x) => x.id === proves)
      void sendTurn(task, session, `Record this as evidence that "${b?.statement ?? proves}" ${result === 'holds' ? 'holds' : result === 'fails' ? 'does not hold' : 'may not hold'}. What I saw: ${req.observed}`, attachment ? [attachment] : [])
    }
    onRecorded()
  }

  return (
    <form className="flex flex-col gap-2.5 rounded-[10px] border border-border bg-surface p-4" data-testid="observation-form"
      onSubmit={(e) => (e.preventDefault(), void next())}>
      <div className="flex items-center gap-2">
        <div className="flex-1 text-[13px] font-medium">Add what you saw</div>
        <Button type="button" variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X /></Button>
      </div>
      {editing && <>
      <label className="flex flex-col gap-1 text-[12px] text-muted">
        Behaviour
        <select className={cn(field, 'h-8')} value={proves} onChange={(e) => setProves(e.target.value)} data-testid="observation-behaviour">
          {behaviours.map((b) => <option key={b.id} value={b.id}>{labelLine(behaviourParts(b))}</option>)}
        </select>
      </label>
      <div className="flex flex-col gap-1 text-[12px] text-muted">
        It
        <div className="segmented small self-start" role="radiogroup" data-testid="observation-result">
          {(['holds', 'fails', 'unsure'] as const).map((r) => (
            <button key={r} type="button" role="radio" aria-checked={result === r} className={result === r ? 'on' : ''} onClick={() => setResult(r)}>
              {r === 'holds' ? 'Holds' : r === 'fails' ? 'Doesn’t hold' : 'Not sure'}
            </button>
          ))}
        </div>
      </div>
      </>}
      <label className="flex flex-col gap-1 text-[12px] text-muted">
        What you saw
        <textarea className={cn(field, 'min-h-[64px] py-1.5')} value={observed} onChange={(e) => setObserved(e.target.value)} placeholder="What you did and what happened" data-testid="observation-text" />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {shot ? (
          <span className="inline-flex items-center gap-2">
            <img src={shot.url} alt="" className="h-12 w-auto rounded-md border border-border" data-testid="observation-shot" />
            {shot.path && <span className="text-[12px] text-muted">{shot.path}</span>}
            <Button type="button" variant="ghost" size="sm" onClick={() => setShot(null)}>Remove</Button>
          </span>
        ) : (
          <>
            <Button type="button" variant="outline" size="sm" onClick={fromPane} loading={waiting} data-testid="observation-from-pane"
              title="Take a screenshot in the browser pane; it lands here">
              <Camera />{waiting ? 'Take it in the browser pane' : 'Screenshot from the browser pane'}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => pick.current?.click()}><ImagePlus />Choose an image</Button>
            <input ref={pick} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden
              onChange={(e) => { const f = e.target.files?.[0]; if (f) setShot({ file: f, url: URL.createObjectURL(f) }) }} />
          </>
        )}
        <span className="flex-1" />
        {!editing && !proposal && (
          <button type="button" onClick={() => setEditing(true)} className="cursor-pointer text-[12px] text-faint hover:text-text" data-testid="observation-edit">Edit fields</button>
        )}
        {!proposal && <Button type="submit" variant="outline" size="sm" loading={busy} data-testid="observation-save">Record</Button>}
      </div>
      {error && <span className="text-[12px] text-failed" role="alert">{error}</span>}
      {proposal && (
        <div className="flex min-w-0 items-start gap-2.5 rounded-md border border-border bg-surface-2 px-3 py-2" data-testid="observation-proposal">
          <ProposalIcon className="mt-[3px] size-3.5 flex-none text-muted" aria-hidden />
          <div className="min-w-0 flex-1 text-[13px] leading-5">
            <span className="text-muted">Shows that </span>
            <em className="font-medium text-text"><BehaviourTitle b={behaviours.find((b) => b.id === proves) ?? { statement: proves, kind: 'criterion' as RecBehaviour['kind'] }} plain /></em>
            <span className="text-muted"> {result === 'holds' ? 'holds' : result === 'fails' ? 'does not hold' : 'may not hold'}</span>
          </div>
          <button type="button" onClick={() => (setProposal(null), setEditing(true))} className="flex-none cursor-pointer self-center text-[12px] text-faint hover:text-text" data-testid="observation-proposal-edit">Edit fields</button>
          <Button type="submit" variant="outline" size="sm" loading={busy} data-testid="observation-confirm">Record</Button>
        </div>
      )}
    </form>
  )
}
