// The one quiet mark for an item nothing checked against the code (shared/verified.ts): the same words and look on a
// finding's row, a plan review's row, the build's deviations, the seams between repositories and a PR's glance.
import { NOT_CHECKED } from '../../../shared/verified'
import { cn } from '../ui/cn'

export function NotChecked({ text = NOT_CHECKED, line = false, className }: {
  /** The words, when not the default (a finding the check left unsure says "Not confirmed in the code"). */
  text?: string
  /** A line of its own under the item, rather than inline beside its title. */
  line?: boolean
  className?: string
}) {
  const Tag = line ? 'p' : 'span'
  return (
    <Tag className={cn('m-0 text-[12px] text-muted', !line && 'flex-none', className)} data-testid="not-checked">{text}</Tag>
  )
}
