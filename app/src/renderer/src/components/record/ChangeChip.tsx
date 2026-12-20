// The one status of a decision made after the build (design.md section 25), on its row wherever it was recorded:
// "Making the code follow this…", then "Done", "The code already does this", or "Held: it changes what the change is
// for". shared/change.ts changeStatus decides it; the words are CHANGE_STATUS's.
import { Check, CircleCheck, CirclePause, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { CHANGE_STATUS, type ChangeStatus } from '../../../../shared/change'
import { cn } from '../../ui/cn'

const LOOK: Record<ChangeStatus, { icon: ReactNode; className: string }> = {
  making: { icon: <LoaderCircle className="animate-spin" aria-hidden />, className: 'text-muted' },
  done: { icon: <Check aria-hidden />, className: 'text-muted [&_svg]:text-ready' },
  already: { icon: <CircleCheck aria-hidden />, className: 'text-muted [&_svg]:text-ready' },
  held: { icon: <CirclePause aria-hidden />, className: 'bg-needs-soft text-needs' }
}

export function ChangeChip({ status, className }: { status: ChangeStatus; className?: string }) {
  const l = LOOK[status]
  return (
    <span data-testid="decision-change-status" data-state={status} role="status"
      className={cn('inline-flex h-5 flex-none items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium [&_svg]:size-3', l.className, className)}>
      {l.icon}{CHANGE_STATUS[status]}
    </span>
  )
}
