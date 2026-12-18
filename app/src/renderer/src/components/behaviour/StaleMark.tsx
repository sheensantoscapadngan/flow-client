// The quiet mark beside the headline of a walkthrough written before the latest changes (design.md sections 18 and
// 30): a word or two ("Updating soon", "May be out of date"), with when it was written in its tooltip and Update now a
// quiet icon button beside it, which writes the whole walkthrough again. What Flow does about it by itself, and when, is not the person's to follow, so it is
// never a banner or a sentence. While it is written again, a muted "Updating…" with a spinner. A done card's mark has
// no Update now.
import { LoaderCircle, RotateCw } from 'lucide-react'
import { autoDocOf, staleMark } from '../../../../shared/autodoc'
import { staleSince } from '../../../../shared/logic'
import type { TaskStatus } from '../../../../shared/types'
import { timeAgo } from '../../api'
import { Dot } from '../../ui/badge'
import { Button } from '../../ui/button'

const MARK = 'inline-flex h-6 flex-none items-center gap-1.5 whitespace-nowrap text-[12px] text-muted'

export function StaleMark({ s, written, ended, writing, onUpdate }: { s: TaskStatus; written: string | null; ended: boolean; writing: boolean; onUpdate: () => void }) {
  const mark = staleMark(ended ? null : autoDocOf(s))
  if (writing || mark.busy)
    return <span role="status" className={MARK} data-testid="updating"><LoaderCircle className="size-3 animate-spin" aria-hidden />Updating…</span>
  const ago = timeAgo(written)
  // When, in words, not the engine's timestamp.
  const why = `Written before ${staleSince(s, written)}${ago ? ` (${ago})` : ''}.`
  return (
    <span className="inline-flex flex-none items-center gap-0.5" data-testid="stale">
      <span className={MARK} title={why} data-testid="stale-mark"><Dot tone="neutral" />{mark.label}<span className="sr-only"> ({why})</span></span>
      {!ended && (
        <Button variant="ghost" size="icon" className="size-6 [&_svg]:size-3" aria-label="Update now" title="Write the whole walkthrough again" onClick={onUpdate} data-testid="update">
          <RotateCw />
        </Button>
      )}
    </span>
  )
}
