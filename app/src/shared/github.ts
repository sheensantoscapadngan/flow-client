// A PR as GitHub has it now (design.md section 15): what lib/flowgithub.py pr_details() gives and flow puts in a
// task's `pr`. Read tolerantly: until flow adds the details, `pr` has only its number, title and state, and every
// part here is simply absent.
import { isGithubUrl } from './review'

export type CiState = 'passing' | 'failing' | 'running' | 'none'
export type ReviewDecision = 'approved' | 'changes_requested' | 'review_required'

export interface Person {
  login: string
  name: string | null
  avatar: string | null
  bot: boolean
}

export interface Reviewer extends Person {
  /** approved, changes_requested, commented, dismissed, pending, or requested (asked, not reviewed yet). */
  state: string | null
  team: boolean
  /** The commit their latest review was left on: what "Since <reviewer>'s review" diffs from. */
  commit?: string
}

export interface Check {
  name: string
  workflow: string | null
  state: 'passing' | 'failing' | 'running' | 'skipped'
  url: string | null
  duration: number | null
}

export interface PrComment extends Person {
  body: string
  created: string | null
  url: string | null
}

export interface PrDetails {
  number: number
  url: string
  title: string
  state: 'open' | 'draft' | 'merged' | 'closed' | null
  author: Person | null
  body: string
  labels: { name: string; color: string | null }[]
  additions: number | null
  deletions: number | null
  changedFiles: number | null
  conflicts: boolean
  reviewDecision: ReviewDecision | null
  reviews: Reviewer[]
  checks: { state: CiState; total: number; passing: number; failing: number; running: number; items: Check[] } | null
  comments: { count: number; latest: PrComment[] } | null
  links: { conversation: string; files: string; checks: string }
  updated: string | null
}

type Raw = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {})
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter((x): x is Raw => Boolean(x) && typeof x === 'object') : [])
/** Only GitHub's own https pages and avatars are shown or opened. */
const ghUrl = (v: unknown): string | null => (isGithubUrl(v) ? (v as string) : null)
const avatarUrl = (v: unknown): string | null => {
  const s = str(v)
  return s && /^https:\/\/(avatars\.githubusercontent\.com|github\.com)\//.test(s) ? s : null
}

function person(v: unknown): Person | null {
  if (typeof v === 'string') return v ? { login: v, name: null, avatar: null, bot: false } : null
  const r = obj(v)
  const login = str(r.login)
  if (!login) return null
  return { login, name: str(r.name), avatar: avatarUrl(r.avatar ?? r.avatar_url ?? r.avatarUrl), bot: Boolean(r.bot) }
}

const CHECK_STATES = ['passing', 'failing', 'running', 'skipped'] as const
const CI_STATES = ['passing', 'failing', 'running', 'none'] as const
const DECISIONS = ['approved', 'changes_requested', 'review_required'] as const

/** The details in a task's `pr`, or null when it has no PR (or not even its URL). Status nests what GitHub says
 * under `details` (lib/flowapi.py), beside flow's own url, number and state; both shapes are read. */
export function toPrDetails(v: unknown): PrDetails | null {
  const r = { ...obj(v), ...obj(obj(v).details) }
  const url = ghUrl(r.url)
  const number = num(r.number) ?? Number(/\/pull\/(\d+)/.exec(url ?? '')?.[1] ?? NaN)
  if (!url || !Number.isFinite(number)) return null
  const c = r.checks && typeof r.checks === 'object' ? obj(r.checks) : null
  const state = str(r.state)
  const decision = str(r.review_decision ?? r.reviewDecision)?.toLowerCase()
  const comments = r.comments && typeof r.comments === 'object' && !Array.isArray(r.comments) ? obj(r.comments) : null
  const links = obj(r.links)
  return {
    number,
    url,
    title: str(r.title) ?? '',
    state: state && ['open', 'draft', 'merged', 'closed'].includes(state) ? (state as PrDetails['state']) : r.draft ? 'draft' : null,
    author: person(r.author),
    body: str(r.body) ?? '',
    labels: arr(r.labels).map((l) => ({ name: str(l.name) ?? '', color: str(l.color) })).filter((l) => l.name)
      .concat((Array.isArray(r.labels) ? r.labels : []).filter((l): l is string => typeof l === 'string').map((name) => ({ name, color: null }))),
    additions: num(r.additions),
    deletions: num(r.deletions),
    changedFiles: num(r.changed_files ?? r.changedFiles),
    conflicts: Boolean(r.conflicts),
    reviewDecision: (DECISIONS as readonly string[]).includes(decision ?? '') ? (decision as ReviewDecision) : null,
    reviews: arr(r.reviews).map((x) => {
      const p = person(x)
      const commit = str(x.commit)
      return p ? { ...p, state: str(x.state)?.toLowerCase() ?? null, team: Boolean(x.team), ...(commit && /^[0-9a-f]{7,40}$/.test(commit) ? { commit } : {}) } : null
    }).filter((x): x is Reviewer => Boolean(x)),
    checks: c && {
      state: (CI_STATES as readonly string[]).includes(String(c.state)) ? (c.state as CiState) : 'none',
      total: num(c.total) ?? 0,
      passing: num(c.passing) ?? 0,
      failing: num(c.failing) ?? 0,
      running: num(c.running) ?? 0,
      items: arr(c.items).map((i) => ({
        name: str(i.name) ?? '',
        workflow: str(i.workflow),
        state: (CHECK_STATES as readonly string[]).includes(String(i.state)) ? (i.state as Check['state']) : 'running',
        url: ghUrl(i.url) ?? (str(i.url) && /^https:\/\//.test(String(i.url)) ? String(i.url) : null),
        duration: num(i.duration)
      })).filter((i) => i.name)
    },
    comments: comments && {
      count: num(comments.count) ?? 0,
      latest: arr(comments.latest).map((x) => {
        const p = person(x)
        return p ? { ...p, body: str(x.body) ?? '', created: str(x.created), url: ghUrl(x.url) } : null
      }).filter((x): x is PrComment => Boolean(x))
    },
    links: {
      conversation: ghUrl(links.conversation) ?? url,
      files: ghUrl(links.files) ?? `${url}/files`,
      checks: ghUrl(links.checks) ?? `${url}/checks`
    },
    updated: str(r.updated)
  }
}

/** Whether flow has given more than the PR's link and title (so there is a description to read, in a change's ⋯). */
export function hasDetails(d: PrDetails | null): boolean {
  return Boolean(d && (d.checks || d.reviews.length || d.body || d.additions != null || d.comments))
}

/**
 * A PR description's words without its Markdown, for the preview "The author says" shows while it is collapsed
 * (authorWords): headings (a template's "Summary", "Testing") go whole; list, quote and emphasis marks, images, HTML comments
 * and code blocks go; a link keeps its text and a code span its words; a list item ends with a full stop. What is left
 * is one run of text.
 */
export function descriptionGist(body: string): string {
  return body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .split('\n')
    .filter((l) => !/^\s{0,3}#{1,6}(\s|$)/.test(l))
    // A list item is a sentence of its own: it ends with a full stop unless it has its own.
    .map((l) => /^\s{0,3}([-*+]|\d+[.)])\s+/.test(l) ? l.trimEnd().replace(/([^.!?:;])$/, '$1.') : l)
    .map((l) => l.replace(/^\s{0,3}(>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim())
    .filter((l) => l && !/^([-*_]\s*){3,}$/.test(l))
    .join(' ')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/<[^>]+>/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Where the app keeps whether "The author says" is open: one choice for every review, kept across restarts. */
export const AUTHOR_OPEN_KEY = 'flow.authorSaysOpen'
/** The kept choice as stored (`'1'` open); collapsed when nothing was chosen yet or it can't be read. */
export const readAuthorOpen = (stored: string | null | undefined): boolean => stored === '1'
export const storeAuthorOpen = (open: boolean): string | null => (open ? '1' : null)

/**
 * What "The author says" shows of a PR description: collapsed (the default, and what the person last chose on any
 * review) its first words without the Markdown, as a few lines to open; open, all of it, with a way to fold it back.
 * `none`: the author left it empty. A description with no words to preview (only headings, images or code) is shown as
 * it is: there is nothing shorter to fold it to.
 */
export type AuthorWords = { kind: 'none' } | { kind: 'preview'; gist: string } | { kind: 'full'; folds: boolean }

export function authorWords(body: string, open: boolean): AuthorWords {
  if (!body.trim()) return { kind: 'none' }
  const gist = descriptionGist(body)
  if (!gist) return { kind: 'full', folds: false }
  return open ? { kind: 'full', folds: true } : { kind: 'preview', gist }
}

export function ciWords(c: PrDetails['checks']): string | null {
  if (!c || c.state === 'none' || !c.total) return null
  if (c.state === 'failing') return `${c.failing} of ${c.total} checks failing`
  if (c.state === 'running') return `${c.running} of ${c.total} checks running`
  return c.total === 1 ? 'Check passed' : `${c.total} checks passed`
}

export function decisionWords(d: ReviewDecision | null): string | null {
  return d === 'approved' ? 'Approved' : d === 'changes_requested' ? 'Changes requested' : d === 'review_required' ? 'Review required' : null
}

/**
 * Who reviewed a pull request, in a line beside their faces (QA fresh P5: faces alone said nothing until hovered):
 * "Priya approved, Sam commented", grouped by what each did, at most two names a group.
 */
export function reviewersLine(people: Reviewer[]): string {
  const name = (r: Reviewer) => {
    const n = (r.name && r.name !== r.login ? r.name.split(/\s+/)[0] : r.login) || r.login
    return n.charAt(0).toUpperCase() + n.slice(1)
  }
  const names = (rs: Reviewer[]) =>
    rs.length <= 2 ? rs.map(name).join(' and ') : `${name(rs[0])}, ${name(rs[1])} and ${rs.length - 2} more`
  const groups: [Reviewer[], (many: boolean) => string][] = [
    [people.filter((r) => r.state === 'approved'), () => 'approved'],
    [people.filter((r) => r.state === 'changes_requested'), () => 'asked for changes'],
    [people.filter((r) => r.state === 'commented'), () => 'commented'],
    [people.filter((r) => !['approved', 'changes_requested', 'commented'].includes(r.state ?? '')), (many) => (many ? 'are reviewing' : 'is reviewing')]
  ]
  return groups.filter(([rs]) => rs.length).map(([rs, verb]) => `${names(rs)} ${verb(rs.length > 1)}`).join(', ')
}

export function reviewWords(state: string | null): string {
  switch (state) {
    case 'approved':
      return 'Approved'
    case 'changes_requested':
      return 'Requested changes'
    case 'commented':
      return 'Commented'
    case 'dismissed':
      return 'Dismissed'
    case 'pending':
      return 'Reviewing'
    default:
      return 'Asked to review'
  }
}

/** A check's run time: "42s", "3m 05s". */
export function duration(s: number | null): string {
  if (s == null) return ''
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${m % 60}m`
}

/** A finished card's strip, in words: "Finished · PR #42 merged", "… approved", or the PR as it stands. */
export function finishedDetail(pr: PrDetails | null): string {
  if (!pr) return 'Finished'
  const how = pr.state === 'merged' ? 'merged' : pr.state === 'closed' ? 'closed' : pr.reviewDecision === 'approved' ? 'approved'
    : pr.reviewDecision === 'changes_requested' ? 'has changes requested' : pr.state === 'draft' ? 'in draft' : 'open'
  return `Finished · PR #${pr.number} ${how}`
}
