// The way back after a row sent the person to another tab of the card (an evidence chip, Open in Evidence, Request
// and response): one small link at the top of the tab it opened, staying in view as the tab scrolls, that returns to
// the same row, as it was, at the same height on the page (store.ts jumpTo).
import { ArrowLeft } from 'lucide-react'
import { useJumpBack, type RecordView } from './store'

export function BackTo({ task, here }: { task: string; here: RecordView }) {
  const j = useJumpBack(task, here)
  if (!j) return null
  return (
    <div className="sticky top-0 z-10 -mb-2 w-fit rounded-md bg-bg py-1 pr-2" data-testid="jump-back-bar">
      <button type="button" onClick={j.back} data-testid="jump-back"
        className="inline-flex cursor-pointer items-center gap-1 rounded-md text-[12px] text-muted underline-offset-2 outline-none transition-colors duration-150 hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
        <ArrowLeft className="size-3" aria-hidden />{j.label}
      </button>
    </div>
  )
}
