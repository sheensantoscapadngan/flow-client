// Cross-repo contracts (design.md section 20): where a card's repositories meet, what one side sends or promises
// against what the other accepts, as the cross-repository review checked them (skills/review-cross-repo's seam
// ledger, read by lib/flowmulti.py seams). Shown on How it's built › What it touches, so the reader sees how the repositories touch:
// each row leads with whether they agree and the sentence saying what was compared, then the repositories as chips; the
// files are behind "Show where", and a disagreement says what goes wrong in words, without its finding's key.
import { ArrowLeftRight } from 'lucide-react'
import { useState } from 'react'
import { openDisagreements, seamDecided, seamOpensWhere, seamReason, seamSide, seamsUnchecked, type Seam } from '../../../../shared/multi'
import { codeRef } from '../../../../shared/behaviour'
import { Dot } from '../../ui/badge'
import { cn } from '../../ui/cn'
import { NotChecked } from '../NotChecked'
import { RepoTag } from '../RepoChips'
import { InChapter, useBehaviour } from './context'
import { Inline, Ref } from './Md'

function Side({ text, own }: { text: string; own: string | null }) {
  const c = useBehaviour()
  if (c.w && codeRef(text, c.w)) return <Ref text={text} own={own} />
  // A place the review named that is not in the change: its repository and the place, as text.
  const s = seamSide(text, Object.keys(c.w?.linkBases ?? {}))
  const repo = s.repo ?? own
  return (
    <span className="mx-0.5 inline-flex h-5 items-center gap-1 rounded-full border border-border px-1.5 font-mono text-[11px] text-muted" data-testid="seam-place">
      {repo && <RepoTag name={repo} className="-ml-0.5" />}
      {s.at}
    </span>
  )
}

/** The repositories a seam's two sides are in, the card's own for a side without a prefix. */
function seamRepos(s: Seam, own: string | null, linked: string[]): string[] {
  return [...new Set(s.sides.map((x) => seamSide(x, linked).repo ?? own).filter((x): x is string => Boolean(x)))]
}

function Contract({ s, own }: { s: Seam; own: string | null }) {
  const c = useBehaviour()
  const decided = seamDecided(s)
  const reason = s.ok ? null : seamReason(s)
  const [where, setWhere] = useState(() => seamOpensWhere(s))
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5" data-testid="cross-repo-contract" data-ok={s.ok}>
      <div className="flex min-w-0 items-start gap-2">
        <Dot tone={s.ok ? 'ready' : decided ? 'neutral' : 'failed'} label={s.ok ? 'Agree' : decided ? 'Disagree, decided' : 'Disagree'} className="mt-[7px]" />
        <p className="m-0 min-w-0 flex-1 text-[13px] first-letter:uppercase" data-testid="seam-what"><Inline text={s.what || (s.ok ? 'They agree here' : 'They disagree here')} /></p>
        <span className="mt-0.5 flex flex-none items-center gap-1">
          {seamRepos(s, own, Object.keys(c.w?.linkBases ?? {})).map((r) => <RepoTag key={r} name={r} />)}
        </span>
      </div>
      {reason && <p className={cn('m-0 pl-3.5 text-[12px] first-letter:uppercase', decided ? 'text-muted' : 'text-failed')} data-testid="seam-finding"><Inline text={reason} /></p>}
      {decided && <p className="m-0 pl-3.5 text-[12px] text-muted" data-testid="seam-decided">{decided}.</p>}
      <div className="pl-3.5">
        <button type="button" aria-expanded={where} onClick={() => setWhere((x) => !x)} data-testid="seam-where-toggle"
          className="cursor-pointer rounded text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          {where ? 'Hide where' : 'Show where'}
        </button>
        {where && (
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1" data-testid="seam-where">
            <Side text={s.sides[0]} own={own} />
            {s.sides[1] && <><ArrowLeftRight className="size-3 flex-none text-muted" aria-label="meets" /><Side text={s.sides[1]} own={own} /></>}
          </div>
        )}
      </div>
    </div>
  )
}

export function CrossRepoContracts({ seams, own }: { seams: Seam[]; own: string | null }) {
  // Decided disagreements need nothing: they are listed, and not counted.
  const bad = openDisagreements(seams)
  return (
    <div className="mb-4 flex flex-col gap-2" data-testid="cross-repo-contracts">
      <div className="flex items-baseline gap-2">
        <span className="text-[13px] font-medium">Between the repositories</span>
        <span className="text-[12px] text-muted">
          {seams.length} place{seams.length === 1 ? '' : 's'} they meet{bad ? `, ${bad} that disagree${bad === 1 ? 's' : ''}` : seams.some((s) => !s.ok) ? ', each disagreement decided' : ', all agreeing'}
        </span>
        {/* The cross-repository review's own reading, where its check against the code did not confirm it. */}
        {seamsUnchecked(seams) && <NotChecked className="ml-auto" />}
      </div>
      <InChapter>
        <div className="divide-y divide-border overflow-hidden rounded-[10px] border border-border bg-surface">
          {seams.map((s, i) => <Contract key={i} s={s} own={own} />)}
        </div>
      </InChapter>
    </div>
  )
}
