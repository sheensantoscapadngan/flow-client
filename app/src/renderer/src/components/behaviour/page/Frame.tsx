// One picture of what was seen on the Behaviour page (shared/page.ts PageFrame): a screenshot, a request and its
// answer, a command's output, a terminal recording (CastPlayer.tsx), or a video's poster. Key frames by default; a
// recording plays only in the pane.
import { beforeLabel, isPicture, type PageBefore, type PageFrame } from '../../../../../shared/page'
import { displayText } from '../../../../../shared/display'
import { fileUrl } from '../../../api'
import { cn } from '../../../ui/cn'
import { CastFrame } from './CastPlayer'

/** How many lines of a response a small frame shows: the first lines of its body, the rest in the pane. */
const SMALL_LINES = 4

/** The frame's picture, filling its box: a fixed size from the caller, so the page's layout never waits on an image. A
 * frame with a Before shows the two side by side, Before and After, whatever kind each is; two recordings play
 * together (CastPlayer.tsx). */
export function FrameView({ task, f, size = 'cell', className, onOpen }: {
  task: string; f: PageFrame; size?: 'cell' | 'full'; className?: string
  /** Each picture opens full size on its own (a pair's Before and After each their own). */
  onOpen?: (picture: PageFrame) => void
}) {
  if (f.kind === 'cast' && f.cast) return <CastFrame task={task} f={f} size={size} className={className} />
  if (f.base) return <PairView task={task} f={f} b={f.base} size={size} className={className} onOpen={onOpen} />
  return <OneFrame task={task} f={f} size={size} className={className} onOpen={onOpen} />
}

/** Before and After side by side, each labelled, and in the pane what is worth knowing about the pair: that the test
 * could not take the same steps (the change altered them on purpose). */
function PairView({ task, f, b, size, className, onOpen }: { task: string; f: PageFrame; b: PageBefore; size: 'cell' | 'full'; className?: string; onOpen?: (picture: PageFrame) => void }) {
  const sides = [{ label: beforeLabel(b), side: 'before', frame: b.frame }, { label: 'After', side: 'after', frame: { ...f, base: null } }]
  return (
    <div className={cn('flex min-w-0 flex-col overflow-hidden', size === 'cell' && 'size-full', className)} data-testid="frame" data-kind={f.kind} data-pair="true" data-stale={b.stale || undefined}>
      <div className={cn('grid min-h-0 flex-1 grid-cols-2 gap-px bg-border')}>
        {sides.map((s) => (
          <div key={s.side} className="flex min-h-0 min-w-0 flex-col bg-surface" data-testid="pair-side" data-side={s.side}>
            <span className="flex-none truncate border-b border-border px-2 py-0.5 text-[11px] font-medium text-muted" data-testid="pair-label">{s.label}</span>
            <div className={cn('min-h-0 min-w-0', size === 'cell' && 'flex-1')}><OneFrame task={task} f={s.frame} size={size} testid="pair-frame" onOpen={onOpen} /></div>
            {size === 'full' && s.frame.caption && <span className="px-2 py-1 text-[12px] text-muted" data-testid="pair-caption">{displayText(s.frame.caption)}</span>}
          </div>
        ))}
      </div>
      {size === 'full' && b.steps === 'changed' && <div className="border-t border-border bg-surface px-2 py-1 text-[12px] text-muted" data-testid="pair-steps">The steps changed: the change asked for a different way through.</div>}
    </div>
  )
}

/** One frame of its own kind, without its Before; a side of a pair is not a frame of its own (`testid`). */
function OneFrame({ task, f, size, className, testid = 'frame', onOpen }: {
  task: string; f: PageFrame; size: 'cell' | 'full'; className?: string; testid?: string; onOpen?: (picture: PageFrame) => void
}) {
  if (f.kind === 'cast' && f.cast) return <CastFrame task={task} f={{ ...f, cast: { ...f.cast, base: null } }} size={size} className={className} />
  if (f.kind === 'exchange' && f.exchange) {
    const x = f.exchange
    // A small frame shows the answer's body: its status is in the line above, and its headers are in the pane.
    const head = size === 'cell' && x.kind === 'http' && /^HTTP\/\S+ \d{3}/.test(x.response) ? x.response.indexOf('\n\n') : -1
    const lines = (head >= 0 ? x.response.slice(head + 2) : x.response).split('\n')
    const shown = size === 'full' ? lines : lines.slice(0, SMALL_LINES)
    const [first, ...rest] = x.request.split('\n')
    return (
      <div className={cn('flex min-w-0 flex-col overflow-hidden bg-surface-2/60 font-mono text-[11px] leading-[16px]', size === 'cell' && 'size-full', className)} data-testid={testid} data-kind="exchange">
        <div className="flex min-w-0 items-center gap-1.5 border-b border-border px-2 py-1">
          {x.status != null && <span className={cn('flex-none font-medium', x.status < 400 || (x.kind === 'cli' && x.status === 0) ? 'text-ready' : 'text-failed')} data-testid="frame-status">{x.status}</span>}
          <span className={cn('min-w-0 flex-1', size === 'cell' ? 'truncate' : 'whitespace-pre-wrap [overflow-wrap:anywhere]')}>{x.kind === 'cli' ? `$ ${first}` : first}</span>
        </div>
        {size === 'full' && rest.join('\n').trim() && <pre className="m-0 border-b border-border px-2 py-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{rest.join('\n')}</pre>}
        <pre className={cn('m-0 min-h-0 flex-1 px-2 py-1 whitespace-pre-wrap [overflow-wrap:anywhere]', size === 'cell' && 'overflow-hidden')}>{shown.join('\n')}{shown.length < lines.length ? '\n…' : ''}</pre>
      </div>
    )
  }
  const img = (
    <img src={fileUrl(task, f.src ?? '', f.seen)} alt={f.caption} loading="lazy" decoding="async" data-testid={testid} data-kind={f.kind}
      className={cn('block bg-surface-2', size === 'cell' ? 'size-full object-cover object-top' : 'h-auto w-full rounded-md border border-border', className)} />
  )
  if (!onOpen || !isPicture(f)) return img
  return (
    <button type="button" className="block w-full cursor-zoom-in rounded-md p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      onClick={() => onOpen(f)} aria-label="Open full size" data-testid="frame-open">
      {img}
    </button>
  )
}
