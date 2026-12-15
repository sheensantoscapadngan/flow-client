// A machine's own page, This Mac's (views/Machine.tsx) and another machine's (Machines.tsx RemoteMachine), built from
// the same parts (design.md section 13): a head that says what the machine is and how it is, its checks (what needs
// the person as rows of their own with the one thing that fixes each, everything else one quiet line that opens to
// the areas), and what runs there now with how busy it is. One status vocabulary throughout (shared/health.ts).
import { Check, ChevronRight, GitPullRequest, Hammer } from 'lucide-react'
import type { ReactNode } from 'react'
import { workingNow, loadLine, type MachineWork } from '../../../shared/fleet'
import type { Capacity } from '../../../shared/machines'
import { BUILD_STAGES, columnOf, REVIEW_STAGES } from '../../../shared/stages'
import type { HealthTone } from '../../../shared/health'
import type { TaskSummary } from '../../../shared/types'
import { Dot } from '../ui/badge'
import { cn } from '../ui/cn'
import { MachineIcon } from './Machines'

const MARK_LABEL: Record<HealthTone | 'neutral', string> = { ready: 'Fine', needs: 'To look at', failed: 'To fix', neutral: 'Not known' }

/** A row's state, the same on every row: a check when fine, an amber dot to look at, a red one to fix. */
export function StatusMark({ tone, label = MARK_LABEL[tone] }: { tone: HealthTone | 'neutral'; label?: string }) {
  return (
    <span className="flex size-3.5 flex-none items-center justify-center" role="img" aria-label={label} title={label} data-tone={tone}>
      {tone === 'ready' ? <Check className="size-3.5 text-ready" strokeWidth={2.5} aria-hidden /> : <Dot tone={tone} className="size-2" />}
    </span>
  )
}

/**
 * The page's head: the machine's icon and name, its status beside the name, and what it is under it ("tess-mbp · 16
 * cores · 64 GB memory · Flow 0.4.2"). The top bar's title is only where you are; this is the page's heading.
 */
export function MachineHead({ local, name, tone, status, statusTestid = 'machine-status', facts }: {
  local: boolean
  name: string
  tone: HealthTone | 'neutral'
  status: ReactNode
  statusTestid?: string
  facts: ReactNode[]
}) {
  const shown = facts.filter(Boolean)
  return (
    <header className="mb-6 flex min-w-0 items-center gap-3.5" data-testid="machine-head">
      <div className="flex size-11 flex-none items-center justify-center rounded-[10px] border border-border bg-surface text-muted">
        <MachineIcon local={local} className="size-5" />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          <h1 className="m-0 truncate text-[15px] font-semibold text-text" data-testid="machine-title">{name}</h1>
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
            <Dot tone={tone} />
            <span className="min-w-0" data-testid={statusTestid}>{status}</span>
          </span>
        </div>
        {shown.length > 0 && (
          <div className="flex min-w-0 flex-wrap items-center text-[12px] text-muted" data-testid="machine-facts">
            {shown.map((f, i) => (
              <span key={i} className="min-w-0">
                {i > 0 && <span className="px-1.5 text-faint" aria-hidden>·</span>}
                {f}
              </span>
            ))}
          </div>
        )}
      </div>
    </header>
  )
}

/** A titled part of the page: a quiet heading, something quiet on its right, then its panel. */
export function Section({ title, aside, testid, children }: { title: string; aside?: ReactNode; testid: string; children: ReactNode }) {
  return (
    <section className="mb-6" data-testid={testid}>
      <div className="mb-2 flex min-w-0 items-baseline gap-3 px-1">
        <h2 className="m-0 flex-none text-[12px] font-medium text-muted">{title}</h2>
        <span className="flex-1" />
        {aside}
      </div>
      {children}
    </section>
  )
}

export const PANEL = 'm-0 list-none divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-surface p-0'

/** Something that needs the person: what it is, in a sentence, and the one thing that fixes it on the right. */
export function ProblemRow({ tone, id, children, action }: { tone: HealthTone; id?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-[13px]" data-testid="problem" data-id={id} data-tone={tone}>
      <StatusMark tone={tone} />
      {children}
      {action && <span className="flex flex-none items-center gap-2">{action}</span>}
    </li>
  )
}

/**
 * The checks with nothing to say, as one quiet line: "Everything else is fine · Developer tools, Flow, …". With
 * `onToggle` it opens to every area; without, it only says so (another machine reports no areas).
 */
export function FineRow({ others, names, open, onToggle }: { others: boolean; names: string[]; open?: boolean; onToggle?: () => void }) {
  const body = (
    <>
      <StatusMark tone="ready" />
      <span className="min-w-0 flex-1 truncate">
        {others ? (names.length || !onToggle ? 'Everything else is fine' : 'Every check, by area') : 'Everything is fine'}
        {/* Once open, the areas are listed under it: the names aren't said twice. */}
        {names.length > 0 && !open && <span className="text-muted"><span className="text-faint"> · </span>{names.join(', ')}</span>}
      </span>
    </>
  )
  if (!onToggle) return <li className="flex min-h-10 min-w-0 items-center gap-3 px-4 py-2 text-[13px]" data-testid="health-rest">{body}</li>
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={onToggle} data-testid="health-rest"
        className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-2 text-left text-[13px] outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        {body}
        <span className="flex-none text-[12px] text-muted">{open ? 'Hide' : 'Show all'}</span>
        <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150 ease-out', open && 'rotate-90')} aria-hidden />
      </button>
    </li>
  )
}

/** What a machine runs now, each opening its card, with how busy it is on the right; one quiet line when nothing. */
export function RunningHere({ work, capacity, onOpenCard }: { work: MachineWork; capacity?: Capacity | null; onOpenCard: (t: TaskSummary) => void }) {
  const cards = [...work.builds, ...work.reviews]
  const stage = (t: TaskSummary) => [...BUILD_STAGES, ...REVIEW_STAGES].find((s) => s.id === columnOf(t))?.label ?? ''
  const load = loadLine(capacity, work)
  return (
    <Section title="Running here" testid="running-here"
      aside={load && <span className="min-w-0 truncate text-[12px] text-muted" data-testid="machine-load">{load}</span>}>
      {cards.length ? (
        <div className={PANEL}>
          {cards.map((t) => (
            <button key={t.name} type="button" onClick={() => onOpenCard(t)} data-testid="running-card" data-card={t.name}
              className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2.5 px-4 py-2 text-left outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:bg-hover [&_svg]:size-4 [&_svg]:flex-none [&_svg]:text-muted">
              {t.kind === 'review' ? <GitPullRequest aria-label="Review" /> : <Hammer aria-label="Change" />}
              <span className="min-w-0 flex-1 truncate text-[13px]">{t.title || t.name}</span>
              {workingNow(t) && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" title="Working now" aria-label="Working now" />}
              <span className="flex-none text-xs text-muted">{t.kind === 'review' && t.pr ? `PR #${t.pr.number} · ` : ''}{stage(t)}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="m-0 rounded-[10px] border border-dashed border-border px-4 py-3 text-[13px] text-muted" data-testid="running-none">
          Nothing running here right now.
        </p>
      )}
    </Section>
  )
}
