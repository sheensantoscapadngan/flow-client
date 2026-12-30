// The one store every picker of a repository or a branch reads (design.md section 14, "Shown from what is known"): New
// change and its other repositories, New review's pasted link, New chat, a chat's branch, Build this, and the terminal's
// places. Each list shows what was last known at once, also right after the app starts, and is read again when a view
// opens it or picks something. The rules are shared/picks.ts; the keeping and reading are shared/resource.ts.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { branchListKey, parseBranchListKey, toChatBranches, type ChatBranches } from '../../shared/chats'
import type { RepoEntry } from '../../shared/multi'
import { baseOf, firstRepo, following, keptIn, refOf, rememberBases, reposOf, searched, settleBranches, settleRepos, toPickedLast, type Base, type PickedLast } from '../../shared/picks'
import type { Branches, Repo, RepoSearch } from '../../shared/repos'
import { createResource, type Resource } from '../../shared/resource'
import { flow } from './api'
import { useResource } from './resource'

type Found = RepoSearch & { home: string }
const store = () => window.localStorage
/** Branch lists longer than this are asked for again after a restart instead of kept in the window's storage. */
const KEEP_BRANCHES = 5000

const answer = async <T,>(r: Promise<{ ok: boolean; error?: string; value?: T }>): Promise<T> => {
  const got = await r
  if (!got.ok || got.value === undefined) throw new Error(got.error ?? 'Flow did not answer.')
  return got.value
}

/** The repositories, by what was typed; the whole list (nothing typed) outlives the app. */
export const repoLists: Resource<Found> = createResource<Found>({
  load: following((q, after) => answer<Found>(flow().repos(q, after)), (q) => void repoLists.refresh(q)),
  settle: settleRepos,
  kept: keptIn<Found>(store, 'repositories', 1, (q) => q === ''),
  max: 40
})

const branchKept = keptIn<Branches>(store, 'branches', 20)

/** A repository's branches, by its owner/name or checkout. */
export const branchLists: Resource<Branches> = createResource<Branches>({
  load: following((ref, after) => answer<Branches>(flow().branches(ref, after)), (ref) => void branchLists.refresh(ref)),
  settle: (prev, next) => settleBranches(prev, next, (b) => b),
  kept: { read: branchKept.read, write: (k, v) => v.branches.length <= KEEP_BRANCHES && branchKept.write(k, v) },
  max: 40
})

/** The branches a chat can read of a repository: null where the engine cannot read a chosen one. */
type ForChat = ChatBranches & { none?: boolean }
const NONE: ForChat = { ...toChatBranches(null), none: true }
export const chatBranchLists: Resource<ForChat> = createResource<ForChat>({
  load: following<ForChat>(async (ref, after) => {
    // The list's key names the repository and, for a chat on another machine, that machine (branchListKey).
    const of = parseBranchListKey(ref)
    const r = await flow().repoChats.branches(of.ref, after, of.machine)
    if (!r.ok) throw new Error(r.error ?? "Flow couldn't list the branches")
    return r.value ?? NONE
  }, (ref) => void chatBranchLists.refresh(ref)),
  settle: (prev, next) => (next.none || prev?.none ? next : settleBranches(prev, next, (b) => b.name)),
  kept: keptIn<ForChat>(store, 'chat-branches', 10),
  max: 40
})

/** The repository and bases used last (the app's settings). */
const LAST = 'last'
export const pickedLast: Resource<PickedLast> = createResource<PickedLast>({
  load: async () => toPickedLast(await flow().settings()),
  kept: keptIn<PickedLast>(store, 'picked', 1),
  max: 1
})

/** Once, as the app starts: the repositories, and the branches of the one used last, which New change opens with. */
export async function prefetchPicks(): Promise<void> {
  await Promise.all([pickedLast.refresh(LAST), repoLists.refresh('')])
  const ref = refOf(startingRepo())
  if (ref) await branchLists.refresh(ref)
}

/** The repository New change opens with, from what is known now. */
export const startingRepo = (): Repo | null => firstRepo(repoLists.get('').value ?? null, pickedLast.get(LAST).value)

/** The repository a link names (owner/name), as known now: its checkout here before GitHub's own entry for it, since
 * only one that is nowhere here is cloned. */
export function repoNamed(github: string): Repo | undefined {
  const all = ['', github].flatMap((q) => reposOf(repoLists.get(q).value ?? null)).filter((r) => r.github?.toLowerCase() === github.toLowerCase())
  return all.find((r) => r.path) ?? all[0]
}

/** The same, once Flow has looked for it. */
export async function lookUp(github: string): Promise<Repo | undefined> {
  await repoLists.refresh(github)
  return repoNamed(github)
}

/** A change was started from these rows: the next one opens with its repository and bases (the app's main process
 * remembers the same, main/index.ts create-card). */
export function pickedNow(rows: RepoEntry[]): void {
  const used = rows.filter((r) => r.repo).map((r) => ({ key: r.repo!.path ?? r.repo!.github ?? undefined, base: r.base ?? undefined }))
  if (used[0]?.key) pickedLast.seed(LAST, { repo: used[0].key, bases: rememberBases(pickedLast.get(LAST).value?.bases, used) }, { own: true })
}

/** Keeps a picked repository as the list now has it: cloned meanwhile, or its checkout gone. */
export function useCurrent(repo: Repo | null, search: RepoSearch | null, set: (r: Repo) => void): void {
  const now = repo && !search?.refreshing ? reposOf(search).find((r) => r.key === repo.key) : undefined
  const moved = Boolean(now && repo && (now.path !== repo.path || now.defaultBranch !== repo.defaultBranch))
  useEffect(() => {
    if (moved && now) set(now)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moved])
}

const idle = { every: null, arg: undefined, fresh: true } as const

/** `value` once it has rested, so a repository is not asked for on every letter. */
function useRested(value: string, ms: number): string {
  const [rested, setRested] = useState(value)
  useEffect(() => {
    if (value === rested) return
    const t = setTimeout(() => setRested(value), value ? ms : 0)
    return () => clearTimeout(t)
  }, [value, rested, ms])
  return rested
}

/** The repositories for what is typed: the known ones that match in the same frame, the engine's answer when it comes.
 * `reading`: GitHub (or the engine) is still being asked. */
export function useRepos(query: string, on = true): { search: Found | null; home: string; reading: boolean; last: PickedLast | null } {
  const q = query.trim()
  const rested = useRested(q, 150)
  const known = useResource(repoLists, '', { ...idle, on })
  const typed = useResource(repoLists, rested, { ...idle, on: on && rested !== '' })
  const last = useResource(pickedLast, LAST, { ...idle, on })
  const answered = q !== '' && rested === q ? typed.value : undefined
  const search = useMemo(() => (q ? searched(known.value, answered, q) : known.value ?? null), [known.value, answered, q])
  const from = q ? typed : known
  const reading = q !== rested || (!from.error && (from.loading || Boolean(from.value?.refreshing)))
  return { search, home: known.value?.home ?? typed.value?.home ?? '', reading, last: last.value ?? null }
}

/** A repository's branches, as known now. `reading`: GitHub is still being asked. */
export function useBranches(ref: string): { list: Branches | null; reading: boolean } {
  const s = useResource(branchLists, ref, { ...idle, on: Boolean(ref) })
  const list = ref ? s.value ?? null : null
  // Flow itself did not answer: what is known shows, said to be possibly old.
  const shown = useMemo(() => (s.error && list ? { ...list, refreshing: false, error: s.error } : list), [list, s.error])
  return { list: shown, reading: Boolean(ref) && !s.error && (s.loading || Boolean(s.value?.refreshing)) }
}

const baseNow = (repo: Repo | null, picked: string | null): Base =>
  baseOf(repo, picked, refOf(repo) ? branchLists.get(refOf(repo)).value : null, pickedLast.get(LAST).value)

/** The base branch each row starts from, from what is known now, kept up to date as the lists are read. */
export function useBases(rows: RepoEntry[]): Base[] {
  const refs = rows.map((r) => refOf(r.repo)).filter(Boolean).join('\n')
  const listen = useCallback((l: () => void) => {
    const offs = [pickedLast.listen(LAST, l), ...refs.split('\n').filter(Boolean).map((ref) => branchLists.listen(ref, l))]
    return () => offs.forEach((off) => off())
  }, [refs])
  const now = useSyncExternalStore(listen, () => JSON.stringify(rows.map((r) => baseNow(r.repo, r.base))))
  return useMemo(() => JSON.parse(now) as Base[], [now])
}

/** The branches a chat can read of `ref`: undefined while nothing is known, null where this Flow cannot read a chosen
 * one. A list that could not be read is an empty one with its reason, so a name can still be typed. */
export function useChatBranchList(repo: string | null, machine?: string | null): { list: ChatBranches | null | undefined; reading: boolean } {
  const ref = repo ? branchListKey(repo, machine) : null
  const s = useResource(chatBranchLists, ref ?? '', { ...idle, on: Boolean(ref) })
  const value = ref ? s.value : undefined
  const list = useMemo<ChatBranches | null | undefined>(() => {
    if (value?.none) return null
    if (s.error) return { ...(value ?? { default: null, current: null, branches: [] }), refreshing: false, error: s.error }
    return value
  }, [value, s.error])
  return { list, reading: Boolean(ref) && !s.error && (s.loading || Boolean(s.value?.refreshing)) }
}
