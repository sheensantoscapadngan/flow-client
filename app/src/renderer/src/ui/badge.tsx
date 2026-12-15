// State is the only colour: a small dot, and a quiet badge with a dot in it.
import type { HTMLAttributes } from 'react'
import { cn } from './cn'

export type Tone = 'needs' | 'running' | 'ready' | 'failed' | 'neutral'

const DOT: Record<Tone, string> = { needs: 'bg-needs', running: 'bg-running', ready: 'bg-ready', failed: 'bg-failed', neutral: 'bg-faint' }

/** A state dot. With a label it is announced (role img); without, it is decoration next to words that say the same. */
export function Dot({ tone, pulse, label, className }: { tone: Tone; pulse?: boolean; label?: string; className?: string }) {
  const a11y = label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true }
  return <span {...a11y} className={cn('inline-block size-1.5 shrink-0 rounded-full', DOT[tone], pulse && 'animate-pulse', className)} />
}

export function Badge({ tone = 'neutral', pulse, className, children, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: Tone; pulse?: boolean }) {
  return (
    <span className={cn('inline-flex h-5 max-w-full items-center gap-1.5 truncate rounded-full border border-border px-2 text-[11px] font-medium text-muted', className)} {...props}>
      {tone !== 'neutral' && <Dot tone={tone} pulse={pulse} />}
      {children}
    </span>
  )
}
