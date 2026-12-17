// The Chat page's two small dialogs (design.md section 37). New chat: the repositories to talk about, one to three,
// with the same picker New change uses (the one used last comes first). Build this: what the chat settled as a
// change's title and notes, editable, and the base branch; Start building makes the card the way New change does.
import { GitBranch, Hammer, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { chatRepoRequest, MAX_CHAT_REPOS, repoChipLabel, repoLabel, type ChatBrief, type RepoChat } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import type { RepoEntry } from '../../../shared/multi'
import type { Branches, Repo, RepoSearch } from '../../../shared/repos'
import { flow } from '../api'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { Shimmer } from '../ai-elements/shimmer'
import { Picker, type PickerSection } from './Picker'
import { RepoList, repoSections, RepoValue } from './RepoList'
import { ChatBranchPicker, useChatBranches } from './ChatBranch'
import { mod } from '../os'

/** ⌘↵ anywhere in a dialog runs its action. */
function useCmdEnter(run: () => void) {
  const ref = useRef(run)
  ref.current = run
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && mod(e)) (e.preventDefault(), ref.current())
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
}

/** The repository search New change uses (the ones used recently first), and the one picked; `preselect` picks the
 * one used last at once. */
function useRepoSearch(preselect: boolean) {
  const [repo, setRepo] = useState<Repo | null>(null)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState<RepoSearch | null>(null)
  const [home, setHome] = useState('')
  const [searching, setSearching] = useState(true)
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
      if (!query && preselect) {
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
  }, [query, preselect])
  const all = useMemo(() => (search ? [search.resolved, ...search.recent, ...search.local, ...search.remote].filter((r): r is Repo => Boolean(r)) : []), [search])
  return { repo, setRepo, query, setQuery, search, home, searching, all }
}

/** One repository picker over useRepoSearch, with a way to take the pick back when it is optional; `side` goes beside
 * it (a chat's branch picker). */
function RepoField({ s, taken, testid, optional, side }: { s: ReturnType<typeof useRepoSearch>; taken: Set<string>; testid: string; optional?: boolean; side?: ReactNode }) {
  const sections = useMemo(() => repoSections(s.search, s.query, s.home, taken), [s.search, s.query, s.home, taken])
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <div className="min-w-0 flex-1">
        <Picker label="Repository" testid={testid} placeholder="Search repositories or paste a GitHub link"
          value={s.repo && <RepoValue repo={s.repo} testid={`${testid}-value`} />}
          query={s.query} onQuery={s.setQuery} sections={sections} loading={s.searching} empty="No repositories match"
          onPick={(key) => {
            const r = s.all.find((x) => x.key === key)
            if (r) s.setRepo(r)
          }} />
      </div>
      {side}
      {optional && s.repo && (
        <Button variant="ghost" size="sm" className="w-8 flex-none px-0" aria-label="No repository" title="Start without a repository"
          onClick={() => s.setRepo(null)} data-testid={`${testid}-clear`}><X /></Button>
      )}
    </div>
  )
}

/** The branch a chat reads of `repo`, beside it: nothing until a repository is picked, or where this Flow cannot read
 * a chosen branch. */
function RepoBranch({ repo, value, onChange, testid, disabled }: { repo: Repo | null; value: string | null; onChange: (b: string | null) => void; testid: string; disabled?: boolean }) {
  const list = useChatBranches(repo ? repo.path ?? repo.github : null)
  if (!repo || list === null) return null
  return <ChatBranchPicker list={list} value={value} onChange={onChange} testid={testid} disabled={disabled} className="w-[176px] flex-none" />
}

export function NewChat({ onClose, onStarted }: { onClose: () => void; onStarted: (chat: RepoChat) => void }) {
  // No repository is picked for the person: a chat may start before they know which one it is about (flow#7).
  const s = useRepoSearch(false)
  // The branch the chat reads of the first repository (null: its checkout as it is); the others keep theirs in `base`.
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => setBranch(null), [s.repo?.key])
  const [others, setOthers] = useState<RepoEntry[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)

  const taken = useMemo(() => new Set(others.map((e) => e.repo?.key).filter((k): k is string => Boolean(k))), [others])
  const chosen = [s.repo && { ...s.repo, branch }, ...others.map((e) => e.repo && { ...e.repo, branch: e.base })]
    .filter((r): r is Repo & { branch: string | null } => Boolean(r))
  const clones = chosen.filter((r) => !r.path)
  const ready = !busy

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
          <p className="m-0 text-[12px] text-muted">Talk it through first. Pick a repository for Flow to read its code, or start without one and add it when you need it. Flow changes nothing.</p>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="text-[12px] font-medium text-text">{others.length ? 'Repositories' : 'Repository'} <span className="font-normal text-muted">optional</span></div>
          <RepoField s={s} taken={taken} testid="chat-repo" optional
            side={<RepoBranch repo={s.repo} value={branch} onChange={setBranch} testid="chat-branch" disabled={busy} />} />
          {s.repo && <RepoList entries={others} onChange={setOthers} taken={[s.repo.key]} max={MAX_CHAT_REPOS} bases={false} disabled={busy}
            side={(e, set, n) => <RepoBranch repo={e.repo} value={e.base} onChange={(b) => set({ ...e, base: b })} testid={`chat-branch-${n}`} disabled={busy} />} />}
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

/** Add a repository to a chat that has fewer than three: Flow reads its code from the next answer on (flow#7). */
export function AddChatRepo({ chat, onClose, onAdded }: { chat: RepoChat; onClose: () => void; onAdded: (chat: RepoChat) => void }) {
  const s = useRepoSearch(!chat.repos.length)
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => setBranch(null), [s.repo?.key])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)
  const taken = useMemo(() => new Set(chat.repos.map((r) => (r.github ?? r.repo ?? '').toLowerCase())), [chat.repos])
  const add = async () => {
    if (!s.repo || busy) return
    setBusy(true)
    setError(null)
    const r = await flow().repoChats.addRepos(chat.id, chatRepoRequest([{ ...s.repo, branch }]))
    setBusy(false)
    if (!r.ok || !r.value) return setError(couldnt('add the repository', r.error))
    onAdded(r.value)
  }
  useCmdEnter(() => void add())
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Add a repository" data-testid="chat-add-repo"
        className="flex w-[520px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-visible rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">Add a repository</h1>
          <p className="m-0 text-[12px] text-muted">Flow reads its code from its next answer on, and changes nothing.</p>
        </div>
        <RepoField s={s} taken={taken} testid="chat-add-repo-pick"
          side={<RepoBranch repo={s.repo} value={branch} onChange={setBranch} testid="chat-add-branch" disabled={busy} />} />
        {s.repo && !s.repo.path && <p className="-my-1 m-0 text-[12px] text-muted">Flow clones {s.repo.github ?? s.repo.name} first.</p>}
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={!s.repo || busy} loading={busy} onClick={() => void add()} kbd="⌘↵" data-testid="chat-add-repo-save">Add</Button>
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

  // A chat with no repository yet (flow#7): Build this asks where to build, and adds it to the chat first.
  const needsRepo = !chat.repos.length
  const pick = useRepoSearch(needsRepo)
  const noneTaken = useMemo(() => new Set<string>(), [])
  // The base branch of the first repository; the default unless picked.
  const first = chat.repos[0]
  const ref = first ? first.github ?? first.repo ?? '' : pick.repo ? pick.repo.github ?? pick.repo.path ?? '' : ''
  const [branches, setBranches] = useState<Branches | null>(null)
  // A chat that read a branch of its first repository builds on it: that branch is the base, the default one pick away.
  const read = first?.branch ?? null
  const [base, setBase] = useState<string | null>(read)
  const [branchQuery, setBranchQuery] = useState('')
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    setBranches(null)
    setBase(read)
    if (!ref) return
    let live = true
    void flow().branches(ref).then((r) => live && setBranches(r.ok && r.value ? r.value : { default: null, branches: [] }))
    return () => {
      live = false
    }
  }, [ref, read])
  const baseName = base ?? branches?.default ?? null
  const branchSections = useMemo<PickerSection[]>(() => {
    const q = branchQuery.trim().toLowerCase()
    // The branch the chat read is offered even when GitHub's list lacks it (a branch on this Mac only).
    const all = read && branches && !branches.branches.includes(read) ? [read, ...branches.branches] : branches?.branches ?? []
    const list = all.filter((b) => !q || b.toLowerCase().includes(q)).slice(0, 200)
    return [{ title: 'Branches', items: list.map((b) => ({ key: b, icon: <GitBranch />, label: b,
      trail: b === branches?.default ? 'default' : b === read ? 'this chat read it' : undefined })) }]
  }, [branches, branchQuery, read])
  // The other repositories start from the branch the chat read of each, if any (the engine does it).
  const othersRead = chat.repos.slice(1).filter((r) => r.branch)

  const ready = !drafting && Boolean(title.trim()) && (!needsRepo || Boolean(pick.repo)) && !adding
  const start = async () => {
    if (!ready) return
    if (needsRepo && pick.repo) {
      setAdding(true)
      const r = await flow().repoChats.addRepos(chat.id, chatRepoRequest([pick.repo]))
      setAdding(false)
      if (!r.ok) return setError(couldnt('add the repository', r.error))
    }
    onStart({ title: title.trim(), notes: notes.trim(), ...(base && base !== branches?.default ? { base } : {}) })
  }
  useCmdEnter(() => void start())
  const where = chat.repos.map(repoChipLabel).join(', ')

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Build this" data-testid="build-sheet"
        className="flex max-h-[calc(100vh-48px)] w-[560px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">Build this</h1>
          <p className="m-0 text-[12px] text-muted">{needsRepo ? 'A new change.' : `A new change in ${where}.`} Its plan starts from everything said in this chat.</p>
        </div>
        {needsRepo && (
          <div className="flex min-w-0 flex-col gap-1.5" data-testid="build-repo">
            <span className="text-[12px] font-medium text-text">Repository <span className="font-normal text-muted">where to build it</span></span>
            <RepoField s={pick} taken={noneTaken} testid="build-repo-pick" />
          </div>
        )}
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
          <Button variant="default" disabled={!ready} loading={adding} onClick={() => void start()} kbd="⌘↵" data-testid="build-start"><Hammer />Start building</Button>
        </div>
        {(read || othersRead.length > 0) && (
          <p className="-mt-2 m-0 text-[12px] text-muted" data-testid="build-base-note">
            {read && (baseName === read
              ? `This chat read ${read}, so the change starts from it and its pull request goes into it. Pick ${branches?.default ?? 'the default branch'} to start from the default branch instead.`
              : `This chat read ${read}; the change starts from ${baseName ?? 'the default branch'} instead.`)}
            {othersRead.map((r) => ` ${repoLabel(r)} starts from ${r.branch}, the branch this chat read of it.`).join('')}
          </p>
        )}
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
      </div>
    </div>
  )
}
