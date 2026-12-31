// A board of changes in columns by stage, the same names their pages use (shared/stages.ts, design.md section 24):
// builds (Planning, Building, Discussion, In review) or reviews (the PRs waiting for you, then Reviewing, Your turn,
// Waiting on author). Merging ends a change: it leaves the board, and a quiet "Done · N" in the header lists what is
// finished, each opening its kept record (design.md section 23). One that needs you stays in its column, at the top,
// with its badge. A tile is the title, where and when, and its status, ticket and PR as quiet chips; it opens the page.
import { BUILD_STAGES, columnOf, REVIEW_STAGES, waitsOnYou } from '../../../shared/stages'
import { endWords, isDone } from '../../../shared/done'
import { useClearDoneProfiles } from '../components/Done'
import type { TaskSummary, WaitingPr } from '../../../shared/types'
import { Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useEscape } from '../ui/escape'
import { flow, timeAgo } from '../api'
import { createResource } from '../../../shared/resource'
import { useResource } from '../resource'
import { PrChip } from '../components/PrChip'
import { TicketChip } from '../components/TicketChip'
import { RepoChips } from '../components/RepoChips'
import { spansRepos } from '../../../shared/multi'
import { MachineChip, MachineFilter, useMachines, useShowsMachines } from '../components/Machines'
import { boardMachines, onMachine } from '../../../shared/fleet'
import { QueuedTile, useQueue } from '../components/Queue'
import { InboxNotes, InboxTile, SsoBanner, type InboxState } from '../components/Inbox'
import { authorTiles, inboxSays, mineFor, waitingTiles, type Inbox, type InboxPr } from '../../../shared/inbox'
import { reviewersChip } from '../../../shared/address'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Banner, EmptyState, Skeleton } from '../ui/feedback'
import { cn } from '../ui/cn'
import { Page, PageHeader } from '../ui/page'
import { TileProgress } from '../components/Progress'
import { active } from '../../../shared/progress'
import { underWay } from '../../../shared/running'
import { turnBadge } from '../../../shared/turn'
import { keys } from '../os'

export type BoardKind = 'build' | 'review'
/** The machine each board is narrowed to, kept while the app runs (null: all of them). */
const narrowed: Record<BoardKind, string | null> = { build: null, review: null }
/** The connection to Flow: reconnecting by itself, or stopped (with why, for This Mac's details). */
export type BoardOffline = { state: 'reconnecting' | 'stopped'; why: string | null } | null

const TEXT = {
  build: { title: 'Build', button: 'New change', emptyTitle: 'No changes yet', emptyLine: 'A change goes from plan to pull request here.' },
  review: { title: 'Review', button: 'New review', emptyTitle: 'No reviews yet', emptyLine: 'Start a review from a pull request link, or one waiting on you.' }
}
/** The Review board's first column: every PR on GitHub waiting on you, before any card (design.md section 6). */
const WAITING = { id: 'waiting', label: 'Waiting for you' }

export function Board({ kind, tasks, offline, onRetry, onOpen, onNew, inbox, reviewers, onPreview }: {
  kind: BoardKind
  tasks: TaskSummary[] | undefined
  offline: BoardOffline
  onRetry: () => void
  onOpen: (t: TaskSummary) => void
  /** `pr`: a PR waiting on you to start the review from. */
  onNew: (pr?: string) => void
  /** The Review board's inbox, and a waiting PR's preview. */
  inbox?: InboxState
  /** The Build board's: your own PRs with reviewers waiting on you (design.md section 21). */
  reviewers?: Inbox | null
  onPreview?: (pr: InboxPr) => void
}) {
  const text = TEXT[kind]
  const [showDone, setShowDone] = useState(false)
  const all = tasks?.filter((t) => (t.kind ?? 'build') === kind)
  // Merged or marked done: off the board, in the Done list. One whose PR was closed without merging stays.
  const finished = (all ?? []).filter(isDone)
  const mine = all?.filter((t) => !isDone(t))
  const withInbox = kind === 'review' && Boolean(inbox)
  const columns: readonly { id: string; label: string }[] = kind === 'build' ? BUILD_STAGES : withInbox ? [WAITING, ...REVIEW_STAGES] : REVIEW_STAGES
  // A PR leaves "Waiting for you" once it has a card, on any machine.
  const waiting = withInbox ? waitingTiles(inbox!.inbox, tasks) : []
  // PRs you reviewed on GitHub with nothing pushed since wait on their author, beside the cards there.
  const onAuthor = withInbox ? authorTiles(inbox!.inbox, tasks) : []
  // Signed out of GitHub, or an organization kept out: the column says so, even with no cards yet.
  const says = withInbox && inboxSays(inbox!.inbox, waiting.length + onAuthor.length)
  useClearDoneProfiles(tasks)
  const repos = new Set((mine ?? []).map((t) => t.repo).filter(Boolean))
  // Cards waiting for a machine with room (design.md section 13) sit at the top of the first column.
  const [queued, refreshQueue] = useQueue(kind === 'build')
  // Each tile says where it runs once there is more than this Mac, and the board can be narrowed to one machine (kept
  // for the board while the app runs).
  const machines = useShowsMachines(tasks)
  const [list] = useMachines()
  const [only, setOnly] = useState<string | null>(() => narrowed[kind])
  const choose = (id: string | null) => setOnly((narrowed[kind] = id))
  const options = machines ? boardMachines(mine ?? [], list ?? []) : []
  // A machine forgotten since: the board shows everything again.
  const filter = options.some((o) => o.id === only) ? only : null
  const shown = mine && onMachine(mine, filter, list ?? [])
  // Reviewers waiting on your PR is your turn too: "3 comments to address" on the tile, at the top with those needing you.
  const said = (t: TaskSummary) => {
    const m = mineFor(reviewers, t)
    return m ? reviewersChip(m.waiting, m.changesRequested) : null
  }
  // What waits on the person, as the sidebar counts it: a stop, or a review in Your turn by its column's meaning (QA
  // fresh P3), while no work is under way on it (shared/stages.ts waitsOnYou).
  const needs = waitsOnYou
  const yours = (t: TaskSummary) => needs(t) || (mineFor(reviewers, t)?.waiting ?? 0) > 0
  const order = (list: TaskSummary[]) =>
    // By the moment each was made: a card on another machine carries its zone (main/machinetime.ts), this Mac's none.
    [...list].sort((a, b) => Number(yours(b)) - Number(yours(a)) || (Date.parse(b.created ?? '') || 0) - (Date.parse(a.created ?? '') || 0))
  return (
    <Page>
      <PageHeader title={text.title}>
        {/* Finished work, findable again: a quiet link, never a column (2026-12-13). */}
        <MachineFilter options={options} value={filter} onChange={choose} />
        {finished.length > 0 && (
          <Button variant="ghost" size="sm" className="text-muted" onClick={() => setShowDone(true)} data-testid="done-link">Done · {finished.length}</Button>
        )}
        <Button variant="default" size="sm" onClick={() => onNew()} title={`${text.button} (${keys('⌘N')})`} kbd="⌘N" data-testid="new"><Plus />{text.button}</Button>
      </PageHeader>
      {offline && (
        <Banner busy={offline.state === 'reconnecting'} className="mb-3" testid="board-offline"
          action={offline.state === 'stopped' ? <Button size="sm" onClick={onRetry} data-testid="board-retry">Retry</Button> : undefined}>
          {offline.state === 'reconnecting' ? "Can't reach Flow. Reconnecting…" : 'Flow stopped running.'}
        </Banner>
      )}
      {/* An organization whose single sign-on hides its PRs from Flow: said once, over the whole board. */}
      {withInbox && <SsoBanner inbox={inbox!.inbox} onBack={inbox!.recheck} />}
      {showDone && <DoneList kind={kind} done={finished} onOpen={(t) => (setShowDone(false), onOpen(t))} onClose={() => setShowDone(false)} />}
      {mine && !mine.length && !queued.length && !says && !offline ? (
        <div>
          <EmptyState title={text.emptyTitle} line={text.emptyLine} testid="board-empty"
            action={<Button variant="default" onClick={() => onNew()}><Plus />{text.button}</Button>} />
          {kind === 'review' && <RequestedFromYou onReview={onNew} />}
        </div>
      ) : (
        <div className={cn(`board ${kind} grid min-h-[calc(100vh-120px)] gap-3 transition-opacity duration-150`,
          withInbox || kind === 'build' ? 'grid-cols-[repeat(4,minmax(180px,1fr))]' : 'grid-cols-[repeat(3,minmax(200px,1fr))]',
          offline && 'opacity-60')}
          data-testid="board" aria-busy={!mine}>
          {columns.map((col, ci) => {
            if (col.id === WAITING.id)
              return (
                <div key={col.id} className="column waiting flex min-w-0 flex-col gap-2" data-testid="column-waiting">
                  <div className="column-head flex h-7 items-center gap-1.5 truncate px-1 text-xs font-medium text-muted">
                    {col.label} <span className="n font-normal tabular-nums">{waiting.length || ''}</span>
                  </div>
                  {waiting.map((p) => <InboxTile key={p.key} pr={p} onOpen={() => onPreview?.(p)} />)}
                  <InboxNotes state={inbox!} />
                  {inbox!.inbox?.signedIn && !waiting.length && !inbox!.inbox.error && (
                    <div className="px-1 text-[12px] text-faint" data-testid="inbox-none">Nothing waiting on you.</div>
                  )}
                </div>
              )
            const list = order((shown ?? []).filter((t) => columnOf(t) === col.id))
            const prs = col.id === 'waiting_on_author' && !filter ? onAuthor : []
            return (
              <div key={col.id} className={`column ${col.id} flex min-w-0 flex-col gap-2 rounded-[10px]`} data-testid={`column-${col.id}`}>
                <div className="column-head flex h-7 items-center gap-1.5 truncate px-1 text-xs font-medium text-muted">
                  {col.label} <span className="n font-normal tabular-nums">{list.length + prs.length || ''}</span>
                </div>
                {!mine && ci < 2 && [0, 1].slice(0, 2 - ci).map((n) => <Skeleton key={n} className="h-16" />)}
                {ci === 0 && !filter && queued.map((c) => <QueuedTile key={c.id} c={c} onChange={refreshQueue} />)}
                {list.map((t) => <Tile key={t.name} t={t} needs={needs(t)} showRepo={repos.size > 1} machine={machines ? t.machine ?? null : undefined} reviewers={said(t)} onOpen={() => onOpen(t)} />)}
                {prs.map((p) => <InboxTile key={p.key} pr={p} onOpen={() => onPreview?.(p)} />)}
              </div>
            )
          })}
        </div>
      )}
    </Page>
  )
}

function Tile({ t, needs, showRepo, machine, reviewers, onOpen }: {
  t: TaskSummary; needs: boolean; showRepo: boolean
  /** Where it runs (null: this Mac), or undefined when the board doesn't say. */
  machine: string | null | undefined
  reviewers: string | null; onOpen: () => void
}) {
  const meta = [showRepo ? t.repo : null, t.created ? timeAgo(t.created) : null].filter(Boolean).join(' · ')
  // Work under way, from the moment it is asked for, as the sidebar's working mark counts it (shared/running.ts
  // underWay): it runs, or a request for its work is starting (yours at the click).
  // One whose work only waits for a turn on its machine says its place in line, never Running (shared/turn.ts).
  const inLine = turnBadge(t.line)
  const going = underWay(t) && !inLine
  return (
    <div
      role="button"
      tabIndex={0}
      className="tile relative flex w-full min-w-0 cursor-pointer flex-col gap-2 overflow-hidden rounded-[10px] border border-border bg-surface p-3 text-left transition-colors duration-150 ease-out outline-none hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-1 focus-visible:ring-offset-bg"
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
      data-testid="tile"
    >
      <div className="tile-title line-clamp-2 text-[13px] font-medium leading-snug [overflow-wrap:anywhere]" title={t.title || t.name}>{t.title || t.name}</div>
      {(meta || machine !== undefined) && (
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted" data-testid="tile-meta">
          {machine !== undefined && <MachineChip machine={machine} testid="tile-machine" />}
          {machine !== undefined && meta && <span className="text-faint" aria-hidden>·</span>}
          {meta && <span className="min-w-0 truncate">{meta}</span>}
        </div>
      )}
      {(t.pr || t.ticket || going || inLine || needs || reviewers || spansRepos(t.repos)) && (
        <div className="tile-meta flex min-w-0 flex-wrap items-center gap-1.5">
          {needs && <Badge tone="needs" data-testid="tile-needs">Needs you</Badge>}
          {reviewers && <Badge tone="needs" data-testid="tile-reviewers">{reviewers}</Badge>}
          {going && <Badge tone="running" pulse data-testid="tile-running">Running</Badge>}
          {inLine && <Badge data-testid="tile-line" title="Waiting its turn on its machine. It starts by itself.">{inLine}</Badge>}
          <TicketChip ticket={t.ticket} inert />
          {/* A card across repositories: a chip per repository, each with its PR (design.md section 20). */}
          {spansRepos(t.repos) ? <RepoChips repos={t.repos} inert max={2} /> : <PrChip pr={t.pr} inert />}
        </div>
      )}
      {/* A card the board could not read for a while, or whose machine is not answering: its last tile, said so. */}
      {(t.offline || t.stale === 'unread') && (
        <div className="text-[11px] text-muted" data-testid="tile-unread">{t.offline ? "Its machine isn't answering" : "Can't read it just now"}</div>
      )}
      {/* How far along its running command is, along the bottom edge; the time left on hover. */}
      {active(t.working) && <TileProgress w={t.working} />}
    </div>
  )
}

/** The PRs waiting on your review, for the empty review board. */
const requested = createResource<WaitingPr[]>({
  load: async () => {
    const r = await flow().reviewsWaiting()
    if (!r.ok) throw new Error(r.error ?? 'Flow did not answer.')
    return r.value ?? []
  }
})

/** The empty review board lists the PRs waiting on you, each a click from its review. */
function RequestedFromYou({ onReview }: { onReview: (pr: string) => void }) {
  // Kept across board visits: what was last listed shows at once, read again on each visit.
  const st = useResource(requested, 'all', { every: null, arg: undefined })
  const { refresh } = st
  // Nothing yet: the store's first read. Listed before: shown at once and read again.
  useEffect(() => void (requested.get('all').value !== undefined && refresh()), [refresh])
  const prs = st.value ?? []
  if (!prs.length) return null
  return (
    <div className="mx-auto mt-2 w-full max-w-[560px]" data-testid="requested">
      <div className="mb-2 text-[12px] font-medium text-muted">Requested from you</div>
      <div className="divide-y divide-border rounded-lg border border-border bg-surface">
        {prs.slice(0, 8).map((w) => (
          <div key={w.url} className="flex min-h-11 min-w-0 items-center gap-3 px-4 py-2" data-testid="requested-pr">
            <span className="flex-none font-mono text-[11px] text-muted">#{w.number}</span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px]">{w.title}</div>
              <div className="truncate text-[12px] text-muted">{[w.author, w.repo, w.updatedAt ? timeAgo(w.updatedAt) : null].filter(Boolean).join(' · ')}</div>
            </div>
            <Button variant="outline" size="sm" onClick={() => onReview(w.url)}>Review</Button>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Finished work (Done · N): a plain list, newest first. A row opens the kept record, read-only; its PR opens on GitHub. */
function DoneList({ kind, done, onOpen, onClose }: { kind: BoardKind; done: TaskSummary[]; onOpen: (t: TaskSummary) => void; onClose: () => void }) {
  useEscape(onClose)
  const when = (t: TaskSummary) => Date.parse(t.done?.finished ?? t.created ?? '') || 0
  const list = [...done].sort((a, b) => when(b) - when(a))
  return (
    <div className="overlay items-start pt-[10vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Done" data-testid="done-list"
        className="flex max-h-[70vh] w-[620px] max-w-[calc(100vw-32px)] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface-raised shadow-[var(--shadow-raised)]">
        <div className="flex h-11 flex-none items-center gap-2 border-b border-border pr-2 pl-4">
          <h2 className="m-0 flex-1 text-[13px] font-medium">Done</h2>
          <span className="text-[12px] text-muted">{kind === 'build' ? 'Merged changes, kept as they ended' : 'Finished reviews'}</span>
          <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X /></Button>
        </div>
        <div className="min-h-0 flex-1 divide-y divide-border overflow-y-auto">
          {list.map((t) => (
            <div key={t.name} role="button" tabIndex={0} onClick={() => onOpen(t)} data-testid="done-row"
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen(t))}
              className="flex min-h-12 min-w-0 cursor-pointer items-center gap-3 px-4 py-2 outline-none hover:bg-hover focus-visible:bg-hover">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px]" title={t.title || t.name}>{t.title || t.name}</div>
                <div className="truncate text-[12px] text-muted">{[t.repo, endWords(t, timeAgo)].filter(Boolean).join(' · ')}</div>
              </div>
              {t.pr && (
                <Button variant="link" size="sm" className="flex-none text-[12px]" data-testid="done-pr"
                  onClick={(e) => (e.stopPropagation(), void flow().openGithub(t.pr!.url))}>#{t.pr.number}</Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
