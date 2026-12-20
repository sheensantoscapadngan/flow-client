// The parts a build card and a review card share: the tab row and the loading frame.
import { useState, type ReactNode } from 'react'
import { cn } from './cn'
import { flow } from '../api'
import { Banner } from './feedback'
import { plainError } from '../../../shared/errors'

/** The tab row: tabs on the left, Code on the right; a count that needs you has an amber dot. */
export function TabRow<T extends string>({ tabs, current, onPick, right, extra, className }: {
  /** `count`: what needs the person, amber. `unread`: what they have not read yet (design.md section 28), quiet, and
   *  only when nothing there needs them. */
  tabs: { id: T; label: string; count?: number; unread?: number; testid?: string }[]
  current: T | undefined
  onPick: (t: T) => void
  right?: { id: T; label: string }
  /** Controls for the open tab, at the row's right end before `right`. */
  extra?: ReactNode
  className?: string
}) {
  const tab = (t: { id: T; label: string; count?: number; unread?: number; testid?: string }, extra?: string) => (
    <button
      key={t.id}
      // The open tab's line is drawn inside the tab: the row clips what hangs below it (it never scrolls down).
      className={cn('tab flex h-9 flex-none items-center gap-1.5 px-2.5 text-[13px] text-muted outline-none transition-colors duration-150 ease-out hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset',
        current === t.id && 'active text-text shadow-[inset_0_-2px_0_0_currentColor]', extra)}
      onClick={() => onPick(t.id)} data-testid={t.testid} aria-current={current === t.id ? 'page' : undefined}
    >
      {t.label}
      {t.count ? <span className="badge inline-flex items-center gap-1 text-[11px] font-medium text-needs tabular-nums"><span className="size-1.5 rounded-full bg-needs" />{t.count}</span>
        : t.unread ? <span className="unread rounded-full bg-surface-2 px-1.5 text-[11px] leading-4 font-medium text-muted tabular-nums" title={`${t.unread} not read yet`} data-testid="unread-count">{t.unread}</span> : null}
    </button>
  )
  return (
    <div className={cn('tabs mb-4 flex gap-0.5 overflow-x-auto overflow-y-hidden border-b border-border [scrollbar-width:none]', className)}>
      {tabs.map((t) => tab(t))}
      {extra && <div className="ml-auto flex flex-none items-center gap-2 pl-2">{extra}</div>}
      {right && tab(right, cn('right', !extra && 'ml-auto'))}
    </div>
  )
}

/**
 * A quiet link in a card's head row, beside what the row says about the change (repo, branch, PR, machine): an
 * everyday thing to open, like the plan or the changes, in sight without opening ⋯. `palette` offers it in ⌘K.
 */
export function HeadLink({ onClick, testid, palette, title, children }: { onClick: () => void; testid: string; palette?: string; title?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} data-testid={testid} data-palette={palette} title={title}
      className="inline-flex h-5 flex-none cursor-pointer items-center gap-0.5 rounded px-1 text-[12px] text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
      {children}
    </button>
  )
}

/** A card still loading; with `error`, the banner says why above it (Flow unreachable: P2-11). */
export function CardSkeleton({ error }: { error?: string | null }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      {error && <Banner testid="card-error">{plainError(error)}</Banner>}
      <div className="h-5 w-64 animate-pulse rounded bg-surface-2" />
      <div className="h-16 animate-pulse rounded-lg bg-surface-2" />
      <div className="h-9 animate-pulse rounded bg-surface-2" />
      <div className="h-48 animate-pulse rounded-lg bg-surface-2" />
    </div>
  )
}

/**
 * `repo · branch` in a head row, cut from the left when long so the branch's end shows. A click copies
 * the branch.
 */
export function RepoBranch({ repo, branch }: { repo?: string | null; branch?: string | null }) {
  const [copied, setCopied] = useState(false)
  if (!repo && !branch) return null
  const copy = () => {
    if (!branch) return
    void flow().copy(branch)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }
  return (
    <span className="flex min-w-0 items-center gap-1 text-[12px] text-muted" data-testid="repo-branch">
      {repo && <span className="flex-none">{repo}</span>}
      {repo && branch && <span className="flex-none text-faint">·</span>}
      {branch && (
        <button type="button" onClick={copy} title={copied ? 'Copied' : `Copy ${branch}`} data-testid="branch"
          className="min-w-0 cursor-pointer truncate rounded px-0.5 font-mono text-[12px] text-muted outline-none [direction:rtl] hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <bdi>{copied ? 'Copied' : branch}</bdi>
        </button>
      )}
    </span>
  )
}
