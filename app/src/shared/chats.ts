// Chats (design.md section 37): a conversation is a chat, and there can be many. There is no "Main" chat (0.4.3): a
// card's chats are its own chats, each its own session `chat:<id>` under /api/tasks/<task>/chats/<id>; while the plan is
// open its conversation is a chat named Plan (the engine's `plan` session), closed but readable once it is approved; a
// review's own chat (its `discuss` session) is its first chat. Every open chat on an unfinished card closes and reopens
// alike, whichever it is (`chatActions`). Flow's own turns in a change's discussion (the fixes it makes, their check)
// are not a chat: they are What Flow did. Beside Build and Review, Chat holds conversations about a repository before
// there is a card (/api/chats); one turns into a build card in a click. This file reads what the engine answers, and
// holds the small rules both views share.
import type { ChatTurn } from './chat'
import { oldChange, repoKey, toChanges, type ChatChange } from './chatchanges'
import { parsePr } from './multi'
import { reasonLine } from './reasons'
import { toListing, type Listing } from './repos'
import type { PrState, StreamLine } from './types'

/** One of a card's chats, as GET /api/tasks/<t>/chats and the status's `chats` list it: a chat of the person's own, or
 * (with `session`) one of the card's own conversations shown as a chat, Plan or a review's own chat, of which the list
 * says only whether it is closed (lib/flowchats.py CARD_CONVERSATIONS); the rest is its conversation's. */
export interface CardChat {
  id: string
  title: string
  created: string | null
  updated: string | null
  turns: number
  closed: boolean
  running: boolean
  /** It has run a turn that may edit the code, so Done discussing has its edits to check; null from an engine that
   * does not say. */
  edits: boolean | null
  /** The card's own conversation this entry is (`plan`, `discuss`); absent on a chat of the person's own. */
  session?: string
}

/** The pull request a chat reads of a repository, at its head: all but its number and link null until GitHub has said
 * (design.md section 38, "Reading a pull request"). */
export interface ChatPr {
  number: number
  url: string
  title: string | null
  state: PrState | null
  /** Its branch, and the branch it goes into. */
  head: string | null
  base: string | null
  /** Its branch is in a fork (`headOwner`'s), so nothing here can go into it. */
  fork: boolean
  headOwner: string | null
  author: string | null
  /** Where a change built from it starts, and why there: its own branch while it is open, else the branch it goes
   * into (lib/flowbranches.py build_base); null until GitHub has said. */
  build: { base: string; why: 'open' | 'fork' | 'merged' | 'closed' } | null
}

/** A repository a repo chat is about: its name, the checkout on this Mac, its GitHub `owner/name`, and the branch or
 * the pull request the chat reads of it (neither: its checkout as it is; design.md section 38, "Reading a branch"). */
export interface ChatRepo {
  name: string
  repo: string | null
  github: string | null
  branch: string | null
  pr: ChatPr | null
}

/** What a repo chat proposes to build: the card's title and the notes New change takes. */
export interface ChatBrief {
  title: string
  notes: string
}

/** A chat about one to three repositories, before there is a card (GET /api/chats). */
export interface RepoChat {
  id: string
  title: string
  repos: ChatRepo[]
  created: string | null
  updated: string | null
  turns: number
  running: boolean
  closed: boolean
  /** The cards it started, oldest first, each with the change it was made from (null: by an older Flow). */
  cards: { task: string; title: string; change?: string | null }[]
  /** What an older Flow proposes to build, its one draft; with `changes` the list says it. */
  proposal: ChatBrief | null
  /** The changes it settled on, in its order (shared/chatchanges.ts); null from an older Flow, which keeps one
   * proposal and no list. */
  changes: ChatChange[] | null
  /** Flow is writing what Build this at the top offers. */
  drafting?: boolean
  /** Its engine reads a chosen branch of each repository (its repositories carry `branch`); an older one cannot, and
   * the chips offer none. */
  branches: boolean
  /** Its engine reads a pull request (its repositories carry `pr`). */
  prs: boolean
  /** The machine it is on, as ssh knows it; null or absent on this computer. The main process says it (homes.ts): a
   * chat elsewhere is named `<machine>:<id>`, as a card there is, so everything asked of it goes to that machine. */
  machine?: string | null
  /** Its machine did not answer this time: the chat as it last was, with nothing shown running. */
  offline?: boolean
}

/** The strip's entries that are not a chat of the card's own (named by their ids, c1, c2, …): the plan's conversation
 * (Plan), an old card's "Earlier discussion" (what the person typed in its Main chat, from before 0.4.3), a review's
 * own chat (its discussion), and the box with no chat yet, where sending starts one. */
export const PLAN_CHAT = 'plan'
export const EARLIER_CHAT = 'earlier'
export const REVIEW_CHAT = 'review'
export const DRAFT_CHAT = 'new'
export const PLAN_TITLE = 'Plan'
export const EARLIER_TITLE = 'Earlier discussion'
/** A repo chat names its repositories, at most this many (like a card across repositories, kept small). */
export const MAX_CHAT_REPOS = 3
/** What an untitled chat is called until its first message names it. */
export const NEW_CHAT_TITLE = 'New chat'

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const obj = (v: unknown): Raw | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : null)

/** The session a card's extra chat is addressed by, beside plan, discuss and thread:<key>. */
export const chatSession = (id: string) => `chat:${id}`
export const isChatSession = (session: string) => session.startsWith('chat:')
/**
 * Whether a chat's tools show Done discussing (Chat.tsx ChatDone): on every chat that may edit the code, at every stage
 * a chat may edit in, a finished card's included (its PR open: bin/flow chat_powers gives its chats edit powers once the
 * plan is approved, whatever the phase). The chat names that button whenever the person is done
 * (bin/flow app_session_line), and Post replies and push waits on the check it runs: it is never missing then
 * (tests/buttons_test.py). `edits`: the chat has edited the code (false: it never may).
 */
export function showsDone(s: { phase?: string | null; plan?: { approved?: boolean | null } | null; replan?: { open?: boolean | null } | null },
  session: string, edits?: boolean | null): boolean {
  if (isChatSession(session)) return edits !== false && Boolean(s.plan?.approved) && !s.replan?.open
  // An engine without chats keeps it on the discussion while the change is tested.
  return session === 'discuss' && ['ready_to_test', 'discussing', 'needs_you'].includes(s.phase ?? '')
}

/** The box with no chat yet has a session of its own in the app only: nothing is read from or sent to it. */
export const DRAFT_SESSION = chatSession(DRAFT_CHAT)

export function toCardChat(v: unknown): CardChat | null {
  const o = obj(v)
  const id = str(o?.id)
  if (!o || !id) return null
  return {
    id,
    title: str(o.title)?.trim() || NEW_CHAT_TITLE,
    created: str(o.created),
    updated: str(o.updated),
    turns: Number(o.turns) || 0,
    closed: o.closed === true,
    running: o.running === true,
    edits: typeof o.edits === 'boolean' ? o.edits : null,
    ...(str(o.session) ? { session: String(o.session) } : {})
  }
}

/** A card's chats from the status's `chats` or GET …/chats; null when the engine has none to give (an older one). */
export function toCardChats(v: unknown): CardChat[] | null {
  const list = Array.isArray(v) ? v : Array.isArray(obj(v)?.chats) ? (obj(v)!.chats as unknown[]) : null
  if (!list) return null
  return list.map(toCardChat).filter((c): c is CardChat => Boolean(c))
}

function toBrief(v: unknown): ChatBrief | null {
  const o = obj(v)
  const title = str(o?.title)?.trim()
  if (!o || !title) return null
  return { title, notes: typeof o.notes === 'string' ? o.notes : '' }
}

const PR_STATES: readonly string[] = ['open', 'draft', 'merged', 'closed']
const BUILD_WHYS: readonly string[] = ['open', 'fork', 'merged', 'closed']

/** A chat's pull request as the engine gives it (lib/flowchats.py pull_public). */
export function toChatPr(v: unknown): ChatPr | null {
  const o = obj(v)
  const number = Number(o?.number)
  const url = str(o?.url)
  if (!o || !Number.isInteger(number) || number < 1 || !url) return null
  const build = obj(o.build)
  const base = str(build?.base)
  return {
    number, url, title: str(o.title)?.trim() || null,
    state: PR_STATES.includes(String(o.state)) ? (o.state as PrState) : null,
    head: str(o.head), base: str(o.base), fork: o.fork === true, headOwner: str(o.head_owner), author: str(o.author),
    build: base && BUILD_WHYS.includes(String(build!.why)) ? { base, why: build!.why as NonNullable<ChatPr['build']>['why'] } : null
  }
}

export function toRepoChat(v: unknown): RepoChat | null {
  const o = obj(v)
  const id = str(o?.id)
  if (!o || !id) return null
  const raw = (Array.isArray(o.repos) ? o.repos : []).map(obj).filter((r): r is Raw => Boolean(r))
  const repos = raw.map((r) => ({
    name: str(r.name) ?? str(r.github) ?? (str(r.repo)?.split('/').pop() || 'repository'),
    repo: str(r.repo),
    github: str(r.github),
    branch: str(r.branch),
    pr: toChatPr(r.pr)
  }))
  const cards = (Array.isArray(o.cards) ? o.cards : []).map(obj).filter((c): c is Raw => Boolean(c && str(c.task)))
    .map((c) => ({ task: String(c.task), title: str(c.title) ?? String(c.task), ...('change' in c ? { change: str(c.change) } : {}) }))
  return {
    id,
    title: str(o.title)?.trim() || NEW_CHAT_TITLE,
    repos,
    created: str(o.created),
    updated: str(o.updated),
    turns: Number(o.turns) || 0,
    running: o.running === true,
    closed: o.closed === true,
    cards,
    proposal: toBrief(o.proposal),
    changes: toChanges(o.changes),
    ...(o.drafting === true ? { drafting: true } : {}),
    branches: raw.length > 0 && raw.every((r) => 'branch' in r),
    prs: raw.length > 0 && raw.every((r) => 'pr' in r)
  }
}

/** GET /api/chats, newest first as the engine sorts it (kept so: the newest by its last word first). */
export function toRepoChats(v: unknown): RepoChat[] {
  const list = Array.isArray(v) ? v : Array.isArray(obj(v)?.chats) ? (obj(v)!.chats as unknown[]) : []
  return list.map(toRepoChat).filter((c): c is RepoChat => Boolean(c))
}

/** The chat the Chat page has open: the one picked, else the newest that is not closed. */
export function chatOpen(chats: RepoChat[] | null | undefined, picked: string | null | undefined): RepoChat | null {
  const list = chats ?? []
  return list.find((c) => c.id === picked) ?? (picked ? null : list.find((c) => !c.closed) ?? null)
}

/** The repositories as POST /api/chats takes them: a checkout by its path, else GitHub's `owner/name`; `branch` when
 * the chat reads a chosen branch of it (sent only to an engine that lists chat branches), `pr` (a number) when it
 * reads a pull request. */
export type ChatRepoRequest = ({ repo: string } | { github: string }) & { branch?: string; pr?: number }
/** `elsewhere`: the chat is on another machine, where a folder of this computer means nothing: each repository goes
 * by its GitHub name, and that machine's Flow finds its own checkout of it or clones it (onlyHere says which can't). */
export function chatRepoRequest(repos: { path: string | null; github: string | null; branch?: string | null; pr?: number | null }[], elsewhere = false): ChatRepoRequest[] {
  return repos.flatMap((r): ChatRepoRequest[] => {
    const one: ChatRepoRequest[] = r.path && !elsewhere ? [{ repo: r.path }] : r.github ? [{ github: r.github }] : []
    return r.pr ? one.map((x) => ({ ...x, pr: r.pr! })) : r.branch ? one.map((x) => ({ ...x, branch: r.branch! })) : one
  }).slice(0, MAX_CHAT_REPOS)
}

/** The repositories a chat on another machine can't be about: the ones that are only a folder on this computer. */
export function onlyHere(repos: { name: string; path: string | null; github: string | null }[]): string[] {
  return repos.filter((r) => r.path && !r.github).map((r) => r.name)
}

/** Why a chat on `machine` can't be about them, in words. */
export function onlyHereLine(names: string[], machine: string, here: string): string {
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]
  const [is, it] = names.length > 1 ? ['are', 'them'] : ['is', 'it']
  const mine = here.replace(/^This/, 'this')
  return `${list} ${is} only on ${mine}, so ${machine} can’t read ${it}. Put ${it} on GitHub first, or chat on ${mine}.`
}

/** Whose branches a chat's picker lists: a repository (its checkout's path or GitHub name), and for a chat on another
 * machine, that machine, which is asked instead of this computer. One string, so it keys the window's cache. */
export function branchListKey(ref: string, machine?: string | null): string {
  return machine ? `${machine}\n${ref}` : ref
}
export function parseBranchListKey(key: string): { ref: string; machine: string | null } {
  const i = key.indexOf('\n')
  return i < 0 ? { ref: key, machine: null } : { ref: key.slice(i + 1), machine: key.slice(0, i) }
}

/** How a chat's repository reads in the list: GitHub's `owner/name`, else its folder's name. */
export const repoLabel = (r: ChatRepo) => r.github ?? r.name

/** Its header chip: `owner/name · branch` when the chat reads a chosen branch of it, `owner/name #42` when it reads a
 * pull request, else as repoLabel. */
export const repoChipLabel = (r: ChatRepo) => (r.pr ? `${repoLabel(r)} #${r.pr.number}` : r.branch ? `${repoLabel(r)} · ${r.branch}` : repoLabel(r))

// ------------------------------------------------------------------------------------------------ pasted links

/** What a pasted link names for a chat to read: a pull request, or a branch, of a GitHub repository. */
export type ChatLink = { repo: string; url: string } & ({ pr: number; branch?: undefined } | { branch: string; pr?: undefined })

/** One link as GitHub gives it: a pull request's (any page of it, or owner/name#42), or a branch's (/tree/<branch>, its
 * name with its slashes); null for anything else. */
export function chatLink(text: string): ChatLink | null {
  const t = text.trim()
  const pr = parsePr(t)
  if (pr) return pr.number ? { repo: `${pr.owner}/${pr.name}`, pr: pr.number, url: pr.url } : null
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/tree\/([^?#\s]+)(?:[?#]\S*)?$/i.exec(t)
  if (!m) return null
  let branch = m[3]
  try {
    branch = decodeURIComponent(branch)
  } catch {
    // Not encoded after all: the name as it is.
  }
  branch = branch.replace(/\/+$/, '')
  return okBranchName(branch) ? { repo: `${m[1]}/${m[2]}`, branch, url: `https://github.com/${m[1]}/${m[2]}/tree/${m[3]}` } : null
}

/** The key a link is told apart by: its repository, and what it names of it. */
export const linkKey = (l: ChatLink): string => `${l.repo.toLowerCase()}${l.pr ? `#${l.pr}` : `@${l.branch}`}`

/** Every such link in a pasted text, in order, each once: a bare link, or one inside a sentence (its brackets and the
 * sentence's own punctuation left out). */
export function chatLinks(text: string): ChatLink[] {
  const seen = new Set<string>()
  return text.split(/[\s<>()[\]"'`]+/).flatMap((word) => {
    const link = chatLink(word.replace(/[.,;:!?*]+$/, ''))
    if (!link || seen.has(linkKey(link))) return []
    seen.add(linkKey(link))
    return [link]
  })
}

/** The branch a /tree/ link means, among the ones the repository has: the link may go on into a folder
 * (/tree/main/src), and a branch's name may hold slashes, so it is the longest listed name the link starts with; as
 * the link gives it when none is listed. */
export function linkedBranch(named: string, list: ChatBranches | null | undefined): string {
  const found = (list?.branches ?? []).map((b) => b.name).filter((b) => named === b || named.startsWith(`${b}/`))
  return found.sort((a, b) => b.length - a.length)[0] ?? named
}

/** What GitHub says of a pasted pull request (GET /api/chats/pull): the PR, or why not, in the app's words. */
export interface PullLookup {
  pr: ChatPr | null
  error: string | null
}
export function toPullLookup(v: unknown): PullLookup {
  const o = obj(v)
  const pr = toChatPr(o?.pr)
  const why = obj(o?.error)
  return { pr, error: pr ? null : reasonLine(why && typeof why.code === 'string' ? { code: why.code, fields: obj(why.fields) ?? {} } : 'failed.repo_unread') }
}

/** A pull request's branches and state, as its line says them: "feature/refunds into main · Merged · from sam's fork". */
export function prLine(pr: ChatPr): string {
  const state = { open: null, draft: 'Draft', merged: 'Merged', closed: 'Closed' }[pr.state ?? 'open']
  return [pr.head && (pr.base ? `${pr.head} into ${pr.base}` : pr.head), state, pr.fork && (pr.headOwner ? `from ${pr.headOwner}’s fork` : 'from a fork')]
    .filter(Boolean).join(' · ')
}

/** What Build this says of where a change from the chat's pull request starts: `base` is the branch picked. */
export function prBuildNote(pr: ChatPr, base: string | null): string {
  const n = `#${pr.number}`
  if (!pr.build) return `This chat read ${n}. The change starts from ${base ?? 'the default branch'}.`
  if (pr.build.why === 'open') {
    return base === pr.build.base ? `This chat read ${n}, so the change starts from its branch and its pull request goes into it.`
      : `The change starts from ${base ?? 'the default branch'}, without ${n}’s changes.`
  }
  const from = `the change starts from ${base ?? 'the default branch'}`
  if (pr.build.why === 'merged') return base === pr.build.base ? `${n} is merged, so ${from}, which has it.` : `${n} is merged into ${pr.build.base}; ${from} instead.`
  if (pr.build.why === 'closed') return `${n} was closed without being merged, so ${from}, without its changes.`
  return `${n} comes from a fork, which a change here can’t go into, so ${from}, without its changes.`
}

/** One of a chat's repositories whose branch or pull request has commits Flow has not read for an answer yet. */
export interface NewerCommits {
  key: string
  /** "acme/shop #42", "feature/refunds of acme/shop". */
  what: string
}
export function toNewer(v: unknown): NewerCommits[] {
  const list = obj(v)?.newer
  return (Array.isArray(list) ? list : []).map(obj).filter((r): r is Raw => Boolean(r)).map((r) => {
    const name = str(r.github) ?? str(r.name) ?? 'the repository'
    return Number(r.pr) > 0 ? { key: `${name}#${Number(r.pr)}`, what: `${name} #${Number(r.pr)}` }
      : { key: `${name}@${String(r.branch)}`, what: `${str(r.branch) ?? 'The branch'} of ${name}` }
  })
}

/** What asks Flow to read a pull request's or a branch's new commits now. */
export const READ_NEWER = 'What do the new commits change?'

/** A chat about a pull request, before anything is said: what a click asks. */
export const PR_QUESTIONS = ['What does this change do?', 'What could it break?']

/** One branch a repo chat can read (GET /api/chats/branches): where it is, and its last commit's time. */
export interface ChatBranch {
  name: string
  at: string | null
  /** A branch of the checkout on this Mac. */
  local: boolean
  /** A branch on origin (GitHub). */
  remote: boolean
}

/** The branches a repo chat can read of a repository, the default first, then the most recently committed. */
export interface ChatBranches extends Listing {
  default: string | null
  /** The branch the checkout on this Mac is on now, which a chat reads when no branch is picked; null: none here
   * (a repository Flow clones gets its default branch) or a detached checkout. */
  current: string | null
  branches: ChatBranch[]
  /** Why the list may be old (origin could not be fetched); the list still shows. */
  error: string | null
}

/** GET /api/chats/branches, read tolerantly. */
export function toChatBranches(v: unknown): ChatBranches {
  const o = obj(v) ?? {}
  const branches = (Array.isArray(o.branches) ? o.branches : []).map(obj).filter((b): b is Raw => Boolean(b && str(b.name)))
    .map((b) => ({ name: String(b.name), at: str(b.committed_at), local: b.local === true, remote: b.remote !== false }))
  const def = str(o.default_branch)
  return {
    ...toListing(o),
    default: def,
    current: str(o.checked_out),
    branches: def ? [...branches.filter((b) => b.name === def), ...branches.filter((b) => b.name !== def)] : branches,
    error: str(o.error)
  }
}

/** What the chat reads of a repository when no branch is picked: its checkout as it is, on `current` (else the
 * default branch, for one Flow clones). */
export const unpickedBranch = (list: ChatBranches | null): string | null => list?.current ?? list?.default ?? null

/**
 * What the branch picker lists for `query`: the branches whose name holds it (up to `limit`), and `typed`, the query
 * itself when it is a branch name nobody listed, which the person may still pick (the engine checks it is on origin).
 */
export function branchChoices(list: ChatBranches | null, query: string, limit = 200): { items: ChatBranch[]; typed: string | null } {
  const q = query.trim()
  const lower = q.toLowerCase()
  const all = list?.branches ?? []
  const items = all.filter((b) => !lower || b.name.toLowerCase().includes(lower)).slice(0, limit)
  const typed = q && okBranchName(q) && !all.some((b) => b.name === q) ? q : null
  return { items, typed }
}

/** A branch name flow accepts (lib/flowapi.py BRANCH, as shared/repos.ts okBranch). */
function okBranchName(name: string): boolean {
  return /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._/-]{1,100}$/.test(name) && !/[./]$/.test(name)
}

/** The branch a pick means for the engine: the branch the checkout is on reads the checkout as it is (null); any other
 * is read from Flow's own copy of it. */
export const chatBranchPick = (list: ChatBranches | null, name: string): string | null => (name === unpickedBranch(list) ? null : name)

// ------------------------------------------------------------------------------------------------ a new chat's

/** A repository a new chat is to be about, and what it reads of it: `path` is a checkout on this computer. */
export interface AboutRepo {
  name: string
  path: string | null
  github: string | null
  branch: string | null
  pr: number | null
}

/** What a chat not made yet is about: its repositories, and the machine it runs on (null: this computer). */
export interface ChatAbout {
  repos: AboutRepo[]
  machine: string | null
}

/** The same repositories as `chat`, on the same machine; about nothing yet without one. A folder on another machine
 * means nothing to a new chat: there, each goes by its GitHub name (chatRepoRequest). */
export function aboutOf(chat: Pick<RepoChat, 'repos' | 'machine'> | null | undefined): ChatAbout {
  const machine = chat?.machine ?? null
  const repos = (chat?.repos ?? []).map((r) => ({ name: r.name, path: machine ? null : r.repo, github: r.github, branch: r.branch, pr: r.pr?.number ?? null }))
  return { repos: repos.filter((r) => r.path || r.github), machine }
}

/** How one reads on its chip, as repoChipLabel says a chat's. */
export const aboutLabel = (r: AboutRepo) => `${r.github ?? r.name}${r.pr ? ` #${r.pr}` : r.branch ? ` · ${r.branch}` : ''}`

/** The chats that have every word typed, in their title, their repositories or their machine; all of them for nothing
 * typed. In the order given. */
export function findChats<T extends Pick<RepoChat, 'title' | 'repos' | 'machine'>>(chats: T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return chats.filter((c) => {
    const text = [c.title, ...c.repos.map(repoChipLabel), c.machine ?? ''].join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** A chat's title from its first message, as the engine makes it (lib/flowchats.py title_from): the first line with
 * words, cut to about 60 characters; for one that is only text highlighted in another app (overlay.ts withQuotes), that
 * text. */
export function titleFrom(message: string): string {
  const lines = message.split('\n').map((l) => l.trim()).filter((l) => /[^> ]/.test(l))
  const line = (lines.length > 1 && /^(From .+|Highlighted text):$/.test(lines[0]) && lines[1].startsWith('>') ? lines[1] : lines[0] ?? '').replace(/^[> ]+/, '')
  if (line.length <= 60) return line || NEW_CHAT_TITLE
  const cut = line.slice(0, 60)
  const at = cut.lastIndexOf(' ')
  return `${(at > 30 ? cut.slice(0, at) : cut).replace(/[\s,;:.(“"']+$/, '')}…`
}

/**
 * A card's own chats, each open one oldest first, and the closed ones apart (under "Closed"). A chat in `pending`
 * (just made, renamed, closed or reopened here) stands in for the status's until it agrees.
 */
export function chatStrip(chats: CardChat[], pending: CardChat[] = []): { open: CardChat[]; closed: CardChat[] } {
  const byId = new Map(chats.map((c) => [c.id, c]))
  for (const p of pending) byId.set(p.id, p)
  const all = [...byId.values()].sort((a, b) => order(a) - order(b))
  return { open: all.filter((c) => !c.closed), closed: all.filter((c) => c.closed) }
}

/** c1, c2, … by their number; anything else by when it was made. */
function order(c: CardChat): number {
  const n = /^c(\d+)$/.exec(c.id)
  return n ? Number(n[1]) : Date.parse(c.created ?? '') || Number.MAX_SAFE_INTEGER
}

/** The card's chats with one changed (closed, reopened, renamed), as the next status lists them: shown at once
 * (CardChats.tsx useCardChats, through the intent's overlay). Any chat the strip shows, the card's own conversations
 * too, since the engine lists them all. */
export const chatChanged = (id: string, patch: Partial<CardChat>) => <S extends { chats?: unknown }>(s: S): S => {
  const fix = (l: unknown[]) => l.map((c) => (c && typeof c === 'object' && (c as { id?: unknown }).id === id ? { ...c, ...patch } : c))
  const v = s.chats
  const list = v && typeof v === 'object' && !Array.isArray(v) ? (v as { chats?: unknown }).chats : null
  return { ...s, chats: Array.isArray(v) ? fix(v) : Array.isArray(list) ? { ...(v as object), chats: fix(list) } : v }
}

/** The pending chats the status does not agree with yet; the rest have landed and are dropped. */
export function stillPending(chats: CardChat[], pending: CardChat[]): CardChat[] {
  return pending.filter((p) => {
    const s = chats.find((c) => c.id === p.id)
    return !s || s.closed !== p.closed || (p.title !== NEW_CHAT_TITLE && s.title !== p.title)
  })
}

/** One entry of the strip over a card's Chat tab: a chat of its own (`own`: it can be renamed), or one of the card's
 * conversations shown as a chat (Plan, a review's own chat, Earlier discussion). `readOnly`: read, never added to. */
export interface StripChat {
  id: string
  title: string
  session: string
  own: boolean
  running: boolean
  readOnly: boolean
  /** A chat of its own that has edited (CardChat `edits`). */
  edits?: boolean | null
}

/** Where the card is, for its strip: the plan open (planning, or reopened to change it), a plan to read, an old card's
 * discussion with turns the person typed, a review's own chat by its first words. */
export interface StripPlace {
  kind: 'build' | 'review'
  planning: boolean
  planned: boolean
  earlier: boolean
  /** A review's own chat: its first message, which titles it. */
  reviewFirst?: string | null
  /** Flow's reply runs now in the plan's conversation, or in the card's main one (a review's own chat): the card's
   * registry says so (shared/running.ts replying). A chat of the card's own says it itself (CardChat `running`). */
  replying?: { plan: boolean; discuss: boolean }
}

const own = (c: CardChat): StripChat => ({ id: c.id, title: c.title, session: chatSession(c.id), own: true, running: c.running, readOnly: false, edits: c.edits })
const mine = (l: CardChat[]) => l.filter((c) => !c.session).map(own)

/**
 * The strip (design.md section 37): on a change, Plan while the plan is open, then its own chats; Plan once approved,
 * and an old card's Earlier discussion, under Closed to read. On a review, its own chat first, titled by its first
 * message, then the others. No "Main". Plan while the plan is open, and a review's own chat, wait under Closed to be
 * reopened when the engine lists them closed, as the person's own chats do.
 */
export function cardStrip(place: StripPlace, chats: { open: CardChat[]; closed: CardChat[] }): { open: StripChat[]; closed: StripChat[] } {
  const aside = (id: string) => chats.closed.some((c) => c.id === id && c.session)
  const plan: StripChat = { id: PLAN_CHAT, title: PLAN_TITLE, session: 'plan', own: false, running: Boolean(place.replying?.plan), readOnly: !place.planning }
  const earlier: StripChat = { id: EARLIER_CHAT, title: EARLIER_TITLE, session: 'discuss', own: false, running: false, readOnly: true }
  if (place.kind === 'review') {
    const review: StripChat = { id: REVIEW_CHAT, title: place.reviewFirst ? titleFrom(place.reviewFirst) : NEW_CHAT_TITLE, session: 'discuss', own: false, running: Boolean(place.replying?.discuss), readOnly: false }
    return aside(REVIEW_CHAT) ? { open: mine(chats.open), closed: [review, ...mine(chats.closed)] } : { open: [review, ...mine(chats.open)], closed: mine(chats.closed) }
  }
  const planOpen = place.planning && !aside(PLAN_CHAT)
  return {
    open: [...(planOpen ? [plan] : []), ...mine(chats.open)],
    closed: [...(!planOpen && (place.planning || place.planned) ? [plan] : []), ...(place.earlier ? [earlier] : []), ...mine(chats.closed)]
  }
}

/**
 * What a chat in the strip offers (design.md section 37), the same for every chat whichever it is: on an unfinished
 * card an open chat closes (× on its chip, ⋯ › Close) and a closed one reopens from Closed, unless it is there only to
 * read (Plan once approved, Earlier discussion); a chat of the person's own is renamed. A finished card's chats are read.
 */
export function chatActions(c: StripChat, strip: { open: StripChat[] }, ended = false): { close: boolean; reopen: boolean; rename: boolean } {
  const open = strip.open.some((o) => o.id === c.id)
  return { close: !ended && open, reopen: !ended && !open && !c.readOnly, rename: !ended && c.own }
}

/** The chat to show: a conversation opened just now from Closed to read (`reading`, never remembered: Plan, Earlier
 * discussion, or a finished card's closed chat) while it is listed; else the one picked while it is still open (so the Plan chat picked while planning
 * gives way once the plan is approved); the box with no chat when that was picked; else the first open chat, else the
 * box. */
export function currentChat(picked: string | null, strip: { open: StripChat[]; closed: StripChat[] }, reading: string | null = null): string {
  if (reading && (strip.closed.some((c) => c.id === reading) || strip.open.some((c) => c.id === reading && !c.own))) return reading
  if (picked && strip.open.some((c) => c.id === picked)) return picked
  if (picked === DRAFT_CHAT) return DRAFT_CHAT
  return strip.open[0]?.id ?? DRAFT_CHAT
}

/**
 * What a card's chat is for, said in its empty state: questions while the plan is open (the plan changes in the Plan
 * chat); after approval it can change the code, and its Done discussing checks those edits with the rest; on a review
 * it reads and answers.
 */
export function cardChatEmpty(kind: 'build' | 'review', planning: boolean): string {
  if (kind === 'review') return 'A separate chat about this pull request. Flow reads the code and answers here; it changes nothing and records nothing by itself.'
  if (planning) return 'A separate chat about this change. Flow answers questions about the plan and the code here; the plan itself changes in the Plan chat.'
  return 'A chat about this change. Flow can change the code here, and Done discussing checks its edits with the rest.'
}

/** The box with no chat yet, on a change: sending starts one. */
export const DRAFT_EMPTY = 'Ask about the change, or say what should change. Sending starts a chat.'
/** The box with no chat yet, on a review (its own chat closed too). */
export const REVIEW_DRAFT_EMPTY = 'Ask about the pull request. Sending starts a chat.'

/**
 * The messages Flow sends a change's discussion itself (lib/flowapi.py FIX_MESSAGE; bin/flow address_fix_message and
 * address_undo; components/record/Followed.tsx fixMessage): a turn that starts with one is Flow's own work, shown in
 * What Flow did. Any other turn there the person typed, when the discussion was the card's Main chat (before 0.4.3).
 */
const FLOWS_OWN = [/^Make the fixes I decided now\b/, /^Make these fixes for the review comments on my PR\b/, /^Take back out the fix you made\b/, /^Make the code follow this decision:/]
export const flowsOwnTurn = (t: Pick<ChatTurn, 'user'>): boolean => !t.user || FLOWS_OWN.some((re) => re.test(t.user!.text.trim()))
export const personsTurn = (t: Pick<ChatTurn, 'user'>): boolean => !flowsOwnTurn(t)

/**
 * The quiet line after Flow's latest round of its own (the Next panel's, which opens What Flow did): "Flow made the
 * fixes · they check out". Null with no round of Flow's yet, or while one runs (the panel's progress says so).
 */
export function flowRoundLine(turns: Pick<ChatTurn, 'user' | 'notes' | 'state'>[]): string | null {
  const last = turns.filter(flowsOwnTurn).at(-1)
  if (!last || last.state === 'running') return null
  if (last.state === 'failed' || last.state === 'stopped') return 'Flow’s fixes stopped before they were made'
  // The check's outcome, as the chat words it (shared/chat.ts flowNote): a good note is "The fixes check out".
  const notes = last.notes.flatMap((n) => (n.kind === 'status' ? [n] : []))
  const outcome = notes.some((n) => n.tone === 'good') ? ' · they check out'
    : notes.some((n) => n.text === 'The fixes still need work') ? ' · they still need work'
    : notes.some((n) => n.text === 'Checking the fixes…') ? ' · checking them' : ''
  return `Flow made the fixes${outcome}`
}

/** A chat about a pull request with nothing said yet: Flow reads it, and changes nothing. */
export const prChatEmpty = (r: ChatRepo): string =>
  `Ask about ${r.pr?.title ? `“${r.pr.title}”` : `${repoLabel(r)} #${r.pr?.number}`}. Flow reads the pull request at its newest commit, and changes nothing.`

/** A repo chat's empty state: what the place is for. */
export const REPO_CHAT_EMPTY = 'Talk through an idea, ask how something works, or explore before you build. When you know what to build, Flow turns this into a change.'

/**
 * What the latest turn proposed to build: a `flow` `proposal` line with nothing the person said after it; null when
 * the latest turn proposed nothing.
 */
export function turnProposal(lines: readonly StreamLine[]): ChatBrief | null {
  let found: ChatBrief | null = null
  for (const l of lines) {
    if (l.type === 'user_message' || (l.type === 'flow' && l.event === 'turn_start')) found = null
    else if (l.type === 'flow' && l.event === 'proposal') found = toBrief(l) ?? found
  }
  return found
}

/** A chat's changes, whichever Flow keeps it: its list, or an older Flow's one proposal as a list of one (covering
 * every repository of the chat, as its card does). */
export function chatChanges(chat: Pick<RepoChat, 'changes' | 'proposal' | 'repos'>, proposal: ChatBrief | null = chat.proposal): ChatChange[] {
  return chat.changes ?? (proposal ? [oldChange(proposal, chat.repos.map(repoKey))] : [])
}

/** The same proposal again (a stream's line and the chat's `proposal`), so Not yet holds for both. */
export const sameBrief = (a: ChatBrief | null, b: ChatBrief | null) => Boolean(a && b && a.title === b.title && a.notes === b.notes)

/** The key a card's picked chat is remembered under, per card (localStorage, inside try/catch where it is used). */
export const pickedKey = (task: string) => `flow.chat.${task}`
