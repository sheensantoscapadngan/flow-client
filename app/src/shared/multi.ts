// Several repositories in one card (app/docs/design.md section 20): New card's Repositories list, each repository's
// chip and PR on tiles and cards, "Add a related PR" on reviews, and one browser tab per running app. The engine owns
// it all (lib/flowmulti.py); these read its answers tolerantly and build what the app sends.
import { worktreeFor, type Repo } from './repos'
import { prRef } from './review'
import type { PrInfo, PrRef } from './types'
import { verifiedOf, type Verified } from './verified'

/** One row of New card's Repositories list. */
export interface RepoEntry {
  repo: Repo | null
  base: string | null
}

/** One of a card's repositories, as status gives them (`repos`), its own first. */
export interface CardRepo {
  /** As the card names it: `server`, `cli`. */
  name: string
  /** GitHub's owner/name, when it has one. */
  github: string | null
  worktree: string
  branch: string | null
  base: string | null
  primary: boolean
  /** Its PR as a chip shows it. */
  pr: PrRef | null
  /** Its PR as status has it, details and all (read with toPrDetails). */
  prInfo: PrInfo | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])

/** Status's (or a tile's) `repos`. Empty for an engine without them. */
export function toCardRepos(v: unknown): CardRepo[] {
  return list(v)
    .map((r, i): CardRepo | null => {
      const worktree = str(r.worktree)
      const name = str(r.name) ?? (worktree ? worktree.split('/').filter(Boolean).pop()! : null)
      if (!name) return null
      const info = r.pr && typeof r.pr === 'object' ? (r.pr as PrInfo) : null
      const details = info?.details && typeof info.details === 'object' ? (info.details as Raw) : null
      // A chip reads CI, the review decision and conflicts from the details, as a card's own PR chip does.
      const pr = prRef(info ? { ...info, ...(details ? { checks: details.checks, review_decision: str(details.review_decision), conflicts: Boolean(details.conflicts) } : {}) } : null)
      return {
        name,
        github: str(r.repo) ?? str(r.github),
        worktree: worktree ?? '',
        branch: str(r.branch),
        base: str(r.base),
        primary: r.primary === undefined ? i === 0 : Boolean(r.primary),
        pr,
        prInfo: info
      }
    })
    .filter((r): r is CardRepo => Boolean(r))
}

/** Whether a card spans more than one repository, so its repositories show. */
export const spansRepos = (repos: CardRepo[] | null | undefined): boolean => (repos?.length ?? 0) > 1

/** A finished card across repositories, in words, as one change: "Finished · 2 PRs open", "… 2 PRs merged",
 * "… 1 of 2 PRs merged"; one PR reads as a card's own does ("Finished · PR #42 open"). */
export function finishedAcross(repos: CardRepo[]): string {
  const prs = repos.map((r) => r.pr).filter((p): p is PrRef => Boolean(p))
  if (!prs.length) return 'Finished'
  if (prs.length === 1) return `Finished · PR #${prs[0].number} ${prs[0].state === 'merged' ? 'merged' : prs[0].state === 'closed' ? 'closed' : 'open'}`
  const merged = prs.filter((p) => p.state === 'merged').length
  const closed = prs.filter((p) => p.state === 'closed').length
  if (merged === prs.length) return `Finished · ${prs.length} PRs merged`
  if (closed === prs.length) return `Finished · ${prs.length} PRs closed`
  return merged ? `Finished · ${merged} of ${prs.length} PRs merged` : `Finished · ${prs.length} PRs open`
}

/** A tile's chips in one row: the repositories with a PR first, at most `max`, and how many more. */
export function tileRepos(repos: CardRepo[], max = 2): { shown: CardRepo[]; more: CardRepo[] } {
  const ordered = [...repos.filter((r) => r.pr), ...repos.filter((r) => !r.pr)]
  const cut = ordered.length > max ? max : ordered.length
  return { shown: ordered.slice(0, cut), more: ordered.slice(cut) }
}

/** One repository of POST /api/cards' `repos`. */
export interface CardRepoRequest {
  repo?: string
  github?: string
  base?: string
}

/** The request's repository fields: one repository as the single `repo` / `github` and `base` (exactly as before
 * section 20), several as `repos`, each with its own base. */
export function repoFields(entries: RepoEntry[]): CardRepoRequest & { repos?: CardRepoRequest[] } {
  const chosen = entries.filter((e): e is { repo: Repo; base: string | null } => Boolean(e.repo))
  const one = (e: { repo: Repo; base: string | null }): CardRepoRequest => ({
    ...(e.repo.path ? { repo: e.repo.path } : { github: e.repo.github! }),
    ...(e.base ? { base: e.base } : {})
  })
  if (chosen.length <= 1) return chosen.length ? one(chosen[0]) : {}
  return { repos: chosen.map(one) }
}

/** The row whose repository an earlier row already has (index), or -1. */
export function duplicateAt(entries: RepoEntry[]): number {
  const seen = new Set<string>()
  for (let i = 0; i < entries.length; i++) {
    const key = entries[i].repo?.key.toLowerCase()
    if (!key) continue
    if (seen.has(key)) return i
    seen.add(key)
  }
  return -1
}

/** Where each repository's worktree goes, for the summary line. */
export function worktreesFor(entries: RepoEntry[], branch: string, home?: string): string[] {
  return entries.filter((e) => e.repo).map((e) => worktreeFor(e.repo!, branch, home))
}

/** Repositories still to clone, by name, for the summary line ("Clones acme/cli, then…"). */
export function toClone(entries: RepoEntry[]): string[] {
  return entries.filter((e) => e.repo && !e.repo.path).map((e) => e.repo!.github ?? e.repo!.name)
}

/** What New card's summary line says for a card across several repositories. */
export function multiSummary(entries: RepoEntry[], branch: string, home?: string): { lead: string; worktrees: string[] } {
  const clones = toClone(entries)
  return {
    lead: clones.length ? `Clones ${clones.join(' and ')}, then new branch` : 'New branch',
    worktrees: worktreesFor(entries, branch, home)
  }
}

// ------------------------------------------------------------------------------------------------ related PRs

/** A PR a person pasted: its URL or owner/name#number. */
export function parsePr(text: string): { owner: string; name: string; number: number; url: string } | null {
  const t = text.trim()
  const m = t.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/) ?? t.match(/^([\w-]+)\/([\w.-]+)#(\d+)$/)
  if (!m) return null
  return { owner: m[1], name: m[2], number: Number(m[3]), url: `https://github.com/${m[1]}/${m[2]}/pull/${m[3]}` }
}

/** New review's related PRs: what is wrong with each row (null when it is fine or empty). `own` is the reviewed PR's
 * repository (owner/name). */
export function relatedProblems(rows: string[], own: string | null): (string | null)[] {
  const seen = new Set<string>(own ? [own.toLowerCase()] : [])
  return rows.map((row) => {
    if (!row.trim()) return null
    const pr = parsePr(row)
    if (!pr) return "Paste the PR's GitHub link, or owner/name#123."
    const repo = `${pr.owner}/${pr.name}`.toLowerCase()
    if (own && repo === own.toLowerCase()) return "That's this PR's repository. Add one from another repository."
    if (seen.has(repo)) return 'This repository is listed already.'
    seen.add(repo)
    return null
  })
}

/** The related PRs New review sends: each row's link, empty rows left out. */
export const relatedUrls = (rows: string[]): string[] => rows.map((r) => parsePr(r)?.url).filter((u): u is string => Boolean(u))

/** Where adding a related PR is, from its stream's lines: a few plain words. */
export function relatedProgress(lines: Raw[]): string {
  const flow = lines.filter((l) => l.type === 'flow')
  const last = flow[flow.length - 1]
  if (!last) return 'Looking up the PR…'
  if (last.event === 'clone') {
    const pct = typeof last.percent === 'number' ? ` · ${last.percent}%` : ''
    return `Cloning ${str(last.repo) ?? 'the repository'}${pct}`
  }
  if (last.event === 'step') return 'Checking out the PR…'
  if (last.event === 'related' || last.event === 'exit') return 'Linking it to the review…'
  return 'Looking up the PR…'
}

// ------------------------------------------------------------------------------------------------ apps (stack group)

/** One repository's app in the card's stack group (status's `slot.apps`). */
export interface AppTab {
  repo: string
  primary: boolean
  /** app: runs in a slot of its own; uses: runs against a sibling's (a CLI); none: cannot run. */
  role: 'app' | 'uses' | 'none'
  /** The repositories it runs against. */
  uses: string[]
  state: string
  /** There is a page to show. */
  ready: boolean
  /** What the tab says: the repository, or the web app's name for one of a repository's several web apps
   * (the profile's `web_apps`). */
  label: string
  /** One of a repository's web apps rather than a repository of its own: shown with an app's icon. */
  web: boolean
}

export function toAppTabs(slot: unknown): AppTab[] {
  const apps = list((slot as Raw | null | undefined)?.apps)
  return apps
    .map((a, i): AppTab | null => {
      const repo = str(a.repo)
      if (!repo) return null
      const role = a.role === 'uses' || a.role === 'none' ? a.role : 'app'
      const state = str(a.state) ?? 'none'
      const uses = Array.isArray(a.uses) ? a.uses.map(str).filter((x): x is string => Boolean(x)) : str(a.uses) ? [str(a.uses)!] : []
      const label = str(a.label) ?? repo
      return { repo, primary: a.primary === undefined ? i === 0 : Boolean(a.primary), role, uses, state,
        ready: role === 'app' && state === 'running' && Boolean(str(a.url)), label, web: Boolean(str(a.of)) || label !== repo }
    })
    .filter((a): a is AppTab => Boolean(a))
}

/** The browser pane's tabs: one per app that runs in a page of its own, only when there are two or more. */
export function paneApps(apps: AppTab[]): AppTab[] {
  const own = apps.filter((a) => a.role === 'app')
  return own.length > 1 ? own : []
}

export const paneTabs = (slot: unknown): AppTab[] => paneApps(toAppTabs(slot))

/** One repository's app as a slot of its own (the main process resolves its page), or null when the card has no such
 * app. It keeps the card's machine, so a card on another machine resolves through that machine. */
export function appSlot(slot: unknown, repo: string): Raw | null {
  const s = slot as Raw | null | undefined
  const a = list(s?.apps).find((x) => x.repo === repo)
  if (!a) return null
  const own: Raw = { state: a.state, url: a.url ?? null, api: a.api ?? null, slot: a.slot ?? null, stack: a.stack ?? null }
  return s?.machine ? { ...own, machine: s.machine } : own
}

// ------------------------------------------------------------------------------------------------ where they meet

/** A contract between the card's repositories, from the cross-repository review's seam ledger (lib/flowmulti.py
 * seams): the two places, as `file:line` or `<name>:file:line` in a linked repository; what was compared; and whether
 * the sides agree, or the finding (XR-n) that says they do not. */
export interface Seam {
  sides: string[]
  what: string
  ok: boolean
  finding: string | null
  title: string | null
  /** How it is known (lib/flowmulti.py checked_seams): a disagreement its finding's check confirmed, else the review's
   * own word (unchecked). Null from an older engine. A disagreement the check disproved never arrives. */
  verified?: Verified | null
  /** The person decided the disagreement's finding: their choice (fix, drop, note, defer; on a review comment, drop,
   * ask). It then needs nothing, and says so. */
  decided?: string | null
}

export function toSeams(v: unknown): Seam[] {
  return list(v)
    .map((s): Seam | null => {
      const sides = Array.isArray(s.sides) ? s.sides.map(str).filter((x): x is string => Boolean(x)) : []
      if (!sides.length) return null
      return { sides, what: str(s.what) ?? '', ok: s.ok !== false, finding: str(s.finding), title: str(s.title),
        verified: verifiedOf(s), decided: str(s.decided) }
    })
    .filter((s): s is Seam => Boolean(s))
}

const DECIDED_WORDS: Record<string, string> = {
  fix: 'You chose to fix it', drop: 'You dropped it', note: 'You noted it and left it', defer: 'You left it for later',
  comment: 'You raised it with the author', ask: 'You asked the author about it'
}

/** What the person decided on a disagreement, in words, or null when it is still open. */
export const seamDecided = (s: Seam): string | null => (s.ok || !s.decided ? null : DECIDED_WORDS[s.decided] ?? 'You decided it')

/** The disagreements still open: not decided. */
export const openDisagreements = (seams: Seam[]): number => seams.filter((s) => !s.ok && !s.decided).length

/** Whether any seam rests on the review's word alone: one quiet line says so for the list. */
export const seamsUnchecked = (seams: Seam[]): boolean => seams.some((s) => s.verified === 'unchecked')

/** A reason worth showing: not empty, not a placeholder such as "x" or "tbd", and without the finding's key. */
export function seamReason(s: Seam): string | null {
  const text = (s.title ?? '').replace(/^\s*XR-\d+\s*[:\-\u2013\u2014]\s*/i, '').trim()
  return text.length < 4 || /^(x+|tbd|todo|n\/?a|none|-+|\.+)$/i.test(text) ? null : text
}

/** Whether a contract row starts with its two places shown: a disagreement the review gave no reason for, since its
 * places are all there is to go on. */
export const seamOpensWhere = (s: Seam): boolean => !s.ok && !seamReason(s)

/** The repositories a test scenario exercised on a card across several (test-report.md's `apps`). */
export const appsOf = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.map(str).filter((x): x is string => Boolean(x)))] : []

/** Status's contracts between the card's repositories, and the card's own repository's name (a side without a
 * `<name>:` prefix is in it). */
export function seamsOf(status: unknown): { seams: Seam[]; own: string | null } {
  const s = (status ?? {}) as Raw
  const repos = toCardRepos(s.repos)
  return { seams: spansRepos(repos) ? toSeams(s.seams) : [], own: repos.find((r) => r.primary)?.name ?? null }
}

/** A seam's side split into its repository (null: the card's own) and the place in it. */
export function seamSide(side: string, linked: string[]): { repo: string | null; at: string } {
  const m = /^([\w.-]+):(.+)$/.exec(side)
  return m && linked.includes(m[1]) ? { repo: m[1], at: m[2] } : { repo: null, at: side }
}
