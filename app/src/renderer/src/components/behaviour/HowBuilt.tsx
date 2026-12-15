// The How it's built tab (design.md section 19), after Evidence: how the code does it and what it touches, apart from
// what the change does for people (2026-12-14: Behaviour answers "what does it do for people?", How it's built
// "how does the code do it, and what does it touch?"). One plain line says what the tab is; then What it touches (the
// database, the API routes with their request and response, config, permissions, jobs, outside services,
// dependencies, other contracts, and where the repositories meet), usually one line saying nothing underneath changes;
// then the choices made while building, each reading as what it is, with chips that open where it is in the code and
// the existing code it copies in the side sheet (2026-12-15); then the system diagrams of how the parts fit
// together. A change an outside client would notice is also a row on Behaviour, saying what the client sees.
import { useMemo } from 'react'
import { behaviourModel, behaviourRef, repoRef, underneathAnswer, type BehaviourModel, type ContractCard, type Underneath } from '../../../../shared/behaviour'
import { buildChoices, type BuildChoice } from '../../../../shared/built'
import { displayText } from '../../../../shared/display'
import { seamsOf, type Seam } from '../../../../shared/multi'
import { followedOf, type CardRecord } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { cn } from '../../ui/cn'
import { Banner, Skeleton } from '../../ui/feedback'
import { cardEnded } from '../Done'
import { FollowedChip, FollowedDetail } from '../record/Followed'
import { useFocus } from '../record/Decisions'
import { peekFocus } from '../record/store'
import { Cluster, Shell, unchecked, useWalkthrough } from './Behaviour'
import { DetailsByArea } from './DetailsByArea'
import { Askable, rowAttrs, useBehaviour } from './context'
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
export const hasTouches = (t: Touches | null): boolean => Boolean(t && (t.u || t.contracts.length || t.seams.seams.length || t.m.rules.inventory?.length))

/**
 * The tab's content: what it touches, the choices, and the walkthrough's diagrams of how the parts touch. `has` says
 * whether there is anything for the tab, so the card shows it only then.
 */
export function useHowBuilt(task: string, kind: 'build' | 'review', s: TaskStatus | undefined, record: CardRecord | null) {
  const { read, error, w } = useWalkthrough(task, kind, s ?? NO_STATUS, Boolean(s))
  const m = useMemo(() => (w ? behaviourModel(w, null) : null), [w])
  const flows = m?.flows ?? null
  const choices = useMemo(() => buildChoices(flows?.decisions, record), [flows, record])
  const diagrams = flows ? flows.subs : []
  const touches = useMemo((): Touches | null => {
    if (!m) return null
    const shown = new Set((m.underneath?.md ? [] : m.underneath?.routes ?? []).map((r) => r.contract).filter(Boolean))
    return { u: m.underneath, contracts: (m.surface?.contracts ?? []).filter((c) => !shown.has(c)), seams: seamsOf(s), m }
  }, [m, s])
  const has = choices.length > 0 || diagrams.length > 0 || Boolean(flows?.intro) || hasTouches(touches) || Boolean(w?.chapters?.length)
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
  // Opened at a choice (a decision not followed, from Decisions or the Next panel) or at a contract (from a Behaviour
  // row's "Request and response"): scrolled to it.
  const root = useFocus(task)
  if (error && !read && !choices.length) return <Banner className="mt-2" testid="how-built-error">{error}</Banner>
  if (!read && !choices.length)
    return (
      <div className="flex flex-col gap-3 pt-2" data-testid="how-built-loading">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-32" />
      </div>
    )
  return (
    <Shell task={task} kind={kind} session={session} w={w} ended={cardEnded(s)} testid="how-built">
      <div ref={root}>
        <p className="m-0 mt-1 max-w-[68ch] text-[13px] text-muted" data-testid="how-built-lead">{HOW_BUILT_LEAD}</p>
        {hasTouches(touches) && <WhatItTouches t={touches!} task={task} />}
        {choices.length > 0 && (
          <section className="mt-5" data-testid="design-decisions">
            <h3 className="m-0 mb-2 text-[12px] font-medium text-muted">
              {choices.length} {choices.length === 1 ? 'choice' : 'choices'} made while building
            </h3>
            <div className="divide-y divide-border rounded-[10px] border border-border bg-surface" data-testid="build-choices">
              {choices.map((c) => <Choice key={c.id} c={c} task={task} record={record} />)}
            </div>
          </section>
        )}
        {(flows?.intro || diagrams.length > 0) && (
          <Cluster title="How the parts fit together" testid="how-parts-fit">
            {flows?.intro && (
              <ShowRow label="How the parts touch" testid="flows-intro" attrs={{ 'data-part': 'How the parts touch' }}>
                <Md text={flows.intro} where="How the parts touch" />
              </ShowRow>
            )}
            {diagrams.map((f, i) => {
              const b = behaviourRef('flow', 'behaves', f.title, f.id)
              return (
                <ShowRow key={f.id ?? i} label={displayText(f.title)} verb={/```mermaid/.test(f.md) ? 'Show diagram' : 'Show'} right={<Trailing b={b} />} attrs={rowAttrs(b)} testid="flow">
                  <Md text={f.md} where={f.title} />
                </ShowRow>
              )
            })}
          </Cluster>
        )}
        <DetailsByArea task={task} w={w} />
      </div>
    </Shell>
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
          {(m.rules.inventory?.length || m.surface?.intro || m.surface?.other.length) ? (
            <ShowRows>
              <ShowRow label="Everything people and clients touch" detail={m.rules.inventory?.length ? `${m.rules.inventory.length}` : undefined} testid="touches-inventory">
                {m.surface?.intro && <Md text={m.surface.intro} where="What users and clients touch" />}
                {m.rules.inventory && <div className={cn(m.surface?.intro && 'mt-2')}><Inventory rows={m.rules.inventory} /></div>}
                {m.surface?.other.map((o, i) => <Part key={i} label={o.title}><Md text={o.md} where={o.title} /></Part>)}
              </ShowRow>
            </ShowRows>
          ) : null}
        </ShowRow>
      </ShowRows>
    </section>
  )
}

/**
 * One choice, each part saying what it is: the choice; "Rather than" what else was weighed; "Why:" the reason; and a
 * chip naming the existing code it copies ("Same as: …") or that it is new. Its status where the record has one.
 */
function Choice({ c, task, record }: { c: BuildChoice; task: string; record: CardRecord | null }) {
  const f = c.decision && record ? followedOf(record, c.decision) : null
  const quote = [c.choice, c.instead && `Rather than ${c.instead}`, c.why && `Why: ${c.why}`, c.precedent?.text].filter(Boolean).join('. ')
  const attrs: Record<string, string> = { 'data-testid': 'build-choice', 'data-entity': c.id }
  if (c.ref) attrs['data-decision-id'] = c.ref
  return (
    <Askable attrs={attrs} quote={() => ({ text: quote, where: 'How it’s built', item: c.ref ? `flows:${c.ref}` : null })}
      className="px-4 py-3 outline-none data-[focused=true]:bg-hover">
      <div className="flex min-w-0 items-start gap-2 pr-[var(--ask-gutter,4rem)]">
        <div className="min-w-0 flex-1 text-[13px] font-medium" data-testid="choice-made"><Inline text={c.choice} /></div>
        {f && <FollowedChip f={f} className="mt-px" />}
      </div>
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
