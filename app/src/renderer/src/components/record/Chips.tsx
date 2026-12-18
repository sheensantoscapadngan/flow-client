// The chips on every behaviour row (design.md section 19): what proves it (proven, out of date, or not proven), and,
// when it carries on one from an earlier change, a way to its history. On a row that shows its proof in place (What it
// does), the status chip opens the row there; elsewhere it opens Behaviour at that row, with the way back. Decisions
// live on Decisions alone (QA fresh P4): a row carries no decision chip. They hook into the Behaviour view through its
// slots, so the view never needs to know about the record.
import { Check, CircleDashed, CircleX, Clock, FlaskConical, MonitorX } from 'lucide-react'
import type { ReactNode } from 'react'
import { REPLAY_BROKE_CHIP, rowChips, type EvidenceState, type RowChips, type RowRef } from '../../../../shared/record'
import { autoPending, autoSoonTitle, type AutoProve } from '../../../../shared/autoprove'
import { cn } from '../../ui/cn'
import { LineageChip } from './History'
import { jumpTo, usePublished } from './store'

const STATE: Record<EvidenceState, { icon: ReactNode; className: string; title: string }> = {
  proven: { icon: <Check aria-hidden />, className: 'text-muted [&_svg]:text-ready', title: 'Proven by evidence taken on the current code' },
  stale: { icon: <Clock aria-hidden />, className: 'bg-needs-soft text-needs', title: 'The code changed after this was proven' },
  fails: { icon: <CircleX aria-hidden />, className: 'bg-failed-soft text-failed', title: 'A check on the current code fails' },
  unproven: { icon: <CircleDashed aria-hidden />, className: 'text-muted [&_svg]:text-faint', title: 'Nothing proves this yet' }
}

function Chip({ children, className, title, onClick, testid }: { children: ReactNode; className?: string; title?: string; onClick?: (at: HTMLElement) => void; testid: string }) {
  return (
    <button type="button" onClick={(e) => (e.stopPropagation(), onClick?.(e.currentTarget))} title={title} data-testid={testid}
      className={cn('inline-flex h-5 max-w-[220px] flex-none cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium tabular-nums outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3 [&_svg]:flex-none', className)}>
      {children}
    </button>
  )
}

/** Where the behaviour stands, one word: "Proven", "Out of date", "Not proven" (what proves it opens in the row). */
export function EvidenceChip({ chips, onOpen, auto = null }: { chips: RowChips; onOpen: (at: HTMLElement) => void; auto?: AutoProve | null }) {
  const s = STATE[chips.state]
  // Flow tests it by itself (shared/autoprove.ts): "Testing" while its own run goes on; before, the chip is quiet (no
  // amber: nothing is asked of the person), with that in its tooltip alone.
  const mine = Boolean(auto && chips.b && chips.state !== 'proven' && auto.behaviours.includes(chips.b.id))
  if (mine && auto!.state === 'testing')
    return (
      <Chip testid="evidence-chip" onClick={onOpen} className="text-muted [&_svg]:text-running" title="Flow is testing this now">
        <FlaskConical aria-hidden /><span className="truncate">Testing</span>
      </Chip>
    )
  const soon = mine && autoPending(auto) && (chips.state === 'stale' || chips.state === 'unproven') ? chips.state : null
  // Out of date because a replay of its test broke (shared/record.ts chipLabel): said so, never "the code changed".
  const broke = chips.label === REPLAY_BROKE_CHIP
  return (
    <Chip testid="evidence-chip" onClick={onOpen} className={soon ? STATE.unproven.className : s.className}
      title={soon ? autoSoonTitle(soon) : broke ? 'A replay of the test that proves it couldn’t do a step' : s.title}>
      {broke ? <MonitorX aria-hidden /> : s.icon}
      <span className="truncate">{chips.label}</span>
    </Chip>
  )
}

/** Both chips for a row of a card, from the record the card published; nothing when the record has no such row.
 * `onEvidence`: the row shows its proof in place, and the status chip opens it there instead of leaving the tab. */
export function RowChipsFor({ task, row, onEvidence }: { task: string; row: RowRef; onEvidence?: () => void }) {
  const pub = usePublished(task)
  if (!pub) return null
  const chips = rowChips(pub.record, row)
  if (!chips || (!chips.b && !chips.evidence.length)) return null
  const go = (view: 'decisions' | 'behaviour', id: string | null, at: HTMLElement) => jumpTo(task, view, id, at)
  return (
    // The history, then the one status chip, last so the right edge lines up.
    <span className="inline-flex flex-none items-center gap-1" data-testid="row-chips" data-state={chips.state}>
      {!row.under && chips.b?.lineage?.length ? (
        // "History" in words, never a clock alone (QA fresh P5); what it changed is its tooltip and its name.
        <span className="inline-flex [&_[data-testid=lineage-chip]]:bg-transparent [&_[data-testid=lineage-chip]]:px-1.5">
          <LineageChip uid={`${task}/${chips.b.id}`} lineage={chips.b.lineage} short="History" />
        </span>
      ) : null}
      {/* A test's row says its own result (Passed): not "Proven" beside it (QA 2026-12-13). */}
      {!row.ownResult && (!row.under || chips.evidence.length > 0) && <EvidenceChip chips={chips} auto={pub.auto} onOpen={(at) => (onEvidence ? onEvidence() : go('behaviour', chips.b?.id ?? null, at))} />}
    </span>
  )
}
