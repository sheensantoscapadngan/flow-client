// The first screen's top half and its second layer (design.md section 18): what the change is in one sentence and
// where it reaches, then what it does, one line per behaviour with one status, each opening in place to everything
// about it: its before and now, what proves it (the Evidence tab's proof, in place: its status chip opens it there),
// who it affects, and its facets under small tags (Screens, States, Wording …). The walkthrough's rules, contracts and cases for existing users are folded into the rows they belong to
// (shared/fold.ts); none is a section of its own (2026-12-14).
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { behaviourRef, type BehaviourModel, type BehaviourRef, type ContractCard, type Criterion, type Facet } from '../../../../shared/behaviour'
import { displayText, plainText } from '../../../../shared/display'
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
import { jumpTo, peekJump, useJumpReturn, usePublished } from '../record/store'
import { InlineEvidence, inlineProof } from '../record/InlineEvidence'
import { behaviourReadItems, rowEvidence } from '../../../../shared/evidence'
import { VideoTile } from '../Media'
import { fileUrl } from '../../api'
import { Trailing } from './slots'
import { WhyNot } from './WhyNot'
import { RowTitle } from './RowTitle'
import { ReadBar, useReadRow } from '../record/ReadMark'
import type { ReadItem } from '../../../../shared/readmarks'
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

/** How many rows show before "+N more": the list never pushes "Can I approve it" off the first screen. */
const FIRST = 6

/** What it does: one row per behaviour, then the rows around the change in one quiet line. */
export function WhatItDoes({ items, folded, record, m, around }: { items: Criterion[]; folded: Folded; record: CardRecord; m: BehaviourModel; around: RecBehaviour[] }) {
  const { task } = useBehaviour()
  // Back from another tab a row sent the person to (store.ts jumpTo): the rows they had open are open again, even
  // under +N more, and the row they left is at the height it was.
  const [all, setAll] = useState(() => {
    const j = peekJump(task, 'behaviour')
    return Boolean(j) && items.slice(FIRST).some((c) => j!.open.includes(refOf(c).id) || j!.anchor === `[data-row-id="${CSS.escape(refOf(c).id)}"]`)
  })
  useJumpReturn(task, 'behaviour', items.length > 0)
  const [aroundOpen, setAroundOpen] = useState(false)
  const shown = all || items.length <= FIRST + 1 ? items : items.slice(0, FIRST)
  // Each row as it is read (design.md section 28): its mark, the tab's progress and Next unread. What is folded into a
  // row is part of what is read on it, and so is its proof: marking it read marks the Evidence tab's row for it too.
  const reads = useMemo(() => behaviourReadItems(items, folded, record), [items, record, folded])
  const aroundCount = around.length + folded.around.length
  return (
    <section className="mt-5" data-testid="what-it-does" data-part="What it does">
      <div className="mb-1 flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="m-0 text-[12px] font-medium text-muted">What it does</h3>
        {/* Next unread shows the rows +N more keeps folded. */}
        <ReadBar task={task} tab="behaviour" items={reads} reveal={() => setAll(true)} />
      </div>
      {items.length ? (
        <div className="border-t border-border" data-testid="behaviours">
          {shown.map((c, i) => <BehaviourItem key={c.id ?? i} c={c} fold={folded.rows.get(rowKey(c))} record={record} m={m} read={reads[i]} />)}
        </div>
      ) : <p className="m-0 text-[13px] text-muted">No behaviours recorded yet.</p>}
      <div className="flex flex-wrap items-center gap-x-4">
        {shown.length < items.length && (
          <button type="button" onClick={() => setAll(true)} data-testid="show-more" className={QUIET}>
            <ChevronRight className="size-3" aria-hidden />+{items.length - shown.length} more
          </button>
        )}
        {aroundCount > 0 && (
          <button type="button" aria-expanded={aroundOpen} onClick={() => setAroundOpen((v) => !v)} data-testid="around-line" className={QUIET}>
            <ChevronRight className={cn('size-3 transition-transform duration-150', aroundOpen && 'rotate-90')} aria-hidden />
            + {aroundCount} {aroundCount === 1 ? 'thing' : 'things'} around it, unchanged
          </button>
        )}
      </div>
      {aroundOpen && <AroundIt items={around} more={folded.around} folded={false} />}
    </section>
  )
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
  const [opened, setOpen] = useState(() => Boolean(peekJump(task, 'behaviour')?.open.includes(b.id)))
  // Marked read, it folds to its one line, dimmed, its status still in view; a click opens it again, still read.
  const r = useReadRow(task, read)
  const open = opened && !r.collapsed
  const ref = useRef<HTMLDivElement>(null)
  // Its status chip opens it at what proves it, in place: never another tab (issue 29).
  const toProof = () => {
    if (r.collapsed) r.expand()
    setOpen(true)
    const look = (tries: number) => {
      const el = ref.current?.querySelector('[data-testid="behaviour-proof"]') ?? ref.current?.querySelector('[data-testid="behaviour-detail"]')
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
    <div ref={ref} className="border-b border-border" data-testid="behaviour-item" data-row-id={b.id} data-open={open ? '' : undefined} data-from={c.walkthrough ? 'walkthrough' : undefined} {...r.props}>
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
  // Its proof as the Evidence tab shows it on its row, in place (issue 29): each test and what the person saw in full,
  // with its checks and media; code checks, contracts and CI a line each. The walkthrough's own tests stand in only
  // where the record has no proof of it.
  const proofOf = useMemo(() => rowEvidence(record, { id: b.id, kind: b.kind, statement: b.statement }), [record, b])
  const inline = (proofOf?.items ?? []).filter(inlineProof)
  const checks = (proofOf?.items ?? []).filter((e) => !inlineProof(e))
  const pub = usePublished(ctx.task)
  const evidenceAt = proofOf && proofOf.items.length > 0 && pub?.open ? (proofOf.key ? proofOf.b.id : proofOf.items[0].id) : null
  // Found only in the code: the line that says it, and a screenshot of its screen, under its check (CodeProof.tsx).
  const codeOnly = rec && proofKind(evidenceState(recEvidence), recEvidence) === 'code' ? rec : null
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
  const listed = inline.length ? [] : tests
  const proof = inline.length > 0 || listed.length > 0 || checks.length > 0 || code.length > 0 || unconfirmed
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
          <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
            <span className="text-[11px] font-medium text-muted">What proves it</span>
            {/* The full view, one link away, with the way back (store.ts jumpTo). */}
            {evidenceAt && (
              <button type="button" data-testid="open-in-evidence" onClick={(ev) => jumpTo(ctx.task, 'evidence', evidenceAt, ev.currentTarget)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-md text-[11px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                Open in Evidence<ArrowUpRight className="size-3" aria-hidden />
              </button>
            )}
          </div>
          <InlineEvidence task={ctx.task} items={inline} onZoom={(z) => ctx.zoom(z.src, z.caption ?? '', z.items)} />
          {listed.length > 0 && <Proof tests={listed} />}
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
          {journeys.map((j) => (
            <div key={j.id} className="flex flex-col gap-1 text-[12px] text-muted" {...rowAttrs(behaviourRef('journey', 'feels', j.name, j.id))}>
              <VideoTile src={fileUrl(ctx.task, j.video!)} label={j.name} onOpen={() => ctx.zoom(fileUrl(ctx.task, j.video!), j.name, [{ src: fileUrl(ctx.task, j.video!), caption: j.name, video: true }])} />
              <span className="max-w-[160px] truncate" title={j.name}>{displayText(j.name)}</span>
            </div>
          ))}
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
