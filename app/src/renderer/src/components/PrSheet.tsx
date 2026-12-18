// The pull request one click away (design.md section 15; there is no Pull request tab since 2026-12-18): its
// description as GitHub has it, with its author, labels and checks. A change opens it from "Read the PR description"
// in its ⋯; a card across repositories from its head row too, a row per repository's PR with the chosen one below
// (RepoPrStrip). A review's description is on Behaviour ("The author says"), so a review opens it only across
// repositories.
import { ChevronRight } from 'lucide-react'
import type { PrDetails } from '../../../shared/github'
import type { CardRepo } from '../../../shared/multi'
import { Sheet } from './behaviour/Side'
import { CiChecks, PrDescription } from './PrDetails'
import { RepoPrStrip } from './RepoChips'

export function PrSheet({ d, repos, multi, sub, onClose }: {
  d: PrDetails | null
  repos: CardRepo[]
  /** A card across repositories: every repository's PR, picked by repository. */
  multi: boolean
  sub?: string
  onClose: () => void
}) {
  return (
    <Sheet title={multi ? 'The pull requests' : 'The pull request'} sub={sub} onClose={onClose} testid="pr-sheet" wide>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 [overflow-wrap:anywhere]">
        {multi ? <RepoPrStrip repos={repos} own={d} />
          : d ? (
            <>
              <PrDescription d={d} />
              <CiChecks d={d} />
            </>
          ) : <p className="m-0 text-[13px] text-muted">Getting the pull request from GitHub…</p>}
      </div>
    </Sheet>
  )
}

/** "PR details" beside a card's repository chips (each chip opens its PR on GitHub, issue #12): every PR's description
 * and checks, in one sheet. */
export function PrDetailsButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} data-testid="repo-prs-open"
      className="inline-flex h-5 flex-none cursor-pointer items-center gap-0.5 rounded px-1 text-[12px] text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
      PR details<ChevronRight className="size-3" aria-hidden />
    </button>
  )
}
