// New card's other repositories (design.md section 20): under the card's own repository, "Add another repository"
// adds a row with the same picker (section 14) and a base branch of its own. Every repository shares the card's branch
// name and ticket; the summary line names each worktree. With no extra rows the dialog looks as it always did, plus
// the one quiet button. What the pickers list comes from the one store (renderer/src/picks.ts), as their sections do
// here for every dialog that picks a repository or a base.
import { CloudDownload, FolderGit2, GitBranch, Plus, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { RepoEntry } from '../../../shared/multi'
import { branchRows, listNote, refOf, reposOf } from '../../../shared/picks'
import { githubName, matches, whereRepo, type Branches, type Repo, type RepoSearch } from '../../../shared/repos'
import { useBases, useBranches, useCurrent, useRepos } from '../picks'
import { Button } from '../ui/button'
import { Picker, type PickerItem, type PickerSection } from './Picker'
import { thisMachine } from '../os'

/** A card spans at most this many repositories (lib/flowmulti.py MAX_REPOS). */
export const MAX_REPOS = 5

/** Rows a section shows before "Show all", where a dialog has little room (New change). */
export const REPO_ROWS = 8
const ON_DISK = <FolderGit2 />
const TO_CLONE = <CloudDownload />
const BRANCH = <GitBranch />

/** The repository picker's sections for `q`: from a pasted link, recent, on this Mac, and GitHub's; `taken` (keys
 * other rows have) are left out. `reading`: GitHub is still being asked. `few`: each section shows REPO_ROWS until its
 * "Show all" is asked for (`all`, the sections it was asked for). */
export function repoSections(search: RepoSearch | null, q: string, home: string, { taken = new Set(), reading = false, few }: {
  taken?: Set<string>
  reading?: boolean
  few?: { all: Set<string>; onAll: (title: string) => void }
} = {}): PickerSection[] {
  if (!search) return []
  const row = (r: Repo): PickerItem => ({ key: r.key, icon: r.path ? ON_DISK : TO_CLONE, label: r.name, detail: whereRepo(r, home) })
  const query = q.trim()
  const named = githubName(query)
  const seen = new Set<string>(taken)
  const fresh = (list: Repo[]) => list.filter((r) => !seen.has(r.key) && (seen.add(r.key), true))
  const section = (title: string, list: Repo[], note?: string): PickerSection => ({
    title, items: fresh(list).map(row), note, keep: true,
    ...(few && !few.all.has(title) ? {
      max: REPO_ROWS,
      more: (n: number) => (
        <button type="button" className="cursor-pointer self-start text-[12px] text-muted hover:text-text" data-testid="repo-show-all"
          onMouseDown={(e) => e.preventDefault()} onClick={() => few.onAll(title)}>
          Show all {n}
        </button>
      )
    } : {})
  })
  const sections: PickerSection[] = []
  if (named && (search.resolved || search.resolveError)) sections.push(section('From the link', search.resolved ? [search.resolved] : [], search.resolveError ?? undefined))
  if (!query) sections.push(section('Recent', search.recent))
  sections.push(section(`On ${thisMachine}`, search.local.filter((r) => named || matches(r, query))))
  sections.push(section('GitHub', search.remote, search.error && !search.refreshing ? `GitHub's list isn't available: ${search.error}` : listNote(search, reading, 'your repositories')))
  return sections
}

/** A base picker's sections for `q`: the branches, and the name typed when nobody listed it. `read`: a branch to offer
 * whatever GitHub's list says, tagged (a chat's own). */
export function branchSections(list: Branches | null, q: string, reading: boolean, read?: { name: string; tag: string } | null): PickerSection[] {
  const known = list?.branches ?? []
  const { names, typed } = branchRows(read && !known.includes(read.name) ? [read.name, ...known] : known, q)
  const out: PickerSection[] = [{
    title: 'Branches', gone: 'Not on GitHub now', note: listNote(list, reading, 'the branches'),
    items: names.map((b) => ({ key: b, icon: BRANCH, label: b, trail: b === list?.default ? 'default' : b === read?.name ? read.tag : undefined }))
  }]
  if (typed) out.push({ title: 'Another branch', items: [{ key: typed, icon: BRANCH, label: `Use ${typed}`, detail: 'Flow checks it as the work starts' }] })
  return out
}

/** What a chosen repository's field shows. */
export function RepoValue({ repo, testid = 'repo-value' }: { repo: Repo; testid?: string }) {
  return (
    <>
      {repo.path ? <FolderGit2 className="size-3.5 flex-none text-muted" /> : <CloudDownload className="size-3.5 flex-none text-muted" />}
      <span className="truncate" data-testid={testid}>{repo.name}</span>
      {!repo.path && <span className="flex-none text-[12px] text-muted">Clones when you start</span>}
    </>
  )
}

/**
 * The rows after the card's own repository, and "Add another repository". `taken` are the keys already chosen
 * elsewhere (the card's own repository), so no repository is picked twice.
 */
export function RepoList({ entries, onChange, taken, disabled, max = MAX_REPOS, bases = true, side }: {
  entries: RepoEntry[]
  onChange: (entries: RepoEntry[]) => void
  taken: string[]
  disabled?: boolean
  /** How many repositories in all, the first row's included (a chat takes three). */
  max?: number
  /** Each row picks its base branch (a change); a chat has none, and picks the branch it reads with `side`. */
  bases?: boolean
  /** Beside each row's repository, in place of the base branch: a chat's branch picker (`n` is the row's number). */
  side?: (entry: RepoEntry, onChange: (e: RepoEntry) => void, n: number) => ReactNode
}) {
  const set = (i: number, e: RepoEntry | null) => onChange(e ? entries.map((x, j) => (j === i ? e : x)) : entries.filter((_, j) => j !== i))
  const keys = (except: number) => new Set([...taken, ...entries.filter((_, j) => j !== except).map((x) => x.repo?.key).filter((k): k is string => Boolean(k))])
  const room = taken.length + entries.length < max
  return (
    <div className="flex flex-col gap-2" data-testid="repo-rows">
      {entries.map((e, i) => (
        <RepoRow key={i} n={i + 2} entry={e} taken={keys(i)} disabled={disabled} bases={bases} onChange={(x) => set(i, x)} onRemove={() => set(i, null)}
          side={side && side(e, (x) => set(i, x), i + 2)} />
      ))}
      {room && (
        <div>
          <Button variant="ghost" size="sm" className="-ml-2 h-7 gap-1.5 px-2 text-[12px] font-normal text-muted hover:text-text" disabled={disabled}
            onClick={() => onChange([...entries, { repo: null, base: null }])} data-testid="add-repo">
            <Plus className="size-3.5" aria-hidden />
            Add another repository
          </Button>
        </div>
      )}
    </div>
  )
}

/** One more repository: the same picker and base branch as the card's own, and a way to take it out again. */
function RepoRow({ n, entry, onChange, onRemove, taken, disabled, bases, side }: {
  n: number
  bases: boolean
  side?: ReactNode
  entry: RepoEntry
  onChange: (e: RepoEntry) => void
  onRemove: () => void
  taken: Set<string>
  disabled?: boolean
}) {
  const [query, setQuery] = useState('')
  const { search, home, reading } = useRepos(query)
  useCurrent(entry.repo, search, (repo) => onChange({ ...entry, repo }))
  const sections = useMemo(() => repoSections(search, query, home, { taken, reading }), [search, query, home, taken, reading])
  const [branchQuery, setBranchQuery] = useState('')
  const branches = useBranches(bases ? refOf(entry.repo) : '')
  const ofBase = useMemo(() => branchSections(branches.list, branchQuery, branches.reading), [branches.list, branchQuery, branches.reading])
  const [{ base, note }] = useBases([entry])
  const value: ReactNode = entry.repo && <RepoValue repo={entry.repo} testid="extra-repo-value" />
  return (
    <div className="flex min-w-0 flex-col gap-1">
    <div className="flex min-w-0 items-center gap-2" data-testid="repo-row">
      <Picker label={`Repository ${n}`} testid="extra-repo" placeholder="Search repositories or paste a GitHub link" className="min-w-0 flex-1"
        value={value} query={query} onQuery={setQuery} sections={sections} loading={reading} empty="No repositories match" disabled={disabled}
        onPick={(key) => {
          const r = reposOf(search).find((x) => x.key === key)
          if (r && r.key !== entry.repo?.key) onChange({ repo: r, base: null })
        }} />
      {bases && <Picker label={`Base branch ${n}`} testid="extra-base" placeholder="Search branches" className="w-[180px] flex-none" disabled={disabled || !entry.repo}
        value={base && <><GitBranch className="size-3.5 flex-none text-muted" /><span className="truncate" data-testid="extra-base-value">{base}</span></>}
        query={branchQuery} onQuery={setBranchQuery} sections={ofBase} onPick={(b) => onChange({ ...entry, base: b })}
        loading={branches.reading} empty="No branches match" />}
      {side}
      <Button variant="ghost" size="sm" className="size-8 flex-none p-0 text-muted hover:text-text" aria-label={`Remove repository ${n}`} title="Remove"
        onClick={onRemove} disabled={disabled} data-testid="remove-repo">
        <X className="size-3.5" aria-hidden />
      </Button>
    </div>
    {bases && note && <p className="m-0 text-[12px] text-needs" data-testid="extra-base-note">{note}</p>}
    </div>
  )
}
