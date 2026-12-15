// "Add a related PR" on a review card (design.md section 20): a PR in another repository that goes with this one (the
// CLI's side of a server change). Flow checks it out beside the review's own, cloning the repository first when it is
// not on this Mac, and links the two, so the next review covers both and checks where they meet.
import { Plus, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { parsePr, relatedProblems, relatedProgress } from '../../../shared/multi'
import { plainError } from '../../../shared/errors'
import type { StreamLine } from '../../../shared/types'
import { flow } from '../api'
import { Button } from '../ui/button'

export function AddRelatedPr({ task, onAdded, onCancel }: { task: string; onAdded: () => void; onCancel: () => void }) {
  const [text, setText] = useState('')
  const [lines, setLines] = useState<StreamLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => box.current?.focus(), [])
  const busy = lines !== null

  const add = async () => {
    const pr = parsePr(text)
    if (!pr) return setError("Paste the PR's GitHub link, or owner/name#123.")
    setError(null)
    let seen: StreamLine[] = []
    setLines(seen)
    const r = await flow().relatedPr(task, pr.url, (l) => setLines((seen = [...seen, l])))
    setLines(null)
    if (r.ok) {
      setText('')
      onAdded()
    } else setError(plainError(r.error ?? "Couldn't add the PR."))
  }

  return (
    <div className="mb-3 flex flex-col gap-1.5 rounded-[10px] border border-border bg-surface px-4 py-3" data-testid="related-pr">
      <div className="text-[12px] font-medium">Add a related PR</div>
      <form className="flex min-w-0 items-center gap-2" onSubmit={(e) => (e.preventDefault(), void add())}>
        <input ref={box} value={text} onChange={(e) => (setText(e.target.value), setError(null))} disabled={busy} spellCheck={false}
          placeholder="Paste a PR link from another repository" aria-label="Related PR"
          onKeyDown={(e) => e.key === 'Escape' && !busy && (e.preventDefault(), onCancel())}
          className="h-8 min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2.5 text-[13px]" data-testid="related-pr-input" />
        <Button type="submit" variant="outline" size="sm" loading={busy} disabled={!text.trim()} data-testid="related-pr-add">Add</Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>
      </form>
      {busy ? (
        <div className="text-[12px] text-muted" data-testid="related-pr-progress">{relatedProgress(lines as Record<string, unknown>[])}</div>
      ) : error ? (
        <div className="text-[12px] text-failed" data-testid="related-pr-error">{error}</div>
      ) : (
        <div className="text-[12px] text-muted">The review then covers both, and checks where they meet.</div>
      )}
    </div>
  )
}

/** A review covers at most this many related PRs (lib/flowmulti.py MAX_REPOS, less the review's own). */
const MAX_RELATED = 4

/** New review's related PRs: a quiet "Add a related PR", then a row per PR link. `own` is the reviewed PR's
 * repository, which a related PR cannot be from. */
export function RelatedPrList({ rows, onChange, own, disabled }: { rows: string[]; onChange: (rows: string[]) => void; own: string | null; disabled?: boolean }) {
  const problems = relatedProblems(rows, own)
  const last = useRef<HTMLInputElement>(null)
  const [added, setAdded] = useState(0)
  useEffect(() => {
    if (added) last.current?.focus()
  }, [added])
  const add = () => (onChange([...rows, '']), setAdded((n) => n + 1))
  return (
    <div className="flex flex-col gap-1.5" data-testid="related-prs">
      {rows.length > 0 && <div className="text-[12px] font-medium text-text">Related PRs</div>}
      {rows.map((row, i) => (
        <div key={i} className="flex flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <input ref={i === rows.length - 1 ? last : undefined} value={row} disabled={disabled} spellCheck={false}
              onChange={(e) => onChange(rows.map((r, j) => (j === i ? e.target.value : r)))}
              placeholder="Paste a PR link from another repository" aria-label={`Related PR ${i + 1}`}
              className="h-8 min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2.5 text-[13px]" data-testid="related-input" />
            <Button type="button" variant="ghost" size="sm" className="size-8 flex-none p-0 text-muted hover:text-text" aria-label={`Remove related PR ${i + 1}`}
              title="Remove" disabled={disabled} onClick={() => onChange(rows.filter((_, j) => j !== i))} data-testid="remove-related">
              <X className="size-3.5" aria-hidden />
            </Button>
          </div>
          {problems[i] && <div className="text-[12px] text-failed" data-testid="related-problem">{problems[i]}</div>}
        </div>
      ))}
      {rows.length < MAX_RELATED && (
        <div>
          <Button type="button" variant="ghost" size="sm" className="-ml-2 h-7 gap-1.5 px-2 text-[12px] font-normal text-muted hover:text-text"
            disabled={disabled} onClick={add} data-testid="add-related">
            <Plus className="size-3.5" aria-hidden />
            {rows.length ? 'Add another related PR' : 'Add a related PR'}
          </Button>
        </div>
      )}
      {rows.length > 0 && <div className="text-[12px] text-muted">Flow checks each one out beside this PR, and the review covers them together.</div>}
    </div>
  )
}
