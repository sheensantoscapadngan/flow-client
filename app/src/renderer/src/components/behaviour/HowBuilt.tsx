// The How it's built tab (design.md section 19), after Decisions: how the code does it and what it touches, apart from
// what the change does for people (2026-12-14: Behaviour answers "what does it do for people?", How it's built
// "how does the code do it, and what does it touch?"). One plain line says what the tab is; then What it touches (the
// database, the API routes with their request and response, config, permissions, jobs, outside services,
// dependencies, other contracts, and where the repositories meet), usually one line saying nothing underneath changes;
// then the choices made while building, each reading as what it is, with chips that open where it is in the code and
// the existing code it copies in the side sheet (2026-12-15); then the system diagrams of how the parts fit
// together. A change an outside client would notice is also a row on Behaviour, saying what the client sees.
// Each row of What it touches and each choice can be marked read (design.md section 28), for progress only: the tab's
// "N of M read" and its quiet count, never part of what is read before opening the PR or posting a review.
import { useCallback, useMemo } from 'react'
import { behaviourModel, behaviourRef, freshness, hasWalkthrough, repoRef, underneathAnswer, type BehaviourModel, type ContractCard, type Flows, type Underneath } from '../../../../shared/behaviour'
import { builtPartsOf, builtReadItems, choiceKey, codeKeysOf, flowKey, FLOWS_INTRO_KEY, INVENTORY_KEY } from '../../../../shared/builtread'
import { buildChoices, deviationsOf, howItWorksPending, type BuildChoice, type Deviation, type HowItWorksPending } from '../../../../shared/built'
import { displayText } from '../../../../shared/display'
import { seamsOf, type Seam } from '../../../../shared/multi'
import { followedOf, type CardRecord } from '../../../../shared/record'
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
import { Askable, rowAttrs, useBehaviour } from './context'
import { BuiltReads, builtRowAttrs, useBuiltRow, type BuiltReadsValue } from './BuiltRead'
import { CrossRepoContracts } from './CrossRepo'
import { Inline, Md, RefChip, refName } from './Md'
import { ShowRow, ShowRows } from './More'
import { ContractView, Inventory, Part, Unchecked } from './Parts'
import { Trailing } from './slots'
import { UnderneathView } from './Underneath'

/** What the tab opens with: what it is, in one line. */
export const HOW_BUILT_LEAD = 'How the code does it: what it touches underneath, the choices made while building and why, and how the parts fit together. What people see is on Behaviour.'

/** What reads it before the page has its status: nothing, and nothing is read. */
const NO_STATUS = {} as TaskStatus

/** What it touches: the walkthrough's underneath part, the contracts no route of it shows, where the repositories meet,
 * and the list of everything people and clients touch. */
export interface Touches {
  u: Underneath | null
  /** Contracts no API route in `u` already opens to (a CLI flag, an event, an older walkthrough's API). */
  contracts: ContractCard[]
  seams: { seams: Seam[]; own: string | null }
  m: BehaviourModel
}

/** Whether there is anything to say about what it touches: the underneath part (its "nothing changes" line counts),
 * a contract, or where the repositories meet. */
export const hasTouches = (t: Touches | null): boolean => Boolean(t && (t.u || t.contracts.length || t.seams.seams.length || t.m.surface?.inventory?.length))

/**
 * The tab's content: what it touches, the choices, and the walkthrough's diagrams of how the parts touch. `has` says
 * whether there is anything for the tab, so the card shows it only then.
 */
export function useHowBuilt(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null) {
  const { read, error, w } = useWalkthrough(task, kind, s ?? NO_STATUS, Boolean(s))
  const m = useMemo(() => (w ? behaviourModel(w) : null), [w])
  const flows = m?.flows ?? null
  const choices = useMemo(() => buildChoices(flows?.decisions, record), [flows, record])
  const diagrams = flows ? flows.subs : []
  const touches = useMemo((): Touches | null => {
    if (!m) return null
    const shown = new Set((m.underneath?.md ? [] : m.underneath?.routes ?? []).map((r) => r.contract).filter(Boolean))
    return { u: m.underneath, contracts: (m.surface?.contracts ?? []).filter((c) => !shown.has(c)), seams: seamsOf(s), m }
  }, [m, s])
  // Written by Flow (the status says so) and not read: the tab is there and says why, never hidden as if not written.
  const unread = Boolean(error) && !read && s != null && hasWalkthrough(s) === true
  const has = choices.length > 0 || diagrams.length > 0 || Boolean(flows?.intro) || hasTouches(touches) || Boolean(w?.chapters?.length) || unread
  return { read, error, w, flows, choices, diagrams, touches, has }
}

export function HowBuilt({ task, kind, s, session, record }: {
  task: string
  kind: 'build' | 'review'
  s: TaskStatus
  session: 'plan' | 'discuss'
  record: CardRecord | null
}) {
  const { read, error, w, flows, choices, diagrams, touches } = useHowBuilt(task, kind, s, record)
  // A build card shows the tab from the start of the build (Card.tsx), so before Flow has written how it works it
  // says when it will, and what the build already did differently from the plan.
  const deviations = kind === 'build' ? deviationsOf(s) : []
  // A choice worth a second look carries the chip it has on Decisions: why it is there (shared/attention.ts).
  const looks = useMemo(() => new Map(record ? attentionOf(record, attentionContext(s), kind).look.map((l) => [l.e.d.id, reasonLabel(l, kind)]) : []), [record, s, kind])
  const pending = kind === 'build' && read && !w ? howItWorksPending(s) : null
  // Opened at a choice (a decision not followed, from Decisions or the Next panel) or at a contract (from a Behaviour
  // row's "Request and response"): scrolled to it.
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
  // What can be marked read, in page order: only once something built is written, and never on a done card.
  const codeKeys = useMemo(() => codeKeysOf(s), [s])
  const reads = useMemo(() => (w && !ended ? builtReadItems(touches ? builtPartsOf(touches.m) : null, choices, record, flows, codeKeys) : []), [w, ended, touches, choices, record, flows, codeKeys])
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
    <Shell task={task} kind={kind} session={session} w={w} ended={ended} testid="how-built" record={record}>
      <BuiltReads.Provider value={readsValue}>
        <div ref={root}>
          {/* Sent here from a Behaviour row (Request and response): the way back to it. */}
          <BackTo task={task} here="built" />
          {update.error && <Banner className="mb-3" testid="update-error">{update.error}</Banner>}
          {w && <Stopped w={w} writing={update.writing} ended={ended} onRerun={() => update.run()} className="mb-3" />}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="m-0 max-w-[68ch] text-[13px] text-muted" data-testid="how-built-lead">{HOW_BUILT_LEAD}</p>
            {mark}
          </div>
          {reads.length > 0 && <ReadBar task={task} tab="built" items={reads} reveal={reveal} className="mt-2" />}
          {pending && <NotWritten task={task} s={s} state={pending} />}
          {hasTouches(touches) && <WhatItTouches t={touches!} task={task} />}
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
          {(flows?.intro || diagrams.length > 0) && (
            <Cluster title="How the parts fit together" testid="how-parts-fit">
              {flows?.intro && <FlowsIntro md={flows.intro} />}
              {diagrams.map((f, i) => <Journey key={f.id ?? i} f={f} />)}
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
      fold={read.collapsed} onToggle={(open) => (open ? read.collapsed && read.expand() : read.state === 'read' && read.fold())}
      attrs={{ 'data-part': 'How the parts touch', ...builtRowAttrs(read, 'show') }}>
      <Md text={md} where="How the parts touch" />
    </ShowRow>
  )
}

/** One journey with its diagrams, before and after: marked read as a whole, and says when it changed since. */
function Journey({ f }: { f: Flows['subs'][number] }) {
  const b = behaviourRef('flow', 'behaves', f.title, f.id)
  const read = useBuiltRow(flowKey(f))
  return (
    <ShowRow label={displayText(f.title)} verb={/```mermaid/.test(f.md) ? 'Show diagram' : 'Show'} testid="flow"
      right={<><Trailing b={b} />{read.mark}</>} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
      fold={read.collapsed} onToggle={(open) => (open ? read.collapsed && read.expand() : read.state === 'read' && read.fold())}
      attrs={{ ...rowAttrs(b), ...builtRowAttrs(read, 'show') }}>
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
        {deviations.map((d, i) => (
          <Askable key={i} attrs={{ 'data-testid': 'deviation' }} quote={() => ({ text: [d.summary, d.reason && `Why: ${d.reason}`].filter(Boolean).join('. '), where: 'Built differently from the plan', item: null })}
            className="px-4 py-3">
            <div className="pr-[var(--ask-gutter,4rem)] text-[13px] font-medium" data-testid="deviation-summary"><Inline text={d.summary} /></div>
            {d.reason && <div className="mt-1 text-[13px]" data-testid="deviation-why"><span className="text-muted">Why: </span><Inline text={d.reason} /></div>}
          </Askable>
        ))}
      </div>
    </section>
  )
}

/**
 * What it touches, first on the tab: one line answering it ("Nothing underneath changes: …", or "1 new table and 1
 * migration; 1 new route"), opening to each area: the database, the API routes (each opening to its request and
 * response), the rest underneath, the contracts no route shows, where the repositories meet, and everything people and
 * clients touch. Open from the start when something changes, or when a Behaviour row asked for one of its contracts.
 */
function WhatItTouches({ t, task }: { t: Touches; task: string }) {
  const { u, contracts, seams, m } = t
  const changes = Boolean(u && !u.md && (u.schema.length || u.migrations.length || u.backfills.length || u.jsonKeys.length || u.routes.length || u.also.length))
  const line = u ? underneathAnswer(u) : contracts.length ? `${contracts.length} ${contracts.length === 1 ? 'contract' : 'contracts'} clients call` : 'Where the repositories meet'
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
              <div className="flex flex-col gap-3">
                {contracts.map((c, i) => <div key={c.id ?? i} data-entity={`touch:${c.id ?? c.title}`}><ContractView c={c} /></div>)}
              </div>
            </Part>
          )}
          {seams.seams.length > 0 && <Part label="Where the repositories meet" testid="touches-seams"><CrossRepoContracts {...seams} /></Part>}
          {(m.surface?.inventory?.length || m.surface?.intro || m.surface?.other.length) ? <Touched m={m} /> : null}
        </ShowRow>
      </ShowRows>
    </section>
  )
}

/** Everything people and clients touch, one row opening to the list; read as a whole. */
function Touched({ m }: { m: BehaviourModel }) {
  const read = useBuiltRow(INVENTORY_KEY)
  return (
    <ShowRows>
      <ShowRow label="Everything people and clients touch" detail={m.surface?.inventory?.length ? `${m.surface?.inventory.length}` : undefined} testid="touches-inventory"
        right={read.mark} below={read.changes && <div className="pb-2 pl-5">{read.changes}</div>}
        fold={read.collapsed} onToggle={(open) => (open ? read.collapsed && read.expand() : read.state === 'read' && read.fold())} attrs={builtRowAttrs(read, 'show')}>
        {m.surface?.intro && <Md text={m.surface.intro} where="What users and clients touch" />}
        {m.surface?.inventory && <div className={cn(m.surface?.intro && 'mt-2')}><Inventory rows={m.surface?.inventory} /></div>}
        {m.surface?.other.map((o, i) => <Part key={i} label={o.title}><Md text={o.md} where={o.title} /></Part>)}
      </ShowRow>
    </ShowRows>
  )
}

/**
 * One choice, each part saying what it is: the choice; "Rather than" what else was weighed; "Why:" the reason; and a
 * chip naming the existing code it copies ("Same as: …") or that it is new. Its status where the record has one.
 */
function Choice({ c, task, record, look, change }: { c: BuildChoice; task: string; record: CardRecord | null; look: string | null; change: ChangeStatus | null }) {
  const f = c.decision && record ? followedOf(record, c.decision) : null
  // Read, it folds to the choice's line (styles.css), its status and its mark still in view.
  const read = useBuiltRow(choiceKey(c))
  const quote = [c.choice, c.instead && `Rather than ${c.instead}`, c.why && `Why: ${c.why}`, c.precedent?.text].filter(Boolean).join('. ')
  const attrs = { 'data-testid': 'build-choice', 'data-entity': c.id, ...(c.ref ? { 'data-decision-id': c.ref } : {}), ...builtRowAttrs(read, 'choice') }
  return (
    <Askable attrs={attrs} quote={() => ({ text: quote, where: 'How it’s built', item: c.ref ? `flows:${c.ref}` : null })}
      className="px-4 py-3 outline-none data-[focused=true]:bg-hover">
      <div className="flex min-w-0 items-start gap-2 pr-[var(--ask-gutter,4rem)]">
        <div className="min-w-0 flex-1 text-[13px] font-medium" data-testid="choice-made"><Inline text={c.choice} /></div>
        {look && <Badge className="mt-px" data-testid="choice-look">{look}</Badge>}
        {/* A change after the build about how it's built: where making it stands, in place of whether it's followed. */}
        {change ? <ChangeChip status={change} className="mt-px" /> : f && <FollowedChip f={f} className="mt-px" />}
        {read.mark}
      </div>
      {read.changes}
      {c.instead && <div className="mt-0.5 text-[12px] text-muted" data-testid="choice-instead">Rather than <Inline text={c.instead} /></div>}
      {c.why && (
        <div className="mt-1.5 text-[13px]" data-testid="choice-why"><span className="text-muted">Why: </span><Inline text={c.why} /></div>
      )}
      {c.code.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="choice-code">
          <span className="text-[11px] text-muted">In the code</span>
          {c.code.map((t) => <ChoiceRef key={t} text={t} title="Where this choice is" testid="choice-code-ref" />)}
        </div>
      )}
      {(c.precedent || c.precedentCode.length > 0) && (
        // The existing code it copies sits beside the chip that names it, so "Same as" opens to that code.
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {c.precedent ? (
            <div data-testid="choice-precedent" data-kind={c.precedent.kind}
              className={cn('inline-flex max-w-full rounded-full px-2 py-0.5 text-[11px] font-medium', c.precedent.kind === 'same' ? 'bg-surface-2 text-muted' : 'bg-needs-soft text-needs')}>
              <span className="min-w-0"><Inline text={c.precedent.text} /></span>
            </div>
          ) : <span className="text-[11px] text-muted">Same as</span>}
          {c.precedentCode.map((t) => <ChoiceRef key={t} text={t} title="The existing code it copies" testid="choice-precedent-code" />)}
        </div>
      )}
      {f?.state === 'not_followed' && <div className="mt-2"><FollowedDetail task={c.decision?.card?.task ?? task} f={f} /></div>}
    </Askable>
  )
}

/** A choice's `path:line`, as a chip that opens the code beside the page; a reference it cannot place shows as written. */
function ChoiceRef({ text, title, testid }: { text: string; title: string; testid: string }) {
  const { w } = useBehaviour()
  const r = w ? repoRef(text, w) : null
  if (!r) return <code className="rounded bg-surface-2 px-1 py-px font-mono text-[11px] text-muted" data-testid={testid}>{text}</code>
  return <RefChip r={r} label={refName(r)} title={title} testid={testid} />
}
