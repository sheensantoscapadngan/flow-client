// A machine's own page, This Mac's (views/Machine.tsx) and another machine's (Machines.tsx RemoteMachine), built from
// the same parts (design.md section 13): a head that says what the machine is and how it is, its checks (what needs
// the person as rows of their own with the one thing that fixes each, everything else one quiet line that opens to
// the areas), and its cards with what runs there now and how loaded it is (CPU and memory as small meters). One status
// vocabulary throughout (shared/health.ts).
import { Check, ChevronRight, GitPullRequest, Hammer } from 'lucide-react'
import type { ReactNode } from 'react'
import type { MachineWork } from '../../../shared/fleet'
import { runsNow } from '../../../shared/running'
import { capacityLine, loadMeters, slotsLine, type Capacity, type LoadMeter } from '../../../shared/machines'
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
export function ProblemRow({ tone, id, children, action, testid = 'problem' }: {
  tone: HealthTone | 'neutral'
  id?: string
  children: ReactNode
  action?: ReactNode
  /** "problem" for what may need the person; another for a row that only says how a thing is (its Flow, up to date). */
  testid?: string
}) {
  return (
    <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-[13px]" data-testid={testid} data-id={id} data-tone={tone}>
      <StatusMark tone={tone} />
      {children}
      {action && <span className="flex flex-none items-center gap-2">{action}</span>}
    </li>
  )
}

/**
 * A panel's row that stands for more rows, closed until asked: what they are, a quiet detail while closed, and Show
 * or Hide with a chevron. The rows it opens follow it in the same list. Every "less on screen at first" in a panel
 * (a machine's checks, Settings' lanes and troubleshooting) is this one row.
 */
export function DisclosureRow({ open, onToggle, lead, label, detail, verb = 'Show', testid }: {
  open: boolean
  onToggle: () => void
  /** Before the words: a row's status mark. */
  lead?: ReactNode
  label: ReactNode
  /** After the label while closed; once open, the rows say it. */
  detail?: ReactNode
  verb?: string
  testid: string
}) {
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={onToggle} data-testid={testid}
        className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-3 px-4 py-2 text-left text-[13px] outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset">
        <FoldLine lead={lead} label={label} detail={open ? undefined : detail} />
        <span className="flex-none text-[12px] text-muted">{open ? 'Hide' : verb}</span>
        <ChevronRight className={cn('size-3.5 flex-none text-faint transition-transform duration-150 ease-out', open && 'rotate-90')} aria-hidden />
      </button>
    </li>
  )
}

function FoldLine({ lead, label, detail }: { lead?: ReactNode; label: ReactNode; detail?: ReactNode }) {
  return (
    <>
      {lead}
      <span className="min-w-0 flex-1 truncate">
        {label}
        {detail && <span className="text-muted"><span className="text-faint"> · </span>{detail}</span>}
      </span>
    </>
  )
}

/**
 * The checks with nothing to say, as one quiet line: "Everything else is fine · Developer tools, Flow, …". With
 * `onToggle` it opens to every area; without, it only says so (another machine reports no areas).
 */
export function FineRow({ others, names, open, onToggle }: { others: boolean; names: string[]; open?: boolean; onToggle?: () => void }) {
  const label = others ? (names.length || !onToggle ? 'Everything else is fine' : 'Every check, by area') : 'Everything is fine'
  const detail = names.length > 0 ? names.join(', ') : undefined
  const lead = <StatusMark tone="ready" />
  if (!onToggle) {
    return <li className="flex min-h-10 min-w-0 items-center gap-3 px-4 py-2 text-[13px]" data-testid="health-rest"><FoldLine lead={lead} label={label} detail={detail} /></li>
  }
  return <DisclosureRow open={Boolean(open)} onToggle={onToggle} lead={lead} label={label} detail={detail} verb="Show all" testid="health-rest" />
}

/** A reading's bar: how full it is, grey, amber once nearly full. The words beside it say the same, so it is quiet. */
function MeterBar({ m, className }: { m: LoadMeter; className?: string }) {
  return (
    <span className={cn('inline-block overflow-hidden rounded-full bg-surface-2 align-middle', className)} aria-hidden data-testid="meter-bar">
      <span className={cn('block h-full rounded-full transition-[width] duration-500 ease-out', m.high ? 'bg-needs' : 'bg-muted')}
        style={{ width: `${Math.max(m.fill * 100, 2)}%` }} />
    </span>
  )
}

const SEP = <span className="text-faint"> · </span>

/**
 * How loaded a machine is, in one line that never wraps, each reading with its small bar after it: "CPU 35% ▬ · Memory
 * 9.2 of 32 GB free ▬ · 2 running · room for 4 more" (shared/machines.ts capacityLine, also its tooltip, for a window
 * too narrow for all of it), what runs counted from its cards (`work`, the ones its row lists). Nothing when the
 * engine says nothing.
 */
export function LoadLine({ capacity, work, className }: { capacity: Capacity | null | undefined; work: MachineWork; className?: string }) {
  const meters = loadMeters(capacity)
  const slots = slotsLine(capacity, work.running)
  if (!meters.length && !slots) return null
  return (
    <div className={cn('truncate text-xs text-muted', className)} title={capacityLine(capacity, work.running)} data-testid="machine-load">
      {meters.map((m, i) => (
        <span key={m.kind} data-testid="machine-meter" data-kind={m.kind} data-high={m.high} title={m.high ? 'Nearly full' : undefined}>
          {i > 0 && SEP}
          {m.label} {m.value}
          <MeterBar m={m} className="ml-1.5 h-1 w-6" />
        </span>
      ))}
      {slots && <span data-testid="machine-slots">{meters.length > 0 && SEP}{slots}</span>}
    </div>
  )
}

/** A machine page's two readings as small labelled meters: the name and the reading over a bar, side by side. */
function LoadMeters({ meters }: { meters: LoadMeter[] }) {
  return (
    <div className="mb-3 flex flex-wrap gap-x-6 gap-y-3 px-1" data-testid="machine-meters">
      {meters.map((m) => (
        <div key={m.kind} className="flex min-w-36 max-w-60 flex-1 flex-col gap-1.5" data-testid="machine-meter" data-kind={m.kind} data-high={m.high}
          title={m.high ? 'Nearly full' : undefined}>
          <div className="flex min-w-0 items-baseline justify-between gap-3 text-[12px]">
            <span className="text-muted">{m.label}</span>
            <span className={cn('truncate tabular-nums', m.high ? 'text-needs' : 'text-text')} data-testid="machine-meter-value">{m.value}</span>
          </div>
          <MeterBar m={m} className="block h-1.5 w-full" />
        </div>
      ))}
    </div>
  )
}

/**
 * The cards on a machine, each opening its card and marked while Flow runs it, with how loaded the machine is: how many
 * of them run and the room left on the right, and its CPU and memory as small meters over the list; one quiet line
 * when it has none. What runs is counted once (`work`), so the marks and the words on the right can't disagree.
 */
export function RunningHere({ work, capacity, onOpenCard }: { work: MachineWork; capacity?: Capacity | null; onOpenCard: (t: TaskSummary) => void }) {
  const cards = [...work.builds, ...work.reviews]
  const stage = (t: TaskSummary) => [...BUILD_STAGES, ...REVIEW_STAGES].find((s) => s.id === columnOf(t))?.label ?? ''
  const slots = slotsLine(capacity, work.running)
  const meters = loadMeters(capacity)
  return (
    <Section title="Cards here" testid="running-here"
      aside={slots && <span className="min-w-0 truncate text-[12px] text-muted" data-testid="machine-slots">{slots}</span>}>
      {meters.length > 0 && <LoadMeters meters={meters} />}
      {cards.length ? (
        <div className={PANEL}>
          {cards.map((t) => (
            <button key={t.name} type="button" onClick={() => onOpenCard(t)} data-testid="running-card" data-card={t.name}
              className="flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2.5 px-4 py-2 text-left outline-none transition-colors duration-150 ease-out hover:bg-hover focus-visible:bg-hover [&_svg]:size-4 [&_svg]:flex-none [&_svg]:text-muted">
              {t.kind === 'review' ? <GitPullRequest aria-label="Review" /> : <Hammer aria-label="Change" />}
              <span className="min-w-0 flex-1 truncate text-[13px]">{t.title || t.name}</span>
              {runsNow(t) && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" title="Running now" aria-label="Running now" data-testid="running-mark" />}
              <span className="flex-none text-xs text-muted">{t.kind === 'review' && t.pr ? `PR #${t.pr.number} · ` : ''}{stage(t)}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="m-0 rounded-[10px] border border-dashed border-border px-4 py-3 text-[13px] text-muted" data-testid="running-none">
          No cards here right now.
        </p>
      )}
    </Section>
  )
}
