// Earlier thinking where new thinking happens (design.md section 19). "From the record": on a card while it plans and in
// New card once there is a description, up to three earlier decisions and behaviours about the same thing, each one
// sentence with its card and date; a click opens its history. And under a plan question an earlier decision already
// answers: "Decided before on ‘<card>’: …", with Use this and Decide again. Both stay silent unless something
// scores well (earlierThinking, decidedBefore in shared/record.ts).
import { BookMarked } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  citedWhy,
  decidedBefore,
  earlierThinking,
  mergeRecords,
  toRepoRecord,
  type EarlierItem,
  type RepoRecord
} from '../../../../shared/record'
import { repoName } from '../../../../shared/logic'
import { spansRepos, toCardRepos } from '../../../../shared/multi'
import { prRef } from '../../../../shared/review'
import { ticketRef } from '../../../../shared/tickets'
import type { TaskStatus } from '../../../../shared/types'
import { flow } from '../../api'
import { Button } from '../../ui/button'
import { HistorySheet } from './History'

/** GET /api/record?repo=&q= for each repository, as one record; null until read, or when it cannot be. */
export function useRecordFor(repos: (string | null)[], q: string, wait = 400): RepoRecord | null {
  const [record, setRecord] = useState<RepoRecord | null>(null)
  const key = JSON.stringify([[...new Set(repos)], q.trim()])
  useEffect(() => {
    const [names, query] = JSON.parse(key) as [(string | null)[], string]
    if (!query) return setRecord(null)
    let live = true
    // Typing waits until it pauses.
    const t = setTimeout(() => {
      void Promise.all((names.length ? names : [null]).map((r) => flow().record(r, query))).then((rs) => {
        if (!live) return
        const ok = rs.filter((r) => r.ok).map((r) => toRepoRecord(r.value))
        // Earlier thinking is a help, not a requirement: a record that cannot be read shows nothing.
        setRecord(ok.length ? mergeRecords(ok) : null)
      })
    }, wait)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [key, wait])
  return record
}

const day = (at: string | null) => (at ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : null)

/** "From the record": a quiet strip of earlier decisions and behaviours about `query`; nothing when none fit. */
export function FromRecord({ repos, query, task = null, className }: { repos: (string | null)[]; query: string; task?: string | null; className?: string }) {
  const record = useRecordFor(repos, query)
  const items = useMemo(() => (record ? earlierThinking(record, query, { task }) : []), [record, query, task])
  const [open, setOpen] = useState<EarlierItem | null>(null)
  if (!items.length) return null
  return (
    <section className={className} aria-label="From earlier changes" data-testid="from-record">
      <div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-muted">
        <BookMarked className="size-3.5" aria-hidden />From earlier changes
      </div>
      <div className="flex flex-col divide-y divide-border rounded-[10px] border border-border">
        {items.map((x) => (
          <button key={x.id} type="button" onClick={() => setOpen(x)} data-testid="from-record-item" data-kind={x.kind} title="Show its history"
            className="flex min-w-0 cursor-pointer flex-col gap-0.5 px-3 py-2 text-left outline-none transition-colors duration-150 first:rounded-t-[10px] last:rounded-b-[10px] hover:bg-hover focus-visible:bg-hover">
            <span className="text-[13px] text-text [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden" data-testid="from-record-text">{x.text}</span>
            <span className="truncate text-[12px] text-muted" data-testid="from-record-meta">
              {[x.card?.title, day(x.at)].filter(Boolean).join(' · ')}
            </span>
          </button>
        ))}
      </div>
      {open && <HistorySheet repo={open.card?.repo ?? repos.find(Boolean) ?? null} uid={open.uid} onClose={() => setOpen(null)} />}
    </section>
  )
}

/**
 * Under a plan question: an earlier decision that already answers it, with Use this (answers it with that choice,
 * citing it) and Decide again (the question's own answers, `children`). Just `children` when none does.
 */
export function DecidedBeforeHint({ repos, task, about, question, options, onUse, children }: {
  repos: (string | null)[]
  task: string
  /** What the card is about (recordQuery): an earlier card must be about the same thing to answer for it. */
  about: string
  question: string
  options?: string[]
  /** Answers it with the earlier choice: the answer, and why (citing where it was decided). */
  onUse: (answer: string, why: string) => void
  children: ReactNode
}) {
  const record = useRecordFor(repos, question, 0)
  const found = useMemo(() => (record ? decidedBefore(record, { question, options }, task, about) : null), [record, question, options, task, about])
  const [again, setAgain] = useState(false)
  if (!found || again) return <>{children}</>
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="decided-before">
      <p className="m-0 text-[13px] text-text" data-testid="decided-before-line">{found.line}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => onUse(found.answer, citedWhy(found))} data-testid="decided-before-use">Use this</Button>
        <Button variant="ghost" size="sm" onClick={() => setAgain(true)} data-testid="decided-before-again">Decide again</Button>
      </div>
    </div>
  )
}

/**
 * The repositories whose record a card asks (GET /api/record?repo=): each of a card across several, else the one it
 * is in (its PR's `owner/name`, or its checkout's folder; the engine matches either).
 */
export function recordRepos(s: TaskStatus): (string | null)[] {
  const many = toCardRepos(s.repos)
  if (spansRepos(many)) return many.map((r) => r.github ?? r.name)
  const pr = prRef(s.pr)?.url
  return [(pr && /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr)?.[1]) || repoName(s.task?.worktree ?? s.worktree)]
}

/** What a card is about, for the record: its title and its ticket's. */
export function recordQuery(s: TaskStatus): string {
  const t = ticketRef(s.task?.ticket ?? (s as { ticket?: unknown }).ticket)
  return [s.task?.title, t?.title].filter(Boolean).join(' ')
}
