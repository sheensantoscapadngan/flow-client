// The How it's built tab (design.md section 19), after Decisions: how the code does it and what it touches, apart from
// what the change does for people (2026-12-14: Behaviour answers "what does it do for people?", How it's built
// "how does the code do it, and what does it touch?"). One plain line says what the tab is; then What it touches (the
// database, the API routes with their request and response, config, permissions, jobs, outside services,
// dependencies, other contracts, and where the repositories meet), usually one line saying nothing underneath changes;
// then the choices made while building, each reading as what it is, where it is in the code and the existing code it
// copies a click away behind the row's `</>` control (2026-12-22), each opening in the side sheet; then the system
// diagrams of how the parts fit together. A change an outside client would notice is also a row on Behaviour, saying what the client sees.
// Everything the tab shows a person can be marked read (design.md section 28), from one list of its parts
// (shared/builtread.ts BuiltParts), for progress only: the tab's "N of M read" and its quiet count, never part of what
// is read before opening the PR or posting a review.
import { useCallback, useMemo } from 'react'
import { behaviourModel, behaviourRef, freshness, hasWalkthrough, repoRef, underneathAnswer, type BehaviourModel, type ContractCard, type Flows } from '../../../../shared/behaviour'
import { builtPartsOf, builtReadItems, choiceKey, codeKeysOf, contractKey, contractName, deviationKey, flowKey, FLOWS_INTRO_KEY, hasTouched, hasTouches, INVENTORY_KEY, type BuiltParts } from '../../../../shared/builtread'
import { howItWorksPending, type BuildChoice, type Deviation, type HowItWorksPending } from '../../../../shared/built'
import { useDisplay } from '../../names'
import { followedOf, whyLabel, type CardRecord } from '../../../../shared/record'
import { testsSeen } from '../../../../shared/tests'
import { attentionContext, attentionOf, reasonLabel } from '../../../../shared/attention'
import { Badge } from '../../ui/badge'
import type { TaskStatus } from '../../../../shared/types'
import { DEVIATIONS_ASIDE } from '../../../../shared/verified'
import { cn } from '../../ui/cn'
import { Banner, Skeleton } from '../../ui/feedback'
import { Button } from '../../ui/button'
import { cardEnded } from '../Done'
import { NotChecked } from '../NotChecked'
import { FollowedChip, FollowedDetail } from '../record/Followed'
import { ChangeChip } from '../record/ChangeChip'
import { changeStatus, type ChangeStatus } from '../../../../shared/change'
import { ReadBar } from '../record/ReadMark'
import { useFocus } from '../record/Decisions'
import { peekFocus, useJumpReturn } from '../record/store'
import { BackTo } from '../record/BackTo'
import { Cluster, Shell, unchecked, useUpdate, useWalkthrough } from './Behaviour'
import { DetailsByArea } from './DetailsByArea'
import { StaleMark } from './StaleMark'
import { Stopped } from './Stopped'
import { Askable, PartChanges, rowAttrs, useBehaviour } from './context'
import { BuiltReads, builtRowAttrs, showRowRead, useBuiltRow, type BuiltReadsValue } from './BuiltRead'
import { CrossRepoContracts } from './CrossRepo'
import { Inline, Md } from './Md'
import { ShowRow, ShowRows } from './More'
import { contractRef, ContractView, Inventory, KindBadge, Part, Unchecked } from './Parts'
import { Trailing } from './slots'
import { UnderneathView } from './Underneath'
import { useCodePlaces, type CodePlace } from '../CodePlaces'

/** What the tab opens with: what it is, in one line. */
export const HOW_BUILT_LEAD = 'How the code does it: what it touches underneath, the choices made while building and why, and how the parts fit together. What people see is on Behavior.'

/** What reads it before the page has its status: nothing, and nothing is read. */
const NO_STATUS = {} as TaskStatus

/**
 * The tab's content: its parts (shared/builtread.ts BuiltParts: what it touches, the changes from the plan, the
 * choices, and the walkthrough's diagrams of how the parts touch), each drawn from there and read from there. `has`
 * says whether there is anything for the tab, so the card shows it only then.
 */
export function useHowBuilt(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null) {
  const { read, error, w } = useWalkthrough(task, kind, s ?? NO_STATUS, Boolean(s))
  const m = useMemo(() => (w ? behaviourModel(w) : null), [w])
  const flows = m?.flows ?? null
  const parts = useMemo(() => builtPartsOf(m, s, kind, record), [m, s, kind, record])
  // Written by Flow (the status says so) and not read: the tab is there and says why, never hidden as if not written.
  const unread = Boolean(error) && !read && s != null && hasWalkthrough(s) === true
  const has = parts.choices.length > 0 || parts.flows.subs.length > 0 || Boolean(parts.flows.intro) || hasTouches(parts) || Boolean(w?.chapters?.length) || unread
  return { read, error, w, m, flows, choices: parts.choices, parts, has }
}

export function HowBuilt({ task, kind, s, session, record }: {
  task: string
  kind: 'build' | 'review'
  s: TaskStatus
  session: 'plan' | 'discuss'
  record: CardRecord | null
}) {
  const { read, error, w, m, parts } = useHowBuilt(task, kind, s, record)
  // A build card shows the tab from the start of the build (Card.tsx), so before Flow has written how it works it
  // says when it will, and what the build already did differently from the plan (`parts.deviations`).
  const { choices, deviations, flows } = parts
  // A choice worth a second look carries the chip it has on Decisions: why it is there (shared/attention.ts).
  const looks = useMemo(() => new Map(record ? attentionOf(record, attentionContext(s), kind).look.map((l) => [l.e.d.id, reasonLabel(l, kind)]) : []), [record, s, kind])
  const pending = kind === 'build' && read && !w ? howItWorksPending(s) : null
  // Opened at a choice (a decision not followed, from Decisions or the Next panel, or found with ⌘F): scrolled to it,
  // and opened, still read, if it is folded as read.
  const root = useFocus(task)
  // Written before the latest changes (a review fix, a discussion's edit, a merge from the base branch) or being
  // written again: the same quiet mark and Update now as the Behaviour tab's, beside the lead (design.md section 30),
  // so the tab never shows an older version as if it were current while Flow waits to write it again.
  const update = useUpdate(task, s)
  const fresh = w ? freshness(s, w) : null
  const ended = Boolean(cardEnded(s))
  const mark = w && (update.writing || fresh?.stale)
    ? <StaleMark s={s} written={fresh?.written ?? null} ended={ended} writing={update.writing} onUpdate={() => update.run(true)} />
    : null
  // What can be marked read, in page order, from the same parts the tab draws: only once something built is written,
  // and never on a done card.
  const codeKeys = useMemo(() => codeKeysOf(s), [s])
  const reads = useMemo(() => (w && !ended ? builtReadItems(parts, record, codeKeys) : []), [w, ended, parts, record, codeKeys])
  const readsValue = useMemo((): BuiltReadsValue => ({ task, byKey: new Map(reads.map((i) => [i.key, i])) }), [task, reads])
  // Next unread opens What it touches first when a row in it is folded away.
  const reveal = useCallback(() => {
    const fold = document.querySelector<HTMLElement>('[data-testid="underneath-fold"]')
    if (fold && !fold.hasAttribute('data-open')) fold.querySelector<HTMLElement>('[data-testid="show-row"]')?.click()
  }, [])
  // Back from another tab, after a row's chip sent the person there: the row at the height it was (store.ts jumpTo).
  useJumpReturn(task, 'built', Boolean(read))
  if (error && !read && !choices.length) return <Banner className="mt-2" testid="how-built-error">{error}</Banner>
  if (!read && !choices.length)
    return (
      <div className="flex flex-col gap-3 pt-2" data-testid="how-built-loading">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-32" />
      </div>
    )
  return (
    <Shell task={task} kind={kind} session={session} w={w} seen={testsSeen(s)} ended={ended} testid="how-built" record={record}>
      <BuiltReads.Provider value={readsValue}>
        <div ref={root}>
          {/* Sent here from a row on another tab (store.ts jumpTo): the way back to it. */}
          <BackTo task={task} here="built" />
          {update.error && <Banner className="mb-3" testid="update-error">{update.error}</Banner>}
          {w && <Stopped w={w} writing={update.writing} ended={ended} onRerun={() => update.run()} className="mb-3" />}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="m-0 max-w-[68ch] text-[13px] text-muted" data-testid="how-built-lead">{HOW_BUILT_LEAD}</p>
            {mark}
          </div>
          {reads.length > 0 && <ReadBar task={task} tab="built" items={reads} reveal={reveal} className="mt-2" />}
          {pending && <NotWritten task={task} s={s} state={pending} />}
          {m && hasTouches(parts) && <WhatItTouches parts={parts} m={m} task={task} />}
          {/* What it touches stays first (design.md section 19); what the build did differently from the plan comes
              next, beside the choices made while building. */}
          {deviations.length > 0 && <FromThePlan deviations={deviations} />}
          {choices.length > 0 && (
            <section className="mt-5" data-testid="design-decisions">
              <h3 className="m-0 mb-2 text-[12px] font-medium text-muted">
                {choices.length} {choices.length === 1 ? 'choice' : 'choices'} made while building
              </h3>
              <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid="build-choices">
                {choices.map((c) => <Choice key={c.id} c={c} task={task} record={record} change={c.decision ? changeStatus(c.decision, s) : null} look={c.decision ? looks.get(c.decision.id) ?? null : null} />)}
              </div>
            </section>
          )}
          {(flows.intro || flows.subs.length > 0) && (
            <Cluster title="How the parts fit together" testid="how-parts-fit">
              {flows.intro && <FlowsIntro md={flows.intro} />}
              {flows.subs.map((f, i) => <Journey key={f.id ?? i} f={f} />)}
            </Cluster>
          )}
          <DetailsByArea task={task} w={w} />
        </div>
      </BuiltReads.Provider>
    </Shell>
  )
}

/** How the parts touch, the words over the journeys: one row, read as a whole. */
function FlowsIntro({ md }: { md: string }) {
  const read = useBuiltRow(FLOWS_INTRO_KEY)
  return (
    <ShowRow label="How the parts touch" testid="flows-intro" right={read.mark} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
      {...showRowRead(read, { 'data-part': 'How the parts touch' })}>
      <Md text={md} where="How the parts touch" />
    </ShowRow>
  )
}

/** One journey with its diagrams, before and after: marked read as a whole, and says when it changed since. */
function Journey({ f }: { f: Flows['subs'][number] }) {
  const { displayText } = useDisplay()
  const b = behaviourRef('flow', 'behaves', f.title, f.id)
  const read = useBuiltRow(flowKey(f))
  // Folded, it says what becomes of a change asked of a diagram inside it, quoted as the diagram itself is (Md.tsx).
  const drawn = [...f.md.matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map((m) => ({ text: m[0], where: f.title, item: null }))
  return (
    <ShowRow label={displayText(f.title)} verb={/```mermaid/.test(f.md) ? 'Show diagram' : 'Show'} testid="flow"
      right={<><Trailing b={b} />{read.mark}</>} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
      closed={drawn.map((q, i) => <PartChanges key={i} q={q} className="mt-0 pb-2 pl-5" />)}
      {...showRowRead(read, rowAttrs(b))}>
      <Md text={f.md} where={f.title} />
    </ShowRow>
  )
}

/** What each state says before how it works is written: the title, and when it will be there. */
const PENDING_SAYS: Record<HowItWorksPending, { title: string; line: string }> = {
  building: {
    title: 'How it works is written once the code settles',
    line: 'Flow writes it from the code as built, after the reviews and their fixes, while it tests the change. Nothing needed from you.'
  },
  writing: {
    title: 'Flow is writing how it works',
    line: 'From the code as built: what it touches, the choices made while building, and how the parts fit together. This fills in when it’s done.'
  },
  unwritten: { title: 'Flow didn’t write how this change works', line: '' }
}

/**
 * How it works before it is written, on a build card: when it will be (still building), that it is being written, or
 * that it was not, with a way to write it now. Shaped like a review's waiting tab (RunGate).
 */
function NotWritten({ task, s, state }: { task: string; s: TaskStatus; state: HowItWorksPending }) {
  const update = useUpdate(task, s)
  const writing = state === 'writing' || update.writing
  const says = PENDING_SAYS[writing ? 'writing' : state]
  const ended = cardEnded(s)
  return (
    <>
      {update.error && <Banner className="mt-4" testid="update-error">{update.error}</Banner>}
      <div className="mt-4 rounded-[10px] border border-border bg-surface px-4 py-3" role="status" data-testid="how-built-pending" data-state={writing ? 'writing' : state}>
        <div className="flex items-center gap-2 text-[13px] font-medium text-text">
          {state !== 'unwritten' || writing ? <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-hidden /> : null}
          {says.title}
        </div>
        {says.line && <p className="m-0 mt-1 text-[12px] text-muted">{says.line}</p>}
        {!writing && state === 'unwritten' && (
          <p className="m-0 mt-1 flex flex-wrap items-baseline gap-x-2 text-[12px] text-muted">
            It is written from the code as built, so it shows what was built rather than what was planned.
            {!ended && <Button size="sm" variant="link" className="text-[12px]" onClick={() => update.run()} data-testid="write-how-built">Write it now</Button>}
          </p>
        )}
      </div>
    </>
  )
}

/**
 * Where the build differs from the approved plan (implement-plan's deviations.md), each with why: next to how it
 * works, so what was built reads against what was planned.
 */
function FromThePlan({ deviations }: { deviations: Deviation[] }) {
  return (
    <section className="mt-5" data-testid="deviations" data-part="Built differently from the plan">
      <h3 className="m-0 text-[12px] font-medium text-muted">
        Built differently from the plan · {deviations.length} {deviations.length === 1 ? 'change' : 'changes'}
      </h3>
      {/* The build's own account: nothing checks a deviation against the code (shared/verified.ts). */}
      <NotChecked line text={DEVIATIONS_ASIDE} className="mb-2" />

      <div className="divide-y divide-border rounded-[10px] border border-border bg-surface">
        {deviations.map((d, i) => <FromPlanRow key={i} d={d} i={i} />)}
      </div>
    </section>
  )
}

/** One change from the plan, shaped as a choice is: what the build did, its mark, then why. Read, it folds to its line. */
function FromPlanRow({ d, i }: { d: Deviation; i: number }) {
  const read = useBuiltRow(deviationKey(i))
  return (
    <Askable attrs={{ 'data-testid': 'deviation', ...builtRowAttrs(read, 'line') }} quote={() => ({ text: [d.summary, d.reason && `Why: ${d.reason}`].filter(Boolean).join('. '), where: 'Built differently from the plan', item: null })}
      className="px-4 py-3">
      <div className="flex min-w-0 items-start gap-2 pr-[var(--ask-gutter,4rem)]">
        <div className="min-w-0 flex-1 text-[13px] font-medium" data-testid="deviation-summary"><Inline text={d.summary} /></div>
        {read.mark}
      </div>
      {read.changes}
      {d.reason && <div className="mt-1 text-[13px]" data-testid="deviation-why"><span className="text-muted">Why: </span><Inline text={d.reason} /></div>}
    </Askable>
  )
}

/**
 * What it touches, first on the tab: one line answering it ("Nothing underneath changes: …", or "1 new table and 1
 * migration; 1 new route"), opening to each area: the database, the API routes (each opening to its request and
 * response), the rest underneath, the contracts no route shows, where the repositories meet, and everything people and
 * clients touch. Open from the start when something changes, or when a Behaviour row asked for one of its contracts.
 */
function WhatItTouches({ parts, m, task }: { parts: BuiltParts; m: BehaviourModel; task: string }) {
  const { u, contracts, seams, touched } = parts
  const changes = Boolean(u && !u.md && (u.schema.length || u.migrations.length || u.backfills.length || u.jsonKeys.length || u.routes.length || u.also.length))
  const line = u ? underneathAnswer(u) : contracts.length ? `${contracts.length} ${contracts.length === 1 ? 'contract' : 'contracts'} clients call`
    : seams.seams.length ? 'Where the repositories meet' : 'Everything people and clients touch'
  const asked = peekFocus(task)?.startsWith('touch:') ?? false
  return (
    <section className="mt-5" data-testid="what-it-touches" data-part="What it touches">
      <h3 className="m-0 mb-1 text-[12px] font-medium text-muted">What it touches</h3>
      <ShowRows>
        <ShowRow label={<Inline text={line} />} verb="Show each area" startOpen={changes || asked} testid="underneath-fold" attrs={{ id: 'b-ref-underneath', 'data-part': 'What it touches' }}>
          {unchecked(m, 'underneath') && <Unchecked />}
          <UnderneathView u={u} files={m.w.files} />
          {contracts.length > 0 && (
            <Part label={u && !u.md ? 'Other contracts' : 'Contracts'} testid="touches-contracts">
              {unchecked(m, 'surface') && <Unchecked />}
              <ShowRows>
                {contracts.map((c, i) => <ContractRow key={c.id ?? i} c={c} />)}
              </ShowRows>
            </Part>
          )}
          {seams.seams.length > 0 && <Part label="Where the repositories meet" testid="touches-seams"><CrossRepoContracts {...seams} /></Part>}
          {hasTouched(touched) && <Touched t={touched} />}
        </ShowRow>
      </ShowRows>
    </section>
  )
}

/**
 * A contract no route opens to (a CLI flag, an event), one row as a route is: its line, its chips and its mark, opening
 * to its request and response. Unread it starts open, as the contract has always shown; read, it folds to its line.
 */
function ContractRow({ c }: { c: ContractCard }) {
  const read = useBuiltRow(contractKey(c))
  const b = contractRef(c)
  const label = (
    <span className="inline-flex min-w-0 items-center gap-2">
      <KindBadge kind={c.kind} />
      <span className="truncate font-mono text-[12px]">{contractName(c)}</span>
    </span>
  )
  return (
    <ShowRow label={label} verb="Show contract" startOpen={read.state !== 'read'} testid="touches-contract"
      right={<><Trailing b={b} />{read.mark}</>} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
      closed={<PartChanges q={{ text: c.title, where: 'Contracts', about: b, item: null }} className="mt-0 pb-2 pl-5" />}
      {...showRowRead(read, { 'data-entity': `touch:${c.id ?? c.title}` })}>
      <ContractView c={c} inRow />
    </ShowRow>
  )
}

/** Everything people and clients touch, one row opening to the list; read as a whole. */
function Touched({ t }: { t: BuiltParts['touched'] }) {
  const read = useBuiltRow(INVENTORY_KEY)
  return (
    <ShowRows>
      <ShowRow label="Everything people and clients touch" detail={t.inventory?.length ? `${t.inventory.length}` : undefined} testid="touches-inventory"
        right={read.mark} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
        {...showRowRead(read)}>
        {t.intro && <Md text={t.intro} where="What users and clients touch" />}
        {t.inventory && <div className={cn(t.intro && 'mt-2')}><Inventory rows={t.inventory} /></div>}
        {t.other.map((o, i) => <Part key={i} label={o.title}><Md text={o.md} where={o.title} /></Part>)}
      </ShowRow>
    </ShowRows>
  )
}

/**
 * One choice, each part saying what it is: the choice; "Rather than" what else was weighed; "Why:" the reason; and a
 * chip naming the existing code it copies ("Same as: …") or that it is new. Its status where the record has one. Where
 * it is in the code, and the code it copies, wait behind the row's `</>` control (CodePlaces.tsx).
 */
function Choice({ c, task, record, look, change }: { c: BuildChoice; task: string; record: CardRecord | null; look: string | null; change: ChangeStatus | null }) {
  const f = c.decision && record ? followedOf(record, c.decision) : null
  // Read, it folds to the choice's line (styles.css), its status and its mark still in view.
  const read = useBuiltRow(choiceKey(c))
  const places = useChoicePlaces(c)
  const quote = [c.choice, c.instead && `Rather than ${c.instead}`, c.why && `Why: ${c.why}`, c.precedent?.text].filter(Boolean).join('. ')
  const attrs = { 'data-testid': 'build-choice', 'data-entity': c.id, ...(c.ref ? { 'data-decision-id': c.ref } : {}), ...places.row, ...builtRowAttrs(read, 'line') }
  return (
    <Askable attrs={attrs} quote={() => ({ text: quote, where: 'How it’s built', item: c.ref ? `flows:${c.ref}` : null })}
      className="px-4 py-3 outline-none data-[focused=true]:bg-hover">
      <div className="flex min-w-0 items-start gap-2 pr-[var(--ask-gutter,4rem)]">
        <div className="min-w-0 flex-1 text-[13px] font-medium" data-testid="choice-made"><Inline text={c.choice} /></div>
        {look && <Badge className="mt-px" data-testid="choice-look">{look}</Badge>}
        {/* A change after the build about how it's built: where making it stands, in place of whether it's followed. */}
        {change ? <ChangeChip status={change} className="mt-px" /> : f && <FollowedChip f={f} className="mt-px" />}
        {read.mark}
        {places.toggle && <span className="-my-0.5 flex-none">{places.toggle}</span>}
      </div>
      {read.changes}
      {c.instead && <div className="mt-0.5 text-[12px] text-muted" data-testid="choice-instead">Rather than <Inline text={c.instead} /></div>}
      {c.why && (
        <div className="mt-1.5 text-[13px]" data-testid="choice-why"><span className="text-muted">{whyLabel(c)}</span><Inline text={c.why} /></div>
      )}
      {c.precedent && (
        <div className="mt-2 flex">
          <div data-testid="choice-precedent" data-kind={c.precedent.kind}
            className={cn('inline-flex max-w-full rounded-full px-2 py-0.5 text-[11px] font-medium', c.precedent.kind === 'same' ? 'bg-surface-2 text-muted' : 'bg-needs-soft text-needs')}>
            <span className="min-w-0"><Inline text={c.precedent.text} /></span>
          </div>
        </div>
      )}
      {places.list}
      {f?.state === 'not_followed' && <div className="mt-2"><FollowedDetail task={c.decision?.card?.task ?? task} f={f} /></div>}
    </Askable>
  )
}

/** A choice's places: where it is in the change, and the existing code it copies, each `path:line` opening the code
 * beside the page; a reference it cannot place shows as written. */
function useChoicePlaces(c: BuildChoice) {
  const { w, openRef } = useBehaviour()
  const place = (text: string): CodePlace => {
    const r = w ? repoRef(text, w) : null
    return r ? { ...r, open: () => openRef(r) } : { path: text, name: text }
  }
  return useCodePlaces([
    { label: 'In the code', title: 'Where this choice is', places: c.code.map(place), testid: 'choice-code' },
    { label: 'The code it copies', title: 'The existing code it copies', places: c.precedentCode.map(place), testid: 'choice-precedent-code' }
  ])
}
