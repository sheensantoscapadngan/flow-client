// The Chat page's two small dialogs (design.md section 37). New chat: the repositories to talk about, one to three,
// each at a branch or a pull request (its link pasted anywhere in the dialog), with the same picker New change uses
// (the one used last comes first), and, for someone with other machines, which one the chat runs on (this computer
// unless they pick another). Build this: one or more of the changes the chat settled on, each with its title and
// notes, editable, and a base branch for each repository; Start hands them to the page, which makes each card the way
// New change does.
import { Check, ChevronDown, GitBranch, GitPullRequest, Hammer, LoaderCircle, Plus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatBranchPick, chatLink, chatRepoRequest, linkedBranch, MAX_CHAT_REPOS, onlyHere, onlyHereLine, prBuildNote, repoChipLabel, repoLabel, unpickedBranch, type ChatLink, type ChatRepo, type RepoChat } from '../../../shared/chats'
import { OLD_CHANGE, repoKey, type ChatChange, type ChatStart } from '../../../shared/chatchanges'
import { otherMachines, type TermMachine } from '../../../shared/terminal'
import { couldnt } from '../../../shared/errors'
import { firstRepo, refOf, reposOf } from '../../../shared/picks'
import type { Repo } from '../../../shared/repos'
import { flow } from '../api'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { keepTab, useSheetFocus } from '../ui/sheet-focus'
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
export function useRepoSearch(preselect: boolean) {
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
export function RepoField({ s, value, taken, testid, label = 'Repository', onPick, onLink, disabled, onClose }: {
  s: ReturnType<typeof useRepoSearch>
  value: Repo | null
  taken: Set<string>
  testid: string
  label?: string
  onPick: (r: Repo) => void
  onLink?: (l: ChatLink) => void
  disabled?: boolean
  onClose?: () => void
}) {
  const link = onLink ? chatLink(s.query) : null
  const sections = useMemo(() => repoSections(s.search, s.query, s.home, { taken, reading: s.searching }), [s.search, s.query, s.home, s.searching, taken])
  const named: PickerSection[] = link ? [{ title: link.pr ? 'Pull request' : 'Branch', items: [{ key: 'link', icon: link.pr ? <GitPullRequest /> : <GitBranch />,
    label: link.pr ? `${link.repo} #${link.pr}` : `${link.repo} · ${link.branch}` }] }] : []
  return (
    <Picker label={label} testid={testid} placeholder={onLink ? 'Repository, or a pull request’s link' : 'Search repositories or paste a GitHub link'} className="min-w-0 flex-1"
      value={value && <RepoValue repo={value} testid={`${testid}-value`} />} disabled={disabled} onClose={onClose}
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
export function ChatOn({ machines, value, onChange, disabled }: { machines: TermMachine[]; value: string | null; onChange: (m: string | null) => void; disabled?: boolean }) {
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

/** One change as the sheet holds it: its words, editable, and the chat's repositories it covers (none named: all). */
interface SheetItem {
  id: string
  title: string
  notes: string
  repos: string[]
  waits: string | null
}
const sheetItem = (c: ChatChange): SheetItem => ({ id: c.id, title: c.title, notes: c.notes, repos: c.repos, waits: c.waits?.words ?? null })

/**
 * The base branch of one repository in the sheet: the branch the chat read there (or where a change from its pull
 * request goes, as GitHub has it now), else its default, until the person picks another. The pick is the
 * repository's, so it holds for every change in the sheet that covers it.
 */
function useBase(repo: ChatRepo | null, ref: string, fallback: string | null = null) {
  const { list: branches, reading } = useBranches(ref)
  // A chat that read a branch builds on it: that branch is the base, the default one pick away. One that read a pull
  // request builds where its change can go: into the pull request while it is open and in this repository, else on
  // the branch it goes into (lib/flowbranches.py build_base).
  const fresh = usePull(repo?.pr?.url ?? null).found
  const pr = repo?.pr ? fresh?.pr ?? repo.pr : null
  const read = pr ? pr.build?.base ?? null : repo?.branch ?? null
  // Picked by the person: it stays whatever GitHub says of the pull request meanwhile.
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => setPicked(null), [ref])
  const [query, setQuery] = useState('')
  const base = picked ?? read
  const name = base ?? branches?.default ?? fallback
  // The branch the chat read is offered even when GitHub's list lacks it (a branch on this Mac only).
  const tag = pr ? `#${pr.number}` : 'this chat read it'
  const sections = useMemo(() => branchSections(branches, query, reading, read ? { name: read, tag } : null), [branches, query, reading, read, tag])
  // What the request names: a pick, or the branch the chat read. The default branch needs no naming.
  const send = base && (read || base !== branches?.default) ? base : null
  return { repo, ref, branches, reading, pr, read, setPicked, query, setQuery, name, sections, send }
}
type Base = ReturnType<typeof useBase>

/** One repository's base branch picker. */
function BasePicker({ b, testid, className }: { b: Base; testid: string; className?: string }) {
  return (
    <Picker label={b.repo ? `Base branch of ${repoLabel(b.repo)}` : 'Base branch'} testid={testid} placeholder="Search branches" disabled={!b.ref} className={className}
      value={b.name && <><GitBranch className="size-3.5 flex-none text-muted" /><span className="truncate" data-testid={`${testid}-value`}>{b.name}</span></>}
      query={b.query} onQuery={b.setQuery} sections={b.sections} onPick={b.setPicked} loading={b.reading} empty="No branches match" />
  )
}

/** Where the change starts and why, said under the pickers; `alone`: the sheet has one repository. */
function baseNote(b: Base, alone: boolean, many: boolean): string | null {
  const of = alone || !b.repo ? '' : repoLabel(b.repo)
  if (b.pr) return (of ? `${of}: ` : '') + prBuildNote(b.pr, b.name)
  if (!b.read) return null
  // Beside other repositories, one short line each.
  if (of) return b.name === b.read ? `${of} starts from ${b.read}, the branch this chat read of it.` : `${of} starts from ${b.name ?? 'its default branch'}, not ${b.read}, the branch this chat read of it.`
  const what = many ? 'each change starts' : 'the change starts'
  return b.name === b.read
    ? `This chat read ${b.read}, so ${what} from it and its pull request goes into it. Pick ${b.branches?.default ?? 'the default branch'} to start from the default branch instead.`
    : `This chat read ${b.read}; ${what} from ${b.name ?? 'the default branch'} instead.`
}

/**
 * Build this: one or more of the chat's changes, each with its title and notes as the chat settled them, editable,
 * the repositories it covers, and one base branch for each repository the sheet's changes cover. A change can be left
 * out before starting; it stays in the chat. With no changes given (Build this at the top), Flow says what the button
 * offers: the ready changes, else the waiting ones, else the ones set aside, else its draft from the conversation,
 * written now; or that everything the chat settled has started, with links to the cards. Start hands what the sheet
 * holds to the page, which starts every change in one request.
 *
 * Asked for while Flow is still answering (`waiting`), it is open at once and says that what to build is written
 * when the answer ends; Cancel closes it. A draft Flow could not write leaves a title and notes to fill in by hand,
 * started as words of the person's own. A long sheet scrolls inside itself: Start and Cancel stay in view.
 */
export function BuildSheet({ chat, changes, waiting = false, onClose, onStart, onOpenCard }: {
  chat: RepoChat
  /** The changes to start, as the chat lists them; null: what Build this at the top offers, asked of Flow now. */
  changes: ChatChange[] | null
  /** Flow is answering in the chat: what the button offers is asked once the answer has ended. */
  waiting?: boolean
  onClose: () => void
  onStart: (start: ChatStart) => void
  onOpenCard: (task: string) => void
}) {
  const [items, setItems] = useState<SheetItem[] | null>(() => changes?.map(sheetItem) ?? null)
  // Everything the chat settled has started: its cards, and nothing to start.
  const [started, setStarted] = useState<{ task: string; title: string }[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)
  const self = useRef<HTMLDivElement>(null)
  useSheetFocus(self)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (changes) return void field.current?.focus()
    if (waiting) return
    let live = true
    void flow().repoChats.brief(chat.id).then((r) => {
      if (!live) return
      if (!r.ok || !r.value) {
        // Flow could not write it: the person writes it, as words of their own (the request an older Flow takes).
        setItems([{ id: OLD_CHANGE, title: '', notes: '', repos: [], waits: null }])
        setError(`${couldnt('write what to build', r.error)} Write it here yourself.`)
      } else {
        if (r.value.allStarted || !r.value.changes.length) setStarted(r.value.cards)
        setItems(r.value.changes.map(sheetItem))
      }
      requestAnimationFrame(() => field.current?.focus())
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id, waiting])
  const drafting = items === null
  // A Flow that keeps one proposal and no list, or words written by hand: one request with a title, notes and the
  // first repository's base, which is all it can carry.
  const legacy = chat.changes === null || Boolean(items?.some((i) => i.id === OLD_CHANGE))
  const many = (items?.length ?? 0) > 1
  const edit = (id: string, patch: Partial<SheetItem>) => setItems((list) => list && list.map((i) => (i.id === id ? { ...i, ...patch } : i)))

  // A chat with no repository yet (flow#7): Build this asks where to build, once, and adds it to the chat first.
  const needsRepo = !chat.repos.length
  const pick = useRepoSearch(needsRepo)
  const noneTaken = useMemo(() => new Set<string>(), [])
  // The repositories the sheet's changes cover, and each one's base branch (a chat has at most three).
  const keys = chat.repos.map(repoKey)
  const covers = (i: SheetItem, key: string) => !i.repos.length || i.repos.includes(key)
  const covered = (n: number) => (items?.length ? items.some((i) => covers(i, keys[n])) : n === 0)
  const slot = (n: number): [ChatRepo | null, string] => (chat.repos[n] && covered(n) && !(legacy && n > 0) ? [chat.repos[n], chat.repos[n].github ?? chat.repos[n].repo ?? ''] : [null, ''])
  const b0 = useBase(...(needsRepo ? [null, refOf(pick.repo)] as [null, string] : slot(0)), pick.repo?.defaultBranch ?? null)
  const b1 = useBase(...slot(1))
  const b2 = useBase(...slot(2))
  const bases = needsRepo ? [b0] : [b0, b1, b2].filter((b) => b.repo)
  const [adding, setAdding] = useState(false)

  const ready = !drafting && !started && items.length > 0 && items.every((i) => i.title.trim()) && (!needsRepo || Boolean(pick.repo)) && !adding
  const start = async () => {
    if (!ready) return
    let first: string | null = null
    if (needsRepo && pick.repo) {
      const names = chat.machine ? onlyHere([pick.repo]) : []
      if (names.length) return setError(onlyHereLine(names, chat.machine!, THIS_MACHINE))
      setAdding(true)
      const r = await flow().repoChats.addRepos(chat.id, chatRepoRequest([pick.repo], Boolean(chat.machine)))
      setAdding(false)
      if (!r.ok) return setError(couldnt('add the repository', r.error))
      first = r.value?.repos[0] ? repoKey(r.value.repos[0]) : null
    }
    const picked = Object.fromEntries(bases.flatMap((b) => {
      const key = b.repo ? repoKey(b.repo) : first
      return key && b.send ? [[key, b.send]] : []
    }))
    onStart({
      changes: items.map((i) => {
        const repos = first ? [first] : i.repos
        return { id: i.id, title: i.title.trim(), notes: i.notes.trim() || i.title.trim(), ...(repos.length ? { repos } : {}) }
      }),
      bases: picked,
      // An older Flow takes one base, the first repository's.
      ...(bases[0] === b0 && b0.send ? { base: b0.send } : {})
    })
  }
  useCmdEnter(() => void start())
  // Whether it goes into the pull request the chat read is the base branch's to say, below.
  const where = chat.repos.filter((_r, n) => covered(n)).map((r) => (r.pr ? repoLabel(r) : repoChipLabel(r))).join(', ')
  const notes = [...bases.map((b) => baseNote(b, bases.length === 1, many)),
    // The other repositories of a request that names one base start from what the chat read of each (the engine's).
    ...(legacy ? chat.repos.slice(1).filter((r) => r.branch || r.pr).map((r) => (r.pr ? `${repoLabel(r)} starts from ${r.pr.build?.base ?? 'its default branch'}.` : `${repoLabel(r)} starts from ${r.branch}, the branch this chat read of it.`)) : [])
  ].filter(Boolean)
  // The repositories one change covers, corrected in place: at least one stays.
  const toggle = (i: SheetItem, key: string) => {
    const now = i.repos.length ? i.repos : keys
    const next = keys.filter((k) => (k === key ? !now.includes(k) : now.includes(k)))
    if (next.length) edit(i.id, { repos: next })
  }
  const reposOf = (i: SheetItem) => chat.repos.length > 1 && !legacy && (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="build-repos">
      <span className="text-[12px] font-medium text-text">Repositories</span>
      {chat.repos.map((r) => {
        const on = covers(i, repoKey(r))
        return (
          <button key={repoKey(r)} type="button" aria-pressed={on} onClick={() => toggle(i, repoKey(r))} data-testid="build-repo-toggle" data-repo={repoKey(r)}
            title={on ? `This change covers ${repoLabel(r)}` : `This change leaves ${repoLabel(r)} alone`}
            className={cn('inline-flex h-6 min-w-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60',
              on ? 'border-border-strong text-text' : 'border-dashed border-border text-muted')}>
            <Check className={cn('size-3 flex-none', !on && 'invisible')} aria-hidden /><span className="truncate">{repoLabel(r)}</span>
          </button>
        )
      })}
    </div>
  )

  // With everything started, the changes whose cards are still being made, as the chat says now.
  const starting = started ? (chat.changes ?? []).filter((c) => c.state === 'starting') : []
  const head = started ? 'Build this' : many ? `Build ${items!.length} changes` : 'Build this'
  const sub = started ? null
    : many ? `Each becomes its own change${needsRepo || !where ? '' : ` in ${where}`}. Each plan covers its own part and starts from everything said in this chat.`
      : `${needsRepo || !where ? 'A new change.' : `A new change in ${where}.`} Its plan starts from everything said in this chat.`

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={self} role="dialog" aria-modal="true" aria-label="Build this" data-testid="build-sheet" tabIndex={-1} onKeyDown={keepTab}
        className="flex max-h-[calc(100vh-48px)] w-[560px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-hidden rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)] outline-none">
        <div className="flex flex-none flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold" data-testid="build-heading">{head}</h1>
          {sub && <p className="m-0 text-[12px] text-muted">{sub}</p>}
        </div>
        {/* What the sheet holds scrolls here, however many changes: the buttons below stay in view. */}
        <div className="-mx-5 -my-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-1" data-testid="build-body">
        {started ? (
          <div className="flex min-w-0 flex-col gap-2" data-testid="build-all-started">
            <p className="m-0 text-[13px] leading-5 text-text">Everything this chat settled {starting.length ? 'is starting or has started' : 'has started'}. Say what else to build in the chat, and Flow writes it up.</p>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {/* A change whose card is still being made has no card to link to yet: it is named all the same. */}
              {starting.map((c) => (
                <li key={c.id} className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-[13px]" data-testid="build-starting-change">
                  <LoaderCircle className="size-3.5 flex-none animate-spin text-muted motion-reduce:animate-none" aria-hidden /><span className="min-w-0 truncate"><span className="text-muted">Starting: </span><span className="font-medium text-text">{c.title}</span></span>
                </li>
              ))}
              {started.map((c) => (
                <li key={c.task} className="min-w-0">
                  <button type="button" onClick={() => onOpenCard(c.task)} title="Open the change in Build" data-testid="build-started-card"
                    className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
                    <Hammer className="size-3.5 flex-none text-muted" aria-hidden /><span className="min-w-0 truncate"><span className="text-muted">Building: </span><span className="font-medium text-text">{c.title}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <>
            {needsRepo && (
              <div className="flex min-w-0 flex-col gap-1.5" data-testid="build-repo">
                <span className="text-[12px] font-medium text-text">Repository <span className="font-normal text-muted">where to build {many ? 'them' : 'it'}</span></span>
                <RepoField s={pick} value={pick.repo} onPick={pick.setRepo} taken={noneTaken} testid="build-repo-pick" />
              </div>
            )}
            {drafting && waiting ? (
              <div className="flex min-h-[180px] items-center justify-center rounded-md border border-border bg-surface px-4 text-center text-[13px] leading-5 text-muted" data-testid="build-waiting" role="status">
                Flow is still answering. It writes what to build when its answer ends.
              </div>
            ) : drafting ? (
              <div className="flex min-h-[180px] items-center justify-center rounded-md border border-border bg-surface px-4 text-[13px] text-muted" data-testid="build-drafting">
                <Shimmer>Writing what to build from the chat…</Shimmer>
              </div>
            ) : many ? items.map((i, n) => (
              <div key={i.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3" data-testid="build-change" data-change={i.id}>
                <div className="flex min-w-0 items-center gap-1.5">
                  <input type="text" ref={n ? undefined : field} value={i.title} onChange={(e) => edit(i.id, { title: e.target.value })} maxLength={120} aria-label={`Title of change ${n + 1}`}
                    className="h-8 min-w-0 flex-1 rounded-md px-2.5 text-[13px] font-medium" data-testid="build-title" />
                  <Button variant="ghost" size="sm" className="w-8 flex-none px-0" aria-label={`Leave change ${n + 1} out`} title="Leave it out. It stays in the chat."
                    onClick={() => setItems((list) => list && list.filter((x) => x.id !== i.id))} data-testid="build-remove"><X /></Button>
                </div>
                {i.waits && <p className="m-0 text-[12px] text-muted" data-testid="build-waits">{i.waits}. You can start it now all the same.</p>}
                <textarea value={i.notes} onChange={(e) => edit(i.id, { notes: e.target.value })} rows={4} aria-label={`Notes of change ${n + 1}`}
                  className="field min-h-[84px] resize-y rounded-md px-2.5 py-2 text-[13px] leading-5" data-testid="build-notes" />
                {reposOf(i)}
              </div>
            )) : items.map((i) => (
              <div key={i.id} className="contents" data-testid="build-change" data-change={i.id}>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-text">Title</span>
                  <input type="text" ref={field} value={i.title} onChange={(e) => edit(i.id, { title: e.target.value })} maxLength={120} className="h-8 rounded-md px-2.5 text-[13px]" data-testid="build-title" />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-[12px] font-medium text-text">Notes <span className="font-normal text-muted">what to build, why, and what to leave alone</span></span>
                  <textarea value={i.notes} onChange={(e) => edit(i.id, { notes: e.target.value })} rows={8}
                    className="field min-h-[140px] resize-y rounded-md px-2.5 py-2 text-[13px] leading-5" data-testid="build-notes" />
                </label>
                {i.waits && <p className="-mt-2 m-0 text-[12px] text-muted" data-testid="build-waits">{i.waits}. You can start it now all the same.</p>}
                {reposOf(i)}
              </div>
            ))}
            {bases.length > 1 && (
              <div className="flex min-w-0 flex-col gap-1.5" data-testid="build-bases">
                <div className="text-[12px] font-medium text-text">Base branches</div>
                {bases.map((b, n) => (
                  <div key={b.ref} className="flex min-w-0 items-center gap-2" data-testid="build-base-row" data-repo={b.repo ? repoKey(b.repo) : ''}>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{b.repo ? repoLabel(b.repo) : ''}</span>
                    <BasePicker b={b} testid={n ? `build-base-${n + 1}` : 'build-base'} className="w-[200px] flex-none" />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        </div>
        <div className="flex min-w-0 flex-none items-end gap-3" data-testid="build-foot">
          {!started && bases.length === 1 && (
            <div className="w-[200px] flex-none">
              <div className="mb-1.5 text-[12px] font-medium text-text">Base branch</div>
              <BasePicker b={bases[0]} testid="build-base" />
            </div>
          )}
          <span className="flex-1" />
          <Button variant="ghost" onClick={onClose} data-testid="build-cancel">{started ? 'Close' : 'Cancel'}</Button>
          {!started && <Button variant="default" disabled={!ready} loading={adding} onClick={() => void start()} kbd="⌘↵" data-testid="build-start"><Hammer />{many ? `Start ${items!.length} changes` : 'Start building'}</Button>}
        </div>
        {!started && notes.length > 0 && (
          <p className="-mt-2 m-0 flex-none text-[12px] text-muted" data-testid="build-base-note">
            {notes.length > 1 ? notes.map((n) => <span key={n} className="block">{n}</span>) : notes[0]}
          </p>
        )}
        {error && <p className="m-0 flex-none text-[12px] text-failed" data-testid="build-error" role="alert">{error}</p>}
      </div>
    </div>
  )
}
