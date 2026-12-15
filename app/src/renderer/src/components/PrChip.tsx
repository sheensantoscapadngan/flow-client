// The task's PR, one click away (design.md sections 7, 15): `#123` as a quiet chip with its state icon, and when flow
// knows them, failing checks (in words on a card's head), the review decision as one mark and a conflict mark. The
// rest is in the tooltip.
// Clicks go through the main process, which opens GitHub pages only.
import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, TriangleExclamationPoint, X } from 'lucide-react'
import type { PrRef } from '../../../shared/types'
import { flow } from '../api'
import { Dot, type Tone } from '../ui/badge'

const STATE_LABEL: Record<string, string> = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }
const STATE_ICON = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed }
export const CI_TONE: Record<string, Tone> = { passing: 'ready', failing: 'failed', running: 'running' }
const CI_LABEL: Record<string, string> = { passing: 'Checks passed', failing: 'Checks failing', running: 'Checks running' }
const REVIEW_LABEL: Record<string, string> = { approved: 'Approved', changes_requested: 'Changes requested', review_required: 'Review required' }

export function openGithub(url: string) {
  void flow().openGithub(url)
}

/** The PR's state, CI, review decision and conflicts, in words. */
export function prWords(pr: PrRef): string[] {
  return [
    `${STATE_LABEL[pr.state ?? 'open'] ?? pr.state} pull request`,
    pr.ci && CI_LABEL[pr.ci],
    pr.review && REVIEW_LABEL[pr.review],
    pr.conflicts && 'Has conflicts'
  ].filter((x): x is string => Boolean(x))
}

/**
 * `inert` in a board tile: the tile opens the card, so the chip only shows. `onOpen` (a card's head row): a click opens
 * the PR tab and ⌘-click opens GitHub.
 */
export function PrChip({ pr, inert, onOpen }: { pr: PrRef | null | undefined; inert?: boolean; onOpen?: () => void }) {
  if (!pr) return null
  const state = pr.state ?? 'open'
  const Icon = STATE_ICON[state as keyof typeof STATE_ICON] ?? GitPullRequest
  const tip = [pr.title, ...prWords(pr)].filter(Boolean).join(' · ')
  const open = (e: { stopPropagation: () => void; preventDefault: () => void; metaKey?: boolean }) => {
    e.preventDefault()
    e.stopPropagation()
    if (onOpen && !e.metaKey) onOpen()
    else openGithub(pr.url)
  }
  return (
    <span
      role={inert ? undefined : 'link'}
      tabIndex={inert ? undefined : 0}
      className={`pr-chip ${state} inline-flex h-5 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2 text-[11px] font-medium tabular-nums text-text outline-none transition-colors duration-150 ease-out ${inert ? '' : 'cursor-pointer hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60'}`}
      title={tip}
      aria-label={`Pull request #${pr.number}: ${tip}`}
      data-testid="pr-chip"
      data-ci={pr.ci ?? undefined}
      data-review={pr.review ?? undefined}
      onClick={inert ? undefined : open}
      onKeyDown={inert ? undefined : (e) => (e.key === 'Enter' || e.key === ' ') && open(e)}
    >
      {/* One glyph for the state; a second only for what has gone wrong. The rest is in the tooltip. */}
      <Icon className={`size-3 flex-none ${state === 'merged' ? 'text-ready' : state === 'closed' ? 'text-failed' : 'text-muted'}`} aria-hidden />
      #{pr.number}
      {/* Failing checks: in words on a card's head, not a red dot that reads as an alarm with no name; on a
          board tile, where room is short, the dot with its name. */}
      {pr.ci === 'failing' && (inert
        ? <Dot tone={CI_TONE[pr.ci]} label={CI_LABEL[pr.ci]} className="ml-0.5" />
        : <span className="font-normal text-failed" data-testid="pr-ci-failing">· checks failing</span>)}
      {pr.review === 'changes_requested' && <X className="size-3 flex-none text-needs" aria-hidden />}
      {pr.conflicts && <TriangleExclamationPoint className="size-3 flex-none text-failed" aria-hidden />}
    </span>
  )
}

export function ExternalMark() {
  return (
    <svg className="ext" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true">
      <path d="M4 1H1v8h8V6M6 1h3v3M9 1 4.5 5.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A file:line (or any GitHub page) that opens on GitHub; plain text when there is no link to build. */
export function GhLink({ url, children, className }: { url: string | null | undefined; children: React.ReactNode; className?: string }) {
  if (!url) return <span className={className}>{children}</span>
  return (
    <a
      href={url}
      className={`gh-link ${className ?? ''}`}
      title={url}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        openGithub(url)
      }}
    >
      {children}
      <ExternalMark />
    </a>
  )
}
