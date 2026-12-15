// The PR's details (design.md section 15): one compact line for a card's header (CI, review decision, conflicts,
// reviewers, size), each part opening the right GitHub page; and the PR tab with the description, labels, checks,
// reviewers and the latest comments by others. Details only show when flow has them.
import { ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { ciWords, decisionWords, duration, reviewersLine, reviewWords, type PrDetails, type Reviewer } from '../../../shared/github'
import { timeAgo } from '../api'
import { Dot, type Tone } from '../ui/badge'
import { cn } from '../ui/cn'
import { Markdown } from './Markdown'
import { CI_TONE, ExternalMark, openGithub } from './PrChip'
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

/**
 * The header line: only the parts flow knows. `compact` (after the PR chip in a head row): the decision and the
 * reviewers; the chip already shows state, CI and conflicts. Never the size of the diff (design.md section 17).
 */
export function PrHeaderLine({ d, compact }: { d: PrDetails; compact?: boolean }) {
  const ci = compact ? '' : ciWords(d.checks)
  // In a head row the decision goes into the reviewers' tooltip; the PR tab says it in full.
  const decision = compact ? '' : decisionWords(d.reviewDecision)
  const people = d.reviews.filter((r) => !r.bot)
  const who = compact
    ? [people.map((r) => r.login).join(', '), (decisionWords(d.reviewDecision) ?? '').toLowerCase()].filter(Boolean).join(' · ')
    : people.map((r) => `${r.login}: ${reviewWords(r.state)}`).join('\n')
  const size = !compact && d.additions != null && d.deletions != null
  if (!ci && !decision && !(d.conflicts && !compact) && !people.length && !size) return null
  return (
    <div className={cn('flex min-w-0 items-center gap-x-1.5 gap-y-1', compact ? 'flex-nowrap' : 'flex-wrap')} data-testid="pr-line">
      {ci && d.checks && (
        <Part url={d.links.checks} testid="pr-ci"><Dot tone={CI_TONE[d.checks.state] ?? 'neutral'} pulse={d.checks.state === 'running'} />{ci}</Part>
      )}
      {decision && (
        <Part url={d.links.conversation} testid="pr-decision"><Dot tone={REVIEW_TONE[d.reviewDecision!]} />{decision}</Part>
      )}
      {d.conflicts && !compact && <Part url={d.links.conversation} testid="pr-conflicts"><Dot tone="failed" />Conflicts</Part>}
      {people.length > 0 && (
        <Part url={d.links.conversation} title={who} testid="pr-reviewers">
          <Reviewers reviews={people} titled={!compact} />
          {/* In a head row the faces are named in words, never only in their tooltips (QA fresh P5). */}
          {compact && <span className="max-w-[300px] truncate" data-testid="pr-reviewers-line">{reviewersLine(people)}</span>}
        </Part>
      )}
      {size && (
        <Part url={d.links.files} testid="pr-size">
          <span className="font-mono text-[11px] text-ready">+{d.additions}</span>
          <span className="font-mono text-[11px] text-failed">−{d.deletions}</span>
          {d.changedFiles != null && <span>· {d.changedFiles} {d.changedFiles === 1 ? 'file' : 'files'}</span>}
        </Part>
      )}
    </div>
  )
}

function Section({ title, children, right, testid }: { title: string; children: React.ReactNode; right?: React.ReactNode; testid?: string }) {
  return (
    <section className="rounded-lg border border-border bg-surface" data-testid={testid}>
      <div className="flex h-10 items-center gap-2 border-b border-border px-4">
        <h2 className="text-[13px] font-medium">{title}</h2>
        <span className="flex-1" />
        {right}
      </div>
      <div className="px-4 py-3">{children}</div>
    </section>
  )
}

function OnGithub({ url, label = 'On GitHub' }: { url: string; label?: string }) {
  return (
    <button type="button" onClick={() => openGithub(url)} className="inline-flex cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text">
      {label}<ExternalMark />
    </button>
  )
}

/** The PR tab: what the PR says, its checks, who reviews it, and what others said lately. */
/** `onChanges`: the size line opens View changes (a review's Pull request tab). `below`: what the card adds under the
 * description (a review's rounds so far, as a line to the Follow-up tab). */
export function PrPanel({ d, lead, onChanges, below }: { d: PrDetails; lead?: boolean; onChanges?: () => void; below?: ReactNode }) {
  const [allChecks, setAllChecks] = useState(false)
  const items = d.checks?.items ?? []
  const quiet = items.filter((i) => i.state === 'passing' || i.state === 'skipped')
  const loud = items.filter((i) => i.state === 'failing' || i.state === 'running')
  // All passing folds to its one line; failing and running ones are listed first.
  const checks = allChecks ? [...loud, ...quiet] : loud
  const people = d.reviews
  return (
    <div className="flex flex-col gap-3" data-testid="pr-panel">
      <Section title={lead ? 'The change' : 'Description'} testid="pr-description" right={<OnGithub url={d.links.conversation} />}>
        {(d.author || d.labels.length > 0) && (
          <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2 text-[12px] text-muted">
            {d.author && (
              <span className="inline-flex items-center gap-1.5" data-testid="pr-author">
                <Avatar src={d.author.avatar} name={d.author.name ?? d.author.login} size={18} />
                <span className="text-text">{d.author.login}</span>
                {d.updated && <span className="text-muted">updated {timeAgo(d.updated)}</span>}
              </span>
            )}
            {d.labels.map((l) => (
              <span key={l.name} className="inline-flex h-5 items-center gap-1.5 rounded-full border border-border px-2 text-[11px]" data-testid="pr-label">
                {l.color && /^[0-9a-f]{6}$/i.test(l.color) && <span className="size-1.5 rounded-full" style={{ background: `#${l.color}` }} aria-hidden />}
                {l.name}
              </span>
            ))}
          </div>
        )}
        {d.body.trim() ? <div className="min-w-0 text-[13px]"><Markdown text={d.body} /></div> : <p className="m-0 text-muted">No description.</p>}
        {d.additions != null && d.deletions != null && (() => {
          const size = `+${d.additions} −${d.deletions}${d.changedFiles != null ? ` in ${d.changedFiles} ${d.changedFiles === 1 ? 'file' : 'files'}` : ''}`
          return onChanges ? (
            <button type="button" onClick={onChanges} data-testid="pr-size-line" title="View changes"
              className="mt-3 inline-flex cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
              {size}<span aria-hidden className="text-faint">·</span>View changes<ChevronRight className="size-3" aria-hidden />
            </button>
          ) : <p className="m-0 mt-3 text-[11px] text-faint" data-testid="pr-size-line">{size}</p>
        })()}
        {below}
      </Section>

      {d.checks && d.checks.total > 0 && (
        <Section title="Checks" testid="pr-checks" right={<OnGithub url={d.links.checks} />}>
          <div className="mb-2 flex items-center gap-2 text-[12px] text-muted">
            <Dot tone={CI_TONE[d.checks.state] ?? 'neutral'} />{ciWords(d.checks)}
          </div>
          <ul className="m-0 flex list-none flex-col p-0 empty:hidden">
            {checks.map((c, i) => (
              <li key={`${c.workflow}/${c.name}/${i}`} className="flex min-h-8 min-w-0 items-center gap-2 border-t border-border text-[13px] first:border-t-0" data-testid="pr-check" data-state={c.state}>
                <Dot tone={CHECK_TONE[c.state]} pulse={c.state === 'running'} />
                <span className="min-w-0 flex-1 truncate">{c.workflow ? <span className="text-muted">{c.workflow} / </span> : null}{c.name}</span>
                <span className="flex-none text-[12px] text-muted tabular-nums">{c.state === 'running' ? 'running' : duration(c.duration)}</span>
                {c.url && <OnGithub url={c.url} label="Log" />}
              </li>
            ))}
          </ul>
          {quiet.length > 0 && (
            <button type="button" onClick={() => setAllChecks((v) => !v)} data-testid="pr-checks-more"
              className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[12px] text-muted hover:text-text">
              <ChevronRight className={cn('size-3 transition-transform duration-150', allChecks && 'rotate-90')} />
              {allChecks ? 'Hide passing checks' : loud.length ? `${quiet.length} passing` : `Show ${quiet.length === 1 ? 'the check' : `all ${quiet.length}`}`}
            </button>
          )}
        </Section>
      )}

      {people.length > 0 && (
        <Section title="Reviewers" testid="pr-reviews">
          <ul className="m-0 flex list-none flex-col p-0">
            {people.map((r) => (
              <li key={r.login} className="flex min-h-8 items-center gap-2 text-[13px]">
                <Avatar src={r.avatar} name={r.name ?? r.login} size={18} />
                <span className="min-w-0 flex-1 truncate">{r.login}</span>
                <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
                  {(r.state === 'approved' || r.state === 'changes_requested') && <Dot tone={REVIEW_TONE[r.state]} />}
                  {reviewWords(r.state)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {d.comments && d.comments.latest.length > 0 && (
        <Section title="Latest comments" testid="pr-comments" right={<OnGithub url={d.links.conversation} label={`All ${d.comments.count}`} />}>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {d.comments.latest.map((c, i) => (
              <li key={i} className="flex min-w-0 gap-2.5" data-testid="pr-comment">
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
        </Section>
      )}
    </div>
  )
}
