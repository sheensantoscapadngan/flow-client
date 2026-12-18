// The proof of a change (design.md sections 18 and 19), on the Behaviour tab: there is no Evidence tab (2026-12-18), a
// behaviour and its proof being one thing. Each behaviour's row opens to what proves it (RowProof): what it offers
// (Prove it or Test again, Show it working, the line to Your step), its proof one line each (only failing or
// needs-you proof open; a test's line opens to its full run), shown in full under the first behaviour it proves and
// named on later rows ("Also shown by", 2026-12-14), the proof of its facets, the code for a row found only in the
// code (CodeProof.tsx; Flow shows such rows working by itself once the code settles, ShowIt.tsx), its screen's words,
// states and waits, and Your step for a test of it Flow couldn't finish, opened. A failing test says, in plain words,
// what should have happened, what did and why, with the finding that covers it; the raw lines are under Details.
// The tab's header line (ProofHeader) holds Test everything again, Add what you saw (your own observation, with a
// screenshot from the browser pane), what is out of date, the project's own checks (read on their own), the test run
// going on and Gather evidence; its closing folds are "All N tests Flow ran" (Tests.tsx, the By test view that was),
// "Not tied to a behaviour" (each item read on its own) and "Everything the tests captured" (behaviour/Captured.tsx),
// then "+ a behaviour to check".
import { Camera, Check, ChevronRight, CircleDashed, CircleX, Clock, ExternalLink, Eye, FileCheck, FlaskConical, Hand, ImagePlus, Loader2, Plus, ShieldCheck, UserRound, Workflow, X } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  askKey,
  behaviourParts,
  behaviourTitle,
  evidenceFor,
  evidenceModel,
  evidenceRequest,
  evidenceState,
  facetEvidence,
  KIND_LABEL,
  proofFor,
  provePlan,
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
import { changedLine, checksChanged, checksLine, checksReadItem, looseProof, partWords, screenParts } from '../../../../shared/evidence'
import { readState, type ReadItem } from '../../../../shared/readmarks'
import { couldnt } from '../../../../shared/errors'
import { plainText } from '../../../../shared/display'
import { fileUrl, flow, timeAgo } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { RowText } from '../../ui/row-text'
import { Shot } from '../../ui/shot'
import { sendTurn } from '../Chat'
import { RanAgainst } from '../RepoChips'
import { CiChecks } from '../PrDetails'
import { toPrDetails } from '../../../../shared/github'
import { AskButton, Replies, useAskThread, useRowKeys } from './Ask'
import { useInlineAsk } from '../InlineAsk'
import { peekFocus, takeFocus, usePublished, useWaitingForShot, waitForShot, watchFocus } from './store'
import { AddCase, DraftCard, RunDetail, Tests, type TestsProps } from './Tests'
import { ProposalIcon } from './RecordDecision'
import { MediaViewer, OpenableImage, VideoTile, type Media, type Zoomed } from '../Media'
import { Replay } from '../Replay'
import { ReplayBrokeNote } from './ReplayBroke'
import { Captured } from '../behaviour/Captured'
import { BehaviourTitle } from '../behaviour/RowTitle'
import { labelLine } from '../../../../shared/rowlabel'
import { Exchanges } from '../Exchange'
import { useReadMarks, useReadRow } from './ReadMark'
import { autoProveOf, autoSoonTitle, proofRun, rowRun, rowSlot, runLine } from '../../../../shared/autoprove'
import { drafts, keptLine, staleLine, testRows, testsLine, type TestRow } from '../../../../shared/tests'
import { capturing, gathers, offersShow, PROOF_LABEL, proofKind, saysCodeCheck, type ProofKind } from '../../../../shared/showit'
import { alsoShownBy, failWords, findingFor, shownByName, watchable } from '../../../../shared/proofrow'
import type { Finding, TaskStatus } from '../../../../shared/types'
import type { YourStep } from '../../../../shared/step'
import { GatherLine, ScenariosCtx, Seen, ShowItSlot, useScenarioChecks, useShowIt, WhyLine, type ShowIt } from './ShowIt'
import { CodeProof } from './CodeProof'
import { CodeSheet } from '../behaviour/Side'
import { hasWalkthrough, type CodeRef } from '../../../../shared/behaviour'
import { FullRetest, Queued, RetestLink, type Retest } from './Retest'
import { YourStepPanel } from '../YourStep'
import type { EvidenceProposal } from '../../../../shared/draft'

/** What the Behaviour tab needs from its card to show each behaviour's proof (design.md sections 18 and 19): what runs
 * the tests, what the person adds, and the steps only they can do. */
export interface ProofSetup {
  record: CardRecord
  /** The card and its kind: which tests are code checks (its test pass), what the tests captured (its walkthrough). */
  change: { s: TaskStatus; kind: 'build' | 'review' }
  /** The conversation an observation or a question goes to. */
  session: string
  /** Runs the tests for a behaviour; null while the card cannot test (still planning, or a run holds it). */
  onProve: ((b: RecBehaviour) => Promise<void>) | null
  /** A test run started here (shared/autoprove.ts proofRun): the scenarios it asked for (null: all) and the behaviour
   * whose Prove it started it. That row spins; the others its tests prove say quietly that the run rechecks them. */
  proving?: { ids: string[] | null; behaviour: string | null } | null
  /** Opens the browser pane, for a screenshot of what you saw. */
  onPane?: () => void
  /** Whether there is anything built to see: a card still being planned or built has nothing, so no Add what you saw. */
  built?: boolean
  onRecorded?: () => void
  /** Checks the code again (writes the walkthrough for this code, which Codex checks); null where it cannot. */
  onCheck?: (() => Promise<unknown>) | null
  /** The card's threads and their turns (status `threads`): "2 replies" on a row that has one. */
  threads?: Record<string, number>
  /** A check of the code is running. */
  checking?: boolean
  /** Flow had no way to run the app: the count says not tested rather than not proven. */
  untested?: boolean
  /** "All N tests Flow ran": the card's end-to-end tests, the cases the person adds, and Run. */
  tests?: Omit<TestsProps, 'task'>
  /** Test again (Retest.tsx): on each behaviour's tests, each test, and every test at once; null where the card cannot
   * test now. */
  retest?: Retest | null
  /** Your step (YourStep.tsx): the tests Flow couldn't finish, each in the row of the behaviour it shows. */
  steps?: StepSetup | null
}

/** The card's waiting steps and what they do (YourStep.tsx useYourStep and YourStepPanel). */
export interface StepSetup {
  steps: YourStep[]
  groups: YourStep[][]
  /** Bumped by See what it needs: the row with the first step opens, and the step scrolls into view. */
  at: number
  onWalk: (st: YourStep) => void
  onRerun: ((ids: string[]) => Promise<void>) | null
  onMarked: () => void
}

/** Test again for the pieces of proof that are tests, wherever they show. */
const RetestCtx = createContext<Retest | null>(null)

/** Each test's full run (its steps, checks, timings, requests to mocks, media), for a test's line to open to. */
const RunCtx = createContext<{ rows: Map<string, TestRow>; label: (id: string) => string | null; onRefresh: () => void; test: TaskStatus['test'] } | null>(null)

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

/** A screen's part's state, beside its line inside the screen's row. */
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

/** The proof on a card, worked out once for the tab, for each row and fold to read (useProof). */
export interface ProofModel {
  task: string
  setup: ProofSetup
  record: CardRecord
  kind: 'build' | 'review'
  /** Each behaviour's proof as a group (its own, its screen's parts'), by the record's behaviour id. */
  groups: Map<string, EvidenceGroup>
  /** Where each piece of proof shows in full: under the first behaviour it proves, then under a screen's part. */
  home: Map<string, string>
  facetProof: ReturnType<typeof facetEvidence>
  /** The project's own checks (the header's line), and the rest of the proof no behaviour claims. */
  checks: RecEvidence[]
  /** A test of the change that fits no behaviour, failures first; then the rest tied to no behaviour. */
  alsoTested: RecEvidence[]
  untied: RecEvidence[]
  orphans: ReturnType<typeof facetEvidence>
  scenariosOf: Map<string, string[]>
  rowsByTest: TestRow[]
  auto: ReturnType<typeof autoProveOf> | null
  run: ReturnType<typeof proofRun>
  /** The run nobody clicked a row for (a whole pass, Flow's own), in one line for the header; null when none. */
  line: string | null
  show: ShowIt
  proofOf: Map<string, ProofKind>
  gatherIds: string[]
  /** Out of date, said once for the tab: only what rests on code that changed (staleLine). */
  staleProof: string | null
  zoom: (z: Zoomed) => void
  openCode: (ref: CodeRef) => void
  /** The waiting steps whose test shows no behaviour of the record: in "Not tied to a behaviour". */
  steps: StepSetup | null
  /** A behaviour's waiting steps, each in its row; and the rest, tied to none. */
  stepsOf: (b: RecBehaviour) => { steps: YourStep[]; groups: YourStep[][] }
  looseSteps: { steps: YourStep[]; groups: YourStep[][] }
  /** "All N tests Flow ran": opened from the header's run line or a link to a test; `open` is the test to open. */
  testsFold: { open: boolean; at: string | null; set: (open: boolean, at?: string | null) => void }
  /** The test view the card has, for its line ("Tested 8: 7 passed, 1 couldn't"). */
  testView: TaskStatus['test']
  label: (id: string) => string | null
  askTest: (r: { id: string; name: string }, at: Element) => void
  asking: (id: string) => boolean
}

const ProofCtx = createContext<ProofModel | null>(null)

/** The card's proof, where the Behaviour tab has it (ProofProvider); null elsewhere. */
export const useProof = () => useContext(ProofCtx)

/** Opened at 'tests' or 'test:T3' (openView('behaviour', 'test:T3')): "All N tests Flow ran", with that test open. */
export function testFocus(id: string | null): { open: boolean; at: string | null } | null {
  if (id === 'tests') return { open: true, at: null }
  if (id?.startsWith('test:')) return { open: true, at: id.slice('test:'.length) }
  return null
}

/**
 * Everything the Behaviour tab's rows and folds read of the card's proof (design.md sections 18 and 19), worked out
 * once: what proves each behaviour, where each piece shows in full, the test run going on, Show it working, the
 * project's own checks and what no behaviour claims, Ask on each piece, and the media viewer and code sheet they open.
 */
export function ProofProvider({ task, setup, children }: { task: string; setup: ProofSetup; children: ReactNode }) {
  const { record, change, tests, retest = null, proving = null, session } = setup
  const evidence = useMemo(() => evidenceModel(record), [record])
  const all = useMemo(() => evidence.flatMap((g) => g.groups), [evidence])
  // The rows and a screen's parts inside them (its words, states and waits): each its own proof, tests and Show it working.
  const every = useMemo(() => all.flatMap((x) => [x, ...x.parts]), [all])
  // Where each piece shows in full: under the first row it proves, as the tab lists them, the rows that need the
  // person first (Layers.tsx WhatItDoes), so a test shows in full where it is read first.
  const home = useMemo(() => {
    const h = new Map<string, string>()
    const listed = [...all.filter((x) => x.state !== 'proven'), ...all.filter((x) => x.state === 'proven')]
    for (const x of listed) for (const e of x.items) if (!h.has(e.id)) h.set(e.id, x.b.id)
    for (const x of all) for (const p of x.parts) for (const e of p.items) if (!h.has(e.id)) h.set(e.id, p.b.id)
    return h
  }, [all])
  const scenarios = change.s.test?.scenarios ?? tests?.test?.scenarios
  const { checks, other: loose } = useMemo(() => looseProof(record, scenarios), [record, scenarios])
  const saidChanged = Boolean(retest?.line)
  const staleProof = useMemo(() => staleLine(record.evidence.filter((e) => e.kind !== 'codex' && e.kind !== 'contract')
    .map((e) => ({ fresh: e.fresh, older: e.older, title: e.title })), 'result', saidChanged) || null, [record, saidChanged])
  const facetProof = useMemo(() => facetEvidence(record), [record])
  const asking = useAskThread(task, session === 'plan' ? 'plan' : 'discuss', record)
  const inline = useInlineAsk()
  const root = useRef<HTMLDivElement>(null)
  useRowKeys(root, (id, row) => {
    const e = record.evidence.find((x) => x.id === id)
    if (e) asking.ask({ kind: 'evidence', e }, row)
  })
  const askOf = (e: RecEvidence) => ({
    open: asking.asking === askKey(task, e.id),
    replies: setup.threads?.[askKey(task, e.id)],
    onAsk: () => asking.ask({ kind: 'evidence', e })
  })
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  const [code, setCode] = useState<CodeRef | null>(null)
  const auto = autoProveOf(change.s)
  const testView = tests?.test ?? change.s.test
  const rowsByTest = useMemo(() => testRows(testView), [testView])
  const scenariosOf = useMemo(() => new Map(every.map((x) => [x.b.id, scenariosFor(record, x.b)])), [every, record])
  const kind = change.kind
  const kept = testView?.added?.scenarios ?? []
  const showScenarios = (id: string) => [...(scenariosOf.get(id) ?? []), ...kept.filter((c) => c.proves?.includes(id)).map((c) => c.id)]
  const proofOf = useMemo(() => new Map(every.map((x) => [x.b.id, proofKind(x.state, x.items)] as const)), [every])
  const built = setup.built ?? true
  const gatherIds = built ? every.filter((x) => gathers(kind, proofOf.get(x.b.id)!)).map((x) => x.b.id) : []
  const show = useShowIt(task, change.s, showScenarios)
  const run = show.run ? null : proofRun(testView?.running, proving, auto, change.s.working)
  const line = runLine(run, every.map((x) => ({ id: x.b.id, scenarios: scenariosOf.get(x.b.id) ?? [] })))
  const checksOf = useScenarioChecks(change.s)
  const pub = usePublished(task)
  const findingOf = (e: RecEvidence) => {
    if (e.kind !== 'scenario' || e.result !== 'fails') return null
    const f = findingFor(change.s.findings?.open, testView?.scenarios?.find((x) => x.id === e.scenario))
    return f && { f, open: () => (pub?.open?.('decisions', f.key), goToFinding(f.key)) }
  }
  const alsoTested = loose.filter((e) => e.kind === 'scenario').sort((a, b) => Number(b.result === 'fails') - Number(a.result === 'fails'))
  const untied = loose.filter((e) => e.kind !== 'scenario')
  const orphans = facetProof.filter((f) => !f.owner)
  const label = (id: string) => {
    const b = record.behaviours.find((x) => x.id === id)
    if (b) return behaviourTitle(b)
    const d = record.decisions.find((x) => x.id === id)
    return d ? `${d.title}${d.chosen ? `: ${d.chosen}` : ''}` : null
  }
  // A scenario asked about is the same thread as its evidence (test:T1); a case not run yet has a thread of its own.
  const askTest = (r: { id: string; name: string }, at: Element) => {
    const e = record.evidence.find((x) => x.id === `test:${r.id}`)
    if (e) asking.ask({ kind: 'evidence', e }, at)
    else inline?.open(at, { key: askKey(task, `test:${r.id}`), task, quote: { text: r.name, where: 'Behaviour · All tests Flow ran', about: null, item: null } })
  }
  // A step belongs to the row of a behaviour its test shows; one that shows none waits in "Not tied to a behaviour".
  const steps = setup.steps ?? null
  // A step shows in the first row that claims it, as a test does; the steps one blocker holds up (a group) stay one ask,
  // in the row of the first of them a row claims.
  const first = (st: YourStep) => all.find((x) => {
    const xs = new Set(scenariosOf.get(x.b.id) ?? [])
    return xs.has(st.id) || st.proves.includes(x.b.id) || x.b.refs.some((r) => st.proves.includes(r))
  })?.b.id
  const homeOf = (st: YourStep) => {
    const g = (steps?.groups ?? []).find((x) => x.includes(st))
    return g ? g.map(first).find(Boolean) : first(st)
  }
  const stepsOf = (b: RecBehaviour) => {
    const own = (steps?.steps ?? []).filter((st) => homeOf(st) === b.id)
    const groups = (steps?.groups ?? []).map((g) => g.filter((st) => own.includes(st))).filter((g) => g.length)
    return { steps: own, groups }
  }
  const looseStepList = (steps?.steps ?? []).filter((st) => !homeOf(st))
  const looseSteps = { steps: looseStepList, groups: (steps?.groups ?? []).map((g) => g.filter((st) => looseStepList.includes(st))).filter((g) => g.length) }
  // "All N tests Flow ran": open at a link to a test, from the header's run line, or when a test fails.
  const failing = rowsByTest.some((r) => r.result === 'fail' && !r.accepted)
  const [fold, setFold] = useState<{ open: boolean; at: string | null }>(() => testFocus(peekFocus(task)) ?? { open: failing, at: null })
  useEffect(() => watchFocus((t) => {
    if (t !== task) return
    const f = testFocus(peekFocus(task))
    if (f) setFold(f)
  }), [task])
  // A test that comes to fail while the tab is open opens it too, once; closed again, it stays closed.
  useEffect(() => {
    if (failing) setFold((f) => (f.open ? f : { open: true, at: null }))
  }, [failing])
  const groups = useMemo(() => new Map(all.map((g) => [g.b.id, g])), [all])
  const runRows = useMemo(() => new Map(rowsByTest.map((r) => [r.id, r])), [rowsByTest])
  const model: ProofModel = {
    task, setup, record, kind, groups, home, facetProof, checks, alsoTested, untied, orphans, scenariosOf, rowsByTest, auto, run, line, show,
    proofOf, gatherIds, staleProof, zoom: setZoom, openCode: setCode, steps, stepsOf, looseSteps,
    testsFold: { ...fold, set: (open, at = null) => setFold({ open, at }) }, testView, label, askTest,
    asking: (id) => asking.asking === askKey(task, `test:${id}`)
  }
  return (
    <ProofCtx.Provider value={model}>
    <AskCtx.Provider value={askOf}>
    <RetestCtx.Provider value={retest}>
    <FindingCtx.Provider value={findingOf}>
    <ScenariosCtx.Provider value={checksOf}>
    <RunCtx.Provider value={{ rows: runRows, label, onRefresh: tests?.onRefresh ?? (() => {}), test: testView }}>
      <div ref={root} className="contents" data-testid="proof-root">
        {children}
      </div>
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
      {code && <CodeSheet key={code.repo + ':' + code.path} task={task} at={code} onClose={() => setCode(null)} />}
      {asking.sheet}
    </RunCtx.Provider>
    </ScenariosCtx.Provider>
    </FindingCtx.Provider>
    </RetestCtx.Provider>
    </AskCtx.Provider>
    </ProofCtx.Provider>
  )
}

// ------------------------------------------------------------------------------------------------ the header line

/**
 * The Behaviour tab's header line (design.md section 18): Test everything again, Add what you saw, then, each only when
 * there is something to say: that the code changed since the last full test, what is out of date, the project's own
 * checks (read on their own, `e:checks`) and the PR's checks on GitHub (PrDetails.tsx CiChecks), the test run going on (a click opens "All N tests Flow ran") and Show it
 * working for what is only read in the code.
 */
export function ProofHeader({ actions, className }: { actions?: ReactNode; className?: string }) {
  const p = useProof()
  const [adding, setAdding] = useState(false)
  if (!p) return actions ? <>{actions}</> : null
  const { task, setup, record, testView } = p
  const retest = setup.retest ?? null
  const built = setup.built ?? true
  const full = retest && (testView?.scenarios?.length || testView?.added?.scenarios.length) ? <FullRetest retest={retest} place="header" /> : null
  const fullLine = full && retest && <FullRetest retest={retest} place="line" />
  const behaviours = [...p.groups.values()].map((g) => g.b)
  return (
    <div className={cn('flex flex-col gap-1', className)} data-testid="proof-header">
      {(actions || full || (!adding && built)) && (
        <div className="flex min-h-7 flex-wrap items-center gap-x-4 gap-y-1">
          {actions}
          <span className="flex-1" />
          {full}
          {!adding && built && <Button variant="outline" size="sm" onClick={() => setAdding(true)} data-testid="add-observation"><Eye />Add what you saw</Button>}
        </div>
      )}
      {adding && (
        <AddObservation task={task} behaviours={behaviours} session={setup.session} onPane={setup.onPane}
          onClose={() => setAdding(false)} onRecorded={() => (setAdding(false), setup.onRecorded?.())} />
      )}
      {/* Test everything again's line: the code changed since the last full test, or it waits its turn. */}
      {fullLine}
      {/* Out of date, said once for the tab: only what rests on code that changed (staleLine), never a chip per row. */}
      {p.staleProof && record.evidence.length > 0 && <p className="m-0 px-1 text-[12px] text-muted" data-testid="evidence-stale">{p.staleProof}.</p>}
      {p.checks.length > 0 && <CodeChecks task={task} checks={p.checks} kind={p.kind} read={checksReadItem(p.checks)} onZoom={p.zoom} />}
      {/* The PR's checks on GitHub beside them (the Pull request tab's until 2026-12-18): a failing one lists them, each
          with its log. A review without Flow's summary has them under the author's words (behaviour/Behaviour.tsx
          AuthorSays). */}
      {(p.kind === 'build' || hasWalkthrough(setup.change.s) === true) && <CiChecks d={toPrDetails(setup.change.s.pr)} />}
      {/* A run nobody clicked a row for (a whole pass, Flow's own): one line here, never a spinner on every row. It
          opens "All N tests Flow ran", where each test says how far it got. */}
      {p.line && (
        <button type="button" role="status" onClick={() => (p.testsFold.set(true), scrollToFold())}
          className="flex w-fit cursor-pointer items-center gap-2 rounded-md px-1 text-left text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="evidence-run-line">
          <Loader2 className="size-3.5 flex-none animate-spin" aria-hidden />{p.line}
        </button>
      )}
      {/* Real evidence for what is only read in the code: one quiet button, or the one line while it runs. */}
      {built && !p.line && <GatherLine task={task} show={p.show} ids={p.gatherIds} onPane={setup.onPane} />}
    </div>
  )
}

const scrollToFold = (tries = 20) => {
  const el = document.querySelector<HTMLElement>('[data-testid="tests-fold"]')
  if (!el) return void (tries > 0 && requestAnimationFrame(() => scrollToFold(tries - 1)))
  el.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

// ------------------------------------------------------------------------------------------------ a behaviour's proof

/**
 * Everything the Evidence tab's row had, inside a Behaviour row once it opens (design.md section 18): what it offers
 * (Prove it or Test again, Show it working, the line that opens Your step), what is out of date and Check again, what
 * else checked it, then its proof one line each (a test shows in full once, under the first behaviour it proves; later
 * rows say "Also shown by"), the proof of its facets, the code for a row found only in the code, its screen's words,
 * states and waits, and the step only the person can do (Your step), opened. Null where the record holds no proof
 * for it and asks nothing of it.
 */
export function RowProof({ b }: { b: RecBehaviour }) {
  const p = useProof()
  if (!p) return null
  const g = p.groups.get(b.id) ?? { b, items: evidenceFor(p.record, b), state: evidenceState(proofFor(p.record, b)), facets: [], parts: [] }
  return <ProofRow g={g} mode="row" />
}

/** One behaviour's proof (`row`), or one of a screen's parts inside its row (`part`): a line that opens in place, with
 * its own state chip. */
function ProofRow({ g, mode }: { g: EvidenceGroup; mode: 'row' | 'part' }) {
  const p = useProof()!
  const { task, record, setup, home } = p
  const nested = mode === 'part'
  const onProve = setup.onProve
  const retest = setup.retest ?? null
  const plan = useMemo(() => provePlan(record, g.b), [record, g.b])
  const scenarios = p.scenariosOf.get(g.b.id) ?? scenariosFor(record, g.b)
  const run = rowRun(p.run, g.b.id, scenarios)
  const busy = Boolean(p.run) || Boolean(p.show.run)
  const facetProof = nested ? [] : p.facetProof.filter((f) => f.owner === g.b.id)
  const show = setup.built !== false && offersShow(p.kind, p.proofOf.get(g.b.id) ?? proofKind(g.state, g.items)) ? p.show : null
  const slot = rowSlot({ id: g.b.id, state: g.state, scenarios, tests: p.rowsByTest, rerun: Boolean(plan.tests.length || !plan.stays.length), auto: p.auto })
  const mine = nested ? { steps: [], groups: [] } : p.stepsOf(g.b)
  const [starting, setStarting] = useState(false)
  const own = g.items.filter((e) => home.get(e.id) === g.b.id && e.kind !== 'codex')
  const also = alsoShownBy(g.items, home, g.b.id)
  const ownTests = new Set(own.map((e) => e.scenario).filter((x): x is string => Boolean(x)))
  // A screen's part is one line until opened; opened at it from anywhere (a chip, Next unread), it opens.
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
  const folded = nested && !opened
  const start = () => (setStarting(true), void onProve!(g.b).finally(() => setStarting(false)))
  const waitWhy = busy ? 'A test run is going on; this one starts after it' : undefined
  const queued = !run && retest?.state(scenarios) === 'queued'
  const quiet = 'inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted'
  const link = 'cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:text-faint disabled:no-underline'
  const retry = onProve && <button type="button" className={link} disabled={starting} title={waitWhy} onClick={start} data-testid="prove-retry">{starting ? 'Starting…' : 'Try again'}</button>
  // The status and button slot: the spinner only where Prove it was clicked; the rows the same test proves say it
  // quietly; where Flow could not prove it, the row says why instead of a button. Where Flow will prove it by itself,
  // the row offers nothing and says so quietly (design.md section 30).
  const selfTested = run === 'auto' || (!run && slot?.kind === 'auto')
  const prove = run === 'clicked'
    ? <span role="status" className={quiet} data-testid="proving"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing it again…</span>
    : run === 'auto' ? <span role="status" className={quiet} data-testid="proving-auto"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing…</span>
    : run === 'also' ? <span className={cn(quiet, 'text-faint')} data-testid="also-rechecked" title="The test that shows this is part of the run going on">Also rechecked by this run</span>
    : queued && retest ? <Queued onCancel={() => void retest.cancel(scenarios)} />
    : slot?.kind === 'prove' && onProve
      ? <Button variant="outline" size="sm" loading={starting} title={waitWhy}
          onClick={start} data-testid="prove-it">{plan.stays.length || g.items.some((e) => e.kind === 'scenario') ? 'Test again' : 'Prove it'}</Button>
    : slot?.kind === 'retry' || slot?.kind === 'try-it' ? retry
    : retest && scenarios.length && !show && (g.state !== 'proven' || scenarios.some((id) => !ownTests.has(id)))
      ? <RetestLink retest={retest} ids={scenarios} strong={g.state === 'fails'} quietWhileTesting />
    : null
  // What the person can do where Flow could not prove it: a line that goes to Your step, open in this row (or opens it
  // where it waits for another row), in place of asking for a click. Never a dead end.
  const toStep = (from: HTMLElement) => {
    const here = from.closest('[data-testid="behaviour-item"]')?.querySelector<HTMLElement>('[data-testid="your-step"]')
      ?? document.querySelector<HTMLElement>('[data-testid="your-step"]')
    here?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    if (here) {
      here.dataset.focused = 'true'
      setTimeout(() => delete here.dataset.focused, 1600)
    }
  }
  const said = run ? null : slot?.kind === 'needs-you' || slot?.kind === 'try-it'
    ? <button type="button" onClick={(ev) => toStep(ev.currentTarget)} className={cn(link, 'text-left text-needs')} data-testid={slot.kind === 'try-it' ? 'prove-try-it' : 'prove-needs-you'}>{slot.text}</button>
    : show?.failed?.row === g.b.id ? <WhyLine why={show.failed.why} task={task} />
    : null
  const showing = show?.run?.behaviours.includes(g.b.id) || show?.queued.includes(g.b.id) || capturing(show?.auto ?? null, g.b.id)
  const showSlot = show && <ShowItSlot id={g.b.id} fails={g.state === 'fails'} show={show} />
  const checked = g.items.filter((e) => e.kind === 'codex' || (home.get(e.id) !== g.b.id && !watchable(e)))
  const kinds = [...new Set(checked.map((e) => e.kind))].filter((k) => k !== 'codex' || saysCodeCheck(g.state, g.items))
  const result = (e: RecEvidence) => (e.result === 'fails' ? ' (fails)' : e.result === 'unsure' ? ' (not confirmed)' : '')
  const checkWords = (k: EvidenceKind) => {
    const of = checked.filter((e) => e.kind === k && (k !== 'codex' || e.fresh))
    if (!of.length) return null
    if (k === 'codex') return `${KIND_LABEL[k]}${of.some((e) => e.result === 'fails') ? ': it fails' : of.some((e) => e.result === 'unsure') ? ': not confirmed' : ''}`
    return `${KIND_LABEL[k]}: ${of.map((e) => `‘${plainText(e.title)}’${!e.fresh ? ' (out of date)' : result(e)}`).join(', ')}`
  }
  const checkedLine = kinds.map(checkWords).filter(Boolean).join(' · ')
  const recheck = setup.onCheck && plan.stays.some((e) => e.kind === 'codex')
  const codeOnly = proofKind(g.state, g.items) === 'code'
  const words = nested ? partWords(g.b) : null
  const actions = showing ? showSlot : prove ?? showSlot
  const lines = (
    <>
      {plan.line && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] font-normal text-needs" data-testid="prove-stays">
          <span>{plan.line}</span>
          {recheck && (setup.checking
            ? <span role="status" className="inline-flex items-center gap-1 text-muted" data-testid="checking"><Loader2 className="size-3 animate-spin" aria-hidden />Checking again…</span>
            : <button type="button" onClick={() => void setup.onCheck!()} data-testid="check-again"
                className="cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline">Check again</button>)}
        </div>
      )}
      {checkedLine && <div className="mt-1 text-[12px] font-normal text-muted" data-testid="also-checked">{checkedLine}</div>}
      {said && <div className="mt-1 text-left text-[12px] font-normal text-muted" data-testid="prove-said">{said}</div>}
    </>
  )
  const proofList = (own.length + also.length + facetProof.length > 0 || codeOnly) && (
    <div className={cn('divide-y divide-border', nested ? 'mr-4 mb-2 ml-[30px] rounded-md border border-border' : 'rounded-md border border-border bg-surface')} data-testid="row-proof-list">
      {codeOnly && <CodeProof task={task} b={g.b} record={record} onOpen={p.openCode} onZoom={(src, items) => p.zoom({ ...(items.find((m) => m.src === src) ?? { src }), items })} />}
      {own.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={p.zoom} soon={selfTested} line />)}
      {also.length > 0 && <AlsoShownBy task={task} items={also} onZoom={p.zoom} />}
      {facetProof.map((f) => (
        <div key={f.facet.id} data-testid="evidence-facet-proof" data-entity={f.facet.id}>
          <div className="px-4 pt-2.5 text-[12px] text-muted"><BehaviourTitle b={f.facet} plain /></div>
          {f.items.map((e) => <ProofItem key={e.id} task={task} e={e} onZoom={p.zoom} line />)}
        </div>
      ))}
    </div>
  )
  // The chip only where it says more than the row's own (Proven, Out of date, Fails, Not proven): how it is known
  // when it holds, that it is the person's to try, or that Flow had no way to test it.
  const yours = !run && (slot?.kind === 'needs-you' || slot?.kind === 'try-it')
  const known = proofKind(g.state, g.items)
  const honest = yours || known === 'code' || known === 'shown' || known === 'tested' || (known === 'unproven' && Boolean(setup.untested))
  if (!nested)
    return (
      <div className="flex flex-col gap-2" data-testid="row-proof" data-entity-proof={g.b.id} data-state={g.state}>
        {mine.steps.length > 0 && setup.steps && (
          <YourStepPanel task={task} steps={mine.steps} groups={mine.groups} at={setup.steps.at} onMarked={setup.steps.onMarked}
            onWalk={setup.steps.onWalk} onRerun={setup.steps.onRerun} />
        )}
        {/* How it is known, in the words the Evidence tab's row used ("Found in the code", "Shown working", "Needs
            you"): the row's own chip says only proven or not, and a row read only in the code is never "Proven" here. */}
        <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1" data-testid="row-proof-head">
          <div className="min-w-0 flex-1 text-[13px]">
            <span className="text-[11px] font-medium text-muted">What proves it</span>
            {lines}
          </div>
          <div className="flex flex-none flex-wrap items-center gap-2" data-testid="evidence-status">
            {actions}
            {honest && <StateMark state={g.state} items={g.items} untested={setup.untested} soon={selfTested} yours={yours} />}
          </div>
        </div>
        {proofList}
        {g.parts.length > 0 && (
          <div className="rounded-md border border-border pb-1" data-testid="evidence-parts">
            {screenParts(g.parts).map((k) => (
              <div key={k.kind} data-testid="evidence-parts-group" data-kind={k.kind}>
                <div className="px-4 pt-2.5 pb-0.5 text-[12px] font-medium text-muted" data-testid="evidence-parts-label">{k.label}</div>
                {k.parts.map((x) => <ProofRow key={x.b.id} g={x} mode="part" />)}
              </div>
            ))}
          </div>
        )}
      </div>
    )
  // A screen's part, folded: one line, where it is and its words, its state; a click opens the rest in place.
  const title = words?.words
    ? <><span className="text-muted">{words.where}</span> <span>“{words.words}”</span></>
    : <BehaviourTitle b={g.b} plain />
  return (
    <div className="transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60"
      data-entity={g.b.id} data-testid="evidence-behaviour" data-state={g.state} data-part={g.b.kind ?? ''} data-open={String(opened)}>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 py-1.5 pr-4 pl-3 narrow:grid-cols-1 narrow:gap-y-1" data-testid="evidence-head">
        <div className="col-start-1 row-start-1 min-w-0 text-[12.5px]">
          <button type="button" onClick={() => setOpened((o) => !o)} aria-expanded={opened} data-testid="evidence-part-toggle"
            className="flex min-h-6 w-full min-w-0 cursor-pointer items-start gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
            <ChevronRight className={cn('mt-1 size-3 flex-none text-muted transition-transform duration-150', opened && 'rotate-90')} aria-hidden />
            <span data-testid="evidence-title" className="min-w-0">{title}</span>
          </button>
        </div>
        <div className="col-start-2 row-span-2 row-start-1 flex max-w-full min-w-0 flex-wrap items-start gap-2 empty:hidden narrow:col-start-1 narrow:row-span-1 narrow:row-start-2 narrow:items-center narrow:pl-[18px]" data-testid="evidence-status">
          {/* Folded, a part says only what goes on with it (Testing…, Up next, Flow is capturing this); opened, what it offers. */}
          {folded ? (showing ? showSlot : null) : actions}
          <StateMark state={g.state} items={g.items} untested={setup.untested} soon={selfTested} yours={!run && (slot?.kind === 'needs-you' || slot?.kind === 'try-it')} />
        </div>
        {!folded && <div className="col-start-1 min-w-0 pl-[18px] text-[12.5px]" data-testid="evidence-detail">{lines}</div>}
      </div>
      {!folded && proofList}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the closing folds

/** A fold at the end of the Behaviour tab: a quiet line with its count that opens in place. */
function Fold({ title, note, open, onToggle, testid, children }: { title: ReactNode; note?: ReactNode; open: boolean; onToggle: () => void; testid: string; children: ReactNode }) {
  return (
    <section className="border-t border-border" data-testid={testid} data-open={open ? '' : undefined}>
      <button type="button" aria-expanded={open} onClick={onToggle} data-testid={`${testid}-toggle`}
        className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&:hover_.verb]:text-text">
        <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        <span className="min-w-0 flex-1 truncate">{title}{note && <span className="text-[12px] text-muted"> · {note}</span>}</span>
        <span className="verb flex-none text-[12px] text-muted transition-colors duration-150">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && <div className="flex flex-col gap-3 pb-4 pt-1">{children}</div>}
    </section>
  )
}

/**
 * "All N tests Flow ran" (design.md section 18): every test by itself, as the By test view was: the pass in a line
 * ("Tested 8: 7 passed, 1 couldn't"), Up next, the failed ones to run again, each test opening to its full run, and
 * the cases the person added that haven't run. No marks: it is another view of proof read on the rows. Open when a
 * test fails, from the header's run line, and at a link to a test (`test:T3`).
 */
export function TestsFold() {
  const p = useProof()
  const root = useRef<HTMLDivElement>(null)
  const at = p?.testsFold.open ? p.testsFold.at : null
  // Opened at one test: that test, in view and marked for a moment.
  useEffect(() => {
    if (!at || !p) return
    let tries = 30
    const go = () => {
      const el = root.current?.querySelector<HTMLElement>(`[data-testid="test-row"][data-id="${CSS.escape(at)}"]`)
      if (!el) return void (tries-- > 0 && requestAnimationFrame(go))
      takeFocus(p.task)
      el.scrollIntoView({ block: 'center' })
      el.dataset.focused = 'true'
      setTimeout(() => delete el.dataset.focused, 1600)
    }
    requestAnimationFrame(go)
  }, [at, p])
  if (!p?.setup.tests) return null
  const { tests } = p.setup
  const n = p.rowsByTest.length
  if (!n && !tests.test?.added?.scenarios.length && !tests.onRun) return null
  return (
    <div ref={root}>
      <Fold title={n ? `All ${n} ${n === 1 ? 'test' : 'tests'} Flow ran` : 'The tests Flow runs'} note={p.testsFold.open ? undefined : testsLine(p.testView)}
        open={p.testsFold.open} onToggle={() => p.testsFold.set(!p.testsFold.open)} testid="tests-fold">
        <Tests key={at ?? ''} task={p.task} {...tests} retest={p.setup.retest ?? null} onAsk={p.askTest} asking={p.asking} onZoom={p.zoom} label={p.label} open={at} adding={false} />
      </Fold>
    </div>
  )
}

/**
 * "Not tied to a behaviour" (design.md section 18): the tests of the change the word match could not attach to a row,
 * failures first and open, the proof of facets that belong to no behaviour, notes on the whole change, the cases the
 * person added that prove no behaviour, and the steps whose test shows none. Never forced onto a row: a wrong match
 * would mark it Proven. Each item is read on its own (`u:<id>`) and has its own Ask; the fold is open while any of
 * them fails or is not read yet.
 */
export function UntiedFold({ reads }: { reads: ReadItem[] }) {
  const p = useProof()
  const { marks, seen, meaning } = useReadMarks(p?.task ?? '')
  const items = p ? [...p.alsoTested, ...p.untied] : []
  const unread = reads.some((i) => marks && readState(marks, i, seen, meaning) !== 'read')
  const failing = items.some((e) => e.result === 'fails' && e.fresh) || p?.orphans.some((f) => f.items.some((e) => e.result === 'fails' && e.fresh))
  const [open, setOpen] = useState<boolean | null>(null)
  if (!p) return null
  const steps = p.looseSteps
  const unrun = (p.testView?.added?.scenarios ?? []).filter((c) => c.status === 'kept' && !(c.proves ?? []).length && !p.rowsByTest.some((r) => r.id === c.id && r.result !== 'not-run'))
  const n = items.length + p.orphans.length + steps.steps.length + unrun.length
  if (!n) return null
  const shown = open ?? Boolean(failing || unread || steps.steps.length)
  const readOf = (key: string) => reads.find((r) => r.key === key) ?? null
  return (
    <Fold title="Not tied to a behaviour" note={`${n}`} open={shown} onToggle={() => setOpen(!shown)} testid="evidence-untied">
      {steps.steps.length > 0 && p.steps && (
        <YourStepPanel task={p.task} steps={steps.steps} groups={steps.groups} at={p.steps.at} onMarked={p.steps.onMarked} onWalk={p.steps.onWalk} onRerun={p.steps.onRerun} />
      )}
      {items.length > 0 && (
        <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid={p.alsoTested.length ? 'evidence-also-tested' : 'evidence-loose'}>
          {items.map((e) => <UntiedItem key={e.id} read={readOf(`u:${e.id}`)}><ProofItem task={p.task} e={e} onZoom={p.zoom} line /></UntiedItem>)}
        </div>
      )}
      {p.orphans.map((f) => (
        <UntiedItem key={f.facet.id} read={readOf(`u:${f.facet.id}`)} framed>
          <div data-testid="evidence-facet-group" data-entity={f.facet.id}>
            <div className="px-4 pt-2.5 text-[12px] text-muted"><BehaviourTitle b={f.facet} plain /></div>
            <div className="divide-y divide-border">
              {f.items.map((e) => <ProofItem key={e.id} task={p.task} e={e} onZoom={p.zoom} line />)}
            </div>
          </div>
        </UntiedItem>
      ))}
      {unrun.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 rounded-[10px] border border-dashed border-border px-4 py-2.5 p-0 text-[13px]" data-testid="untied-cases">
          {unrun.map((c) => <li key={c.id} className="text-muted" data-testid="untied-case" data-id={c.id}>{c.name} <span className="text-[12px] text-faint">· added by you, not run yet</span></li>)}
        </ul>
      )}
    </Fold>
  )
}

/** One item tied to no behaviour, with its own Mark read; read, it folds to its line, as a row does. */
function UntiedItem({ read, framed, children }: { read: ReadItem | null; framed?: boolean; children: ReactNode }) {
  const p = useProof()!
  const r = useReadRow(p.task, read)
  return (
    <div className={cn('relative transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60', framed && 'rounded-[10px] border border-border bg-surface', r.collapsed && 'cursor-pointer opacity-70 [&_[data-testid=evidence-item-body]]:hidden')}
      data-testid="untied-item" {...r.props}>
      {children}
      {r.changes && <div className="px-4 pb-2">{r.changes}</div>}
      {r.mark && <div className="flex justify-end px-4 pb-2" data-testid="untied-mark">{r.mark}</div>}
    </div>
  )
}

/** "Everything the tests captured", the last fold (behaviour/Captured.tsx). */
export function CapturedFold() {
  const p = useProof()
  if (!p) return null
  return <Captured task={p.task} kind={p.kind} s={p.setup.change.s} session={p.setup.session === 'plan' ? 'plan' : 'discuss'} />
}

/**
 * "+ a behaviour to check", at the end of the list (design.md section 18): the person says in their words what they
 * expect it to do, and Flow drafts it as a test of a behaviour (draft-scenario), ready to run in one click or to correct
 * in a line. Kept, it proves the behaviour it is about, on that row; a case that proves no behaviour lands in "Not tied
 * to a behaviour".
 */
export function AddBehaviour() {
  const p = useProof()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!p?.setup.tests) return null
  const { tests } = p.setup
  const waiting = drafts(tests.test).filter((d) => !d.of)
  const running = Boolean(tests.test?.running)
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="add-behaviour">
      {open ? (
        <AddCase task={p.task} onDrafted={() => (setOpen(false), tests.onRefresh())} onError={setError}
          placeholder="Say what else it should do, e.g. “a name with an emoji is accepted”" label="Describe a behaviour to check" />
      ) : (
        <button type="button" onClick={() => setOpen(true)} data-testid="add-behaviour-open"
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md py-1 text-[12px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <Plus className="size-3" aria-hidden />a behaviour to check
        </button>
      )}
      {waiting.map((d) => (
        <DraftCard key={d.id} task={p.task} d={d} label={p.label} canRun={Boolean(tests.onRun) && !running} onError={setError} onRefresh={tests.onRefresh}
          onRun={async (id) => void (await tests.onRun?.([id]))} />
      ))}
      {error && <p className="m-0 text-[12px] text-failed" role="alert" data-testid="tests-error">{error}</p>}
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
 * `result`: it says its result even when it holds, with what it checked under what it saw (`below`).
 * `line`: one line until opened (design.md section 18), its name and when, and its result where that is news; a
 * failing or needs-you one opens by itself. Opened, a test shows its full run: its steps and timings, its checks, its requests to mocks, its video
 * and screenshots (Tests.tsx RunDetail). Each piece has its own Ask, where the card's proof does (ProofProvider). */
export function ProofItem({ task, e, onZoom, soon = false, printed, result = false, below, line = false }: { task: string; e: RecEvidence; onZoom: (z: Zoomed) => void; soon?: boolean; printed?: boolean; result?: boolean; below?: ReactNode; line?: boolean }) {
  const images = e.media.filter((m) => m.kind === 'image')
  const video = e.media.find((m) => m.kind === 'video')
  // ←/→ in the viewer go through this piece of proof's own media: its recording, then its screenshots.
  const items: Media[] = [...(video ? [{ src: fileUrl(task, video.path), video: true }] : []), ...images.map((m) => ({ src: fileUrl(task, m.path) }))]
  const open = (src: string) => onZoom({ ...items.find((m) => m.src === src)!, items })
  const link = e.url ?? e.media.find((m) => m.kind === 'link')?.path ?? null
  const ask = useContext(AskCtx)?.(e) ?? null
  const retest = useContext(RetestCtx)
  const runs = useContext(RunCtx)
  const run = line && e.kind === 'scenario' && e.scenario ? runs?.rows.get(e.scenario) ?? null : null
  const failed = !printed && e.kind === 'scenario' && e.result === 'fails' && e.fresh
  // Only failing or needs-you proof is open by itself (design.md section 18).
  const needs = failed || (e.fresh && e.result !== 'holds') || run?.result === 'needs-you' || run?.result === 'fail'
  const [opened, setOpened] = useState(needs)
  const shown = !line || opened
  const media = (video || images.length > 0) && !run
  // Its replay couldn't do a step (design.md section 41): called out under its title, open or not, with Test again.
  const broke = !printed && e.kind === 'scenario' && e.scenario && e.replayBroke && run?.result !== 'running' ? e.replayBroke : null
  return (
    <div className="group/ask flex min-w-0 gap-2.5 px-4 py-2.5 outline-none transition-colors duration-150 focus-visible:bg-hover data-[focused=true]:bg-hover" data-testid="evidence-item" data-kind={e.kind} data-fresh={e.fresh}
      data-open={line ? String(opened) : undefined} tabIndex={0} data-ask-row={ask ? e.id : undefined} data-entity={e.id}>
      <span className={cn('mt-0.5 flex size-4 flex-none items-center justify-center text-muted [&_svg]:size-3.5', e.result === 'fails' && 'text-failed')} title={KIND_LABEL[e.kind]} aria-label={KIND_LABEL[e.kind]}>{KIND_ICON[e.kind]}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-[13px]">
          {line ? (
            <button type="button" onClick={() => setOpened((o) => !o)} aria-expanded={opened} data-testid="evidence-item-toggle"
              className="inline-flex min-w-0 cursor-pointer items-baseline gap-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
              <ChevronRight className={cn('size-3 flex-none self-center text-muted transition-transform duration-150', opened && 'rotate-90')} aria-hidden />
              <span className="min-w-0">{e.kind === 'observation' ? 'You saw' : <RowText text={e.title} />}</span>
            </button>
          ) : <span className="min-w-0">{e.kind === 'observation' ? 'You saw' : <RowText text={e.title} />}</span>}
          <RanAgainst apps={e.apps} />
          {/* What it is, and its result only when that is news: the behaviour's chip already says it is proven, and
              "You saw" already says who. Never the engine's "holds": a line that holds says nothing more. */}
          {(e.kind !== 'observation' || result || (e.fresh && e.result !== 'holds')) && (
            <span className="text-[12px] text-muted" data-testid="evidence-meta">
              {e.kind !== 'observation' && KIND_LABEL[e.kind]}
              {(result || (e.fresh && e.result !== 'holds')) && <>{e.kind !== 'observation' && ' · '}<span className={cn(e.result === 'fails' && 'text-failed', e.result === 'unsure' && 'text-needs')} data-testid="evidence-result">{RESULT[e.result]}</span></>}
            </span>
          )}
        </div>
        {broke && <ReplayBrokeNote task={task} scenario={e.scenario!} c={broke} retest={retest} className="mt-1.5" />}
        {shown && (
          <div data-testid="evidence-item-body">
            {failed ? <Failed e={e} /> : <Seen e={e} printed={printed} />}
            {below}
            {media && (
              <div className="mt-2 flex flex-wrap gap-2">
                {video && <VideoTile src={fileUrl(task, video.path)} onOpen={() => open(fileUrl(task, video.path))} />}
                {/* A test of this card: play it again in Flow's browser (design.md section 41). */}
                {e.kind === 'scenario' && (!e.card || e.card.task === task) && <Replay task={task} scenario={e.scenario} />}
                {images.slice(0, 4).map((m) => (
                  <Shot key={m.path} src={fileUrl(task, m.path)} onOpen={() => open(fileUrl(task, m.path))} />
                ))}
                {images.length > 4 && <span className="self-center text-[12px] text-muted">+{images.length - 4}</span>}
              </div>
            )}
            {/* An API or command-line test has no screen to picture: what Flow sent and what came back stands in. */}
            {e.exchanges && e.exchanges.length > 0 && <Exchanges items={e.exchanges} max={2} className="mt-2" />}
            {/* The test's full run: its steps and timings, checks, requests to mocks, video and screenshots. */}
            {run && runs && <RunDetail task={task} r={run} test={runs.test} label={runs.label} onZoom={onZoom} onRefresh={runs.onRefresh} />}
          </div>
        )}
      </div>
      <div className="flex flex-none flex-col items-end gap-1 text-[12px]">
        <div className="flex items-center gap-1">
          {/* A test, run again on the code as it is: this one alone. */}
          {retest && e.kind === 'scenario' && e.scenario && !printed && !broke && <RetestLink retest={retest} ids={[e.scenario]} className="h-6" />}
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
            <OpenableImage src={shot.url} alt="What you saw" className="block h-12 w-auto rounded-md border border-border" testid="observation-shot" />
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
