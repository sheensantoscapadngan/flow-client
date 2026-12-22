// A review card's Findings (design.md section 32): one row per problem, however many places found it. flow already
// puts the reviews' repeats and the failing tests under the finding they show (bin/flow fold_findings,
// attach_scenarios); the walkthrough's risks to decide and points worth raising restate the same problems in prose, so
// each goes under the finding it is about, and stands as a row of its own only when it is about none. The person's
// own findings (Add a finding, a highlight, the pane) join the list as Yours. Each row ends as your comment on the PR
// or dropped; nothing is decided by default. A review goes in rounds (design.md section 31): what turns up after your
// comments are up (a case you added that fails, a follow-up round's own review) is the next round's, decided the same way.
import type { ChangeChoice, ChoiceUnder } from './behaviour'
import { displayText, nameOf } from './display'
import { openOf, tabCount } from './open'
import type { Page } from './page'
import { fillBlobLinks, LIKELIHOOD_LABEL, type ReviewView } from './review'
import type { CarriedDecision, DiscussPoint, Finding, FindingScenario, OwnFinding, Restated, RoundFinding, TaskStatus } from './types'

export type RowState = 'open' | 'comment' | 'drop'

export interface FindingRow {
  /** What a decision is kept under: the finding's key, `own:<point id>`, or the walkthrough's `risk:1` / `raise:2`. */
  key: string
  source: 'found' | 'own' | 'point'
  title: string
  /** What goes wrong, in plain words. */
  what: string | null
  /** Who it hits, and how often, in plain words (the confirmation's `who`); an older finding's trigger. */
  who: string | null
  severity: string | null
  /** everyday, realistic, contrived; null when not judged. */
  likelihood: string | null
  /** About the code alone (a cleanup): folded at the end. */
  tidy: boolean
  /** The check could not confirm it. */
  unsure: boolean
  /** A confirmed defect: one of "Comment on all N clear defects". */
  clear: boolean
  finding: Finding | null
  /** The failing tests that show it. */
  scenarios: FindingScenario[]
  /** What the walkthrough says about it: its risk or point worth raising. */
  points: ChangeChoice[]
  /** The walkthrough's own risk or point, on a row of its own. */
  choice: ChangeChoice | null
  /** What else the row covers, beyond `points`: the faults the walkthrough states that are the same problem, and on a
   * choice's own row the points under it. Its one answer settles them all. */
  covers?: Restated[]
  /** The person's own point (a finding of their own). */
  point: DiscussPoint | null
  state: RowState
  /** What goes up as your comment: the draft once Flow has written it, else the point you raise; once posted, where it
   * is on GitHub (`url`). */
  comment: { text: string; drafted: boolean; posted: boolean; url?: string | null } | null
  /** The comment Flow suggests when you click Comment on it. */
  suggested: string
  /** The round it is decided in: 1 is your first review, each round after it the next. */
  round: number
  /** What its comment's draft is under (the finding's id, or the discussion point a later round's finding is kept as). */
  draftId: string | null
  /** The person's own note on their decision (Add a note): how the comment should read, or why they dropped it. */
  said: string | null
  /** It restates a finding dropped in an earlier round: that drop stands for it, with its note or reason. Kept as
   * decided; nothing to undo or note on it. */
  carried: CarriedDecision | null
  /** Decided in its own conversation, not on the row (bin/flow finding_decided): the row says so. */
  inConversation?: boolean
}

export interface FindingsModel {
  /** Yours first, then the rest by severity and likelihood. */
  rows: FindingRow[]
  /** Tidy-ups, in the same order. */
  tidy: FindingRow[]
  /** The walkthrough's choices that went under a finding: their decisions are the finding's. */
  folded: Set<string>
  tally: Tally
  /** The findings a seen failure also shows (the Behaviour page's `claimed_findings`, shared/page.ts): each is decided
   * on its broken row there, so it is in neither list here; the row's pane reads it from here, and the tally and `left`
   * count it. */
  claimed: FindingRow[]
  /** What is still to decide, here and on Behaviour: what every place that says what is left reads. */
  left: Left
  /** How many rows still to decide are about code that changed since Flow checked them (`changed`): said once, above
   * the list (changedLine), never on each row. They sort last among the rows to decide. */
  changed: number
}

/** Your review so far, wherever each finding is decided (here, or on its Doesn't work row on Behaviour). */
export interface Tally {
  comments: number
  dropped: number
  /** Distinct problems still to decide: `left.total`. */
  left: number
  total: number
}

/**
 * What is still to decide, wherever it is decided: on Findings or Decisions (a review's Needs you and tidy-ups, a
 * build's serious findings), and on Behaviour, where a finding a seen failure shows is decided on its Doesn't work row.
 * The one count every place that says what is left reads (the Findings tab, each Doesn't work row, the Next panel, the
 * comments it holds back), so none says "All decided" while one is left anywhere. A review's comes with its findings
 * (findingsModel), a build's from its open list (buildLeft).
 */
export interface Left {
  total: number
  /** On Findings: Needs you and the tidy-ups. */
  findings: number
  /** Of those, the tidy-ups. */
  tidy: number
  /** On Behaviour. */
  behaviour: number
  /** The Doesn't work rows still waiting on a decision, in the page's order, each with how many. */
  rows: { key: string; title: string; left: number }[]
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }
const LIKELIHOOD_RANK: Record<string, number> = { everyday: 0, realistic: 1, contrived: 2 }
const IMPACT_RANK: Record<string, number> = { serious: 0, moderate: 1, minor: 2 }

/** The likelihood as a small word on the row ("Likely", "Uncommon", "Unlikely"); null when not judged. */
export function likelihoodWord(l: string | null | undefined): string | null {
  return l && l !== 'unknown' ? LIKELIHOOD_LABEL[l] ?? null : null
}

/** A row still to decide whose code changed since Flow checked it: read after the ones whose code stands. */
const changedOpen = (r: Pick<FindingRow, 'state' | 'finding'>): boolean => r.state === 'open' && Boolean(r.finding?.changed)

/** The one line for the findings about code that changed since ("3 findings are about code that changed since Flow
 * checked them. They are last in the list."); null when there is none. */
export function changedLine(n: number): string | null {
  if (!n) return null
  return n === 1 ? '1 finding is about code that changed since Flow checked it. It is last in the list.'
    : `${n} findings are about code that changed since Flow checked them. They are last in the list.`
}

/** Severity, then likelihood, then impact: the order the rows are read in. */
export function rowOrder(a: Pick<FindingRow, 'severity' | 'likelihood' | 'finding'>, b: Pick<FindingRow, 'severity' | 'likelihood' | 'finding'>): number {
  const s = (r: typeof a) => SEVERITY_RANK[r.severity ?? ''] ?? 4
  const l = (r: typeof a) => LIKELIHOOD_RANK[r.likelihood ?? ''] ?? 3
  const i = (r: typeof a) => IMPACT_RANK[r.finding?.impact ?? ''] ?? 3
  return s(a) - s(b) || l(a) - l(b) || i(a) - i(b)
}

const STOP = new Set(['that', 'this', 'with', 'from', 'when', 'what', 'which', 'their', 'there', 'they', 'them', 'have', 'into',
  'than', 'then', 'only', 'also', 'does', 'each', 'every', 'more', 'most', 'some', 'same', 'will', 'would', 'could', 'should',
  'your', 'yours', 'about', 'after', 'before', 'while', 'where', 'other', 'these', 'those', 'still', 'even', 'just', 'like',
  'page', 'user', 'users', 'shows', 'show'])

/** The words that say what a text is about: lower case, four letters or more, with plural and -ing/-ed endings off. */
function words(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) {
    if (w.length < 4 || STOP.has(w)) continue
    out.add(w.replace(/(?:ing|ed|es|s)$/, '') || w)
  }
  return out
}

const findingText = (f: Finding) => [f.title, f.problem, f.consequence, f.failure_scenario, f.trigger].filter(Boolean).join(' ')

/**
 * The finding a walkthrough choice restates: for a point worth raising, the one at the code it names (the same line,
 * else the nearest within three lines of the same file); otherwise the one whose words it shares most, by at least
 * three words and more than any other. Null when it is about none.
 */
export function matchChoice(c: Pick<ChangeChoice, 'title' | 'detail' | 'ref' | 'body'>, found: Finding[]): Finding | null {
  const ref = c.ref ? /^(?:[\w.-]+:)?([^:\s]+):(\d+)/.exec(c.ref) : null
  if (ref) {
    const [file, line] = [ref[1], Number(ref[2])]
    const near = found.filter((f) => f.file && (f.file === file || f.file.endsWith(`/${file}`) || file.endsWith(`/${f.file}`)) && f.line != null && Math.abs(f.line - line) <= 3)
      .sort((a, b) => Math.abs(a.line! - line) - Math.abs(b.line! - line))
    if (near[0]) return near[0]
  }
  const mine = words([c.title, c.detail, c.body].filter(Boolean).join(' '))
  const scored = found.map((f) => ({ f, n: [...words(findingText(f))].filter((w) => mine.has(w)).length })).sort((a, b) => b.n - a.n)
  if (!scored[0] || scored[0].n < 3 || (scored[1] && scored[1].n === scored[0].n)) return null
  return scored[0].f
}

/** A failing test as its card shows it: its name, what it expected and what it got, each as a sentence. */
export function scenarioParts(s: FindingScenario): { name: string; expected: string; got: string } {
  return {
    name: nameOf(s.name?.replace(/^["“]|["”]$/g, ''), 'A test'),
    expected: sentence(upperFirst(stripEnd(s.expected ?? ''))),
    got: sentence(upperFirst(stripEnd(s.actual || s.note || '')))
  }
}

const upperFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
const stripEnd = (t: string) => t.trim().replace(/[.;:,]+$/, '')
const lowerFirst = (t: string) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t)
const sentence = (t: string | null | undefined) => {
  const x = (t ?? '').replace(/\s+/g, ' ').trim()
  return x ? (/[.!?]$/.test(x) ? x : `${x}.`) : ''
}

/** The comment Flow suggests for a finding: what goes wrong, then what to ask, in the reviewer's voice. */
export function suggestComment(f: Pick<Finding, 'failure_scenario' | 'consequence' | 'problem' | 'fix'> | null, points: (Pick<ChangeChoice, 'detail' | 'kind'> & { askLine?: string | null })[] = [], fallback = ''): string {
  const what = sentence(f?.failure_scenario || f?.consequence || f?.problem || fallback)
  // What the point asks, else what it says.
  const raised = points.find((p) => p.kind === 'raise' && (p.askLine || p.detail))
  const asked = raised?.askLine || raised?.detail
  const ask = asked ? sentence(asked.charAt(0).toUpperCase() + asked.slice(1)) : f?.fix ? sentence(`Suggested fix: ${lowerFirst(f.fix)}`) : ''
  return [what, ask].filter(Boolean).join(' ')
}

export interface FindingsInput {
  v: Pick<ReviewView, 'findings' | 'groups' | 'decisions' | 'drafts' | 'posted'> & Partial<Pick<ReviewView, 'followup' | 'pr'>>
  /** The review's discussion points (status `discuss.points`): the person's own findings among them. */
  points?: DiscussPoint[]
  /** The walkthrough's risks to decide and points worth raising. */
  choices?: ChangeChoice[]
  /** What was answered for a walkthrough choice ("Comment on it", "Drop it"), as the record has it. */
  answered?: (c: ChangeChoice) => string | null
  /** Where the engine placed each choice that restates a finding or a risk (the record's `choices`, bin/flow
   * fold_choices); absent from an older engine, when the app matches them itself (matchChoice). */
  under?: Map<string, ChoiceUnder>
  /** What else each choice covers (the engine's too: ChoiceMatches `covers`). */
  covers?: Map<string, Restated[]>
  /** The Behaviour page (shared/page.ts): the findings its Doesn't work rows decide (`claimed`) are left out of the
   * lists here, and counted with what is left, row by row. */
  page?: Pick<Page, 'broken' | 'claimed'> | null
}

const isOwn = (p: DiscussPoint) => !p.finding && !p.round && (p.decision === 'comment' || p.decision === 'ask')

export function findingsModel({ v, points = [], choices = [], answered = () => null, under: placed, covers, page }: FindingsInput): FindingsModel {
  const keys = (['judgment', 'defect', 'cleanup', 'unsure'] as const).flatMap((g) => v.groups[g])
  const found = keys.map((k) => v.findings.get(k)).filter((f): f is Finding => Boolean(f))
  // A comment's text: the draft once written (posted or not), else the point you raise.
  const draftOf = (id: string) => v.drafts.find((d) => d.ids.includes(id)) ?? null
  const postedOf = (id: string) => v.posted.some((p) => p.ids.includes(id))
  const comment = (id: string, note: string | null | undefined, fallback: string) => {
    const d = draftOf(id)
    const up = v.posted.find((p) => p.ids.includes(id))
    return { text: fillBlobLinks(d?.body || up?.body || note || fallback, v.pr), drafted: Boolean(d), posted: Boolean(d?.posted) || postedOf(id),
      url: (d?.posted ? d.url : null) ?? up?.url ?? null }
  }
  // The walkthrough's choices: under the finding each restates, else rows of their own.
  const under = new Map<string, ChangeChoice[]>()
  const folded = new Set<string>()
  const alone: ChangeChoice[] = []
  for (const c of choices) {
    // The engine's placing when it sent one (the same rule, run once there); a point that restates a risk goes with it.
    const p = placed?.get(c.id)
    if (p?.choice) {
      folded.add(c.id)
      continue
    }
    const f = placed ? (p?.finding ? found.find((x) => x.key === p.finding) ?? null : null) : matchChoice(c, found)
    if (f) (under.set(f.key, [...(under.get(f.key) ?? []), c]), folded.add(c.id))
    else alone.push(c)
  }
  const rows: FindingRow[] = []
  const foundRow = (f: Finding, state: RowState, note: string | null | undefined, round: number, draftId: string, said?: string | null,
    decidedIn?: 'thread'): FindingRow => {
    const ps = under.get(f.key) ?? []
    const faults = (f.choices ?? []).filter((c) => c.kind === 'fault')
    return {
      key: f.key, source: 'found', title: f.title, what: f.failure_scenario || f.consequence || f.problem || null,
      who: f.who || f.trigger || f.likelihood_why || null, severity: f.severity ?? null, likelihood: f.likelihood ?? null,
      tidy: f.kind === 'cleanup', unsure: Boolean(f.unsure), clear: f.kind === 'defect' && !f.unsure,
      finding: f, scenarios: f.scenarios ?? [], points: ps, choice: null, point: null, state,
      comment: state === 'comment' ? comment(draftId, note, f.title) : null,
      suggested: suggestComment(f, ps, f.title), round, draftId, said: said?.trim() || null, carried: null,
      ...(faults.length ? { covers: faults } : {}),
      ...(state !== 'open' && decidedIn === 'thread' ? { inConversation: true } : {})
    }
  }
  // One that restates an earlier round's finding (`same_as`) is not new: the earlier decision stands, so it is not shown
  // to decide. One whose earlier finding was dropped, and is not a row of its own any more, shows in Dropped with the
  // drop's note or reason (`carried`), so the reason is not lost with the words it was first found in; one whose
  // earlier finding was commented on (or posted) shows under Comments, "Raised in round 1", never vanishing unseen.
  const restated: FindingRow[] = []
  const carriedDrop = (f: Finding, round: number, draftId: string) => {
    const c = f.carried
    if (!c) return
    if (c.decision === 'drop') restated.push({ ...foundRow(f, 'drop', null, round, draftId), carried: c })
    else restated.push({ ...foundRow(f, 'comment', c.said, round, draftId, c.said), carried: c,
      comment: { text: c.said || f.title, drafted: false, posted: c.decision === 'posted' } })
  }
  for (const f of found) {
    if (f.same_as) {
      carriedDrop(f, f.round ?? 1, f.id)
      continue
    }
    const d = v.decisions.get(f.key)
    const state: RowState = !d ? 'open' : d.decision === 'drop' ? 'drop' : 'comment'
    rows.push(foundRow(f, state, d?.note, f.round ?? 1, f.id, d?.said, d?.decided_in))
  }
  // A follow-up round's own findings: the round after the one that found them, each decided as any other.
  for (const rf of laterFindings(v.followup?.findings ?? [])) {
    const state: RowState = rf.decision === 'drop' ? 'drop' : rf.decision || rf.raised ? 'comment' : 'open'
    rows.push(foundRow(roundAsFinding(rf), state, null, rf.round + 1, rf.point ?? rf.id, rf.said, rf.decided_in))
  }
  const latest = Math.max(0, ...(v.followup?.findings ?? []).map((f) => f.round))
  for (const rf of (v.followup?.findings ?? []).filter((f) => f.same_as && f.round === latest)) carriedDrop(roundAsFinding(rf), rf.round + 1, rf.point ?? rf.id)
  rows.push(...restated.filter((r) => !rows.some((x) => x.key === r.finding?.same_as)))
  // A comment you raised on a walkthrough point that stands alone is that point's: the row shows it.
  const ownPoints = points.filter(isOwn)
  const aboutChoice = (p: DiscussPoint, c: ChangeChoice) => p.about === c.id || (typeof p.about === 'object' && p.about?.quote === c.title)
  for (const c of alone) {
    const p = ownPoints.find((x) => aboutChoice(x, c)) ?? null
    const said = answered(c)
    const state: RowState = p || /^comment|^raise/i.test(said ?? '') ? 'comment' : said ? 'drop' : 'open'
    rows.push({
      key: c.id, source: 'point', title: c.title, what: c.detail, who: null, severity: null, likelihood: null, tidy: false,
      unsure: false, clear: false, finding: null, scenarios: [], points: [], choice: c, point: p, state,
      comment: state === 'comment' ? comment(p?.id ?? c.id, p?.note, c.title) : null,
      suggested: suggestComment(null, [c], [c.title, c.detail].filter(Boolean).join('. ')), round: 1, draftId: p?.id ?? null,
      said: null, carried: null, ...(covers?.get(c.id)?.length ? { covers: covers.get(c.id) } : {})
    })
  }
  const mine: FindingRow[] = ownPoints.filter((p) => !alone.some((c) => aboutChoice(p, c))).map((p) => ({
    key: `own:${p.id}`, source: 'own', title: p.summary || p.note || 'Your finding', what: p.summary && p.note !== p.summary ? p.note ?? null : null,
    who: null, severity: null, likelihood: null, tidy: false, unsure: false, clear: false, finding: null, scenarios: [], points: [],
    choice: null, point: p, state: 'comment', comment: comment(p.id ?? '', p.note, p.summary ?? ''), suggested: p.note ?? '',
    round: ownRound(p, v), draftId: p.id ?? null, said: null, carried: null
  }))
  // The newest round first (what is new is what you go through), then severity and likelihood within it.
  const newest = (a: FindingRow, b: FindingRow) => b.round - a.round
  const stands = (a: FindingRow, b: FindingRow) => Number(changedOpen(a)) - Number(changedOpen(b))
  const sorted = rows.filter((r) => !r.tidy).sort((a, b) => newest(a, b) || stands(a, b) || rowOrder(a, b))
  const tidy = rows.filter((r) => r.tidy).sort((a, b) => newest(a, b) || stands(a, b) || rowOrder(a, b))
  // Yours newest first: the one just added is at the top, where you added it (in its round).
  const yours = [...mine].reverse()
  // One place per item: a finding a seen failure also shows is the Behaviour page's broken row, decided there.
  const onPage = new Set(page?.claimed ?? [])
  const isClaimed = (r: FindingRow) => r.source === 'found' && onPage.has(r.key)
  const claimed = [...sorted, ...tidy].filter(isClaimed)
  const listed = sorted.filter((r) => !isClaimed(r))
  const tidied = tidy.filter((r) => !isClaimed(r))
  const all = [...yours, ...listed].sort(newest).concat(tidied)
  const left = leftOf(all, claimed, page?.broken ?? [])
  // Your review is every finding, wherever it is decided.
  const counted = [...all, ...claimed]
  const tally: Tally = {
    comments: counted.filter((r) => r.state === 'comment').length,
    dropped: counted.filter((r) => r.state === 'drop').length,
    left: left.total,
    total: counted.length
  }
  return { rows: [...yours, ...listed].sort(newest), tidy: tidied, folded, tally, claimed, left, changed: all.filter(changedOpen).length }
}

/** What is left (Left): the rows here still open, and the claimed ones still open, by the Doesn't work row that shows
 * each. */
function leftOf(here: FindingRow[], claimed: FindingRow[], broken: Pick<Page['broken'][number], 'key' | 'title' | 'findings'>[]): Left {
  const open = here.filter((r) => r.state === 'open')
  return leftFrom(open.length, open.filter((r) => r.tidy).length, new Set(claimed.filter((r) => r.state === 'open').map((r) => r.key)), broken)
}

/** Left from what is still to decide here (`here`, `tidy` of them) and the claimed findings still to decide
 * (`waiting`), by the Doesn't work row that shows each. */
function leftFrom(here: number, tidy: number, waiting: Set<string>, broken: Pick<Page['broken'][number], 'key' | 'title' | 'findings'>[]): Left {
  const rows = broken.map((b) => ({ key: b.key, title: b.title, left: b.findings.filter((k) => waiting.has(k)).length })).filter((b) => b.left > 0)
  return { total: here + waiting.size, findings: here, tidy, behaviour: waiting.size, rows }
}

/**
 * What is left on a build (Left): its findings that need a decision (the serious ones: the rest are to look at, and
 * hold nothing), on Decisions, and those a seen failure shows, each decided on its Doesn't work row on Behaviour. Read
 * from the card's open list (shared/open.ts) when the engine sends one, else from its serious findings not decided.
 */
export function buildLeft(s: Pick<TaskStatus, 'open' | 'findings'>, page: Pick<Page, 'broken' | 'claimed'> | null): Left {
  const o = openOf(s)
  const needs = o ? o.items.filter((i) => i.kind === 'finding' && i.needs).map((i) => i.key)
    : (s.findings?.blocking ?? []).filter((k) => !(s.findings?.open ?? []).some((f) => f.key === k && f.pending_fix))
  const claimed = new Set(page?.claimed ?? [])
  const waiting = new Set(needs.filter((k) => claimed.has(k)))
  return leftFrom(needs.length - waiting.size, 0, waiting, page?.broken ?? [])
}

/**
 * The Decisions tab's count on a build card: the engine's open list's (shared/open.ts tabCount) when it sends one;
 * else the serious findings left there (`left.findings`, the very number the Reviews label says), once the run lets
 * them be counted (`counted`, shared/rungate.ts), with what the tab's other parts list (`others`: the open decisions,
 * the walkthrough's choices, the plan review's findings, the faults and the conflicts). The PR's comments are the
 * caller's to add.
 */
export function buildDecisionsCount(s: Pick<TaskStatus, 'open'>, left: Pick<Left, 'findings'>, counted: boolean, others: number, choicesLeft = 0): number {
  const o = openOf(s)
  return o ? tabCount(o, 'decisions', choicesLeft) : (counted ? left.findings : 0) + others
}

/** What a Doesn't work row waits on: "1 finding to decide", "2 findings to decide". */
export const rowLeftLine = (n: number): string => `${n} finding${n === 1 ? '' : 's'} to decide`

/** How many findings a Doesn't work row still waits on (0 when none, or off a review). */
export const rowLeft = (l: Left | null | undefined, row: string): number => l?.rows.find((r) => r.key === row)?.left ?? 0

/** What is left on Behaviour, over the links to its rows, on the Findings tab: "2 findings still to decide on
 * Behaviour, under Doesn't work:", or "And 2 on Behaviour, under Doesn't work:" `under` the rows still to decide here;
 * null when nothing is left there. */
export function behaviourLeftLine(l: Left, under: boolean): string | null {
  if (!l.behaviour) return null
  return under ? `And ${l.behaviour} on Behaviour, under Doesn't work:`
    : `${l.behaviour} finding${l.behaviour === 1 ? '' : 's'} still to decide on Behaviour, under Doesn't work:`
}

/** What Needs you says once it has no rows: null while something is left on Behaviour (behaviourLeftLine says so,
 * over the links to its rows), the tidy-ups while they are left, and "All decided." only once nothing is left anywhere. */
export function noneLeftLine(l: Left): string | null {
  if (l.behaviour) return null
  return l.tidy ? 'Only the tidy-ups below are left.' : 'All decided.'
}

/** Whether what is left holds the comments back: Flow drafts them once every finding is decided (bin/flow to_post,
 * once triage is complete; the card starts drafting at the Comments step), so while something is still to decide at
 * the Findings step, a comment decided waits for the rest. */
export const commentsWait = (v: Pick<ReviewView, 'stage'>, l: Left): boolean => l.total > 0 && (v.stage === 'triage' || v.stage === 'ready_to_read')

/** The comments you decided that wait for the rest (commentsWait): not drafted, not posted, none carried over. */
export function heldComments(m: Pick<FindingsModel, 'rows' | 'tidy' | 'claimed' | 'left'>, v: Pick<ReviewView, 'stage'>): number {
  if (!commentsWait(v, m.left)) return 0
  return [...m.rows, ...m.tidy, ...m.claimed].filter((r) => r.state === 'comment' && !r.carried && !r.comment?.drafted && !r.comment?.posted).length
}

/** What the card says while decisions hold the comments back (heldComments): "Flow drafts your 2 comments once every
 * finding is decided." */
export const heldLine = (held: number): string => `Flow drafts ${held === 1 ? 'your comment' : `your ${held} comments`} once every finding is decided.`

/** How many are left, after heldLine where nothing else says it: "3 are still to decide." */
export const leftLine = (l: Left): string => `${l.total} ${l.total === 1 ? 'is' : 'are'} still to decide.`

/** What a row restating an earlier finding says of the drop that stands for it, with the person's note or the reason:
 * "Dropped in round 1: The author already said it's intended." Your first review is round 1; a follow-up round's own
 * finding was decided in the round after it. */
export function carriedLine(c: CarriedDecision): string {
  const m = /^round(\d+)$/.exec(c.source ?? '')
  const round = m ? Number(m[1]) + 1 : 1
  const words = sentence(upperFirst((c.said || c.reason || '').trim()))
  const how = c.decision === 'drop' ? 'Dropped' : c.decision === 'ask' ? 'Asked' : 'Raised'
  return `${how} in round ${round}${words ? `: ${words}` : ''}`
}

/** A follow-up round's findings the Findings tab lists: each one decided, and the latest round's not decided yet (an
 * earlier round's one no one decided is over: the next round's review finds it again if it holds); none restating an
 * earlier finding (`same_as`). An older engine's (no `decision`) are its kept ones, and the latest round's. */
export function laterFindings(list: RoundFinding[]): RoundFinding[] {
  const latest = Math.max(0, ...list.map((f) => f.round))
  return list.filter((f) => !f.same_as && (f.decision || f.raised || f.round === latest))
}

/** A follow-up round's finding as a finding row reads it: its likelihood and impact under the app's names. */
function roundAsFinding(rf: RoundFinding): Finding {
  return {
    ...rf, file: rf.file ?? undefined, line: rf.line ?? undefined, severity: rf.severity ?? 'medium',
    likelihood: rf.likelihood ?? (rf.confirmation_reach as Finding['likelihood']) ?? null, likelihood_why: rf.likelihood_why ?? rf.confirmation_reach_why,
    impact: rf.impact ?? rf.confirmation_impact ?? null, round: rf.round + 1
  } as Finding
}

/** The round a finding of your own goes up in: the one it was posted in, else the one being decided now. */
function ownRound(p: DiscussPoint, v: Pick<ReviewView, 'posted' | 'drafts'> & Partial<Pick<ReviewView, 'followup'>>): number {
  const up = v.posted.find((x) => p.id && x.ids.includes(p.id))
  return up?.round ?? (up ? 1 : openRound(v))
}

/** The round what is decided now goes up in: 1 until your first comments are up; once they are, the next round. */
export function openRound(v: Pick<ReviewView, 'posted' | 'drafts'> & Partial<Pick<ReviewView, 'followup'>>): number {
  const rounds = v.followup?.rounds ?? []
  const since = rounds.at(-1)?.at ?? null
  const posted = v.posted.some((p) => !since || (p.at ?? '') > since) || (!rounds.length && v.drafts.some((d) => d.posted))
  return rounds.length + 1 + (posted ? 1 : 0)
}

/** The rows by round, the newest round first, each with its heading: "Round 2 · 5 new" for a later round, "Round 1 · 3"
 * for your first review. One group with no heading while everything is round 1. */
export function byRound(rows: FindingRow[], headed: boolean): { round: number; label: string | null; rows: FindingRow[] }[] {
  if (!headed) return rows.length ? [{ round: 1, label: null, rows }] : []
  const rounds = [...new Set(rows.map((r) => r.round))].sort((a, b) => b - a)
  return rounds.map((n) => {
    const list = rows.filter((r) => r.round === n)
    return { round: n, label: n > 1 ? `Round ${n} · ${list.length} new` : `Round 1 · ${list.length}`, rows: list }
  })
}

/** Whether the list has rounds to tell apart: any row past round 1. */
export const hasRounds = (m: Pick<FindingsModel, 'rows' | 'tidy'>): boolean => [...m.rows, ...m.tidy].some((r) => r.round > 1)

/** "Your review so far: 3 comments · 2 dropped · 6 to go"; null before anything is decided or raised. */
export function tallyLine(t: Tally): string | null {
  if (!t.comments && !t.dropped) return null
  const parts = [t.comments ? `${t.comments} comment${t.comments === 1 ? '' : 's'}` : '', t.dropped ? `${t.dropped} dropped` : '',
    t.left ? `${t.left} to go` : 'all decided']
  return `Your review so far: ${parts.filter(Boolean).join(' · ')}`
}

/** The parts of the tab a row is in: what still needs you, what you said, what you dropped, and the tidy-ups. */
export type FindingSection = 'needs' | 'comments' | 'dropped' | 'tidy'

export interface FindingSections {
  /** Not decided yet, in the order they are read: always open, first. */
  needs: FindingRow[]
  /** Your comments (yours newest first, then the rest in order): a fold. */
  comments: FindingRow[]
  /** A fold. */
  dropped: FindingRow[]
}

/** The list split by where each row stands, so what still needs you is not lost among what is already decided. The
 * tidy-ups keep their own fold, decided or not. */
export function findingSections(m: Pick<FindingsModel, 'rows'>): FindingSections {
  return { needs: m.rows.filter((r) => r.state === 'open'), comments: m.rows.filter((r) => r.state === 'comment'), dropped: m.rows.filter((r) => r.state === 'drop') }
}

/** The part of the tab a row is in; null when no row has the key. */
export function sectionOf(m: Pick<FindingsModel, 'rows' | 'tidy'>, key: string | null | undefined): FindingSection | null {
  if (!key) return null
  if (m.tidy.some((r) => r.key === key)) return 'tidy'
  const r = m.rows.find((x) => x.key === key)
  return !r ? null : r.state === 'open' ? 'needs' : r.state === 'comment' ? 'comments' : 'dropped'
}

/** The clear defects not decided yet: what "Comment on all N clear defects" comments on. */
export function clearDefects(m: Pick<FindingsModel, 'rows'>): FindingRow[] {
  return m.rows.filter((r) => r.clear && r.state === 'open')
}

/** Pulls `path/to/file.ts:12` out of a line someone typed, as where the finding is; `pictures`, the uploaded
 * pictures attached with it (their ids). */
export function ownFindingOf(text: string, pictures: string[] = []): OwnFinding {
  const m = /(?:^|\s)`?([\w./-]+\.[a-z]\w*):(\d+)`?/i.exec(text)
  return { text: text.trim(), ...(m ? { file: m[1], line: Number(m[2]) } : {}), ...(pictures.length ? { pictures } : {}) }
}

/** Whether a row's pictures can still be removed: a finding of your own whose comment is not posted. */
export const picturesRemovable = (r: Pick<FindingRow, 'source' | 'comment' | 'point'>): boolean =>
  r.source === 'own' && Boolean(r.point?.id) && !r.comment?.posted

/** The status with one picture off a finding of your own, as the card shows it the moment Remove is pressed: off the
 * finding, and off its drafted comment. */
export function withoutPicture<S extends Pick<TaskStatus, 'discuss' | 'comments'>>(s: S, point: string, picture: string): S {
  const less = <T extends { pictures?: { id: string; name: string }[] }>(x: T): T => {
    const pictures = (x.pictures ?? []).filter((p) => p.id !== picture)
    const { pictures: _, ...rest } = x
    return (pictures.length ? { ...rest, pictures } : rest) as T
  }
  return {
    ...s,
    ...(s.discuss ? { discuss: { ...s.discuss, points: s.discuss.points.map((p) => (p.id === point ? less(p) : p)) } } : {}),
    ...(s.comments ? { comments: { ...s.comments, drafts: (s.comments.drafts ?? []).map((d) => (d.ids.includes(point) ? less(d) : d)) } } : {})
  }
}

/** Whether a finding's first line says no more than its title (the same sentence, give or take case, the end's
 * punctuation and a closing ": intended?"), so it is shown once. */
export function sameAsTitle(title: string, what: string | null | undefined): boolean {
  const norm = (t: string) => displayText(t).toLowerCase().replace(/:\s*intended\?$/, '').replace(/[\s.!?:;,]+$/, '').replace(/\s+/g, ' ').trim()
  return Boolean(what) && norm(what ?? '') === norm(title)
}

/** The steps to reach a finding, as its review wrote them, for its Details: only when Who it hits says something else
 * (the confirmation's plain `who`). An older finding shows them as Who it hits. */
export function stepsToReach(f: Pick<Finding, 'who' | 'trigger'> | null | undefined): string | null {
  const steps = f?.trigger?.trim()
  return steps && f?.who?.trim() && steps !== f.who.trim() ? steps : null
}

/** The other places a merged finding was found (its repeats', bin/flow fold_findings), each once and none where the
 * finding itself is. */
export function otherPlaces(f: Pick<Finding, 'file' | 'line' | 'merged'>): { file: string; line: number | null; link: string | null }[] {
  const seen = new Set([`${f.file ?? ''}:${f.line ?? ''}`])
  const out: { file: string; line: number | null; link: string | null }[] = []
  for (const m of f.merged ?? []) {
    const at = `${m.file ?? ''}:${m.line ?? ''}`
    if (!m.file || seen.has(at)) continue
    seen.add(at)
    out.push({ file: m.file, line: m.line ?? null, link: m.link ?? null })
  }
  return out
}
