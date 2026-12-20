// The PR's details (design.md section 15). There is no Pull request tab (2026-12-18): each part lives where it is
// used. The card's head row has the PR's line (who reviewed it and how, its labels, its size opening View changes);
// the pull request sheet (PrSheet.tsx) has its checks on GitHub (CiChecks), listed with their logs when one fails, and
// nothing else does: Behaviour shows behaviours only (0.4.3); the description is
// "The author says" on a review's Behaviour and "Read the PR description" in a change's ⋯ (PrDescription); the latest
// comments by others are on a change's Decisions and a review's Comments (PrComments). Details only show when flow
// has them.
import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { ciWords, decisionWords, duration, reviewersLine, reviewWords, type PrDetails, type Reviewer } from '../../../shared/github'
import { timeAgo } from '../api'
import { Dot, type Tone } from '../ui/badge'
import { cn } from '../ui/cn'
import { Markdown } from './Markdown'
import { ExternalMark, openGithub } from './PrChip'
import { Avatar } from './TicketCard'

const REVIEW_TONE: Record<string, Tone> = { approved: 'ready', changes_requested: 'needs', review_required: 'neutral' }
const CHECK_TONE: Record<string, Tone> = { passing: 'ready', failing: 'failed', running: 'running', skipped: 'neutral' }

function Part({ url, title, children, testid }: { url: string; title?: string; children: React.ReactNode; testid?: string }) {
  return (
    <button type="button" onClick={() => openGithub(url)} title={title} data-testid={testid}
      className="inline-flex h-5 cursor-pointer items-center gap-1.5 rounded px-1 text-[12px] text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
      {children}
    </button>
  )
}

/** Who reviewed and how, for a reviewer's avatar: "Devon Park (devon): approved". */
const reviewerLabel = (r: Reviewer) => `${r.name && r.name !== r.login ? `${r.name} (${r.login})` : r.login}: ${reviewWords(r.state)}`

/**
 * 16 px avatars overlapped 4 px, one per person. Each is named, in its tooltip and for a screen
 * reader, with how they reviewed (QA R9): initials alone say nothing to someone new. `titled`: the mark on the face.
 */
export function Reviewers({ reviews, max = 4, size = 16, titled = true }: { reviews: Reviewer[]; max?: number; size?: number; titled?: boolean }) {
  const shown = reviews.slice(0, max)
  const more = reviews.slice(max)
  return (
    <span className="inline-flex items-center -space-x-1">
      {shown.map((r) => (
        <span key={r.login} role="img" title={reviewerLabel(r)} aria-label={reviewerLabel(r)} data-testid="reviewer-avatar"
          className="relative inline-flex rounded-full ring-2 ring-bg">
          <Avatar src={r.avatar} name={r.name ?? r.login} size={size} />
          {/* In a head row, how each reviewed is in the tooltip: no mark on the face (P2-4). */}
          {titled && (r.state === 'approved' || r.state === 'changes_requested') && (
            <Dot tone={REVIEW_TONE[r.state]} className="absolute -right-0.5 -bottom-0.5 ring-1 ring-surface" />
          )}
        </span>
      ))}
      {more.length > 0 && <span className="pl-2 text-[11px] text-muted" title={more.map(reviewerLabel).join('\n')}>+{more.length}</span>}
    </span>
  )
}

/** The PR's size in one line: "+212 −31 · 11 files". */
function Size({ d }: { d: PrDetails }) {
  return (
    <>
      <span className="font-mono text-[11px] text-ready">+{d.additions}</span>
      <span className="font-mono text-[11px] text-failed">−{d.deletions}</span>
      {d.changedFiles != null && <span>· {d.changedFiles} {d.changedFiles === 1 ? 'file' : 'files'}</span>}
    </>
  )
}

/** A label as GitHub colours it. */
function Label({ name, color }: { name: string; color: string | null }) {
  return (
    <span className="inline-flex h-5 max-w-[160px] flex-none items-center gap-1.5 rounded-full border border-border px-2 text-[11px] text-muted" title={name} data-testid="pr-label">
      {color && /^[0-9a-f]{6}$/i.test(color) && <span className="size-1.5 flex-none rounded-full" style={{ background: `#${color}` }} aria-hidden />}
      <span className="truncate">{name}</span>
    </span>
  )
}

/** Whether GitHub gave the PR's size, which the head row shows (and which opens View changes). */
export const prSized = (d: PrDetails): boolean => d.additions != null && d.deletions != null

/**
 * The PR's line in a card's head row, after its chip (which already shows state, CI and conflicts): who reviewed it,
 * named in words with the decision in their tooltip; its labels; and its size, which opens View changes (`onChanges`)
 * or, on a card that has ended, the files on GitHub. Only the parts flow knows.
 */
export function PrHeaderLine({ d, onChanges }: { d: PrDetails; onChanges?: () => void }) {
  const people = d.reviews.filter((r) => !r.bot)
  const who = [people.map((r) => r.login).join(', '), (decisionWords(d.reviewDecision) ?? '').toLowerCase()].filter(Boolean).join(' · ')
  const size = prSized(d)
  if (!people.length && !d.labels.length && !size) return null
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1" data-testid="pr-line">
      {people.length > 0 && (
        <Part url={d.links.conversation} title={who} testid="pr-reviewers">
          <Reviewers reviews={people} titled={false} />
          {/* The faces are named in words, never only in their tooltips (QA fresh P5). */}
          <span className="max-w-[300px] truncate" data-testid="pr-reviewers-line">{reviewersLine(people)}</span>
        </Part>
      )}
      {d.labels.map((l) => <Label key={l.name} name={l.name} color={l.color} />)}
      {size && (onChanges ? (
        <button type="button" onClick={onChanges} title="View changes" data-testid="pr-size" data-palette="View changes"
          className="inline-flex h-5 cursor-pointer items-center gap-1.5 rounded px-1 text-[12px] text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <Size d={d} />
        </button>
      ) : <Part url={d.links.files} title="The files on GitHub" testid="pr-size"><Size d={d} /></Part>)}
    </div>
  )
}

function OnGithub({ url, label = 'On GitHub' }: { url: string; label?: string }) {
  return (
    <button type="button" onClick={() => openGithub(url)} className="inline-flex flex-none cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text">
      {label}<ExternalMark />
    </button>
  )
}

/** The PR's own words, as GitHub renders them, with its author and labels: a change's "Read the PR description", and
 * each repository's PR on a card across several. */
export function PrDescription({ d }: { d: PrDetails }) {
  return (
    <section className="flex min-w-0 flex-col gap-3" data-testid="pr-description">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-muted">
        {d.author && (
          <span className="inline-flex items-center gap-1.5" data-testid="pr-author">
            <Avatar src={d.author.avatar} name={d.author.name ?? d.author.login} size={18} />
            <span className="text-text">{d.author.login}</span>
            {d.updated && <span>updated {timeAgo(d.updated)}</span>}
          </span>
        )}
        {d.labels.map((l) => <Label key={l.name} name={l.name} color={l.color} />)}
        <span className="flex-1" />
        <OnGithub url={d.links.conversation} />
      </div>
      {d.body.trim() ? <div className="min-w-0 text-[13px]"><Markdown text={d.body} /></div> : <p className="m-0 text-[13px] text-muted">No description.</p>}
    </section>
  )
}

/**
 * The PR's checks on GitHub, one line beside the project's own checks on Behaviour: "Checks on GitHub · 3 checks
 * passed". A failing one opens it at first, listing the failing and running checks, each with its log; the passing
 * ones are behind one more click. Nothing when GitHub runs none.
 */
export function CiChecks({ d, className }: { d: PrDetails | null; className?: string }) {
  const c = d?.checks
  const [opened, setOpened] = useState<boolean | null>(null)
  const [all, setAll] = useState(false)
  if (!d || !c || !c.total) return null
  const open = opened ?? c.state === 'failing'
  const quiet = c.items.filter((i) => i.state === 'passing' || i.state === 'skipped')
  const loud = c.items.filter((i) => i.state === 'failing' || i.state === 'running')
  // Failing and running first; with none, every check once opened.
  const shown = all || !loud.length ? [...loud, ...quiet] : loud
  return (
    <div className={cn('rounded-[10px] border border-border bg-surface', className)} data-testid="ci-checks" data-state={c.state} data-open={open ? '' : undefined}>
      <div className="flex min-w-0 items-center gap-2 px-4 py-1.5">
        <button type="button" aria-expanded={open} onClick={() => setOpened(!open)} data-testid="ci-checks-toggle"
          className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
          <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            Checks on GitHub
            <span className={cn('font-normal', c.state === 'failing' ? 'text-failed' : c.state === 'running' ? 'text-needs' : 'text-muted')} data-testid="ci-checks-line"> · {ciWords(c)}</span>
          </span>
        </button>
        <OnGithub url={d.links.checks} />
      </div>
      {open && (
        <div className="border-t border-border px-4 py-1">
          <ul className="m-0 flex list-none flex-col p-0 empty:hidden">
            {shown.map((x, i) => (
              <li key={`${x.workflow}/${x.name}/${i}`} className="flex min-h-8 min-w-0 items-center gap-2 border-t border-border text-[13px] first:border-t-0" data-testid="pr-check" data-state={x.state}>
                <Dot tone={CHECK_TONE[x.state]} pulse={x.state === 'running'} />
                <span className="min-w-0 flex-1 truncate">{x.workflow ? <span className="text-muted">{x.workflow} / </span> : null}{x.name}</span>
                <span className="flex-none text-[12px] text-muted tabular-nums">{x.state === 'running' ? 'running' : duration(x.duration)}</span>
                {x.url && <OnGithub url={x.url} label="Log" />}
              </li>
            ))}
          </ul>
          {loud.length > 0 && quiet.length > 0 && (
            <button type="button" onClick={() => setAll((v) => !v)} data-testid="pr-checks-more"
              className="mb-1 inline-flex cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text">
              <ChevronRight className={cn('size-3 transition-transform duration-150', all && 'rotate-90')} />
              {all ? 'Hide passing checks' : `${quiet.length} passing`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** The latest comments others left on the PR's conversation, newest last, with the way to all of them on GitHub: a
 * change's Decisions (beside Reviewers said) and a review's Comments. Nothing when there are none. */
export function PrComments({ d, title = 'Latest comments on the pull request', className }: { d: PrDetails | null; title?: string; className?: string }) {
  if (!d?.comments?.latest.length) return null
  return (
    <section className={cn('flex flex-col gap-2', className)} data-testid="pr-comments">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="m-0 min-w-0 flex-1 truncate text-[12px] font-medium text-muted">{title}</h3>
        <OnGithub url={d.links.conversation} label={`All ${d.comments.count} on GitHub`} />
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-[10px] border border-border bg-surface p-0">
        {d.comments.latest.map((c, i) => (
          <li key={i} className="flex min-w-0 gap-2.5 px-4 py-3" data-testid="pr-comment">
            <Avatar src={c.avatar} name={c.name ?? c.login} size={20} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[12px]">
                <span className="font-medium">{c.login}</span>
                {c.created && <span className="text-muted">{timeAgo(c.created)}</span>}
                <span className="flex-1" />
                {c.url && <OnGithub url={c.url} label="Open" />}
              </div>
              <div className="min-w-0 text-[13px]"><Markdown text={c.body} /></div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
