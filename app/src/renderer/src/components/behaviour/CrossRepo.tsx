// Cross-repo contracts (design.md section 20): where a card's repositories meet, what one side sends or promises
// against what the other accepts, as the cross-repository review checked them (skills/review-cross-repo's seam
// ledger, read by lib/flowmulti.py seams). Shown on How it's built › What it touches, so the reader sees how the repositories touch:
// each row leads with whether they agree and the sentence saying what was compared, then the repositories as chips; the
// files are behind the row's `</>` control (CodePlaces.tsx), and a disagreement says what goes wrong in words, without
// its finding's key. Each row can be marked read (shared/builtread.ts seamReadItem), folding to its first line.
import { ArrowLeftRight } from 'lucide-react'
import { openDisagreements, seamDecided, seamReason, seamSide, seamsUnchecked, seamVerdict, seamWhat, type Seam } from '../../../../shared/multi'
import { codeRef } from '../../../../shared/behaviour'
import { seamKeys } from '../../../../shared/builtread'
import { Dot } from '../../ui/badge'
import { cn } from '../../ui/cn'
import { NotChecked } from '../NotChecked'
import { RepoTag } from '../RepoChips'
import { builtRowAttrs, useBuiltRow } from './BuiltRead'
import { InChapter, useBehaviour } from './context'
import { Inline } from './Md'
import { useCodePlaces, type CodePlace } from '../CodePlaces'

/** The repositories a seam's two sides are in, the card's own for a side without a prefix. */
function seamRepos(s: Seam, own: string | null, linked: string[]): string[] {
  return [...new Set(s.sides.map((x) => seamSide(x, linked).repo ?? own).filter((x): x is string => Boolean(x)))]
}

function Contract({ s, own, readKey }: { s: Seam; own: string | null; readKey: string }) {
  const c = useBehaviour()
  const read = useBuiltRow(readKey)
  const decided = seamDecided(s)
  const reason = s.ok ? null : seamReason(s)
  // Each side a place: a file of the change opens beside the page; a place the review named that is not in the change
  // is named, in its repository, as written.
  const side = (text: string): CodePlace => {
    const r = c.w ? codeRef(text, c.w) : null
    if (r) return { ...r, repo: r.repo || own, open: () => c.openRef(r) }
    const at = seamSide(text, Object.keys(c.w?.linkBases ?? {}))
    return { repo: at.repo ?? own, path: at.at, name: at.at }
  }
  const places = useCodePlaces([{
    places: s.sides.slice(0, 2).map(side), testid: 'seam-where',
    between: <ArrowLeftRight className="size-3 flex-none text-muted" aria-label="meets" />
  }], 'mt-0.5 pl-3.5')
  return (
    <div className="flex min-w-0 flex-col gap-1 px-3.5 py-2.5" data-testid="cross-repo-contract" data-ok={s.ok} {...places.row} {...builtRowAttrs(read, 'line')}>
      <div className="flex min-w-0 items-start gap-2">
        <Dot tone={s.ok ? 'ready' : decided ? 'neutral' : 'failed'} label={seamVerdict(s)} className="mt-[7px]" />
        <p className="m-0 min-w-0 flex-1 text-[13px] first-letter:uppercase" data-testid="seam-what"><Inline text={seamWhat(s)} /></p>
        <span className="mt-0.5 flex flex-none items-center gap-1">
          {seamRepos(s, own, Object.keys(c.w?.linkBases ?? {})).map((r) => <RepoTag key={r} name={r} />)}
        </span>
        {read.mark}
        {places.toggle && <span className="-my-0.5 flex-none">{places.toggle}</span>}
      </div>
      {read.changes}
      {reason && <p className={cn('m-0 pl-3.5 text-[12px] first-letter:uppercase', decided ? 'text-muted' : 'text-failed')} data-testid="seam-finding"><Inline text={reason} /></p>}
      {decided && <p className="m-0 pl-3.5 text-[12px] text-muted" data-testid="seam-decided">{decided}.</p>}
      {places.list}
    </div>
  )
}

export function CrossRepoContracts({ seams, own }: { seams: Seam[]; own: string | null }) {
  // Decided disagreements need nothing: they are listed, and not counted.
  const bad = openDisagreements(seams)
  const keys = seamKeys(seams)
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
          {seams.map((s, i) => <Contract key={keys[i]} s={s} own={own} readKey={keys[i]} />)}
        </div>
      </InChapter>
    </div>
  )
}
