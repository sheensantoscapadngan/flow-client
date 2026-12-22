// A new review, from New card's parts: one "Pull request" picker listing the PRs waiting on your review,
// which also takes a pasted PR link. The link picks the repository itself: a checkout on this Mac, or one Flow clones
// first. Start review runs flow review in a worktree for the PR. With other machines, Flow places it as it does a new
// change (the machine with the most room, design.md section 13), and the quiet Runs on line says where.
import { useEffect, useRef, useState } from 'react'
import type { RepoSearch } from '../../../shared/repos'
import type { WaitingPr } from '../../../shared/types'
import { couldnt, plainError } from '../../../shared/errors'
import { relatedProblems, relatedUrls } from '../../../shared/multi'
import { flow, timeAgo } from '../api'
import { Button } from '../ui/button'
import { Picker, type PickerItem, type PickerSection } from './Picker'
import { RelatedPrList } from './RelatedPr'
import { RunsOn } from './RunsOn'
import { useHasOtherMachines } from './Machines'
import { cancelStart, useStartMachine } from './Inbox'
import { updateWaitThen } from '../../../shared/waiting'
import { useEscape } from '../ui/escape'
import { mod } from '../os'

const PR_URL = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)\/?(?:[#?].*)?$/

/** What a review is started from: the PR's link, and where its repository is (or that it needs cloning). */
interface Chosen {
  url: string
  number: number
  title: string
  repo: string // owner/name
  path: string | null // the checkout on this Mac
  cloneTo: string | null
}

const shortPath = (p: string, home: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p)

/** `initial`: a waiting PR to start with, chosen already (the empty Review board's Review). `onPlaced`: started on
 * whichever machine Flow placed it, its card still being made there (the Review board shows it starting). */
export function NewReview({ onClose, onStarted, onPlaced, onSignIn, initial }: {
  onClose: () => void; onStarted: (task: string) => void; onPlaced: () => void; onSignIn: () => void; initial?: string
}) {
  const [waiting, setWaiting] = useState<WaitingPr[] | null>(null)
  const [waitError, setWaitError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [lookup, setLookup] = useState<(RepoSearch & { home: string }) | null>(null)
  const [looking, setLooking] = useState(false)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  // Other repositories' PRs that go with this one (design.md section 20), checked out and linked before the reading.
  const [related, setRelated] = useState<string[]>([])
  const relatedOk = relatedProblems(related, chosen?.repo ?? null).every((p) => !p)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [home, setHome] = useState('')
  const others = useHasOtherMachines()
  // Changed while the start is on its way, the start moves there (Inbox.tsx useStartMachine), as in the inbox preview.
  const [machine, pickMachine] = useStartMachine(chosen ? `${chosen.repo}#${chosen.number}` : null, Boolean(busy), 'auto', setError)

  useEffect(() => {
    flow().reviewsWaiting().then((r) => {
      if (!r.ok) return setWaiting([]), setWaitError(plainError(r.error ?? ''))
      setWaiting(r.value ?? [])
      const w = initial ? r.value?.find((x) => x.url === initial) : undefined
      if (w) setChosen({ url: w.url, number: w.number, title: w.title, repo: w.repo ?? '', path: w.repoPath ?? null, cloneTo: null })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A pasted PR link: ask where its repository is.
  const link = PR_URL.exec(query.trim())
  useEffect(() => {
    if (!link) return setLookup(null)
    let live = true
    setLooking(true)
    flow().repos(`${link[1]}/${link[2]}`).then((r) => {
      if (!live) return
      setLooking(false)
      if (r.ok && r.value) {
        setLookup(r.value)
        setHome(r.value.home)
      }
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link?.[0]])

  /** The PR a link names, placed in its repository (a checkout here, or a clone to make). */
  const fromLink = (): Chosen | null => {
    if (!link) return null
    const repo = `${link[1]}/${link[2]}`
    const here = [lookup?.resolved, ...(lookup?.recent ?? []), ...(lookup?.local ?? [])]
      .find((r) => r?.path && r.github?.toLowerCase() === repo.toLowerCase())
    const w = waiting?.find((x) => x.url.replace(/\/$/, '') === `https://github.com/${repo}/pull/${link[3]}`)
    return { url: `https://github.com/${repo}/pull/${link[3]}`, number: Number(link[3]), title: w?.title ?? `${repo} #${link[3]}`, repo,
      path: here?.path ?? w?.repoPath ?? null, cloneTo: lookup?.resolved?.cloneTo ?? null }
  }

  const words = query.trim().toLowerCase()
  const listed = (waiting ?? []).filter((w) => !words || link || `${w.title} ${w.repo} ${w.author} #${w.number}`.toLowerCase().includes(words))
  const linked = fromLink()
  const item = (w: WaitingPr): PickerItem => ({
    key: w.url,
    icon: <span className="font-mono text-[11px] text-muted">#{w.number}</span>,
    label: w.title,
    detail: [w.author, w.repo, w.updatedAt ? timeAgo(w.updatedAt) : null].filter(Boolean).join(' · ')
  })
  const sections: PickerSection[] = [
    ...(linked ? [{ title: 'From the link', items: [{ key: linked.url, icon: <span className="font-mono text-[11px] text-muted">#{linked.number}</span>,
      label: linked.title, detail: linked.path ? `${linked.repo} · ${shortPath(linked.path, home)}` : `${linked.repo} · Clones first` }] }] : []),
    {
      title: 'Requested from you',
      items: link ? [] : listed.map(item),
      note: waitError ? (
        <span className="flex items-center gap-2" data-testid="pr-error">
          <span className="min-w-0 flex-1">{waitError}</span>
          <Button size="sm" onClick={onSignIn}>Sign in</Button>
        </span>
      ) : undefined
    }
  ]

  const pick = (key: string) => {
    if (linked && key === linked.url) return setChosen(linked)
    const w = waiting?.find((x) => x.url === key)
    if (w) setChosen({ url: w.url, number: w.number, title: w.title, repo: w.repo ?? '', path: w.repoPath ?? null, cloneTo: null })
  }

  // A start waiting for its machine's Flow update: Cancel (or Escape) takes it back, as on its inbox tile.
  const waits = useRef<{ key: string; title: string } | null>(null)
  const takenBack = useRef(false)
  const cancel = () => {
    if (waits.current) (takenBack.current = true, cancelStart(waits.current))
    onClose()
  }

  const start = async () => {
    if (!chosen || busy || !relatedOk) return
    setError(null)
    const urls = relatedUrls(related)
    if (others && chosen.repo) {
      // Flow gets the code wherever it runs the review, cloning it there when it has to.
      setBusy('Starting…')
      const pr = { key: `${chosen.repo}#${chosen.number}`, title: chosen.title }
      const r = await flow().inboxStart(pr.key, machine, urls.length ? urls : undefined, (l) => {
        if (l.type !== 'flow' || l.event !== 'waits') return
        waits.current = typeof l.machine === 'string' ? pr : null
        setBusy(typeof l.machine === 'string' ? updateWaitThen(l.machine) : 'Starting…')
      })
      waits.current = null
      if (takenBack.current) return
      setBusy(null)
      if (!r.ok) return setError(couldnt('start the review', r.error))
      return r.card ? onStarted(r.card) : onPlaced()
    }
    let path = chosen.path
    if (!path) {
      setBusy(`Cloning ${chosen.repo}…`)
      const c = await flow().clone(chosen.repo, (l) => {
        if (l.type === 'flow' && l.event === 'clone' && typeof l.percent === 'number') setBusy(`Cloning ${chosen.repo} · ${l.percent}%`)
      })
      if (!c.ok || !c.path) {
        setBusy(null)
        return setError(couldnt(`clone ${chosen.repo}`, c.error))
      }
      path = c.path
    }
    setBusy(urls.length ? 'Checking out the related PRs…' : 'Starting…')
    const r = await flow().createReview({ repo: path, pr: chosen.url, ...(urls.length ? { related: urls } : {}) })
    setBusy(null)
    if (!r.ok || !r.task) return setError(couldnt('start the review', r.error))
    onStarted(r.task)
  }

  const keys = useRef({ cancel, start })
  keys.current = { cancel, start }
  useEscape(() => keys.current.cancel())
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && mod(e)) {
        e.preventDefault()
        void keys.current.start()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !chosen && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="New review" data-testid="new-review"
        className="flex max-h-[calc(100vh-48px)] w-[560px] max-w-[calc(100vw-32px)] flex-col gap-4 rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <h1 className="m-0 text-[15px] font-semibold">New review</h1>
        <div>
          <div className="mb-1.5 text-[12px] font-medium text-text">Pull request</div>
          <Picker label="Pull request" testid="pr" placeholder="Search, or paste a PR link" query={query} onQuery={setQuery}
            value={chosen ? (
              <span className="flex min-w-0 items-center gap-2">
                <span className="flex-none font-mono text-[11px] text-muted">#{chosen.number}</span>
                <span className="truncate">{chosen.title}</span>
              </span>
            ) : null}
            sections={sections} onPick={pick} loading={waiting === null || looking}
            empty={link ? 'Looking for that PR…' : 'Nothing is waiting on your review'} />
          {chosen && others && chosen.repo && (
            <div className="mt-1.5"><RunsOn repos={[chosen.repo]} value={machine} onChange={pickMachine} /></div>
          )}
          {chosen && !(others && chosen.repo) && (
            <p className="m-0 mt-1.5 text-[12px] text-muted" data-testid="where">
              {chosen.path ? `Reviews in ${shortPath(chosen.path, home)}` : `Clones ${chosen.repo} first${chosen.cloneTo ? `, to ${chosen.cloneTo}` : ''}`}
            </p>
          )}
        </div>
        <RelatedPrList rows={related} onChange={setRelated} own={chosen?.repo ?? null} disabled={Boolean(busy)} />
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="mt-1 flex items-center justify-end gap-2">
          {busy && <span className="mr-auto text-[12px] text-muted" data-testid="review-busy">{busy}</span>}
          <Button variant="ghost" onClick={cancel} data-testid="new-review-cancel">Cancel</Button>
          <Button variant="default" disabled={!chosen || !relatedOk} loading={Boolean(busy)} kbd="⌘↵" onClick={() => void start()} data-testid="start-review">Start review</Button>
        </div>
      </div>
    </div>
  )
}
