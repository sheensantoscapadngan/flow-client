// The Chat page's two small dialogs (design.md section 37). New chat: the repositories to talk about, one to three,
// each at a branch or a pull request (its link pasted anywhere in the dialog), with the same picker New change uses
// (the one used last comes first), and, for someone with other machines, which one the chat runs on (this computer
// unless they pick another). Build this: what the chat settled as a
// change's title and notes, editable, and the base branch; Start building makes the card the way New change does.
import { Check, ChevronDown, GitBranch, GitPullRequest, Hammer, Plus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatBranchPick, chatLink, chatRepoRequest, linkedBranch, MAX_CHAT_REPOS, onlyHere, onlyHereLine, prBuildNote, repoChipLabel, repoLabel, unpickedBranch, type ChatBrief, type ChatLink, type RepoChat } from '../../../shared/chats'
import { otherMachines, type TermMachine } from '../../../shared/terminal'
import { couldnt } from '../../../shared/errors'
import { firstRepo, refOf, reposOf } from '../../../shared/picks'
import type { Repo } from '../../../shared/repos'
import { flow } from '../api'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { Shimmer } from '../ai-elements/shimmer'
import { lookUp, repoNamed, startingRepo, useBranches, useChatBranchList, useCurrent, useRepos } from '../picks'
import { Picker, type PickerSection } from './Picker'
import { branchSections, repoSections, RepoValue } from './RepoList'
import { ChatBranchPicker } from './ChatBranch'
import { PullField, pullRef, usePastedLink, usePull, type PullRef } from './ChatPull'
import { mod, THIS_MACHINE } from '../os'
import { cn } from '../ui/cn'
import { useMenu } from '../ui/menu'
import { useMachines } from './Machines'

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
  const [repo, setRepo] = useState<Repo | null>(() => (preselect ? startingRepo() : null))
  const [query, setQuery] = useState('')
  const { search, home, reading, last } = useRepos(query)
  const first = useMemo(() => (preselect && !query ? firstRepo(search, last) : null), [preselect, query, search, last])
  useEffect(() => {
    if (first) setRepo((cur) => cur ?? first)
  }, [first])
  useCurrent(repo, search, setRepo)
  const all = useMemo(() => reposOf(search), [search])
  return { repo, setRepo, query, setQuery, search, home, searching: reading, all }
}

/** One repository picker over useRepoSearch. A chat's (`onLink`) also offers what a typed link names, a pull request
 * or a branch, before the repository itself. */
function RepoField({ s, value, taken, testid, label = 'Repository', onPick, onLink, disabled }: {
  s: ReturnType<typeof useRepoSearch>
  value: Repo | null
  taken: Set<string>
  testid: string
  label?: string
  onPick: (r: Repo) => void
  onLink?: (l: ChatLink) => void
  disabled?: boolean
}) {
  const link = onLink ? chatLink(s.query) : null
  const sections = useMemo(() => repoSections(s.search, s.query, s.home, { taken, reading: s.searching }), [s.search, s.query, s.home, s.searching, taken])
  const named: PickerSection[] = link ? [{ title: link.pr ? 'Pull request' : 'Branch', items: [{ key: 'link', icon: link.pr ? <GitPullRequest /> : <GitBranch />,
    label: link.pr ? `${link.repo} #${link.pr}` : `${link.repo} · ${link.branch}` }] }] : []
  return (
    <Picker label={label} testid={testid} placeholder={onLink ? 'Repository, or a pull request’s link' : 'Search repositories or paste a GitHub link'} className="min-w-0 flex-1"
      value={value && <RepoValue repo={value} testid={`${testid}-value`} />} disabled={disabled}
      query={s.query} onQuery={s.setQuery} sections={[...named, ...sections]} loading={s.searching} empty="No repositories match"
      onPick={(key) => {
        if (key === 'link' && link) return onLink?.(link)
        const r = s.all.find((x) => x.key === key)
        if (r) onPick(r)
      }} />
  )
}

/** One repository of a chat, as its row has it: the branch it reads (null: its checkout as it is) or the pull request. */
interface Target {
  /** The row: a new one closes the search it was picked from. */
  key: number
  repo: Repo | null
  branch: string | null
  pull: PullRef | null
  /** GitHub did not give the pull request: nothing is said to be cloned for it. */
  failed?: boolean
}

let targetKeys = 0
const noTarget = (): Target => ({ key: targetKeys++, repo: null, branch: null, pull: null })
const targetRepo = (t: Target) => (t.pull?.repo ?? t.repo?.github ?? t.repo?.key ?? '').toLowerCase()

/** What the engine is asked to read; `elsewhere` for a chat on another machine, which knows a repository by its
 * GitHub name and not by this computer's folder. */
const asked = (list: Target[]) => list.filter((t) => t.repo || t.pull).map((t) => ({ name: t.repo?.name ?? t.pull?.repo ?? '', path: t.repo?.path ?? null, github: t.pull?.repo ?? t.repo?.github ?? null, branch: t.branch, pr: t.pull?.number }))
const targetsRequest = (list: Target[], elsewhere = false) => chatRepoRequest(asked(list), elsewhere)
/** Why these can't go to a chat on `machine`, or null: one that is only a folder here is not on GitHub for it to read. */
const cantGo = (list: Target[], machine: string | null | undefined) => {
  const names = machine ? onlyHere(asked(list)) : []
  return names.length ? onlyHereLine(names, machine!, THIS_MACHINE) : null
}

/** A chat's rows, one per repository, and the links pasted into the dialog: each takes the row it was pasted in, the
 * row that has its repository, the first empty one, the only one there can be, or a new one while there is room. */
function useTargets(max: number, onFull: () => void) {
  const [targets, setTargets] = useState<Target[]>(() => [noTarget()])
  const latest = useRef(targets)
  const put = (list: Target[]) => setTargets((latest.current = list.length ? list : [noTarget()]))
  const set = (key: number, t: Target | null) => put(t ? latest.current.map((x) => (x.key === key ? t : x)) : latest.current.filter((x) => x.key !== key))
  const take = (link: ChatLink, at?: number) => {
    const now = latest.current
    const row = now.find((t) => targetRepo(t) === link.repo.toLowerCase()) ?? now.find((t) => t.key === at) ?? now.find((t) => !targetRepo(t)) ?? (max === 1 ? now[0] : undefined)
    if (!row && now.length >= max) return onFull()
    // The repository as Flow last knew it, else as its name says it, until Flow says where it is on this computer.
    const repo: Repo = row?.repo && targetRepo(row) === link.repo.toLowerCase() ? row.repo
      : repoNamed(link.repo) ?? { key: link.repo, name: link.repo, github: link.repo, path: null, cloneTo: null, defaultBranch: null, private: false }
    const t: Target = { key: targetKeys++, repo, branch: link.branch ?? null, pull: pullRef(link) }
    put(row ? now.map((x) => (x === row ? t : x)) : [...now, t])
    void lookUp(link.repo).then((found) => {
      const cur = latest.current.find((x) => x.key === t.key)
      if (found && cur) set(t.key, { ...cur, repo: found })
    })
  }
  usePastedLink((link, at) => take(link, Number(at?.closest('[data-target]')?.getAttribute('data-target') ?? NaN)))
  return { targets, set, take, add: () => put([...latest.current, noTarget()]) }
}

/** One row: the repository and, beside it, the branch to read; or the pull request a link names, in their place. */
function TargetRow({ t, onChange, onLink, onRemove, taken, testid, branchTestid, n, preselect = false, disabled, machine }: {
  /** The machine the chat is on, when not this computer: its branches are that machine's to list. */
  machine?: string | null
  t: Target
  onChange: (t: Target) => void
  onLink: (l: ChatLink) => void
  /** Takes the row out, or empties the only one. */
  onRemove?: () => void
  taken: Set<string>
  testid: string
  branchTestid: string
  n: number
  /** The repository used last is picked at once. */
  preselect?: boolean
  disabled?: boolean
}) {
  const s = useRepoSearch(preselect)
  const change = useRef(onChange)
  change.current = onChange
  // The repository picked for the person, unless they have picked something already.
  useLayoutEffect(() => {
    if (s.repo && !t.repo && !t.pull) change.current({ ...t, repo: s.repo })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.repo])
  useCurrent(t.repo, s.search, (repo) => change.current({ ...t, repo }))
  const { list, reading } = useChatBranchList(t.pull ? null : machine ? t.repo?.github ?? null : t.repo?.path ?? t.repo?.github ?? null, machine)
  // A pasted branch link may go on into a folder: once the branches are known, the one it means.
  useEffect(() => {
    if (!list?.branches.length || !t.branch) return
    const meant = linkedBranch(t.branch, list)
    const branch = meant === unpickedBranch(list) ? null : chatBranchPick(list, meant)
    if (branch !== t.branch) change.current({ ...t, branch })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list])
  if (t.pull) return <div className="min-w-0" data-target={t.key}><PullField pull={t.pull} onRemove={disabled ? undefined : onRemove} onFailed={(failed) => failed !== Boolean(t.failed) && change.current({ ...t, failed })} testid="chat-pull" /></div>
  const github = t.repo?.github ?? null
  return (
    <div className="flex min-w-0 items-center gap-1.5" data-target={t.key} data-testid={n > 1 ? 'repo-row' : undefined}>
      <RepoField s={s} value={t.repo} taken={taken} testid={testid} label={n > 1 ? `Repository ${n}` : 'Repository'} disabled={disabled} onLink={onLink}
        onPick={(repo) => repo.key !== t.repo?.key && onChange({ ...t, repo, branch: null })} />
      {/* Beside the repository from the start, so it is seen that a branch can be picked; not where this Flow has none. */}
      {!(t.repo && list === null) && (
        <ChatBranchPicker list={list} reading={reading} value={t.branch} onChange={(branch) => onChange({ ...t, branch })} testid={branchTestid} disabled={disabled || !t.repo || Boolean(machine && !github)} className="w-[176px] flex-none"
          onPull={github ? (number) => onLink({ repo: github, pr: number, url: `https://github.com/${github}/pull/${number}` }) : undefined} />
      )}
      {onRemove && (n > 1 || t.repo) && (
        <Button variant="ghost" size="sm" className="w-8 flex-none px-0" aria-label={n > 1 ? `Remove repository ${n}` : 'No repository'} title={n > 1 ? 'Remove' : 'Start without a repository'}
          onClick={onRemove} disabled={disabled} data-testid={n > 1 ? 'remove-repo' : `${testid}-clear`}><X /></Button>
      )}
    </div>
  )
}

/** The repositories that are not on this computer yet, by name. */
const cloned = (list: Target[]) => list.filter((t) => (t.repo || t.pull) && !t.repo?.path && !t.failed).map((t) => t.pull?.repo ?? t.repo?.github ?? t.repo!.name)

/** What Flow clones first, beside the dialog's buttons: it comes and goes as Flow learns where a repository is, and
 * nothing in the dialog moves for it. */
function Clones({ of, testid }: { of: string[]; testid: string }) {
  const text = of.length ? `Flow clones ${of.join(' and ')} first.` : ''
  return <span className="mr-auto min-w-0 truncate text-[12px] text-muted" title={text || undefined}>{text && <span data-testid={testid}>{text}</span>}</span>
}

const TOO_MANY = `A chat is about up to ${MAX_CHAT_REPOS} repositories. Remove one first, or start another chat.`

/**
 * Which machine a new chat runs on (design.md section 37, "On another machine"): this computer unless the person
 * picks another, in the quiet line New change has. Nothing shows for someone with no other machine. A machine that
 * didn't answer when last asked is offered all the same: starting the chat tries it, and says why if it can't.
 */
function ChatOn({ machines, value, onChange, disabled }: { machines: TermMachine[]; value: string | null; onChange: (m: string | null) => void; disabled?: boolean }) {
  const { open, setOpen, toggle, menu, list } = useMenu({ width: 320 })
  if (!machines.length) return null
  const here = THIS_MACHINE.replace(/^This/, 'this')
  const picked = machines.find((m) => m.id === value)
  const item = (id: string | null, title: string, line: string) => (
    <button key={id ?? ''} type="button" role="menuitemradio" aria-checked={value === id} onClick={() => (onChange(id), setOpen(false))}
      data-testid="chat-on-machine" data-machine={id ?? 'local'} title={line || undefined}
      className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover">
      <Check className={cn('size-3.5 flex-none', value === id ? 'text-text' : 'invisible')} aria-hidden />
      <span className="flex-none text-[13px] text-text">{title}</span>
      {line && <span className="min-w-0 flex-1 truncate text-right text-xs text-muted">{line}</span>}
    </button>
  )
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5 text-[12px] text-muted" data-testid="chat-on">
      <div {...menu} className="-ml-1 flex min-w-0 max-w-full">
        {open && (
          <div {...list} role="menu" className="rounded-lg border border-border-strong bg-surface-raised p-1 shadow-[var(--shadow-raised)]" data-testid="chat-on-menu">
            {item(null, THIS_MACHINE, '')}
            {machines.map((m) => item(m.id, m.name, m.reachable ? '' : 'not reachable'))}
          </div>
        )}
        <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={toggle} disabled={disabled} data-testid="chat-on-button"
          className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
          <span className="truncate" data-testid="chat-on-value">Runs on {picked ? picked.name : here}</span>
          <ChevronDown className="size-3 flex-none" aria-hidden />
        </button>
      </div>
      {picked && <span className="px-0" data-testid="chat-on-note">{picked.name} reads each repository as it is on GitHub, not {here}’s copy.</span>}
    </div>
  )
}

export function NewChat({ onClose, onStarted }: { onClose: () => void; onStarted: (chat: RepoChat) => void }) {
  // No repository is picked for the person: a chat may start before they know which one it is about (flow#7).
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { targets, set, take, add } = useTargets(MAX_CHAT_REPOS, () => setError(TOO_MANY))
  // Where it runs: this computer, unless the person picks one of their other machines.
  const [known] = useMachines()
  const machines = useMemo(() => otherMachines(known), [known])
  const [machine, setMachine] = useState<string | null>(null)
  useEscape(onClose)
  useEffect(() => setError(null), [targets, machine])

  const chosen = targets.filter((t) => t.repo || t.pull)
  const clones = cloned(targets)
  const takenBy = (t: Target) => new Set(targets.filter((x) => x !== t && x.repo).map((x) => x.repo!.key))

  const start = async () => {
    if (busy) return
    const cant = cantGo(chosen, machine)
    if (cant) return setError(cant)
    setBusy(true)
    setError(null)
    const r = await flow().repoChats.create(targetsRequest(chosen, Boolean(machine)), machine)
    setBusy(false)
    if (!r.ok || !r.value) return setError(couldnt('start the chat', r.error))
    onStarted(r.value)
  }
  useCmdEnter(() => void start())

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="New chat" data-testid="new-chat"
        className="flex max-h-[calc(100vh-48px)] w-[520px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">New chat</h1>
          <p className="m-0 text-[12px] text-muted">Talk it through first. Pick a repository and the branch to read, or paste a pull request’s link. You can also start without one and add it when you need it. Flow changes nothing.</p>
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="text-[12px] font-medium text-text">{targets.length > 1 ? 'Repositories' : 'Repository'} <span className="font-normal text-muted">optional</span></div>
          {targets.map((t, i) => (
            <TargetRow key={t.key} t={t} n={i + 1} onChange={(x) => set(t.key, x)} onLink={(l) => take(l, t.key)} onRemove={() => set(t.key, null)} taken={takenBy(t)} disabled={busy} machine={machine}
              testid={i ? 'extra-repo' : 'chat-repo'} branchTestid={i ? `chat-branch-${i + 1}` : 'chat-branch'} />
          ))}
          {chosen.length > 0 && targets.length < MAX_CHAT_REPOS && (
            <div>
              <Button variant="ghost" size="sm" className="-ml-2 h-7 gap-1.5 px-2 text-[12px] font-normal text-muted hover:text-text" disabled={busy} onClick={add} data-testid="add-repo">
                <Plus className="size-3.5" aria-hidden />Add another repository
              </Button>
            </div>
          )}
        </div>
        <ChatOn machines={machines} value={machine} onChange={setMachine} disabled={busy} />
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="flex items-center gap-2">
          {/* Whether another machine has a repository already is that machine's to know: nothing is said of clones. */}
          <Clones of={machine ? [] : clones} testid="chat-clones" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={busy} loading={busy} onClick={() => void start()} kbd="⌘↵" data-testid="chat-start">Start chat</Button>
        </div>
      </div>
    </div>
  )
}

/** Add a repository to a chat that has fewer than three: Flow reads its code from the next answer on (flow#7). */
export function AddChatRepo({ chat, onClose, onAdded }: { chat: RepoChat; onClose: () => void; onAdded: (chat: RepoChat) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { targets: [t], set, take } = useTargets(1, () => {})
  useEscape(onClose)
  const taken = useMemo(() => new Set(chat.repos.map((r) => (r.github ?? r.repo ?? '').toLowerCase())), [chat.repos])
  const add = async () => {
    if (!(t.repo || t.pull) || busy) return
    const cant = cantGo([t], chat.machine)
    if (cant) return setError(cant)
    setBusy(true)
    setError(null)
    const r = await flow().repoChats.addRepos(chat.id, targetsRequest([t], Boolean(chat.machine)))
    setBusy(false)
    if (!r.ok || !r.value) return setError(couldnt('add the repository', r.error))
    onAdded(r.value)
  }
  useCmdEnter(() => void add())
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Add a repository" data-testid="chat-add-repo"
        className="flex max-h-[calc(100vh-48px)] w-[520px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">Add a repository</h1>
          <p className="m-0 text-[12px] text-muted">Pick a repository and the branch to read, or paste a pull request’s link. Flow reads it from its next answer on, and changes nothing.</p>
        </div>
        <TargetRow key={t.key} t={t} n={1} onChange={(x) => set(t.key, x)} onLink={(l) => take(l, t.key)} onRemove={t.pull ? () => set(t.key, null) : undefined} taken={taken} disabled={busy} machine={chat.machine}
          preselect={!chat.repos.length} testid="chat-add-repo-pick" branchTestid="chat-add-branch" />
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="flex items-center gap-2">
          <Clones of={chat.machine ? [] : cloned([t])} testid="chat-add-clones" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={!(t.repo || t.pull) || busy} loading={busy} onClick={() => void add()} kbd="⌘↵" data-testid="chat-add-repo-save">Add</Button>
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
  const ref = first ? first.github ?? first.repo ?? '' : refOf(pick.repo)
  const { list: branches, reading } = useBranches(ref)
  // A chat that read a branch of its first repository builds on it: that branch is the base, the default one pick away.
  // One that read a pull request builds where its change can go: into the pull request while it is open and in this
  // repository, else on the branch it goes into (lib/flowbranches.py build_base), as GitHub has it now.
  const fresh = usePull(first?.pr?.url ?? null).found
  const pr = first?.pr ? fresh?.pr ?? first.pr : null
  const read = pr ? pr.build?.base ?? null : first?.branch ?? null
  // Picked by the person: it stays whatever GitHub says of the pull request meanwhile.
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => setPicked(null), [ref])
  const base = picked ?? read
  const [branchQuery, setBranchQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const baseName = base ?? branches?.default ?? pick.repo?.defaultBranch ?? null
  // The branch the chat read is offered even when GitHub's list lacks it (a branch on this Mac only).
  const tag = pr ? `#${pr.number}` : 'this chat read it'
  const ofBase = useMemo(() => branchSections(branches, branchQuery, reading, read ? { name: read, tag } : null), [branches, branchQuery, reading, read, tag])
  // The other repositories start from the branch the chat read of each, if any (the engine does it).
  const othersRead = chat.repos.slice(1).filter((r) => r.branch || r.pr)

  const ready = !drafting && Boolean(title.trim()) && (!needsRepo || Boolean(pick.repo)) && !adding
  const start = async () => {
    if (!ready) return
    if (needsRepo && pick.repo) {
      const names = chat.machine ? onlyHere([pick.repo]) : []
      if (names.length) return setError(onlyHereLine(names, chat.machine!, THIS_MACHINE))
      setAdding(true)
      const r = await flow().repoChats.addRepos(chat.id, chatRepoRequest([pick.repo], Boolean(chat.machine)))
      setAdding(false)
      if (!r.ok) return setError(couldnt('add the repository', r.error))
    }
    onStart({ title: title.trim(), notes: notes.trim(), ...(base && (read || base !== branches?.default) ? { base } : {}) })
  }
  useCmdEnter(() => void start())
  // Whether it goes into the pull request the chat read is the base branch's to say, below.
  const where = chat.repos.map((r) => (r.pr ? repoLabel(r) : repoChipLabel(r))).join(', ')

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
            <RepoField s={pick} value={pick.repo} onPick={pick.setRepo} taken={noneTaken} testid="build-repo-pick" />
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
            <Picker label="Base branch" testid="build-base" placeholder="Search branches" disabled={!ref}
              value={baseName && <><GitBranch className="size-3.5 flex-none text-muted" /><span className="truncate" data-testid="build-base-value">{baseName}</span></>}
              query={branchQuery} onQuery={setBranchQuery} sections={ofBase} onPick={setPicked} loading={reading} empty="No branches match" />
          </div>
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={!ready} loading={adding} onClick={() => void start()} kbd="⌘↵" data-testid="build-start"><Hammer />Start building</Button>
        </div>
        {(read || pr || othersRead.length > 0) && (
          <p className="-mt-2 m-0 text-[12px] text-muted" data-testid="build-base-note">
            {pr ? prBuildNote(pr, baseName) : read && (baseName === read
              ? `This chat read ${read}, so the change starts from it and its pull request goes into it. Pick ${branches?.default ?? 'the default branch'} to start from the default branch instead.`
              : `This chat read ${read}; the change starts from ${baseName ?? 'the default branch'} instead.`)}
            {othersRead.map((r) => r.pr ? ` ${repoLabel(r)} starts from ${r.pr.build?.base ?? 'its default branch'}.` : ` ${repoLabel(r)} starts from ${r.branch}, the branch this chat read of it.`).join('')}
          </p>
        )}
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
      </div>
    </div>
  )
}
