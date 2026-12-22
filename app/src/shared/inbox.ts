// The Review board's inbox (design.md section 6, docs/shapes-review-inbox.md): every open PR on GitHub waiting on you,
// as flow home reads it through gh (GET /api/reviews/inbox), and a PR's light preview (GET /api/reviews/inbox/<o>/<n>/
// <number>). Nothing here is cloned or checked out. No Node, no DOM: unit-tested.
import type { TaskSummary } from './types'
import { toWorking, type Working } from './progress'

export type InboxChecks = 'passing' | 'failing' | 'pending' | 'none'

export interface InboxPr {
  /** owner/name#number */
  key: string
  repo: string
  number: number
  title: string
  url: string
  author: string | null
  updated: string | null
  draft: boolean
  /** "asked you", "asked <team>", "assigned to you", or, for a PR you reviewed before, "you approved", "you asked for
   *  changes", "you commented", "you started a review". */
  why: string
  files: number | null
  additions: number | null
  deletions: number | null
  checks: InboxChecks
  labels: string[]
  /** Your review was asked again after you reviewed. */
  reRequested: boolean
  /** Commits the author pushed since your latest review (0 when you have not reviewed, or nothing came since). */
  newCommits: number
  /** Whose turn it is: yours (asked, assigned and not reviewed, or pushed to since your review), or the author's (you
   *  reviewed it and nothing came since). */
  turn: 'yours' | 'author'

  /** When your review was asked (or the PR assigned): the tile's age. */
  requestedAt: string | null
  /** The review card for this PR, once one exists. */
  card: string | null
  /** The head commit; a glance is kept per head. */
  head: string | null
  /** What the PR changes underneath, once its glance is done (null before). */
  underneath: UnderneathFlags | null
  /** Start review was pressed and the card is being made; `startError` when that failed. */
  starting: boolean
  startError: string | null
  /** While it starts: how far along (getting the code, making the card) and roughly how long is left. */
  working: Working | null
  /** While it starts: the machine whose Flow update it waits for before anything is made there (said on the tile,
   *  with Cancel), else null. */
  startWaits: string | null
  /** In an organization whose single sign-on gh has not passed: only what GitHub's search shows (no files, checks
   *  or glance), and where to sign in (null when GitHub gave no link). */
  sso: { org: string; url: string | null } | null
}

export interface OrgProblem {
  org: string | null
  error: string
  /** A command that fixes it; null when none can (single sign-on: open `url` and sign in). */
  fix: string | null
  /** Where to sign in on github.com, for single sign-on. */
  url: string | null
  /** The organization's single sign-on keeps its PRs from Flow (the board's banner says so, once). */
  sso: boolean
}

/** A github.com page, or null: the only links the inbox opens. */
const githubUrl = (v: unknown): string | null =>
  typeof v === 'string' && /^https:\/\/github\.com\/[^\s]*$/.test(v) ? v : null

export interface Inbox {
  signedIn: boolean
  /** Why GitHub could not be read (signed out, gh missing, offline), and the command that fixes it. */
  error: string | null
  fix: string | null
  /** Organizations GitHub kept out of the answer (single sign-on), each with its fix; the rest still shows. */
  orgs: OrgProblem[]
  prs: InboxPr[]
  /** PRs waiting on you with no card yet: the sidebar's count. */
  count: number
  hidden: number
  /** Moves when a PR arrives, or a reviewer comments again on yours; the next ask waits on it (`after`). */
  seq: number
  /** Which answer this is, by the engine's own count of the answers it gave (lib/flowinbox.py): the app shows the
   * newest it was given, whichever of its requests brought it. Absent from an engine before it. */
  rev?: number
  checked: string | null
  /** GitHub could not be asked just now: \`prs\` are the ones last read, as of \`checked\` (the list only empties when
   *  GitHub says so). */
  stale: boolean
  /** Your own open PRs a reviewer is waiting on you in (Review comments, design.md section 21): the threads whose last
   *  word is someone else's, and whether changes are requested. */
  mine: MinePr[]
}

export interface MinePr {
  url: string
  waiting: number
  changesRequested: boolean
}

/** A card as the inbox reads it: its own PR and, on a card across repositories, its repositories, each with its PR
 * (status's or a tile's `repos`, design.md section 20). */
export interface CardPrs {
  pr?: { url?: string | null } | null
  repos?: unknown
}

/** Every PR of a card, by URL, each once: its own first, then each linked repository's. */
export function cardPrUrls(card: CardPrs | null | undefined): string[] {
  const repos = Array.isArray(card?.repos) ? (card.repos as { pr?: { url?: unknown } | null }[]) : []
  const urls = [card?.pr?.url, ...repos.map((r) => r?.pr?.url)].filter((u): u is string => typeof u === 'string' && Boolean(u))
  return [...new Map(urls.map((u) => [u.toLowerCase(), u])).values()]
}

/** What the inbox says of a card's PRs together: the threads waiting on the person on every one of them (a card
 * across repositories has one per repository), and changes requested on any; null when no reviewer waits on you on
 * any. */
export function mineFor(inbox: Inbox | null | undefined, card: CardPrs | null | undefined): MinePr | null {
  if (!inbox) return null
  const urls = new Set(cardPrUrls(card).map((u) => u.toLowerCase()))
  const found = inbox.mine.filter((m) => urls.has(m.url.toLowerCase()))
  if (!found.length) return null
  return { url: found[0].url, waiting: found.reduce((n, m) => n + m.waiting, 0), changesRequested: found.some((m) => m.changesRequested) }
}

/** What a PR can change under the screens (skills/glance-pr), in the order a reviewer signs off on them. */
export const UNDERNEATH = ['database', 'api', 'config', 'permissions', 'dependencies'] as const
export type UnderneathArea = (typeof UNDERNEATH)[number]
export type UnderneathFlags = Record<UnderneathArea, boolean>
export const UNDERNEATH_LABEL: Record<UnderneathArea, string> = {
  database: 'Database', api: 'API', config: 'Config and env', permissions: 'Permissions', dependencies: 'Dependencies'
}
/** The board's chips: only what is risky to ship, the database and the API. */
export const UNDERNEATH_CHIP: Partial<Record<UnderneathArea, { label: string; title: string }>> = {
  database: { label: 'DB', title: 'Changes the database' },
  api: { label: 'API', title: 'Changes the API' }
}

/** GET /api/reviews/inbox/<o>/<n>/<number>/glance: what the PR changes, from its description and diff, before the
 * review (skills/glance-pr). */
export interface Glance {
  state: 'ready' | 'running' | 'failed' | 'none'
  head: string | null
  summary: string[]
  underneath: Record<UnderneathArea, { changed: boolean; what: string[] }> | null
  /** The diff was cut at 200 KB, or GitHub would not give it (the glance then reads only the files). */
  truncated: boolean
  diffError: string | null
  error: string | null
  /** While it reads: how far along, and roughly how long is left. */
  working: Working | null
}

export function toGlance(raw: unknown): Glance {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const st = ['ready', 'running', 'failed', 'none'].includes(r.state as string) ? (r.state as Glance['state']) : 'failed'
  const u = r.underneath && typeof r.underneath === 'object' ? (r.underneath as Record<string, Raw>) : null
  return {
    state: st, head: str(r.head),
    summary: Array.isArray(r.summary) ? r.summary.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())) : [],
    underneath: u ? Object.fromEntries(UNDERNEATH.map((a) => {
      const v = (u[a] && typeof u[a] === 'object' ? u[a] : {}) as Raw
      return [a, { changed: v.changed === true, what: Array.isArray(v.what) ? v.what.filter((w): w is string => typeof w === 'string') : [] }]
    })) as Glance['underneath'] : null,
    truncated: r.truncated === true, diffError: str(r.diff_error), error: str(r.error), working: toWorking(r.working)
  }
}

function toFlags(v: unknown): UnderneathFlags | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Raw
  return Object.fromEntries(UNDERNEATH.map((a) => [a, r[a] === true])) as UnderneathFlags
}

export interface InboxCheck {
  name: string
  state: string
  url: string | null
}

export interface InboxReviewer {
  login: string
  team: boolean
  /** requested, approved, changes_requested, commented, dismissed */
  state: string
}

export interface InboxArea {
  area: string
  files: number
  changed: number
}

export interface InboxPreview {
  key: string
  head: string | null
  repo: string
  number: number
  title: string
  url: string
  body: string
  author: string | null
  draft: boolean
  state: string
  additions: number
  deletions: number
  filesTotal: number
  files: { path: string; additions: number; deletions: number }[]
  areas: InboxArea[]
  checks: InboxCheck[]
  checksState: string | null
  reviewers: InboxReviewer[]
  conversation: number
  card: string | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])
const CHECKS: InboxChecks[] = ['passing', 'failing', 'pending', 'none']

export function toInboxPr(r: Raw): InboxPr | null {
  const repo = str(r.repo)
  const number = num(r.number)
  if (!repo || !number) return null
  return {
    key: str(r.key) ?? `${repo}#${number}`, repo, number, title: str(r.title) ?? `#${number}`,
    url: str(r.url) ?? `https://github.com/${repo}/pull/${number}`, author: str(r.author), updated: str(r.updated),
    draft: r.draft === true, why: str(r.why) ?? 'asked you', files: num(r.files), additions: num(r.additions),
    deletions: num(r.deletions), checks: CHECKS.includes(r.checks as InboxChecks) ? (r.checks as InboxChecks) : 'none',
    labels: Array.isArray(r.labels) ? r.labels.filter((l): l is string => typeof l === 'string') : [],
    reRequested: r.re_requested === true, newCommits: Math.max(0, num(r.new_commits) ?? 0),
    turn: r.turn === 'author' ? 'author' : 'yours', requestedAt: str(r.requested_at) ?? str(r.updated), card: str(r.card),
    head: str(r.head), underneath: toFlags(r.underneath),
    starting: r.starting === true, startError: str(r.start_error), working: toWorking(r.working), sso: toSso(r.sso),
    startWaits: r.starting === true && r.start_waits && typeof r.start_waits === 'object' ? str((r.start_waits as Raw).machine) : null
  }
}

function toSso(v: unknown): InboxPr['sso'] {
  const o = v && typeof v === 'object' ? (v as Raw) : null
  const org = o ? str(o.org) : null
  return org ? { org, url: githubUrl(o!.url) } : null
}

/** GET /api/reviews/inbox as the app shows it. */
export function toInbox(raw: unknown): Inbox {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const prs = list(r.prs).map(toInboxPr).filter((p): p is InboxPr => p !== null)
  return {
    signedIn: r.signed_in !== false, error: str(r.error), fix: str(r.fix),
    // An older engine has no `sso`: single sign-on is the line with a sign-on link and no command.
    orgs: list(r.errors).map((e) => ({
      org: str(e.org), error: str(e.error) ?? 'GitHub left some PRs out.', fix: str(e.fix), url: githubUrl(e.url),
      sso: typeof e.sso === 'boolean' ? e.sso : !str(e.fix) && githubUrl(e.url) !== null
    })),
    prs, count: num(r.count) ?? prs.filter((p) => !p.card && p.turn === 'yours').length, hidden: num(r.hidden) ?? 0, seq: num(r.seq) ?? 0, ...(num(r.rev) != null ? { rev: num(r.rev)! } : {}),
    checked: str(r.checked), stale: r.stale === true,
    mine: list(r.mine).map((m) => ({ url: str(m.url) ?? '', waiting: num(m.waiting) ?? 0, changesRequested: m.changes_requested === true }))
      .filter((m) => m.url && (m.waiting > 0 || m.changesRequested))
  }
}

/** Whether the inbox has something to say on the Review board (tiles, or a line on why some or all are missing), so
 * the board shows its Waiting for you column even with no review cards yet. */
export function inboxSays(inbox: Inbox | null, waiting: number): boolean {
  return waiting > 0 || (inbox != null && (!inbox.signedIn || inbox.orgs.length > 0 || inbox.error != null))
}

/** GET /api/reviews/inbox/<owner>/<name>/<number> as the preview shows it. */
export function toInboxPreview(raw: unknown): InboxPreview {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Raw
  const repo = str(r.repo) ?? ''
  const number = num(r.number) ?? 0
  const files = list(r.files).filter((f) => str(f.path)).map((f) => ({ path: String(f.path), additions: num(f.additions) ?? 0, deletions: num(f.deletions) ?? 0 }))
  return {
    key: str(r.key) ?? `${repo}#${number}`, head: str(r.head), repo, number, title: str(r.title) ?? `#${number}`,
    url: str(r.url) ?? `https://github.com/${repo}/pull/${number}`, body: typeof r.body === 'string' ? r.body : '',
    author: str(r.author), draft: r.draft === true, state: str(r.state) ?? 'open',
    additions: num(r.additions) ?? 0, deletions: num(r.deletions) ?? 0, filesTotal: num(r.files_total) ?? files.length, files,
    areas: list(r.areas).filter((a) => str(a.area)).map((a) => ({ area: String(a.area), files: num(a.files) ?? 0, changed: num(a.changed) ?? 0 })),
    checks: list(r.checks).filter((c) => str(c.name)).map((c) => ({ name: String(c.name), state: str(c.state) ?? 'pending', url: str(c.url) })),
    checksState: str(r.checks_state),
    reviewers: list(r.reviewers).filter((v) => str(v.login)).map((v) => ({ login: String(v.login), team: v.team === true, state: str(v.state) ?? 'requested' })),
    conversation: num(r.conversation) ?? 0, card: str(r.card)
  }
}

/**
 * The tiles of "Waiting for you": the inbox's PRs that are your turn, with no review card yet. A card on any machine
 * counts (the boards merge machines; the inbox is this Mac's), so the tile leaves as its card arrives.
 */
export function waitingTiles(inbox: Inbox | null | undefined, tasks: TaskSummary[] | undefined): InboxPr[] {
  return uncarded(inbox, tasks).filter((p) => p.turn === 'yours')
}

/** The PRs you reviewed outside Flow that wait on their author (nothing pushed since): tiles in "Waiting on author",
 * beside the review cards there. */
export function authorTiles(inbox: Inbox | null | undefined, tasks: TaskSummary[] | undefined): InboxPr[] {
  return uncarded(inbox, tasks).filter((p) => p.turn === 'author')
}

function uncarded(inbox: Inbox | null | undefined, tasks: TaskSummary[] | undefined): InboxPr[] {
  if (!inbox) return []
  const carded = new Set((tasks ?? []).filter((t) => t.kind === 'review' && t.pr?.url).map((t) => t.pr!.url.toLowerCase()))
  return inbox.prs.filter((p) => !p.card && !carded.has(p.url.toLowerCase()))
}

/** The organizations whose single sign-on keeps their PRs from Flow, each with GitHub's link to allow it: the board's
 * one banner. */
export function ssoOrgs(inbox: Inbox | null | undefined): { org: string; url: string }[] {
  const out = new Map<string, string>()
  for (const o of inbox?.orgs ?? []) if (o.sso && o.org && o.url && !out.has(o.org)) out.set(o.org, o.url)
  return [...out].map(([org, url]) => ({ org, url }))
}

/** "Acme hides its pull requests ...", "Acme and Globex hide their pull requests ...". */
export function ssoBannerWords(orgs: string[]): string {
  const names = orgs.length <= 2 ? orgs.join(' and ') : `${orgs.slice(0, -1).join(', ')} and ${orgs[orgs.length - 1]}`
  return orgs.length === 1 ? `${names} hides its pull requests from Flow until you allow it.`
    : `${names} hide their pull requests from Flow until you allow it.`
}

/** "2 new commits since your review". */
export const newCommitsLabel = (n: number) => `${n} new commit${n === 1 ? '' : 's'} since your review`

/** "3 files · +40 −5", or what is known of it. */
export function sizeLabel(p: { files: number | null; additions: number | null; deletions: number | null }): string {
  const parts = [p.files != null ? `${p.files} file${p.files === 1 ? '' : 's'}` : null,
    p.additions != null || p.deletions != null ? `+${p.additions ?? 0} −${p.deletions ?? 0}` : null]
  return parts.filter(Boolean).join(' · ')
}

/** A check's state in one word: passed, failed, running, skipped. */
export function checkWord(state: string): 'passed' | 'failed' | 'running' | 'skipped' {
  const s = state.toLowerCase()
  if (['success', 'neutral'].includes(s)) return 'passed'
  if (['failure', 'error', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(s)) return 'failed'
  if (['skipped', 'stale'].includes(s)) return 'skipped'
  return 'running'
}

/** The summary line of a PR's checks: "4 passed, 1 failed", or "No checks". */
export function checksSummary(checks: InboxCheck[]): string {
  if (!checks.length) return 'No checks'
  const n = { passed: 0, failed: 0, running: 0, skipped: 0 }
  for (const c of checks) n[checkWord(c.state)]++
  return (['failed', 'running', 'passed', 'skipped'] as const).filter((k) => n[k]).map((k) => `${n[k]} ${k}`).join(', ')
}

const REVIEWER_STATE: Record<string, string> = {
  approved: 'Approved', changes_requested: 'Changes requested', commented: 'Commented', dismissed: 'Dismissed', pending: 'Started a review'
}

export interface ReviewerRow {
  login: string
  team: boolean
  /** Their latest review (approved, changes_requested, ...), or null when they have not reviewed. */
  review: string | null
  /** Their review is asked (again, when they have reviewed). */
  asked: boolean
  /** "Changes requested, asked again", "Approved", "Asked". */
  words: string
}

/** One row per person or team: their latest review, and whether they are asked (again). */
export function reviewerRows(reviewers: InboxReviewer[]): ReviewerRow[] {
  const rows = new Map<string, ReviewerRow>()
  for (const r of reviewers) {
    const k = `${r.team ? 'team:' : ''}${r.login.toLowerCase()}`
    const row = rows.get(k) ?? { login: r.login, team: r.team, review: null, asked: false, words: '' }
    if (r.state === 'requested') row.asked = true
    else row.review = r.state
    rows.set(k, row)
  }
  return [...rows.values()].map((r) => ({
    ...r,
    words: r.review ? `${REVIEWER_STATE[r.review] ?? r.review}${r.asked ? ', asked again' : ''}` : 'Asked'
  }))
}

/** owner/name#number into the route's path: owner/name/number. */
export function inboxPath(key: string): string {
  const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(key)
  if (!m) throw new Error(`${key} is not owner/name#number`)
  return `${m[1]}/${m[2]}/${m[3]}`
}
