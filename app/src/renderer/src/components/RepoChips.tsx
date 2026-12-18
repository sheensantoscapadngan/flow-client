// A card's repositories (design.md section 20): a chip per repository on tiles and in the card's head row, each with
// its PR's number and CI when it has one, and, one click from the head row (PrSheet.tsx), a row per repository's PR
// with the chosen one's description and checks below, so the card reads as one change. A card with one repository shows none of this; its PR chip and
// `repo · branch` stay as they were.
import { FolderGit2 } from 'lucide-react'
import { useState } from 'react'
import { toPrDetails, type PrDetails } from '../../../shared/github'
import { spansRepos, tileRepos, type CardRepo } from '../../../shared/multi'
import { Dot } from '../ui/badge'
import { cn } from '../ui/cn'
import { CI_TONE, PrChip, openGithub, prWords } from './PrChip'
import { CiChecks, PrDescription } from './PrDetails'

function chipTitle(r: CardRepo): string {
  return [r.github ?? r.name, r.pr ? `#${r.pr.number} ${r.pr.title ?? ''}`.trim() : 'No PR yet', ...(r.pr ? prWords(r.pr).slice(1) : []),
    ...(r.branch ? [`branch ${r.branch}`] : [])].join(' · ')
}

/** One repository: its name, then its PR's number and CI dot. A click opens the PR on GitHub, as a PR chip does.
 * Inert in a tile, which opens the card. `shrink` (a tile's one row): no icon, and the name gives way first. */
export function RepoChip({ r, inert, shrink }: { r: CardRepo; inert?: boolean; shrink?: boolean }) {
  const live = !inert && Boolean(r.pr)
  const open = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    e.preventDefault()
    e.stopPropagation()
    if (r.pr) openGithub(r.pr.url)
  }
  return (
    <span
      role={live ? 'link' : undefined}
      tabIndex={live ? 0 : undefined}
      title={chipTitle(r)}
      aria-label={`${r.name}: ${chipTitle(r)}`}
      className={cn('inline-flex h-5 max-w-[180px] items-center gap-1 whitespace-nowrap', shrink ? 'min-w-0 shrink' : 'flex-none', 'rounded-full border border-border px-2 text-[11px] font-medium tabular-nums text-text outline-none transition-colors duration-150 ease-out',
        live && 'cursor-pointer hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60')}
      onClick={live ? open : undefined}
      onKeyDown={live ? (e) => (e.key === 'Enter' || e.key === ' ') && open(e) : undefined}
      data-testid="repo-chip"
      data-repo={r.name}
    >
      {!shrink && <FolderGit2 className="size-3 flex-none text-muted" aria-hidden />}
      <span className="min-w-0 truncate">{r.name}</span>
      {r.pr && <span className="flex-none text-muted">#{r.pr.number}</span>}
      {r.pr?.ci && <Dot tone={CI_TONE[r.pr.ci]} pulse={r.pr.ci === 'running'} />}
    </span>
  )
}

/** Every repository of a card that spans several; nothing for one. `max` (a tile): one row, the repositories with a
 * PR first, then "+N" for the rest. */
export function RepoChips({ repos, inert, max, className }: { repos: CardRepo[] | null | undefined; inert?: boolean; max?: number; className?: string }) {
  if (!spansRepos(repos)) return null
  const { shown, more } = max ? tileRepos(repos!, max) : { shown: repos!, more: [] }
  return (
    <span className={cn('flex min-w-0 items-center gap-1.5', max ? 'max-w-full flex-nowrap' : 'flex-wrap', className)} data-testid="repo-chips">
      {shown.map((r) => <RepoChip key={r.name} r={r} inert={inert} shrink={Boolean(max)} />)}
      {more.length > 0 && (
        <span className="inline-flex h-5 flex-none items-center rounded-full border border-border px-1.5 text-[11px] font-medium tabular-nums text-muted"
          title={more.map(chipTitle).join('\n')} data-testid="repo-chips-more">+{more.length}</span>
      )}
    </span>
  )
}

/** A card across repositories, as one change: a row per repository with its PR's title, state and checks (the branch
 * in the row's tooltip), then the chosen PR's description and checks, picked by repository. */
export function RepoPrStrip({ repos, own, className }: { repos: CardRepo[] | null | undefined; own?: PrDetails | null; className?: string }) {
  const withPr = (repos ?? []).filter((r) => r.pr)
  const [picked, setPicked] = useState<string | null>(null)
  if (!spansRepos(repos)) return null
  const current = withPr.find((r) => r.name === picked) ?? withPr.find((r) => r.primary) ?? withPr[0] ?? null
  const details = current ? (current.primary && own ? own : toPrDetails(current.prInfo)) : null
  return (
    <>
      <div className={cn('mb-3 overflow-hidden rounded-[10px] border border-border bg-surface', className)} data-testid="repo-pr-strip">
        {repos!.map((r) => (
          <div key={r.name} className="flex min-h-9 min-w-0 items-center gap-3 border-b border-border px-4 py-1.5 last:border-b-0" data-testid="repo-pr-row" data-repo={r.name}
            title={[r.github ?? r.name, r.branch && `branch ${r.branch}`, r.base && `from ${r.base}`].filter(Boolean).join(' · ')}>
            <span className="flex w-[120px] flex-none items-center gap-1.5 truncate text-[13px] font-medium">
              <FolderGit2 className="size-3.5 flex-none text-muted" aria-hidden />
              <span className="truncate">{r.name}</span>
            </span>
            {r.pr ? (
              <>
                <span className="min-w-0 flex-1 truncate text-[13px]" data-testid="repo-pr-title">{r.pr.title ?? `PR #${r.pr.number}`}</span>
                <PrChip pr={r.pr} />
              </>
            ) : (
              <span className="min-w-0 flex-1 truncate text-[12px] text-muted">No PR yet{r.base ? ` · from ${r.base}` : ''}</span>
            )}
          </div>
        ))}
      </div>
      {withPr.length > 1 && (
        <div className="segmented small mb-3" role="tablist" aria-label="Description" data-testid="repo-pr-pick">
          {withPr.map((r) => (
            <button key={r.name} type="button" role="tab" aria-selected={r === current} className={r === current ? 'on' : ''}
              onClick={() => setPicked(r.name)} data-repo={r.name}>{r.name}</button>
          ))}
        </div>
      )}
      {details && (
        <div className="flex flex-col gap-3" data-testid="repo-pr-details" data-repo={current?.name}>
          <PrDescription d={details} />
          <CiChecks key={current?.name} d={details} />
        </div>
      )}
    </>
  )
}

/** A repository's name as a small tag: which repository a reference, a contract's side or a test ran in. */
export function RepoTag({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn('inline-flex h-4 flex-none items-center rounded-full bg-surface-2 px-1.5 font-sans text-[10px] font-medium leading-none text-text', className)}
      data-testid="repo-tag" data-repo={name}>
      {name}
    </span>
  )
}

/** The apps a test scenario exercised, on a card across repositories (test-report.md's `apps`); nothing otherwise. */
export function RanAgainst({ apps, className }: { apps: string[] | null | undefined; className?: string }) {
  if (!apps?.length) return null
  return (
    <span className={cn('inline-flex flex-none items-center gap-1 align-middle text-[11px] font-normal text-muted', className)}
      title={`Ran against ${apps.join(' and ')}`} data-testid="ran-against">
      {apps.map((a) => <RepoTag key={a} name={a} />)}
    </span>
  )
}
