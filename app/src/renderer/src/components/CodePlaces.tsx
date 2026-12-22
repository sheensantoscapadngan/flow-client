// Where a row is in the code (design.md section 17, "Places in the code"; 2026-12-22: the file chips under each row
// filled more room than what the row said). Nowhere in the app is a place in the code shown until asked for: a row with
// places has one quiet control, `</>` and how many, among its other actions, seen while the row is hovered or holds
// keyboard focus and while it is open (styles.css). A click opens the places under the row as chips, each opening its
// code (the code beside the view, or GitHub at that line); a click again closes them. Every view shows code places
// through here and nowhere else (tests/unit/code-places.test.ts). The walkthrough's own prose keeps its references in
// its folded "Where this is in the code" lists, each a `</> code` mention (CodeMention).
import { CodeXml } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import { cn } from '../ui/cn'
import { RepoTag } from './RepoChips'

/** A place in the code: a file of the card's repository, or of a linked one (`repo`), at its lines. */
export interface CodePlace {
  path: string
  repo?: string | null
  line?: number | null
  end?: number | null
  /** Opens it: the code beside the view, or GitHub at that line. Without it, the place is named, not opened. */
  open?: (() => void) | null
  /** What the chip says when not the file and its lines: a reference Flow could not place, as it was written. */
  name?: string
}

/** Places of one kind, after a word for what they are ("In the code", "The code it copies"). */
export interface PlaceGroup {
  label?: string
  /** What each place is, said on hover before where it is. */
  title?: string
  places: CodePlace[]
  /** Shown between two places: a contract's two sides meet. */
  between?: ReactNode
  testid?: string
}

const lines = (p: Pick<CodePlace, 'line' | 'end'>) => (p.line ? `:${p.line}` + (p.end ? `-${p.end}` : '') : '')

/** A place as its chip names it: the file and its lines, `SignUpPage.tsx:38-44`. */
export const placeName = (p: Pick<CodePlace, 'path' | 'line' | 'end'>) => (p.path.split('/').pop() || p.path) + lines(p)

/** The whole place, as its hover says it: `api:src/orders.go:42`. */
export const placeWhere = (p: Pick<CodePlace, 'path' | 'repo' | 'line' | 'end'>) => `${p.repo ? p.repo + ':' : ''}${p.path}${lines(p)}`

/** How the control says what it holds, to a screen reader. */
export const placesLabel = (n: number) => `${n} ${n === 1 ? 'place' : 'places'} in the code`

/**
 * A row's places in the code, folded. `row` goes on the row (its hover and focus show the control), `toggle` among
 * the row's actions, `list` under the row: null until the control opens it. No places: nothing at all.
 */
export function useCodePlaces(groups: PlaceGroup[], listClass = 'mt-2'): { row: { 'data-code-row': '' }; toggle: ReactNode; list: ReactNode } {
  const [open, setOpen] = useState(false)
  const shown = groups.filter((g) => g.places.length > 0)
  const count = shown.reduce((n, g) => n + g.places.length, 0)
  const toggle = count ? (
    <button type="button" aria-expanded={open} aria-label={placesLabel(count)} title={open ? 'Hide where it is in the code' : 'Show where it is in the code'}
      onClick={() => setOpen((v) => !v)} data-testid="code-places-toggle" data-count={count}
      className={cn('code-places-toggle inline-flex h-5 flex-none cursor-pointer items-center gap-1 rounded-md px-1.5 text-[12px] tabular-nums text-muted outline-none transition-[opacity,color,background-color] duration-150 hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5 [&_svg]:flex-none',
        open && 'bg-hover text-text')}>
      <CodeXml aria-hidden />{count}
    </button>
  ) : null
  const list = count && open ? (
    <div className={cn('flex min-w-0 flex-col gap-1.5', listClass)} data-testid="code-places">
      {shown.map((g, i) => <Places key={i} g={g} />)}
    </div>
  ) : null
  return { row: { 'data-code-row': '' }, toggle, list }
}

/** One group's chips, after its word. */
function Places({ g }: { g: PlaceGroup }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid={g.testid}>
      {g.label && <span className="text-[11px] text-muted">{g.label}</span>}
      {g.places.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && g.between}
          <Chip p={p} title={g.title} />
        </Fragment>
      ))}
    </div>
  )
}

/**
 * A reference in the walkthrough's prose (`path:line` in backticks), as a `</> code` mention that opens the code: named
 * by its file and lines only in Details by area, the one place file names show.
 */
export function CodeMention({ p, named }: { p: CodePlace; named: boolean }) {
  return <Chip p={named ? p : { ...p, name: 'code' }} testid="code-ref" className="mx-0.5 align-[-3px]" />
}

/** The chip: the repository when a linked one's, the `</>` mark, the file and its lines; the whole place on hover. */
function Chip({ p, title, testid = 'code-place', className }: { p: CodePlace; title?: string; testid?: string; className?: string }) {
  const where = placeWhere(p)
  const attrs = { title: title ? `${title}: ${where}` : where, 'data-testid': testid, 'data-repo': p.repo || undefined, 'data-path': p.path }
  const body = (
    <>
      {p.repo && <RepoTag name={p.repo} className="-ml-0.5" />}
      <CodeXml className="size-3 flex-none" aria-hidden />
      <span className="truncate">{p.name ?? placeName(p)}</span>
    </>
  )
  const look = 'inline-flex h-5 max-w-full items-center gap-1 rounded-full border border-border bg-surface px-1.5 font-mono text-[11px] text-muted'
  if (!p.open) return <span {...attrs} className={cn(look, className)}>{body}</span>
  return (
    <button type="button" onClick={p.open} {...attrs}
      className={cn(look, 'cursor-pointer outline-none transition-colors duration-150 hover:border-border-strong hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60', className)}>
      {body}
    </button>
  )
}
