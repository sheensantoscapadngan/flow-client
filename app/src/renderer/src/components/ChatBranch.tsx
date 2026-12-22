// A repository chat reading a chosen branch (design.md section 37, "Another branch"): the picker beside a repository
// in New chat and Add a repository, and the small dialog a header chip opens to read another branch later. The list
// is the engine's (GET /api/chats/branches: the checkout's own branches and origin's, the default first, then the
// newest); a branch name nobody listed can be typed and picked, and the engine checks it is there. An engine that
// cannot read a chosen branch answers null, and no picker shows.
import { GitBranch, GitPullRequest } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { branchChoices, chatBranchPick, linkedBranch, repoLabel, unpickedBranch, type ChatBranches, type ChatRepo, type RepoChat } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import { flow, timeAgo } from '../api'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { mod } from '../os'
import { PullField, usePastedLink, type PullRef } from './ChatPull'
import { Picker, type PickerItem, type PickerSection } from './Picker'

/** The branches of `ref` (a GitHub owner/name or a checkout's path): undefined while loading, null where the engine
 * cannot read a chosen branch. A failed list is an empty one with its reason, so the person can still type a name. */
export function useChatBranches(ref: string | null): ChatBranches | null | undefined {
  const [list, setList] = useState<ChatBranches | null | undefined>(undefined)
  useEffect(() => {
    setList(undefined)
    if (!ref) return
    let live = true
    void flow().repoChats.branches(ref).then((r) => {
      if (!live) return
      if (r.ok) setList(r.value ?? null)
      else setList({ default: null, current: null, branches: [], error: r.error ?? "Flow couldn't list the branches" })
    })
    return () => {
      live = false
    }
  }, [ref])
  return list
}

/** Where a branch is and when it last changed, as its row's second line. */
function whereWhen(b: { local: boolean; remote: boolean; at: string | null }): string {
  const where = b.local && !b.remote ? 'on this Mac only' : b.remote && !b.local ? 'on GitHub' : 'here and on GitHub'
  const when = timeAgo(b.at)
  return when ? `${where} · ${when}` : where
}

/**
 * The branch a chat reads of one repository. `value` null is its checkout as it is (on `current`, else the default
 * branch), shown by name with "checked out" or "default". Picking that branch is null again; any other is its name.
 */
export function ChatBranchPicker({ list, value, onChange, onPull, testid, className, disabled }: {
  list: ChatBranches | null | undefined
  value: string | null
  onChange: (branch: string | null) => void
  /** A pull request picked by its number (#42), where the repository is on GitHub. */
  onPull?: (number: number) => void
  testid: string
  className?: string
  disabled?: boolean
}) {
  const [query, setQuery] = useState('')
  const loaded = list ?? null
  const shown = value ?? unpickedBranch(loaded)
  const unpicked = unpickedBranch(loaded)
  const tag = (name: string) => (name === loaded?.default ? 'default' : name === loaded?.current ? 'checked out' : undefined)
  const sections = useMemo<PickerSection[]>(() => {
    const { items, typed } = branchChoices(loaded, query)
    const rows: PickerItem[] = items.map((b) => ({ key: b.name, icon: <GitBranch />, label: b.name, detail: whereWhen(b), trail: tag(b.name) }))
    const out: PickerSection[] = [{ title: 'Branches', items: rows, note: loaded?.error ? `The list may be old: ${loaded.error}` : undefined }]
    const number = onPull && /^#?([1-9]\d{0,8})$/.exec(query.trim())?.[1]
    if (number) out.unshift({ title: 'Pull request', items: [{ key: `#${number}`, icon: <GitPullRequest />, label: `Read #${number}` }] })
    if (typed && !typed.startsWith('#')) out.push({ title: 'Another branch', items: [{ key: typed, icon: <GitBranch />, label: `Read ${typed}`, detail: 'Flow checks it is on GitHub' }] })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, query, Boolean(onPull)])
  return (
    <Picker label="Branch" testid={testid} placeholder={list ? 'Search branches' : 'Branch'} className={className} listClassName="left-auto w-[320px] max-w-[calc(100vw-48px)]"
      disabled={disabled}
      value={shown && (
        <>
          <GitBranch className="size-3.5 flex-none text-muted" aria-hidden />
          <span className="truncate" data-testid={`${testid}-value`}>{shown}</span>
          {!value && tag(shown) && <span className="flex-none text-[11px] text-muted" data-testid={`${testid}-tag`}>{tag(shown)}</span>}
        </>
      )}
      query={query} onQuery={setQuery} sections={sections} loading={list === undefined} empty="No branches match"
      onPick={(name) => (onPull && /^#\d+$/.test(name) ? onPull(Number(name.slice(1))) : onChange(name === unpicked ? null : chatBranchPick(loaded, name)))} />
  )
}

/** A header chip's dialog: which branch or pull request the chat reads of `repo` from its next answer on. */
export function ChatBranchSheet({ chat, repo, onClose, onSaved }: { chat: RepoChat; repo: ChatRepo; onClose: () => void; onSaved: (chat: RepoChat) => void }) {
  const ref = repo.github ?? repo.repo
  const list = useChatBranches(repo.repo ?? repo.github)
  const [branch, setBranch] = useState<string | null>(repo.branch)
  const pullOf = (number: number): PullRef => ({ repo: repo.github ?? '', number, url: `https://github.com/${repo.github}/pull/${number}` })
  const [pull, setPull] = useState<PullRef | null>(repo.pr && { repo: repo.github ?? repo.name, number: repo.pr.number, url: repo.pr.url })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)
  usePastedLink((link) => {
    if (link.repo.toLowerCase() !== repo.github?.toLowerCase()) return setError(`That link is to ${link.repo}. Add it to the chat with Add, beside ${repoLabel(repo)}.`)
    setError(null)
    if (link.pr) return setPull(pullOf(link.pr))
    setPull(null)
    setBranch(linkedBranch(link.branch!, list))
  })
  const save = async () => {
    if (busy) return
    if (pull ? pull.number === repo.pr?.number : !repo.pr && branch === repo.branch) return onClose()
    setBusy(true)
    setError(null)
    const r = await flow().repoChats.setBranch(chat.id, { ...(repo.repo ? { repo: repo.repo } : { github: repo.github ?? '' }), ...(pull ? { pr: pull.number } : branch ? { branch } : {}) })
    setBusy(false)
    if (!r.ok || !r.value) return setError(couldnt(pull ? 'read that pull request' : 'read that branch', r.error))
    onSaved(r.value)
  }
  const run = useRef(save)
  run.current = save
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Enter' && mod(e) && (e.preventDefault(), void run.current())
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // The picker opens at once, ready to type in.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current || list === undefined) return
    opened.current = true
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-testid="chat-branch-pick-button"]')?.focus())
  }, [list])
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="What to read" data-testid="chat-branch-sheet"
        className="flex w-[440px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-visible rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">What to read</h1>
          <p className="m-0 text-[12px] text-muted">
            Pick a branch of {repoLabel(repo)}{chat.prs && repo.github ? ', or paste a pull request’s link' : ''}. Flow reads it from its next answer on, from a copy of its own. Your checkout stays as it is.
          </p>
        </div>
        {list === null ? (
          <p className="m-0 text-[12px] text-muted">This Flow can't read another branch yet. Update Flow.</p>
        ) : (
          pull ? <PullField pull={pull} onRemove={() => setPull(null)} testid="chat-pull-pick" />
            : <ChatBranchPicker list={list} value={branch} onChange={setBranch} testid="chat-branch-pick" onPull={chat.prs && repo.github ? (n) => setPull(pullOf(n)) : undefined} />
        )}
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={busy || list === null || !ref} loading={busy} onClick={() => void save()} kbd="⌘↵" data-testid="chat-branch-save">{pull ? 'Read this pull request' : 'Read this branch'}</Button>
        </div>
      </div>
    </div>
  )
}
