// The Chat page's two small dialogs (design.md section 37). New chat: the repositories to talk about, one to three,
// with the same picker New change uses (the one used last comes first). Build this: what the chat settled as a
// change's title and notes, editable, and the base branch; Start building makes the card the way New change does.
import { GitBranch, Hammer } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { chatRepoRequest, MAX_CHAT_REPOS, repoLabel, type ChatBrief, type RepoChat } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import type { RepoEntry } from '../../../shared/multi'
import type { Branches, Repo, RepoSearch } from '../../../shared/repos'
import { flow } from '../api'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { Shimmer } from '../ai-elements/shimmer'
import { Picker, type PickerSection } from './Picker'
import { RepoList, repoSections, RepoValue } from './RepoList'

/** ⌘↵ anywhere in a dialog runs its action. */
function useCmdEnter(run: () => void) {
  const ref = useRef(run)
  ref.current = run
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && e.metaKey) (e.preventDefault(), ref.current())
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
}

export function NewChat({ onClose, onStarted }: { onClose: () => void; onStarted: (chat: RepoChat) => void }) {
  const [repo, setRepo] = useState<Repo | null>(null)
  const [others, setOthers] = useState<RepoEntry[]>([])
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<RepoSearch | null>(null)
  const [home, setHome] = useState('')
  const [searching, setSearching] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)

  useEffect(() => {
    let live = true
    setSearching(true)
    const t = setTimeout(async () => {
      const r = await flow().repos(query)
      if (!live) return
      setSearching(false)
      if (!r.ok || !r.value) return
      setHome(r.value.home)
      setSearch(r.value)
      // First open: the repository used last, as New change picks it.
      if (!query) {
        const s = await flow().settings().catch(() => ({} as { newCard?: { repo?: string }; repos?: string[] }))
        const all = [...r.value.recent, ...r.value.local, ...r.value.remote]
        const want = s.newCard?.repo ?? s.repos?.[0]
        const hit = all.find((x) => x.key === want || x.path === want) ?? r.value.recent[0] ?? r.value.local[0] ?? null
        if (live) setRepo((cur) => cur ?? hit)
      }
    }, query ? 200 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query])

  const taken = useMemo(() => new Set(others.map((e) => e.repo?.key).filter((k): k is string => Boolean(k))), [others])
  const sections = useMemo(() => repoSections(search, query, home, taken), [search, query, home, taken])
  const all = useMemo(() => (search ? [search.resolved, ...search.recent, ...search.local, ...search.remote].filter((r): r is Repo => Boolean(r)) : []), [search])
  const chosen = [repo, ...others.map((e) => e.repo)].filter((r): r is Repo => Boolean(r))
  const clones = chosen.filter((r) => !r.path)
  const ready = Boolean(repo) && !busy

  const start = async () => {
    if (!ready) return
    setBusy(true)
    setError(null)
    const r = await flow().repoChats.create(chatRepoRequest(chosen))
    setBusy(false)
    if (!r.ok || !r.value) return setError(couldnt('start the chat', r.error))
    onStarted(r.value)
  }
  useCmdEnter(() => void start())

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="New chat" data-testid="new-chat"
        className="flex max-h-[calc(100vh-48px)] w-[520px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-visible rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">New chat</h1>
          <p className="m-0 text-[12px] text-muted">Pick what to talk about. Flow reads the code as it is checked out and changes nothing.</p>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="text-[12px] font-medium text-text">{others.length ? 'Repositories' : 'Repository'}</div>
          <Picker label="Repository" testid="chat-repo" placeholder="Search repositories or paste a GitHub link"
            value={repo && <RepoValue repo={repo} testid="chat-repo-value" />}
            query={query} onQuery={setQuery} sections={sections} loading={searching} empty="No repositories match"
            onPick={(key) => {
              const r = all.find((x) => x.key === key)
              if (r) setRepo(r)
            }} />
          <RepoList entries={others} onChange={setOthers} taken={repo ? [repo.key] : []} max={MAX_CHAT_REPOS} bases={false} disabled={busy} />
        </div>
        {clones.length > 0 && (
          <p className="-my-1 m-0 text-[12px] text-muted" data-testid="chat-clones">Flow clones {clones.map((r) => r.github ?? r.name).join(' and ')} first.</p>
        )}
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={!ready} loading={busy} onClick={() => void start()} kbd="⌘↵" data-testid="chat-start">Start chat</Button>
        </div>
      </div>
    </div>
  )
}

/**
 * Build this: the change's title and notes as the chat settled them (or drafted now, when nothing was proposed yet),
 * and the base branch, its default first. Start building hands them to the page that makes the card.
 */
export function BuildSheet({ chat, brief, onClose, onStart }: {
  chat: RepoChat
  /** What the chat proposed; null: Flow writes it from the conversation now. */
  brief: ChatBrief | null
  onClose: () => void
  onStart: (body: { title: string; notes: string; base?: string }) => void
}) {
  const [title, setTitle] = useState(brief?.title ?? '')
  const [notes, setNotes] = useState(brief?.notes ?? '')
  const [drafting, setDrafting] = useState(!brief)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (brief) return void field.current?.focus()
    let live = true
    void flow().repoChats.brief(chat.id).then((r) => {
      if (!live) return
      setDrafting(false)
      if (!r.ok || !r.value) return setError(couldnt('write what to build', r.error))
      setTitle((t) => t || r.value!.title)
      setNotes((n) => n || r.value!.notes)
      requestAnimationFrame(() => field.current?.focus())
    })
    return () => {
      live = false
    }
  }, [brief, chat.id])

  // The base branch of the first repository; the default unless picked.
  const first = chat.repos[0]
  const ref = first?.github ?? first?.repo ?? ''
  const [branches, setBranches] = useState<Branches | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const [branchQuery, setBranchQuery] = useState('')
  useEffect(() => {
    if (!ref) return
    let live = true
    void flow().branches(ref).then((r) => live && setBranches(r.ok && r.value ? r.value : { default: null, branches: [] }))
    return () => {
      live = false
    }
  }, [ref])
  const baseName = base ?? branches?.default ?? null
  const branchSections = useMemo<PickerSection[]>(() => {
    const q = branchQuery.trim().toLowerCase()
    const list = (branches?.branches ?? []).filter((b) => !q || b.toLowerCase().includes(q)).slice(0, 200)
    return [{ title: 'Branches', items: list.map((b) => ({ key: b, icon: <GitBranch />, label: b, trail: b === branches?.default ? 'default' : undefined })) }]
  }, [branches, branchQuery])

  const ready = !drafting && Boolean(title.trim())
  const start = () => {
    if (!ready) return
    onStart({ title: title.trim(), notes: notes.trim(), ...(base && base !== branches?.default ? { base } : {}) })
  }
  useCmdEnter(start)
  const where = chat.repos.map(repoLabel).join(', ')

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Build this" data-testid="build-sheet"
        className="flex max-h-[calc(100vh-48px)] w-[560px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">Build this</h1>
          <p className="m-0 text-[12px] text-muted">A new change in {where}. Its plan starts from everything said in this chat.</p>
        </div>
        {drafting ? (
          <div className="flex min-h-[180px] items-center justify-center rounded-md border border-border bg-surface px-4 text-[13px] text-muted" data-testid="build-drafting">
            <Shimmer>Writing what to build from the chat…</Shimmer>
          </div>
        ) : (
          <>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-text">Title</span>
              <input type="text" ref={field} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className="h-8 rounded-md px-2.5 text-[13px]" data-testid="build-title" />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-[12px] font-medium text-text">Notes <span className="font-normal text-muted">what to build, why, and what to leave alone</span></span>
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={8}
                className="field min-h-[140px] resize-y rounded-md px-2.5 py-2 text-[13px] leading-5" data-testid="build-notes" />
            </label>
          </>
        )}
        <div className="flex min-w-0 items-end gap-3">
          <div className="w-[200px] flex-none">
            <div className="mb-1.5 text-[12px] font-medium text-text">Base branch</div>
            <Picker label="Base branch" testid="build-base" placeholder="Search branches" disabled={!branches}
              value={baseName && <><GitBranch className="size-3.5 flex-none text-muted" /><span className="truncate" data-testid="build-base-value">{baseName}</span></>}
              query={branchQuery} onQuery={setBranchQuery} sections={branchSections} onPick={setBase} loading={!branches} empty="No branches match" />
          </div>
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={!ready} onClick={start} kbd="⌘↵" data-testid="build-start"><Hammer />Start building</Button>
        </div>
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
      </div>
    </div>
  )
}
