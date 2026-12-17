// New card's other repositories (design.md section 20): under the card's own repository, "Add another repository"
// adds a row with the same picker (section 14) and a base branch of its own. Every repository shares the card's branch
// name and ticket; the summary line names each worktree. With no extra rows the dialog looks as it always did, plus
// the one quiet button.
import { CloudDownload, FolderGit2, GitBranch, Plus, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { RepoEntry } from '../../../shared/multi'
import { githubName, matches, whereRepo, type Branches, type Repo, type RepoSearch } from '../../../shared/repos'
import { flow } from '../api'
import { Button } from '../ui/button'
import { Picker, type PickerItem, type PickerSection } from './Picker'
import { thisMachine } from '../os'

/** A card spans at most this many repositories (lib/flowmulti.py MAX_REPOS). */
export const MAX_REPOS = 5

/** The repository picker's sections for `q`: from a pasted link, recent, on this Mac, and GitHub's; `taken` (keys
 * other rows have) are left out. */
export function repoSections(search: RepoSearch | null, q: string, home: string, taken: Set<string> = new Set()): PickerSection[] {
  if (!search) return []
  const row = (r: Repo): PickerItem => ({ key: r.key, icon: r.path ? <FolderGit2 /> : <CloudDownload />, label: r.name, detail: whereRepo(r, home) })
  const query = q.trim()
  const named = githubName(query)
  const seen = new Set<string>(taken)
  const fresh = (list: Repo[]) => list.filter((r) => !seen.has(r.key) && (seen.add(r.key), true))
  const sections: PickerSection[] = []
  if (named && (search.resolved || search.resolveError)) {
    sections.push({ title: 'From the link', items: search.resolved ? fresh([search.resolved]).map(row) : [], note: search.resolveError ?? undefined })
  }
  if (!query) sections.push({ title: 'Recent', items: fresh(search.recent).map(row) })
  sections.push({ title: `On ${thisMachine}`, items: fresh(search.local.filter((r) => named || matches(r, query))).map(row) })
  sections.push({ title: 'GitHub', items: fresh(search.remote).map(row), note: search.error ? `GitHub's list isn't available: ${search.error}` : undefined })
  return sections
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
      if (r.ok && r.value) {
        setHome(r.value.home)
        setSearch(r.value)
      }
    }, query ? 200 : 0)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query])
  const sections = useMemo(() => repoSections(search, query, home, taken), [search, query, home, taken])
  const all = useMemo(() => (search ? [search.resolved, ...search.recent, ...search.local, ...search.remote].filter((r): r is Repo => Boolean(r)) : []), [search])

  const [branches, setBranches] = useState<Branches | null>(null)
  const [branchQuery, setBranchQuery] = useState('')
  const ref = entry.repo?.github ?? entry.repo?.path ?? ''
  useEffect(() => {
    if (!ref || !bases) return
    let live = true
    setBranches(null)
    flow().branches(ref).then((r) => {
      if (!live) return
      const b = r.ok && r.value ? r.value : { default: entry.repo?.defaultBranch ?? null, branches: entry.repo?.defaultBranch ? [entry.repo.defaultBranch] : [] }
      setBranches(b)
      if (!entry.base) onChange({ ...entry, base: b.default ?? entry.repo?.defaultBranch ?? null })
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref])
  const branchSections = useMemo<PickerSection[]>(() => {
    const q = branchQuery.trim().toLowerCase()
    const list = (branches?.branches ?? []).filter((b) => !q || b.toLowerCase().includes(q)).slice(0, 200)
    return [{ title: 'Branches', items: list.map((b) => ({ key: b, icon: <GitBranch />, label: b, trail: b === branches?.default ? 'default' : undefined })) }]
  }, [branches, branchQuery])

  const base = entry.base ?? branches?.default ?? entry.repo?.defaultBranch ?? null
  const value: ReactNode = entry.repo && <RepoValue repo={entry.repo} testid="extra-repo-value" />
  return (
    <div className="flex min-w-0 items-center gap-2" data-testid="repo-row">
      <Picker label={`Repository ${n}`} testid="extra-repo" placeholder="Search repositories or paste a GitHub link" className="min-w-0 flex-1"
        value={value} query={query} onQuery={setQuery} sections={sections} loading={searching} empty="No repositories match" disabled={disabled}
        onPick={(key) => {
          const r = all.find((x) => x.key === key)
          if (r && r.key !== entry.repo?.key) onChange({ repo: r, base: null })
        }} />
      {bases && <Picker label={`Base branch ${n}`} testid="extra-base" placeholder="Search branches" className="w-[180px] flex-none" disabled={disabled || !entry.repo}
        value={base && <><GitBranch className="size-3.5 flex-none text-muted" /><span className="truncate" data-testid="extra-base-value">{base}</span></>}
        query={branchQuery} onQuery={setBranchQuery} sections={branchSections} onPick={(b) => onChange({ ...entry, base: b })}
        loading={!branches && Boolean(entry.repo)} empty="No branches match" />}
      {side}
      <Button variant="ghost" size="sm" className="size-8 flex-none p-0 text-muted hover:text-text" aria-label={`Remove repository ${n}`} title="Remove"
        onClick={onRemove} disabled={disabled} data-testid="remove-repo">
        <X className="size-3.5" aria-hidden />
      </Button>
    </div>
  )
}
