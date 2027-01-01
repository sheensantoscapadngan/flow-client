// One picture of what was seen on the Behaviour page (shared/page.ts PageFrame): a screenshot, an API call
// (Exchange.tsx), a command run (CastPlayer.tsx: a recording, or a command written down), or a video's poster. A
// call or a command is a line at rest: it opens, or plays, with one click in the pane.
import { useMemo } from 'react'
import { beforeLabel, type PageBefore, type PageFrame } from '../../../../../shared/page'
import { isRun, runOf } from '../../../../../shared/session'
import { useDisplay } from '../../../names'
import { fileUrl } from '../../../api'
import { cn } from '../../../ui/cn'
import { ExchangeView } from '../../Exchange'
import { TerminalRunView } from './CastPlayer'

/** The frame's picture: in a tile (`cell`) filling its box, a fixed size from the caller, so the page's layout never
 * waits on an image. A picture with a Before shows the two side by side, Before and After; a call or a command has its
 * Before as a toggle over the same view. */
export function FrameView({ task, f, size = 'cell', className, onOpen }: {
  task: string; f: PageFrame; size?: 'cell' | 'full'; className?: string
  /** Each picture opens full size on its own (a pair's Before and After each their own). */
  onOpen?: (picture: PageFrame) => void
}) {
  if (isRun(f)) return <RunFrame task={task} f={f} size={size} className={className} />
  if (f.kind === 'exchange' && f.exchange) {
    const b = f.base?.frame.kind === 'exchange' ? f.base.frame.exchange : null
    return <ExchangeView x={f.exchange} before={b} beforeLabel={f.base ? beforeLabel(f.base) : undefined} size={size} className={className} />
  }
  if (f.base) return <PairView task={task} f={f} b={f.base} size={size} className={className} onOpen={onOpen} />
  return <OneFrame task={task} f={f} size={size} className={className} onOpen={onOpen} />
}

/** A command run, as the one-command session it is. */
function RunFrame({ task, f, size, className }: { task: string; f: PageFrame; size: 'cell' | 'full'; className?: string }) {
  const run = useMemo(() => runOf([f]), [f])
  return <TerminalRunView task={task} run={run} size={size} className={className} />
}

/** Before and After side by side, each labelled, and in the pane what is worth knowing about the pair: that the test
 * could not take the same steps (the change altered them on purpose). */
function PairView({ task, f, b, size, className, onOpen }: { task: string; f: PageFrame; b: PageBefore; size: 'cell' | 'full'; className?: string; onOpen?: (picture: PageFrame) => void }) {
  const { displayText } = useDisplay()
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
  const { plainText } = useDisplay()
  // A side of a pair that is no picture (a Before of another kind than its After) is drawn as its own kind.
  if (isRun(f) || (f.kind === 'exchange' && f.exchange)) return <FrameView task={task} f={{ ...f, base: null }} size={size} className={className} />
  const img = (
    <img src={fileUrl(task, f.src ?? '', f.seen)} alt={plainText(f.caption)} loading="lazy" decoding="async" data-testid={testid} data-kind={f.kind}
      className={cn('block bg-surface-2', size === 'cell' ? 'size-full object-cover object-top' : 'h-auto w-full rounded-md border border-border', className)} />
  )
  if (!onOpen) return img
  return (
    <button type="button" className="block w-full cursor-zoom-in rounded-md p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      onClick={() => onOpen(f)} aria-label="Open full size" data-testid="frame-open">
      {img}
    </button>
  )
}
