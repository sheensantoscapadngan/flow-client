// Chats (design.md section 37): a conversation is a chat, and there can be many. A card keeps its main chat (the
// plan's conversation, then the discussion) and any number of extra chats, each its own session `chat:<id>` under
// /api/tasks/<task>/chats/<id>. Beside Build and Review, Chat holds conversations about a repository before there is
// a card (/api/chats); one turns into a build card in a click. This file reads what the engine answers, and holds
// the small rules both views share.
import type { StreamLine } from './types'

/** One of a card's extra chats, as GET /api/tasks/<t>/chats and the status's `chats` list it. */
export interface CardChat {
  id: string
  title: string
  created: string | null
  updated: string | null
  turns: number
  closed: boolean
  running: boolean
}

/** A repository a repo chat is about: its name, the checkout on this Mac, its GitHub `owner/name`, and the branch the
 * chat reads of it (null: its checkout as it is; design.md section 38, "Reading a branch"). */
export interface ChatRepo {
  name: string
  repo: string | null
  github: string | null
  branch: string | null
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
  /** The cards it started, oldest first. */
  cards: { task: string; title: string }[]
  proposal: ChatBrief | null
  /** Its engine reads a chosen branch of each repository (its repositories carry `branch`); an older one cannot, and
   * the chips offer none. */
  branches: boolean
}

/** The card's main chat in the strip; every other chat is named by its id. */
export const MAIN_CHAT = 'main'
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
    running: o.running === true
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

export function toRepoChat(v: unknown): RepoChat | null {
  const o = obj(v)
  const id = str(o?.id)
  if (!o || !id) return null
  const raw = (Array.isArray(o.repos) ? o.repos : []).map(obj).filter((r): r is Raw => Boolean(r))
  const repos = raw.map((r) => ({
    name: str(r.name) ?? str(r.github) ?? (str(r.repo)?.split('/').pop() || 'repository'),
    repo: str(r.repo),
    github: str(r.github),
    branch: str(r.branch)
  }))
  const cards = (Array.isArray(o.cards) ? o.cards : []).map(obj).filter((c): c is Raw => Boolean(c && str(c.task)))
    .map((c) => ({ task: String(c.task), title: str(c.title) ?? String(c.task) }))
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
    branches: raw.length > 0 && raw.every((r) => 'branch' in r)
  }
}

/** GET /api/chats, newest first as the engine sorts it (kept so: the newest by its last word first). */
export function toRepoChats(v: unknown): RepoChat[] {
  const list = Array.isArray(v) ? v : Array.isArray(obj(v)?.chats) ? (obj(v)!.chats as unknown[]) : []
  return list.map(toRepoChat).filter((c): c is RepoChat => Boolean(c))
}

/** The repositories as POST /api/chats takes them: a checkout by its path, else GitHub's `owner/name`; `branch` when
 * the chat reads a chosen branch of it (sent only to an engine that lists chat branches). */
export type ChatRepoRequest = ({ repo: string } | { github: string }) & { branch?: string }
export function chatRepoRequest(repos: { path: string | null; github: string | null; branch?: string | null }[]): ChatRepoRequest[] {
  return repos.flatMap((r): ChatRepoRequest[] => {
    const one: ChatRepoRequest[] = r.path ? [{ repo: r.path }] : r.github ? [{ github: r.github }] : []
    return r.branch ? one.map((x) => ({ ...x, branch: r.branch! })) : one
  }).slice(0, MAX_CHAT_REPOS)
}

/** How a chat's repository reads in the list: GitHub's `owner/name`, else its folder's name. */
export const repoLabel = (r: ChatRepo) => r.github ?? r.name

/** Its header chip: `owner/name · branch` when the chat reads a chosen branch of it, else as repoLabel. */
export const repoChipLabel = (r: ChatRepo) => (r.branch ? `${repoLabel(r)} · ${r.branch}` : repoLabel(r))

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
export interface ChatBranches {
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

/** A chat's title from its first message, as the engine makes it: the first line, cut to about 60 characters. */
export function titleFrom(message: string): string {
  const line = message.trim().split('\n')[0].trim()
  if (line.length <= 60) return line || NEW_CHAT_TITLE
  const cut = line.slice(0, 60)
  const at = cut.lastIndexOf(' ')
  return `${(at > 30 ? cut.slice(0, at) : cut).replace(/[\s,;:.(“"']+$/, '')}…`
}

/**
 * The strip over a card's chat: Main, then each open chat oldest first, and the closed ones apart (under "Closed").
 * A chat in `pending` (just made, renamed, closed or reopened here) stands in for the status's until it agrees.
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

/** The pending chats the status does not agree with yet; the rest have landed and are dropped. */
export function stillPending(chats: CardChat[], pending: CardChat[]): CardChat[] {
  return pending.filter((p) => {
    const s = chats.find((c) => c.id === p.id)
    return !s || s.closed !== p.closed || (p.title !== NEW_CHAT_TITLE && s.title !== p.title)
  })
}

/** The chat to show: the one picked, while it is still open; Main otherwise. */
export function currentChat(picked: string | null, open: CardChat[]): string {
  return picked && open.some((c) => c.id === picked) ? picked : MAIN_CHAT
}

/**
 * What an extra chat on a card is for, said in its empty state: questions while the plan is open (the plan is Main's
 * to change); after approval it can change the code, and Done discussing reviews its edits with the rest; on a
 * review it reads and answers.
 */
export function cardChatEmpty(kind: 'build' | 'review', planning: boolean): string {
  if (kind === 'review') return 'A separate chat about this pull request. Flow reads the code and answers here; it changes nothing and records nothing by itself.'
  if (planning) return 'A separate chat about this change. Flow answers questions about the plan and the code here; changing the plan happens in Main.'
  return 'A separate chat about this change. Flow can change the code here, and Done discussing in Main reviews these edits with the rest.'
}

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

/** The same proposal again (a stream's line and the chat's `proposal`), so Not yet holds for both. */
export const sameBrief = (a: ChatBrief | null, b: ChatBrief | null) => Boolean(a && b && a.title === b.title && a.notes === b.notes)

/** The key a card's picked chat is remembered under, per card (localStorage, inside try/catch where it is used). */
export const pickedKey = (task: string) => `flow.chat.${task}`
