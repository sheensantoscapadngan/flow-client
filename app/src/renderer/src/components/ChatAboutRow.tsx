// What a chat not made yet is about, in one line over its box (design.md section 59): a chip for each repository, up to
// three, or none. A click on one picks another in its place, with the list New chat has (NewChat.tsx RepoField: a link
// to a pull request or a branch works there too); its ✕ leaves it out. Someone with other machines also picks which
// one the chat runs on, as New chat's dialog has it.
import { CloudDownload, FolderGit2, GitPullRequest, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { aboutLabel, chatBranchPick, linkedBranch, MAX_CHAT_REPOS, type AboutRepo, type ChatAbout } from '../../../shared/chats'
import { otherMachines } from '../../../shared/terminal'
import type { Repo } from '../../../shared/repos'
import { repoNamed, useChatBranchList } from '../picks'
import { cn } from '../ui/cn'
import { useMachines } from './Machines'
import { ChatOn, RepoField, useRepoSearch } from './NewChat'

const CHIP = 'inline-flex h-6 min-w-0 items-center rounded-full border border-border text-[12px] text-muted'
const RING = 'outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60'
const same = (a: AboutRepo, b: AboutRepo) => (a.github ?? a.path ?? '').toLowerCase() === (b.github ?? b.path ?? '').toLowerCase()
export const ofRepo = (r: Repo): AboutRepo => ({ name: r.name, path: r.path, github: r.github, branch: null, pr: null })

/** `onDone`: the person is done picking, and the box takes the keyboard back. */
export function ChatAboutRow({ about, onChange, onDone }: { about: ChatAbout; onChange: (about: ChatAbout) => void; onDone: () => void }) {
  /** Which chip another repository is being picked for; past the last one, it joins them. */
  const [picking, setPicking] = useState<number | null>(null)
  const [known] = useMachines()
  const machines = useMemo(() => otherMachines(known), [known])
  const { repos } = about
  const put = (r: AboutRepo, at: number) => onChange({ ...about, repos: [...repos.slice(0, at), r, ...repos.slice(at + 1)].filter((x, i) => i === at || !same(x, r)) })
  return (
    <div className="mb-2 flex min-w-0 flex-col gap-1.5" data-testid="chat-about">
      {picking === null ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-muted">{repos.length ? 'New chat about' : 'New chat'}</span>
          {repos.map((r, i) => (
            <Chip key={i} r={r} machine={about.machine} onPick={() => setPicking(i)} onChange={(r) => put(r, i)}
              onRemove={() => (onChange({ ...about, repos: repos.filter((_, j) => j !== i) }), onDone())} />
          ))}
          {repos.length < MAX_CHAT_REPOS && (
            <button type="button" onClick={() => setPicking(repos.length)} data-testid="chat-about-add" className={cn(CHIP, 'flex-none cursor-pointer gap-1 border-dashed px-2', RING)}>
              <Plus className="size-3 flex-none" aria-hidden />{repos.length ? 'Add' : 'Add a repository'}
            </button>
          )}
        </div>
      ) : (
        <PickRepo taken={repos.filter((_, i) => i !== picking)} onPick={(r) => put(r, picking)} onClose={() => (setPicking(null), onDone())} />
      )}
      <ChatOn machines={machines} value={about.machine} onChange={(machine) => (onChange({ ...about, machine }), onDone())} />
    </div>
  )
}

function Chip({ r, machine, onPick, onChange, onRemove }: { r: AboutRepo; machine: string | null; onPick: () => void; onChange: (r: AboutRepo) => void; onRemove: () => void }) {
  // A pasted branch link may go on into a folder: once the branches are known, the one it means, as New chat has it.
  const { list } = useChatBranchList(r.branch ? (machine ? r.github : r.path ?? r.github) : null, machine)
  useEffect(() => {
    if (!list?.branches.length || !r.branch) return
    const branch = chatBranchPick(list, linkedBranch(r.branch, list))
    if (branch !== r.branch) onChange({ ...r, branch })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, r.branch])
  const Icon = r.pr ? GitPullRequest : r.path || machine ? FolderGit2 : CloudDownload
  return (
    <span className={cn(CHIP, 'max-w-[260px]')} data-testid="chat-about-repo">
      <button type="button" onClick={onPick} title={`${aboutLabel(r)}. Click to pick another repository.`} data-testid="chat-about-pick"
        className={cn('inline-flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-l-full pr-1 pl-2', RING)}>
        <Icon className="size-3 flex-none" aria-hidden />
        <span className="min-w-0 truncate text-text">{aboutLabel(r)}</span>
      </button>
      <button type="button" onClick={onRemove} aria-label={`Leave out ${aboutLabel(r)}`} title="Leave it out" data-testid="chat-about-remove"
        className={cn('inline-flex h-full flex-none cursor-pointer items-center rounded-r-full pr-1.5 pl-0.5', RING)}><X className="size-3" aria-hidden /></button>
    </span>
  )
}

/** The search, in the chips' place while it is open. */
function PickRepo({ taken, onPick, onClose }: { taken: AboutRepo[]; onPick: (r: AboutRepo) => void; onClose: () => void }) {
  const s = useRepoSearch(false)
  const keys = useMemo(() => new Set(taken.flatMap((r) => r.github ?? r.path ?? [])), [taken])
  return (
    <RepoField s={s} value={null} taken={keys} testid="chat-about-search" onClose={onClose} onPick={(r) => onPick(ofRepo(r))}
      onLink={(l) => onPick({ name: l.repo, path: repoNamed(l.repo)?.path ?? null, github: l.repo, branch: l.branch ?? null, pr: l.pr ?? null })} />
  )
}
