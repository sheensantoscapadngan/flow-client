// A repository chat reading a chosen branch (design.md section 37, "Another branch"): the picker beside a repository
// in New chat and Add a repository, and the small dialog a header chip opens to read another branch later. The list
// is the engine's (GET /api/chats/branches: the checkout's own branches and origin's, the default first, then the
// newest); a branch name nobody listed can be typed and picked, and the engine checks it is there. An engine that
// cannot read a chosen branch answers null, and no picker shows.
import { GitBranch } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { branchChoices, chatBranchPick, repoLabel, unpickedBranch, type ChatBranches, type ChatRepo, type RepoChat } from '../../../shared/chats'
import { couldnt } from '../../../shared/errors'
import { flow, timeAgo } from '../api'
import { Button } from '../ui/button'
import { useEscape } from '../ui/escape'
import { mod } from '../os'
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
export function ChatBranchPicker({ list, value, onChange, testid, className, disabled }: {
  list: ChatBranches | null | undefined
  value: string | null
  onChange: (branch: string | null) => void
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
    if (typed) out.push({ title: 'Another branch', items: [{ key: typed, icon: <GitBranch />, label: `Read ${typed}`, detail: 'Flow checks it is on GitHub' }] })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, query])
  return (
    <Picker label="Branch" testid={testid} placeholder="Search branches" className={className} listClassName="left-auto w-[320px] max-w-[calc(100vw-48px)]"
      disabled={disabled || list === undefined}
      value={shown && (
        <>
          <GitBranch className="size-3.5 flex-none text-muted" aria-hidden />
          <span className="truncate" data-testid={`${testid}-value`}>{shown}</span>
          {!value && tag(shown) && <span className="flex-none text-[11px] text-muted" data-testid={`${testid}-tag`}>{tag(shown)}</span>}
        </>
      )}
      query={query} onQuery={setQuery} sections={sections} loading={list === undefined} empty="No branches match"
      onPick={(name) => onChange(name === unpicked ? null : chatBranchPick(loaded, name))} />
  )
}

/** A header chip's dialog: which branch the chat reads of `repo` from its next answer on. */
export function ChatBranchSheet({ chat, repo, onClose, onSaved }: { chat: RepoChat; repo: ChatRepo; onClose: () => void; onSaved: (chat: RepoChat) => void }) {
  const ref = repo.github ?? repo.repo
  const list = useChatBranches(repo.repo ?? repo.github)
  const [branch, setBranch] = useState<string | null>(repo.branch)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEscape(onClose)
  const save = async () => {
    if (busy) return
    if (branch === repo.branch) return onClose()
    setBusy(true)
    setError(null)
    const r = await flow().repoChats.setBranch(chat.id, { ...(repo.repo ? { repo: repo.repo } : { github: repo.github ?? '' }), ...(branch ? { branch } : {}) })
    setBusy(false)
    if (!r.ok || !r.value) return setError(couldnt('read that branch', r.error))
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
      <div role="dialog" aria-modal="true" aria-label="Branch to read" data-testid="chat-branch-sheet"
        className="flex w-[440px] max-w-[calc(100vw-32px)] flex-col gap-4 overflow-visible rounded-xl border border-border-strong bg-surface-raised p-5 shadow-[var(--shadow-raised)]">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-[15px] font-semibold">Branch to read</h1>
          <p className="m-0 text-[12px] text-muted">
            Flow reads {repoLabel(repo)} at this branch from its next answer on, from a copy of its own. Your checkout stays as it is.
          </p>
        </div>
        {list === null ? (
          <p className="m-0 text-[12px] text-muted">This Flow can't read another branch yet. Update Flow.</p>
        ) : (
          <ChatBranchPicker list={list} value={branch} onChange={setBranch} testid="chat-branch-pick" />
        )}
        {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="default" disabled={busy || !list || !ref} loading={busy} onClick={() => void save()} kbd="⌘↵" data-testid="chat-branch-save">Read this branch</Button>
        </div>
      </div>
    </div>
  )
}
