// What a row only found in the code shows (design.md section 19, shared/codeproof.ts): a screenshot a test already took
// of its screen, when there is one, and always the line of code that says it, with the words marked, file and line
// above it; a click opens that file in the code sheet at the line. Never a bare claim: when no line can be pointed to,
// it says so in one line, and Show it working (or Flow's own capture) is the way on.
import { useEffect, useMemo, useState } from 'react'
import { codeTargets, diffFiles, findWords, parseRef, screenShot, spotInDiff, spotInFile, type CodeSpot } from '../../../../shared/codeproof'
import type { CodeRef } from '../../../../shared/behaviour'
import type { DiffFile } from '../../../../shared/diff'
import type { CardRecord, RecBehaviour } from '../../../../shared/record'
import { plainText } from '../../../../shared/display'
import { fileUrl, flow } from '../../api'
import { cn } from '../../ui/cn'
import { Shot } from '../../ui/shot'
import type { Media } from '../Media'

// The change's files, kept a minute per card: every row on the list reads the same diff.
const KEEP_MS = 60_000
const cache = new Map<string, { at: number; files: Promise<DiffFile[]> }>()

function changeFiles(task: string): Promise<DiffFile[]> {
  const kept = cache.get(task)
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.files
  const files = flow().diff(task).then(diffFiles)
  files.catch(() => cache.delete(task))
  cache.set(task, { at: Date.now(), files })
  return files
}

/** Where the code says a row: the line with its words in the change, else its first reference, from the diff or the
 * file as it is. Undefined while looking; null when nothing points to a line. */
function useCodeSpot(task: string, b: RecBehaviour, record: Pick<CardRecord, 'behaviours'>): CodeSpot | null | undefined {
  const { words, refs } = useMemo(() => codeTargets(b, record), [b, record])
  const key = JSON.stringify([words, refs])
  const [spot, setSpot] = useState<CodeSpot | null | undefined>(undefined)
  useEffect(() => {
    let live = true
    const done = (s: CodeSpot | null) => live && setSpot(s)
    void (async () => {
      const files = await changeFiles(task).catch(() => [] as DiffFile[])
      const found = findWords(files, words)
      if (found) return done(found)
      for (const r of refs) {
        const at = parseRef(r, [...new Set(files.map((f) => f.repo).filter((x): x is string => Boolean(x)))])
        if (!at) continue
        const inDiff = spotInDiff(files, at)
        if (inDiff) return done(inDiff)
        const file = await flow().fileAt(task, at.path, at.repo, 'HEAD').catch(() => null)
        const inFile = file?.text != null ? spotInFile(file.text, at, words) : null
        if (inFile) return done(inFile)
      }
      done(null)
    })()
    return () => void (live = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task, key])
  return spot
}

/** A line with the words it says marked. */
function Marked({ text, mark }: { text: string; mark: string | null }) {
  const at = mark ? text.indexOf(mark) : -1
  if (!mark || at < 0) return <>{text || ' '}</>
  return <>{text.slice(0, at)}<mark className="rounded-[3px] bg-ready/20 px-px text-text" data-testid="code-mark">{mark}</mark>{text.slice(at + mark.length)}</>
}

export function CodeProof({ task, b, record, onOpen, onZoom, className }: {
  task: string
  b: RecBehaviour
  record: Pick<CardRecord, 'behaviours' | 'evidence'>
  onOpen: (ref: CodeRef) => void
  onZoom: (src: string, items: Media[]) => void
  className?: string
}) {
  const spot = useCodeSpot(task, b, record)
  const shot = useMemo(() => screenShot(b, record), [b, record])
  const items: Media[] = (shot?.images ?? []).map((m) => ({ src: fileUrl(task, m.path), caption: plainText(shot!.e.title) }))
  if (spot === undefined && !shot) return null
  const dir = spot ? spot.path.split('/').slice(0, -1).join('/') : ''
  const name = spot ? spot.path.split('/').pop() : ''
  return (
    <div className={cn('flex flex-col gap-2 px-4 py-2.5', className)} data-testid="code-proof">
      {shot && (
        <div className="flex flex-col gap-1" data-testid="screen-proof" data-test={shot.e.id}>
          <span className="text-[12px] text-muted">The screen it is on, from the test ‘{plainText(shot.e.title)}’</span>
          <div className="flex flex-wrap gap-2">
            {items.map((m) => <Shot key={m.src} src={m.src} onOpen={() => onZoom(m.src, items)} />)}
          </div>
        </div>
      )}
      {spot ? (
        <button type="button" onClick={() => onOpen({ repo: spot.repo, path: spot.path, line: spot.line, end: null, github: null })}
          title={`Open ${spot.repo ? spot.repo + ': ' : ''}${spot.path} at line ${spot.line}`} data-testid="code-snippet" data-ref={`${spot.path}:${spot.line}`}
          className="group/code min-w-0 cursor-pointer overflow-hidden rounded-md border border-border bg-bg text-left outline-none transition-colors duration-150 hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/60">
          <span className="flex min-w-0 items-baseline gap-1.5 border-b border-border px-2.5 py-1 text-[11px]">
            <span className="flex-none text-muted">{spot.mark ? 'Said in the code at' : 'In the code at'}</span>
            <span className="flex min-w-0 font-mono">
              <span className="min-w-0 truncate text-faint">{spot.repo ? spot.repo + ': ' : ''}{dir ? dir + '/' : ''}</span>
              <span className="flex-none text-text group-hover/code:underline" data-testid="code-where">{name}:{spot.line}</span>
            </span>
          </span>
          <span className="block overflow-x-auto py-1 font-mono text-[11.5px] leading-[18px]">
            {spot.lines.map((l) => (
              <span key={l.n} className={cn('flex whitespace-pre pr-3', l.hit ? 'bg-needs-soft text-text' : 'text-muted')} data-hit={l.hit || undefined}>
                <span className="w-10 flex-none pr-2.5 text-right text-faint select-none">{l.n}</span>
                <span><Marked text={l.text} mark={l.hit ? spot.mark : null} /></span>
              </span>
            ))}
          </span>
        </button>
      ) : spot === null && !shot && (
        <p className="m-0 text-[12px] text-muted" data-testid="code-none">Flow checked this against the code. No single line shows it; seeing it work in the app does.</p>
      )}
    </div>
  )
}
