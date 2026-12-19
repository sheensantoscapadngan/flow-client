// One picture of what was seen on the Behaviour page (shared/page.ts PageFrame): a screenshot, a request and its
// answer, a command's output, a terminal recording (CastPlayer.tsx), or a video's poster. Key frames by default; a
// recording plays only in the pane.
import type { PageFrame } from '../../../../../shared/page'
import { fileUrl } from '../../../api'
import { cn } from '../../../ui/cn'
import { CastFrame } from './CastPlayer'

/** How many lines of a response a small frame shows: its status and the first lines, the rest in the pane. */
const SMALL_LINES = 4

/** The frame's picture, filling its box: a fixed size from the caller, so the page's layout never waits on an image. */
export function FrameView({ task, f, size = 'cell', className }: { task: string; f: PageFrame; size?: 'cell' | 'full'; className?: string }) {
  if (f.kind === 'cast' && f.cast) return <CastFrame task={task} f={f} size={size} className={className} />
  if (f.kind === 'exchange' && f.exchange) {
    const x = f.exchange
    const lines = x.response.split('\n')
    const shown = size === 'full' ? lines : lines.slice(0, SMALL_LINES)
    const [first, ...rest] = x.request.split('\n')
    return (
      <div className={cn('flex min-w-0 flex-col overflow-hidden bg-surface-2/60 font-mono text-[11px] leading-[16px]', size === 'cell' && 'size-full', className)} data-testid="frame" data-kind="exchange">
        <div className="flex min-w-0 items-center gap-1.5 border-b border-border px-2 py-1">
          {x.status != null && <span className={cn('flex-none font-medium', x.status < 400 || (x.kind === 'cli' && x.status === 0) ? 'text-ready' : 'text-failed')} data-testid="frame-status">{x.status}</span>}
          <span className={cn('min-w-0 flex-1', size === 'cell' ? 'truncate' : 'whitespace-pre-wrap [overflow-wrap:anywhere]')}>{x.kind === 'cli' ? `$ ${first}` : first}</span>
        </div>
        {size === 'full' && rest.join('\n').trim() && <pre className="m-0 border-b border-border px-2 py-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{rest.join('\n')}</pre>}
        <pre className={cn('m-0 min-h-0 flex-1 px-2 py-1 whitespace-pre-wrap [overflow-wrap:anywhere]', size === 'cell' && 'overflow-hidden')}>{shown.join('\n')}{shown.length < lines.length ? '\n…' : ''}</pre>
      </div>
    )
  }
  return (
    <img src={fileUrl(task, f.src ?? '')} alt={f.caption} loading="lazy" decoding="async" data-testid="frame" data-kind={f.kind}
      className={cn('block bg-surface-2', size === 'cell' ? 'size-full object-cover object-top' : 'h-auto w-full rounded-md border border-border', className)} />
  )
}
