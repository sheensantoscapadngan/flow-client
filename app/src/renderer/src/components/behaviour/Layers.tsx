// The first screen's top half and its second layer (design.md section 18): what the change is in one sentence and
// where it reaches, then what it does, one line per behaviour with one status, each opening in place to everything
// about it: its before and now, what proves it (each piece of proof, the tests to run again and the step only the
// person can do, record/Evidence.tsx RowProof: there is no Evidence tab, 2026-12-18), who it affects, and its facets
// under small tags (Screens, States, Wording …). The rows that need the person lead; the proven ones fold. The
// walkthrough's rules, contracts and cases for existing users are folded into the rows they belong to
// (shared/fold.ts); none is a section of its own (2026-12-14). Behaviour is where you judge; Decisions is where you
// choose.
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { behaviourRef, type BehaviourModel, type BehaviourRef, type ContractCard, type Criterion, type Facet } from '../../../../shared/behaviour'
import { displayText, nameOf, plainText } from '../../../../shared/display'
import { rowKey, UNCONFIRMED_NOTE, type Folded, type RowFold } from '../../../../shared/fold'
import { behaviourFor, evidenceFor, evidenceState, shownBeforeNow, type CardRecord, type EvidenceKind, type RecBehaviour, type RecEvidence } from '../../../../shared/record'
import { Badge, type Tone } from '../../ui/badge'
import { cn } from '../../ui/cn'
import { AroundIt } from './Around'
import { FacetGroups } from './Facets'
import { Askable, rowAttrs, useBehaviour } from './context'
import { Inline, Md } from './Md'
import { Mermaid } from './Mermaid'
import { KindBadge, Outputs, PermissionTable, Proof, ScreenStrip, TestMedia } from './Parts'
import { Exchanges } from '../Exchange'
import { jumpTo, peekFocus, peekJump, takeFocus, useJumpReturn, usePublished, watchFocus } from '../record/store'
import { InlineEvidence, inlineProof } from '../record/InlineEvidence'
import { behaviourReadItems, checksReadItem, rowEvidence, untiedReadItems } from '../../../../shared/evidence'
import { VideoTile } from '../Media'
import { Replay } from '../Replay'
import { fileUrl } from '../../api'
import { Trailing } from './slots'
import { WhyNot } from './WhyNot'
import { RowTitle } from './RowTitle'
import { ReadBar, useCarryMarks, useReadMarks, useReadRow } from '../record/ReadMark'
import { criterionRow, provenFoldLabel, readState, type ReadItem } from '../../../../shared/readmarks'
import { AddBehaviour, CapturedFold, ProofHeader, RowProof, TestsFold, testFocus, UntiedFold, useProof } from '../record/Evidence'
import { proofKind } from '../../../../shared/showit'
import { CodeProof } from '../record/CodeProof'

/**
 * What it is: the headline and the scope under it, and, behind one quiet "As written", the change in the
 * walkthrough's own words (`written`). Try it is the top bar's alone, on every tab (QA fresh P1).
 */
export function Lead({ m, written, mark }: { m: BehaviourModel; written?: ReactNode; mark?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid="lead" data-part="What it is">
      {/* `mark`: the walkthrough's quiet "Updating soon" or "May be out of date" (StaleMark.tsx), on the headline's line. */}
      <div className="flex min-w-0 items-start gap-3">
        <h2 className="m-0 min-w-0 flex-1 text-[15px] font-semibold leading-[22px]" data-testid="headline"><Inline text={m.headline} /></h2>
        {mark}
      </div>
      {m.scope && <p className="m-0 mt-1 text-[13px] text-muted" data-testid="scope"><Inline text={m.scope} /></p>}
      {written && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="as-written-toggle" className={QUIET}>
            <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />
            As written
          </button>
          {open && <div className="mt-1 mb-2 border-l border-border pl-3" data-testid="as-written">{written}</div>}
        </>
      )}
    </div>
  )
}

/**
 * What it does (design.md section 18): the header line (Test everything again, what is out of date, the project's own
 * checks, the test run going on), one row per behaviour, the rows that need the person first (one that fails, needs
 * you, is not proven, or changed since you read it) and the proven ones folded, then the rows around the change in one
 * quiet line, and the closing folds: "All N tests Flow ran", "Not tied to a behaviour", "Everything the tests
 * captured", and "+ a behaviour to check". The proof parts are there where the card gave its proof (ProofProvider).
 */
/** How many of the rows that need the person show before "+N more": the list never pushes the first screen's end
 * out of view. */
const FIRST = 6

export function WhatItDoes({ items, folded, record, m, around }: { items: Criterion[]; folded: Folded; record: CardRecord; m: BehaviourModel; around: RecBehaviour[] }) {
  const { task } = useBehaviour()
  const proof = useProof()
  const scenarios = proof?.setup.change.s.test?.scenarios
  // Each row as it is read (design.md section 28): one mark covering what is folded into it and all its proof; the
  // project's own checks and each piece of proof tied to no behaviour have their own.
  const rows = useMemo(() => behaviourReadItems(items, folded, record), [items, record, folded])
  const checks = useMemo(() => (proof ? checksReadItem(proof.checks) : null), [proof?.checks])
  const untied = useMemo(() => (proof ? untiedReadItems(record, scenarios) : []), [proof, record, scenarios])
  // A row read on the Evidence tab before it joined this one is read here: kept as the row's own mark.
  useCarryMarks(task, rows)
  const { marks, seen, meaning } = useReadMarks(task)
  const recOf = useMemo(() => items.map((c) => rowEvidence(record, criterionRow(c))), [items, record])
  const stepsAt = (i: number) => (proof && recOf[i] ? proof.stepsOf(recOf[i]!.b).steps.length : 0)
  // The rows that need the person, first. One that comes to need the person stays with them while the tab is open,
  // so marking it read never moves it out from under the pointer.
  const needs = useRef(new Set<string>())
  items.forEach((c, i) => {
    if (c.status !== 'proven' || stepsAt(i) > 0 || (marks && readState(marks, rows[i], seen, meaning) === 'changed')) needs.current.add(rows[i].key)
  })
  const first = items.map((_, i) => i).filter((i) => needs.current.has(rows[i].key))
  const proven = items.map((_, i) => i).filter((i) => !needs.current.has(rows[i].key))
  // How many of them are not read yet (changed since read counts), said quietly on the fold.
  const provenUnread = marks ? proven.filter((i) => readState(marks, rows[i], seen, meaning) !== 'read').length : null
  // Every id a proven row holds (its own, its proof's, its parts'), so a link to any of them opens the fold first.
  const inside = (i: number) => [refOf(items[i]).id, ...(recOf[i] ? [recOf[i]!.b.id, ...recOf[i]!.items.map((e) => e.id)] : [])]
  // Past seven, the first six that need the person show, then "+N more".
  const capped = first.length > FIRST + 1 ? first.slice(FIRST) : []
  // Back from another tab a row sent the person to (store.ts jumpTo), or opened at something inside a folded row: the
  // fold it is in opens.
  const holds = (rows: number[]) => {
    const j = peekJump(task, 'behaviour')
    const f = peekFocus(task)
    return rows.some((i) => (j && (j.open.includes(refOf(items[i]).id) || j.anchor === `[data-row-id="${CSS.escape(refOf(items[i]).id)}"]`)) || (f && inside(i).includes(f)))
  }
  const [open, setOpen] = useState(() => holds(proven))
  const [all, setAll] = useState(() => holds(capped))
  useEffect(() => watchFocus((t) => {
    const f = t === task ? peekFocus(task) : null
    if (f && proven.some((i) => inside(i).includes(f))) setOpen(true)
    if (f && capped.some((i) => inside(i).includes(f))) setAll(true)
  }))
  useJumpReturn(task, 'behaviour', items.length > 0)
  const root = useRowFocus(task)
  const shown = all ? first : first.filter((i) => !capped.includes(i))
  const [aroundOpen, setAroundOpen] = useState(false)
  const order = [...first, ...proven]
  const reads = useMemo(() => [...(checks ? [checks] : []), ...order.map((i) => rows[i]), ...untied], [checks, rows, untied, order.join(',')])
  const aroundCount = around.length + folded.around.length
  const row = (i: number) => <BehaviourItem key={items[i].id ?? i} c={items[i]} fold={folded.rows.get(rowKey(items[i]))} record={record} m={m} read={rows[i]} />
  const heading = <h3 className="m-0 text-[12px] font-medium text-muted">What it does</h3>
  const bar = <ReadBar task={task} tab="behaviour" items={reads}
    reveal={(key) => (proven.some((i) => rows[i].key === key) && setOpen(true), capped.some((i) => rows[i].key === key) && setAll(true))} />
  return (
    <div ref={root}>
    <section className="mt-5" data-testid="what-it-does" data-part="What it does">
      {/* Next unread opens the folds it goes into. */}
      {proof ? <ProofHeader className="mb-1" actions={<>{heading}{bar}</>} /> : (
        <div className="mb-1 flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">{heading}{bar}</div>
      )}
      {items.length ? (
        <div className="border-t border-border" data-testid="behaviours">
          {shown.map(row)}
          {shown.length < first.length && (
            <button type="button" onClick={() => setAll(true)} data-testid="show-more" className={cn(QUIET, 'mb-1')}>
              <ChevronRight className="size-3" aria-hidden />+{first.length - shown.length} more
            </button>
          )}
          {proven.length > 0 && (
            <>
              <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="proven-fold"
                className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md border-b border-border py-1.5 text-left text-[12px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                <ChevronRight className={cn('size-3 flex-none transition-transform duration-150', open && 'rotate-90')} aria-hidden />
                {provenFoldLabel(proven.length, first.length > 0, provenUnread)}
              </button>
              {open && <div data-testid="proven-rows">{proven.map(row)}</div>}
            </>
          )}
        </div>
      ) : <p className="m-0 text-[13px] text-muted">No behaviours recorded yet.</p>}
      {aroundCount > 0 && (
        <button type="button" aria-expanded={aroundOpen} onClick={() => setAroundOpen((v) => !v)} data-testid="around-line" className={QUIET}>
          <ChevronRight className={cn('size-3 transition-transform duration-150', aroundOpen && 'rotate-90')} aria-hidden />
          + {aroundCount} {aroundCount === 1 ? 'thing' : 'things'} around it, unchanged
        </button>
      )}
      {aroundOpen && <AroundIt items={around} more={folded.around} folded={false} />}
    </section>
      {proof && (
        <div className="mt-5 flex flex-col" data-testid="closing-folds">
          <TestsFold />
          <UntiedFold reads={untied} />
          <CapturedFold />
          <AddBehaviour />
        </div>
      )}
    </div>
  )
}

/**
 * Opened at an entity (a behaviour from the Next panel or a chip, a piece of proof from a link): its row or line, in
 * view and marked for a moment, once the row it is in has opened. A link to a test (`test:T3`) is "All N tests Flow
 * ran"'s (TestsFold).
 */
function useRowFocus(task: string) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let frame = 0
    const go = (tries: number) => {
      const id = peekFocus(task)
      if (!id || testFocus(id)) return
      const el = [...(root.current?.querySelectorAll<HTMLElement>(`[data-entity="${CSS.escape(id)}"]`) ?? [])].find((x) => !x.closest('[data-testid="tests-fold"]'))
      if (!el) return void (tries > 0 && (frame = requestAnimationFrame(() => go(tries - 1))))
      takeFocus(task)
      el.scrollIntoView({ block: 'center' })
      el.dataset.focused = 'true'
      setTimeout(() => delete el.dataset.focused, 1600)
    }
    frame = requestAnimationFrame(() => go(30))
    const stop = watchFocus((t) => t === task && (cancelAnimationFrame(frame), (frame = requestAnimationFrame(() => go(30)))))
    return () => (cancelAnimationFrame(frame), stop())
  }, [task])
  return root
}

const QUIET = 'mt-1 inline-flex cursor-pointer items-center gap-1 rounded-md py-1 text-[12px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60'

/** How a row names itself on the page and to the record's chips. */
const refOf = (c: Criterion) => behaviourRef(c.row ?? 'criterion', c.question ?? 'behaves', c.text, c.id)

const STATUS_ICON: Record<Criterion['status'], string> = { proven: 'text-ready', partly: 'text-needs', stale: 'text-needs', failed: 'text-failed', untested: 'text-faint', planned: 'text-faint' }

/** A behaviour's row: the sentence, its one status (the record's chip) and, when it is not proven, why. It opens in
 * place; several can be open. */
function BehaviourItem({ c, fold, record, m, read }: { c: Criterion; fold?: RowFold; record: CardRecord; m: BehaviourModel; read: ReadItem }) {
  const { task } = useBehaviour()
  const b = refOf(c)
  const proof = useProof()
  const ev = useMemo(() => rowEvidence(record, { id: b.id, kind: b.kind, statement: b.statement }), [record, b.id, b.kind, b.statement])
  // A test of it Flow couldn't finish (Your step) is inside the row, opened: never a panel at the top.
  const stepping = Boolean(proof && ev && proof.stepsOf(ev.b).steps.length)
  // What shows only inside it: opened at any of it from anywhere (the Next panel, a chip, Next unread), it opens.
  const inside = useMemo(() => [...new Set([b.id, ...(ev ? [ev.b.id, ...ev.items.map((e) => e.id), ...ev.b.refs] : [])])].filter((id) => !testFocus(id)), [b.id, ev])
  const [opened, setOpen] = useState(() => Boolean(peekJump(task, 'behaviour')?.open.includes(b.id)) || stepping || inside.includes(peekFocus(task) ?? ''))
  // Marked read, it folds to its one line, dimmed, its status still in view; a click opens it again, still read.
  const r = useReadRow(task, read, inside)
  const open = opened && !r.collapsed
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => watchFocus((t) => {
    const f = t === task ? peekFocus(task) : null
    if (f && inside.includes(f)) setOpen(true)
  }), [task, inside])
  // See what it needs (the Next panel): the row with the step opens.
  const at = proof?.steps?.at ?? 0
  useEffect(() => void (at && stepping && setOpen(true)), [at, stepping])
  // Its status chip opens it at what proves it, in place: never another tab (issue 29).
  const toProof = () => {
    if (r.collapsed) r.expand()
    setOpen(true)
    const look = (tries: number) => {
      const el = ref.current?.querySelector('[data-testid="row-proof"]') ?? ref.current?.querySelector('[data-testid="behaviour-proof"]') ?? ref.current?.querySelector('[data-testid="behaviour-detail"]')
      if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      else if (tries > 0) requestAnimationFrame(() => look(tries - 1))
    }
    requestAnimationFrame(() => look(10))
  }
  // The row's one Ask and Raise (none inside it when open) quote its before and now too, so either is about all of it.
  const quote = () => {
    const { before, after } = beforeNow(c, b, fold, record)
    return { text: before || after ? `${c.text} Before: ${before ?? '—'}. Now: ${after ?? '—'}` : c.text, where: 'What it does' }
  }
  return (
    <div ref={ref} className="border-b border-border transition-shadow duration-150 data-[focused=true]:ring-2 data-[focused=true]:ring-ring/60" data-testid="behaviour-item" data-row-id={b.id}
      data-entity={ev?.b.id ?? b.id} data-state={c.status} data-open={open ? '' : undefined} data-from={c.walkthrough ? 'walkthrough' : undefined} {...r.props}>
      {/* The words keep 256 px at least, its status, Mark read, Ask and Raise beside them. In a narrow column (the
          browser pane open beside the card) the words take the whole width and the rest is one line under them,
          lined up with the words; Ask and Raise come into that line, out of the right gutter. Chips that wrap in a wide
          column line up with the words too (justify-between leaves a lone line at the start), never mid-row. */}
      <Askable about={b} quote={quote} attrs={{ 'data-testid': 'criterion', 'data-status': c.status }}
        className="flex min-h-9 flex-wrap items-start justify-between gap-x-2 pr-[var(--ask-gutter,4rem)] narrow:pr-0 [&>div.absolute]:top-1"
        actions="narrow:static narrow:mb-2 narrow:ml-auto">
        <button type="button" aria-expanded={open} onClick={() => (r.collapsed ? (r.expand(), setOpen(true)) : open && r.state === 'read' ? (r.fold(), setOpen(false)) : setOpen((v) => !v))} data-testid="behaviour-open"
          title={r.collapsed ? 'Read. Click to open it again.' : undefined}
          className={cn('flex min-w-0 flex-1 basis-64 cursor-pointer items-start gap-2 rounded-md py-2 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 narrow:basis-full', r.collapsed && 'text-muted')}>
          <ChevronRight className={cn('mt-[3px] size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90', STATUS_ICON[c.status])} aria-hidden />
          {/* Two lines before it is cut, one once read, and whole once open (QA 2026-12-13). */}
          <span className={cn('min-w-0 flex-1', r.collapsed ? 'line-clamp-1' : !open && 'line-clamp-2')} data-statement title={open || r.collapsed ? undefined : plainText(c.text)}><RowTitle text={c.text} where={c.where} /></span>
        </button>
        <span className="flex min-h-9 max-w-full min-w-0 flex-none flex-wrap items-center gap-x-2 gap-y-1 pl-5 empty:hidden narrow:mb-2 narrow:min-h-6" data-testid="row-status">
          <Trailing b={b} onOpen={toProof} className="flex-wrap" />
          {r.mark}
        </span>
      </Askable>
      {r.changes && <div className="-mt-1 mb-2 pl-5">{r.changes}</div>}
      {!r.collapsed && <WhyNot b={b} refs={open} className="-mt-1 mb-2 pl-5" />}
      {open && <BehaviourDetail c={c} b={b} fold={fold} record={record} m={m} />}
    </div>
  )
}

/** What a piece of evidence is, in a word or two that fits beside it. */
const KIND: Record<EvidenceKind, string> = { scenario: 'Test', codex: 'Code check', contract: 'Contract', observation: 'You saw', ci: 'CI' }

const RESULT: Record<RecEvidence['result'], { label: string; tone: Tone }> = {
  holds: { label: 'Holds', tone: 'ready' }, fails: { label: 'Fails', tone: 'failed' }, unsure: { label: 'Not confirmed', tone: 'needs' }
}

/** Words compared as people read them: case, quotes and punctuation aside. */
const clean = (t: string) => t.replace(UNCONFIRMED_NOTE, ' ').trim()
const norm = (t: string | null | undefined) => plainText(clean(t ?? '')).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** A small heading inside an opened row: Before and Now, Affects, What proves it. */
const Label = ({ children }: { children: ReactNode }) => <div className="mb-1 text-[11px] font-medium text-muted">{children}</div>

const Tag = ({ children }: { children: ReactNode }) => (
  <span className="mb-0.5 inline-flex h-5 items-center rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted">{children}</span>
)

/**
 * A behaviour's before and now: the row's own, else the one rule it changes (said once, not again under it; `promoted`
 * is that rule, `promotedRef` its ref). With the rules it changes (`changedRules`), those folded in that the record
 * does not hold under it (`loose`), and which of its facets are rules it keeps (`kept`).
 */
function beforeNow(c: Criterion, b: BehaviourRef, fold: RowFold | undefined, record: CardRecord) {
  const rec = behaviourFor(record, { id: b.id, kind: b.kind, statement: b.statement })
  const all = c.facets ?? []
  const byId = (id: string) => record.behaviours.find((x) => x.id === id) ?? null
  // The walkthrough's rules folded in, by id: the record's facet of the same id reads with the rule's words and proof.
  const rules = fold?.rules ?? []
  const ruleOf = (id: string) => rules.find((r) => r.id === id) ?? null
  const ownRule = c.id ? ruleOf(c.id) : null
  const kept = (f: Facet) => f.kind === 'rules' && (byId(f.ref.id)?.change === 'kept' || ruleOf(f.ref.id)?.kind === 'same')
  let before = rec?.before || ownRule?.before || null
  let after = rec?.after || ownRule?.after || null
  const changedRules = all.filter((f) => f.kind === 'rules' && !kept(f))
  // Rules folded in that the record does not hold under this row (a walkthrough without a record of them).
  const loose = rules.filter((r) => r.kind !== 'same' && r.id !== c.id && !all.some((f) => f.ref.id === r.id))
  let promoted: string | null = null
  let promotedRef: BehaviourRef | undefined
  if (!before && !after && changedRules.length + loose.length === 1) {
    const f = changedRules[0]
    const x = f ? byId(f.ref.id) : null
    const r = f ? ruleOf(f.ref.id) : loose[0]
    before = x?.before || r?.before || null
    after = x?.after || r?.after || null
    if (before || after) {
      promoted = f ? f.ref.id : (r?.id ?? r?.rule ?? null)
      // Its before and now are that rule's words: they carry its id, so the record finds it on the page.
      promotedRef = f ? f.ref : r ? behaviourRef('rule', 'rules', clean(r.rule), r.id) : undefined
    }
  }
  return { rec, before, after, promoted, promotedRef, changedRules, loose, kept }
}

/**
 * Layer 2, everything about one behaviour: its before and now (its own, else the one rule it changes), its screens,
 * what proves it right under them (each test with its result, checks and media, as Evidence shows it; code checks and
 * the code that enforces its rules), who it affects (the cases for existing users and the clients of its contracts),
 * then the rules it changes or keeps and its other facets under small tags.
 */
function BehaviourDetail({ c, b, fold, record, m }: { c: Criterion; b: BehaviourRef; fold?: RowFold; record: CardRecord; m: BehaviourModel }) {
  const ctx = useBehaviour()
  const { rec, before, after, promoted, promotedRef, changedRules, loose, kept: keptFacet } = useMemo(() => beforeNow(c, b, fold, record), [c, b, fold, record])
  const all = c.facets ?? []
  const byId = (id: string) => record.behaviours.find((x) => x.id === id) ?? null
  const rules = fold?.rules ?? []
  // Who it affects: the cases for existing users folded in (the record's, with the walkthrough's it does not hold), and
  // whoever calls its contracts.
  const affects = all.filter((f) => f.kind === 'existing_users')
  const looseExisting = (fold?.existing ?? []).filter((e) => e.id !== c.id && !(e.id && all.some((f) => f.ref.id === e.id)))
  const contracts = fold?.contracts ?? []
  const callers = [...new Set(contracts.map((x) => x.inventory?.who || x.contract.who || '').filter(Boolean))]
  // What proves it: its tests (its rules' own scenarios too), checks, and the code that enforces its rules.
  const ids = new Set([c.id, rec?.id, ...(rec?.refs ?? [])].filter(Boolean) as string[])
  const scenarioIds = new Set([...c.scenarios, ...(rec?.scenarios ?? []), ...rules.flatMap((r) => r.evidence.map((e) => e.scenario).filter(Boolean) as string[])])
  const tests = m.w.tests.filter((t) => scenarioIds.has(t.id) || (t.proves ?? []).some((p) => ids.has(p)))
  const code = [...new Set(rules.flatMap((r) => r.evidence.map((e) => e.ref).filter(Boolean) as string[]))]
  const unconfirmed = rules.some((r) => r.evidence.some((e) => e.unconfirmed))
  const screenIds = new Set(all.filter((f) => f.kind === 'screens').map((f) => f.ref.id))
  const screens = (m.surface?.screens ?? []).filter((s) => s.id && screenIds.has(s.id))
  const shotFrom = tests.find((t) => t.screenshots.length || t.video)
  // An API or command-line behaviour has no picture: the first test's request and response stand in for one.
  const sentFrom = shotFrom ? undefined : tests.find((t) => t.exchanges?.length)
  const recEvidence = rec ? evidenceFor(record, rec) : []
  // Its proof, in its row (design.md section 18): where the card gave its proof (ProofProvider), everything the
  // Evidence tab's row had (record/Evidence.tsx RowProof); elsewhere each test and what the person saw in full, with
  // its checks and media, and code checks, contracts and CI a line each. The walkthrough's own tests stand in only
  // where the record has no proof of it.
  const full = useProof()
  const proofOf = useMemo(() => rowEvidence(record, { id: b.id, kind: b.kind, statement: b.statement }), [record, b])
  const own = full && proofOf ? proofOf.b : null
  const inline = (proofOf?.items ?? []).filter(inlineProof)
  const checks = own ? [] : (proofOf?.items ?? []).filter((e) => !inlineProof(e))
  // Found only in the code: the line that says it, and a screenshot of its screen, under its check (CodeProof.tsx).
  const codeOnly = !own && rec && proofKind(evidenceState(recEvidence), recEvidence) === 'code' ? rec : null
  // Its journeys' recordings and what it sends, in full: their facet rows below only name them.
  const facetIds = new Set(all.map((f) => f.ref.id))
  const journeys = m.feel.journeys.filter((j) => j.video && facetIds.has(j.id))
  const outputs = (m.surface?.outputs ?? []).filter((o) => o.id && facetIds.has(o.id))
  // The rest of its facets under their tags; the cases for existing users are under Affects.
  const facets = all.filter((f) => f.kind !== 'existing_users')
  // A rule saying what the row's own before and now say is the row's fact, not another: its proof is above, its words
  // are not repeated.
  const changes = loose.filter((r) => (r.id ?? r.rule) !== promoted && !(norm(r.before) === norm(before) && norm(r.after) === norm(after)))
  // Facets whose before and now are the row's own, said above: their words stay, the before and now do not.
  const plain = new Set([promoted, ...changedRules.filter((f) => {
    const x = byId(f.ref.id)
    return Boolean(x?.before || x?.after) && norm(x?.before) === norm(before) && norm(x?.after) === norm(after)
  }).map((f) => f.ref.id)].filter(Boolean) as string[])
  const listed = inline.length || (own && proofOf?.items.length) ? [] : tests
  const proof = Boolean(own) || inline.length > 0 || listed.length > 0 || checks.length > 0 || code.length > 0 || unconfirmed
  const shown = shownBeforeNow(c.text, before, after, promoted ? null : rec?.kind)
  const empty = !shown.before && !shown.after && !screens.length && !shotFrom && !sentFrom && !proof && !all.length && !looseExisting.length && !contracts.length &&
    !changes.length && !fold?.states.length && !fold?.permissions
  return (
    <div className="flex flex-col gap-3 pb-4 pl-5" data-testid="behaviour-detail">
      {/* Asked about, or raised, with the row's own Ask and Raise just above it: their quote carries it. */}
      {(shown.before || shown.after) && (
        <div {...(promotedRef ? rowAttrs(promotedRef) : {})} data-testid="before-after" className={cn('grid grid-cols-1 gap-3 pr-[var(--ask-gutter,4rem)] text-[13px]', shown.before && shown.after && 'grid-cols-2 narrow:grid-cols-1')}>
          {shown.before && <div><Label>Before</Label><Inline text={clean(shown.before)} /></div>}
          {shown.after && <div><Label>{shown.label}</Label><Inline text={clean(shown.after)} /></div>}
        </div>
      )}
      {/* Its screens, else the first test's pictures or what it sent: just under it, where its proof is not. */}
      {screens.length > 0 ? <ScreenStrip screens={screens} small /> : inline.length > 0 ? null : shotFrom ? <TestMedia t={shotFrom} max={2} />
        : sentFrom ? <Exchanges items={sentFrom.exchanges!} max={2} /> : null}
      {proof && (
        <div data-testid="behaviour-proof">
          {own ? <><RowProof b={own} />{listed.length > 0 && <Proof tests={listed} />}</> : (
            <>
              <div className="mb-1 text-[11px] font-medium text-muted">What proves it</div>
              <InlineEvidence task={ctx.task} items={inline} onZoom={(z) => ctx.zoom(z.src, z.caption ?? '', z.items)} />
              {listed.length > 0 && <Proof tests={listed} />}
            </>
          )}
          {checks.length > 0 && (
            <div className={cn('flex flex-col', (inline.length > 0 || listed.length > 0) && 'mt-1')}>
              {checks.map((e) => {
                const state = evidenceState([e])
                const r = state === 'stale' ? { label: 'Out of date', tone: 'needs' as Tone } : RESULT[e.result]
                return (
                  <Askable key={e.id} quote={() => ({ text: `${KIND[e.kind]}: ${e.title}. ${e.observed}`, where: 'What proves it' })}
                    attrs={{ 'data-testid': 'behaviour-check', 'data-result': e.result }} className="flex min-h-8 items-start gap-2 py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
                    <span className="w-20 flex-none text-muted">{KIND[e.kind]}</span>
                    <span className="min-w-0 flex-1"><span className="text-text">{displayText(e.title)}</span>{e.observed && <span className="text-muted"> · {displayText(e.observed)}</span>}</span>
                    <Badge tone={r.tone} className="flex-none">{r.label}</Badge>
                  </Askable>
                )
              })}
            </div>
          )}
          {codeOnly && <CodeProof task={ctx.task} b={codeOnly} record={record} onOpen={ctx.openRef} onZoom={(src, items) => ctx.zoom(src, items.find((m) => m.src === src)?.caption ?? '', items)}
            className="px-0 pr-[var(--ask-gutter,4rem)]" />}
          {(code.length > 0 || unconfirmed) && (
            <div className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]', (inline.length > 0 || listed.length > 0 || checks.length > 0) && 'mt-1')} data-testid="behaviour-code">
              <span className="w-20 flex-none text-muted">Code</span>
              {code.map((r) => <Inline key={r} text={'`' + r + '`'} />)}
              {unconfirmed && <span className="rounded-full bg-needs-soft px-1.5 text-[11px] font-medium text-needs">not confirmed in the code</span>}
            </div>
          )}
        </div>
      )}
      {journeys.length > 0 && (
        <div className="flex flex-wrap gap-3" data-testid="behaviour-journeys">
          {journeys.map((j) => {
            // Its plain title wherever it shows (the tile, the viewer, the tooltip): never an internal name.
            const name = nameOf(j.name, 'The recording')
            return (
              <div key={j.id} className="flex flex-col gap-1 text-[12px] text-muted" {...rowAttrs(behaviourRef('journey', 'feels', j.name, j.id))}>
                <VideoTile src={fileUrl(ctx.task, j.video!)} label={name} onOpen={() => ctx.zoom(fileUrl(ctx.task, j.video!), name, [{ src: fileUrl(ctx.task, j.video!), caption: name, video: true }])} />
                <span className="max-w-[160px] truncate" title={name}>{displayText(name)}</span>
                <Replay task={ctx.task} scenario={j.id} className="self-start" />
              </div>
            )
          })}
        </div>
      )}
      {(fold?.states ?? []).filter((st) => st.diagram || st.md).map((st, i) => (
        <Askable key={st.id ?? i} quote={() => ({ text: st.diagram ? '```mermaid\n' + st.diagram + '\n```' : st.md ?? '', where: 'The states it moves through' })} attrs={{ 'data-testid': 'behaviour-states' }}>
          {st.diagram ? <Mermaid code={st.diagram} where="The states it moves through" /> : <Md text={st.md ?? ''} where="The states it moves through" />}
        </Askable>
      ))}
      {fold?.permissions && <div data-testid="behaviour-permissions"><Label>Who can do what</Label><PermissionTable p={fold.permissions} /></div>}
      {outputs.length > 0 && <div data-testid="behaviour-outputs"><Outputs items={outputs} /></div>}
      {(affects.length > 0 || looseExisting.length > 0 || callers.length > 0) && (
        <div data-testid="behaviour-affects">
          <Label>Affects</Label>
          {affects.map((f) => {
            const x = byId(f.ref.id)
            return <AffectsRow key={f.ref.id} refB={f.ref} who={x?.situation || x?.statement || f.ref.statement} before={x?.before ?? null} after={x?.after ?? null} same={Boolean(after) && norm(x?.after) === norm(after)} />
          })}
          {looseExisting.map((e, i) => (
            <AffectsRow key={e.id ?? i} refB={behaviourRef('existing', 'behaves', e.situation, e.id)} who={e.situation} before={e.before} after={e.after} same={Boolean(after) && norm(e.after) === norm(after)} />
          ))}
          {callers.map((w) => (
            <div key={w} className="py-1 text-[12px]" data-testid="affects-callers"><Inline text={w.replace(/^who can call it:\s*/i, '')} /></div>
          ))}
        </div>
      )}
      {changes.length > 0 && (
        <div data-testid="facet-group" data-tag="Changes">
          <Tag>Changes</Tag>
          {changes.map((r, i) => (
            <Askable key={r.id ?? i} about={behaviourRef('rule', 'rules', clean(r.rule), r.id)} quote={() => ({ text: `${r.rule}${r.before ? ` Before: ${r.before}` : ''}${r.after ? ` Now: ${r.after}` : ''}`, where: 'Changes' })}
              attrs={{ 'data-testid': 'folded-rule' }} className="py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
              <span data-statement><RowTitle text={clean(r.rule)} /></span>
              {(r.before || r.after) && <span className="block text-muted">Before: {displayText(clean(r.before ?? 'nothing'))} · Now: {displayText(clean(r.after ?? 'gone'))}</span>}
            </Askable>
          ))}
        </div>
      )}
      <FacetGroups items={facets} record={record} plain={plain} kept={keptFacet} />
      {contracts.length > 0 && <Touches contracts={contracts.map((x) => x.contract)} />}
      {empty && <p className="m-0 text-[12px] text-muted">Nothing else is recorded about it yet.</p>}
    </div>
  )
}

/** One case of who it affects: who, then what they got before and get now (just who, when that is the row's own now). */
function AffectsRow({ refB, who, before, after, same }: { refB: BehaviourRef; who: string; before: string | null; after: string | null; same: boolean }) {
  return (
    <Askable about={refB} quote={() => ({ text: `${who}: before ${before || 'nothing'}; now ${after || 'nothing'}`, where: 'Affects' })}
      attrs={{ 'data-testid': 'facet', 'data-kind': 'existing_users' }}
      className="flex min-h-7 flex-wrap items-start gap-x-2.5 gap-y-0.5 py-1 pr-[var(--ask-gutter,4rem)] text-[12px] [&>div.absolute]:top-0">
      <span className="min-w-0 flex-1 basis-60" data-statement>
        <RowTitle text={who} />
        {!same && (before || after) && (
          <span className="block text-muted">
            {before && <><Inline text={before} /> <span className="text-faint" aria-label="then">→</span> </>}
            <span className="text-text"><Inline text={after || 'nothing'} /></span>
          </span>
        )}
      </span>
      <Trailing b={refB} className="ml-auto justify-end" />
    </Askable>
  )
}

/** The contracts it changes, by name, each opening where its request and response are: How it's built's What it touches. */
function Touches({ contracts }: { contracts: ContractCard[] }) {
  const { task } = useBehaviour()
  const open = usePublished(task)?.open
  return (
    <div data-testid="behaviour-contracts">
      <Label>What clients call</Label>
      {contracts.map((x, i) => {
        const at = `touch:${x.id ?? x.title}`
        return (
          <div key={x.id ?? i} className="flex min-h-7 flex-wrap items-center gap-2 text-[12px]" data-testid="behaviour-contract">
            <KindBadge kind={x.kind} />
            <span className="min-w-0 break-all font-mono">{x.title.replace(/`/g, '')}</span>
            {open && (
              <button type="button" data-testid="open-touches" onClick={(ev) => jumpTo(task, 'built', at, ev.currentTarget)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-md text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                Request and response<ArrowUpRight className="size-3" aria-hidden />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}
