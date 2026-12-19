// The Behaviour view's data (design.md sections 17 and 18): what flow's walkthrough (DocBuilder's `data`, read from
// walkthrough.json or, until D1 lands everywhere, from the JSON embedded in walkthrough.html) and the plan say, as the
// four questions a person judges a change by: how the system behaves, how it looks, how it feels, and its rules.
//
// The walkthrough's parts are Markdown with fixed `###` headings (skills/walkthrough-doc/SKILL.md). Until the skill
// also writes structured JSON for `surface`, `rules` and `feel` (D2), this file reads those headings from the Markdown
// AST, and any part that does not match falls back to plain Markdown. Pure functions only: unit-tested in
// tests/unit/behaviour.test.ts.
import type { Root, RootContent, Table, PhrasingContent } from 'mdast'
import { displayText, nameOf, plainText } from './display'
import { changeFiles, type PatchEntry } from './diff'
import { behaviourCount, behaviourFor, behaviourTitle, countsAsBehaviour, facetsOf, isBuild, toExchanges, type BehaviourCount, type CardRecord, type EvidenceState, type RecBehaviour, type RecDecision } from './record'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { toString } from 'mdast-util-to-string'
import { gfm } from 'micromark-extension-gfm'
import type { Decision, DecisionOutcome, Scenario, StageInfo, TaskStatus } from './types'
import { contentHash, type MeaningAsk, type MeaningMap, type MeaningWords } from './readmarks'

// ------------------------------------------------------------------------------------------------ the walkthrough

export interface PartCheck {
  claims: number
  flagged: number
  unconfirmed: number
  disputed: number
}

export interface DocSection {
  id: string
  title: string
  md: string
  check: PartCheck | null
  /** D2: the part's structured block (surface, rules, feel), when the skill wrote one. */
  json: unknown
}

export interface DocChapter {
  id: string
  title: string
  files: string[]
  md: string
  check: PartCheck | null
  /** The last build could not write it: `md` is flow's placeholder, and `stopped` says why. */
  missing: boolean
}

/** What the last build of the walkthrough left unwritten (bin/flow doc_outcome): why the whole build stopped (null
 * when only some parts failed), and each part it could not write with why, by the part's key (a chapter's id, a
 * section's key, overview, testing). */
export interface DocStopped {
  reason: string | null
  parts: Record<string, string>
}

export interface DocVersion {
  v: number
  round: number | null
  parts: Record<string, string>
  summaries: Record<string, string[]>
  added: string[]
}

/** A test scenario as the walkthrough carries it; D2 adds per-step timings and the states the test met. */
export interface ProofScenario extends Scenario {
  /** Each step's observed time (test-report.md's JSON, design.md section 18). */
  steps?: { name: string; ms: number | null }[]
  /** The states the scenario met: loading, empty, error, no permission, … */
  states_seen?: string[]
  question?: Question | null
  /** The plan's criteria (A ids) this scenario proves. */
  proves?: string[]
  /** The repositories whose apps it exercised, on a card across several (design.md section 20). */
  apps?: string[]
  /** The same states on the base commit (implement-plan's "Before shots"): what the screen said before the change. */
  before_screenshots?: string[]
}

/** DocBuilder's `data` (bin/flow assemble_doc), read tolerantly. */
export interface Walkthrough {
  title: string
  subtitle: string
  url: string | null
  generated: string | null
  story: string
  overview: string
  overviewCheck: PartCheck | null
  testing: string
  testingCheck: PartCheck | null
  sections: DocSection[]
  reviews: { summary: string; href: string } | null
  versions: DocVersion[]
  followupPages: { round: number; href: string; needs: number }[]
  verify: boolean
  /** Null when the last build wrote every part (or predates flow keeping track). */
  stopped: DocStopped | null
  chapters: DocChapter[]
  tests: ProofScenario[]
  files: string[]
  linkBase: string | null
  localBase: string | null
  linkBases: Record<string, string>
  /** Every item of the page by its key, as flow lists them (lib/flowitems.py); null for a walkthrough written before. */
  items: WalkItem[] | null
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
/** A block's `criteria`: the ids it names, or undefined when it gives no list (an older walkthrough). */
const criteriaOf = (v: unknown): { criteria?: string[] } => (Array.isArray(v) ? { criteria: v.map(str).filter(Boolean) } : {})
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function toStopped(v: unknown): DocStopped | null {
  const s = obj(v)
  const parts = Object.fromEntries(Object.entries(obj(s.parts)).filter((e): e is [string, string] => typeof e[1] === 'string' && Boolean(e[1])))
  const reason = strOrNull(s.reason)
  return reason || Object.keys(parts).length ? { reason, parts } : null
}

/**
 * What the walkthrough says when its last build left parts unwritten, in plain words: why it stopped, or which parts
 * could not be written and why (each part by its title on the page). Null when it wrote everything.
 */
export function stoppedLine(w: Walkthrough): string | null {
  const s = w.stopped
  if (!s) return null
  if (s.reason) return sentence(plainReason(s.reason))
  const title = (key: string) => {
    const ch = w.chapters.findIndex((c) => c.id === key)
    if (ch >= 0) return `chapter ${ch + 1}, ${w.chapters[ch].title}`
    return w.sections.find((x) => x.id === key)?.title ?? (key === 'overview' ? 'the overview' : key === 'testing' ? 'the manual tests' : key)
  }
  const keys = Object.keys(s.parts)
  return `${keys.length === 1 ? 'One part' : `${keys.length} parts`} of the walkthrough could not be written: ${keys.map(title).join('; ')}.`
}

/** Why one part could not be written, for its own place on the page; null when it was written. */
export function partStopped(w: Walkthrough, key: string): string | null {
  const why = w.stopped?.parts[key] ?? w.stopped?.reason
  return why ? sentence(plainReason(why)) : null
}

// flow's reasons end with the log to read in a terminal ("; see <path>"): the page leaves the path out.
const plainReason = (s: string) => s.replace(/;\s*see \S+/g, '').trim().replace(/[.\s]+$/, '')

function toCheck(v: unknown): PartCheck | null {
  if (!v || typeof v !== 'object') return null
  const c = obj(v)
  return { claims: num(c.claims) ?? 0, flagged: num(c.flagged) ?? 0, unconfirmed: num(c.unconfirmed) ?? 0, disputed: num(c.disputed) ?? 0 }
}

/**
 * A part's Markdown without the JSON block Contract, Rules and Feel end with (D2), and that block. flow strips it from
 * the latest text and gives it as the part's `data`; an earlier version's text, and an older flow's, still end with it.
 */
export function splitData(text: string): { md: string; data: Record<string, unknown> | null } {
  const i = text.lastIndexOf('```json')
  const m = i >= 0 ? /^```json[ \t]*\n([\s\S]*?)\n```\s*$/.exec(text.slice(i)) : null
  if (!m) return { md: text, data: null }
  try {
    const d = JSON.parse(m[1])
    return d && typeof d === 'object' && (d.part || d.inventory || d.rules || d.waits) ? { md: text.slice(0, i).trimEnd() + '\n', data: d } : { md: text, data: null }
  } catch {
    return { md: text, data: null }
  }
}

/** The walkthrough's data, or null when `raw` is not one (an empty page, an unfilled template). */
/** One walkthrough per raw object read (the card's walkthrough resource keeps it across tabs and opens), so the model
 * built from it (behaviourModel) is built once however many views show it. */
const walkthroughs = new WeakMap<object, Walkthrough | null>()

export function toWalkthrough(raw: unknown): Walkthrough | null {
  if (!raw || typeof raw !== 'object') return readWalkthrough(raw)
  if (!walkthroughs.has(raw)) walkthroughs.set(raw, readWalkthrough(raw))
  return walkthroughs.get(raw)!
}

function readWalkthrough(raw: unknown): Walkthrough | null {
  const d = obj(raw)
  if (!('sections' in d) && !('chapters' in d) && !('overview' in d)) return null
  return {
    title: str(d.title),
    subtitle: str(d.subtitle),
    url: strOrNull(d.url),
    generated: strOrNull(d.generated),
    story: str(d.story),
    overview: str(d.overview),
    overviewCheck: toCheck(d.overviewCheck),
    testing: str(d.testing),
    testingCheck: toCheck(d.testingCheck),
    sections: arr(d.sections).map(obj).filter((s) => typeof s.id === 'string').map((s) => {
      const { md, data } = splitData(str(s.md))
      return { id: s.id as string, title: str(s.title), md, check: toCheck(s.check), json: s.data ?? s.json ?? data }
    }),
    items: Array.isArray(d.items)
      ? d.items.map(obj).filter((i) => typeof i.key === 'string').map((i) => ({
          key: i.key as string, kind: str(i.kind) as WalkItem['kind'], part: str(i.part), id: str(i.id), title: str(i.title),
          quote: strOrNull(i.quote), claim: strOrNull(i.claim)
        }))
      : null,
    reviews: d.reviews && typeof d.reviews === 'object' ? { summary: str(obj(d.reviews).summary), href: str(obj(d.reviews).href) } : null,
    versions: arr(d.versions).map(obj).filter((v) => num(v.v) != null).map((v) => ({
      v: num(v.v)!, round: num(v.round), parts: obj(v.parts) as Record<string, string>,
      summaries: Object.fromEntries(Object.entries(obj(v.summaries)).map(([k, x]) => [k, arr(x).filter((s): s is string => typeof s === 'string')])),
      added: arr(v.added).filter((s): s is string => typeof s === 'string')
    })),
    followupPages: arr(d.followupPages).map(obj).filter((f) => num(f.round) != null).map((f) => ({ round: num(f.round)!, href: str(f.href), needs: num(f.needs) ?? 0 })),
    verify: d.verify !== false,
    stopped: toStopped(d.stopped),
    chapters: arr(d.chapters).map(obj).filter((c) => typeof c.id === 'string').map((c) => ({
      id: c.id as string, title: str(c.title) || (c.id as string), files: arr(c.files).filter((f): f is string => typeof f === 'string'), md: str(c.md), check: toCheck(c.check),
      missing: c.missing === true
    })),
    tests: arr(d.tests).map(obj).filter((t) => typeof t.id === 'string').map((t) => ({
      ...(t as unknown as ProofScenario),
      screenshots: arr(t.screenshots).filter((p): p is string => typeof p === 'string'),
      before_screenshots: arr(t.before_screenshots).filter((p): p is string => typeof p === 'string'),
      video: strOrNull(t.video),
      exchanges: toExchanges(t.exchanges)
    })),
    files: arr(d.files).filter((f): f is string => typeof f === 'string'),
    linkBase: strOrNull(d.linkBase),
    localBase: strOrNull(d.localBase),
    linkBases: Object.fromEntries(Object.entries(obj(d.linkBases)).filter(([, v]) => typeof v === 'string')) as Record<string, string>
  }
}

/** What the main process reads from a task folder for the Behaviour view (src/main/behaviour.ts). */
export interface BehaviourRead {
  /** DocBuilder's `data`, as written; null when the task has no walkthrough. */
  walkthrough: unknown
  /** Where it came from: walkthrough.json (D1), or the JSON embedded in walkthrough.html (the stopgap). */
  from: 'json' | 'html' | null
  /** plan.md's text, asked for only while status lacks the plan's acceptance criteria (the stopgap until D1). */
  plan: string | null
}

/**
 * Stopgap until every task folder has walkthrough.json (D1): the data DocBuilder embedded in walkthrough.html, in
 * `<script type="application/json" id="doc-data">`. Null when the page has none.
 */
export function embeddedData(html: string): unknown {
  const m = /<script type="application\/json" id="doc-data">([\s\S]*?)<\/script>/.exec(html)
  if (!m || m[1].trim() === '__DATA__') return null
  try {
    return JSON.parse(m[1])
  } catch {
    return null
  }
}

// ------------------------------------------------------------------------------------------------ versions

export interface VersionView {
  /** Every version, oldest first; empty when the walkthrough was never followed up. */
  all: { v: number; round: number | null }[]
  v: number
  latest: boolean
  round: number | null
  /** A part's text in this version. */
  text: (key: string, latest: string) => string
  /** What a follow-up round changed in a part: its summary lines, or null when this version did not change it. */
  changed: (key: string) => { added: boolean; lines: string[] } | null
  /** The parts this version changed, in page order. */
  changedKeys: string[]
}

/** The walkthrough as of version `want` (the latest when absent or out of range), as the page's ?v= did. */
export function versionView(w: Walkthrough, want?: number | null): VersionView {
  const versions = w.versions
  const last = versions.length ? versions[versions.length - 1].v : 0
  const v = versions.length ? Math.min(Math.max(want ?? last, 1), last) : 0
  const ver = versions.find((x) => x.v === v)
  const latest = !versions.length || v === last
  const changed = (key: string) => {
    if (!ver || v <= 1) return null
    const lines = ver.summaries[key] ?? []
    const added = ver.added.includes(key)
    return lines.length || added ? { added, lines } : null
  }
  const order = ['overview', ...w.sections.map((s) => s.id), ...w.chapters.map((c) => c.id), 'testing']
  return {
    all: versions.map((x) => ({ v: x.v, round: x.round })),
    v,
    latest,
    round: ver?.round ?? null,
    text: (key, fallback) => (latest || !ver ? fallback : ver.parts[key] ?? ''),
    changed,
    changedKeys: order.filter((k) => changed(k))
  }
}

// ------------------------------------------------------------------------------------------------ Markdown

/** A Details block (`<details><summary>…</summary> … </details>`), grouped out of the Markdown. */
export interface DetailsNode {
  type: 'details'
  summary: string
  children: MdNode[]
}
export type MdNode = RootContent | DetailsNode

export function parseMd(text: string): Root {
  return fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] })
}

/** Folds `<details>` … `</details>` HTML into DetailsNode, nested as written. */
export function groupDetails(nodes: RootContent[]): MdNode[] {
  const root: MdNode[] = []
  const stack: DetailsNode[] = []
  const push = (n: MdNode) => (stack.length ? stack[stack.length - 1].children : root).push(n)
  for (const n of nodes) {
    if (n.type === 'html') {
      const open = /^\s*<details\b[^>]*>/i.test(n.value)
      const close = /<\/details>\s*$/i.test(n.value)
      if (open) {
        const summary = /<summary>([\s\S]*?)<\/summary>/i.exec(n.value)?.[1].trim() ?? 'Details'
        const d: DetailsNode = { type: 'details', summary: summary.replace(/<[^>]+>/g, ''), children: [] }
        push(d)
        if (!close) stack.push(d)
        continue
      }
      if (/^\s*<\/details>\s*$/i.test(n.value)) {
        stack.pop()
        continue
      }
      if (/^\s*<\/?summary>/i.test(n.value)) continue
    }
    push(n)
  }
  return root
}

const sourceOf = (text: string, nodes: RootContent[]): string =>
  nodes.length ? text.slice(nodes[0].position!.start.offset!, nodes[nodes.length - 1].position!.end.offset!).trim() : ''

export interface MdSection {
  title: string
  /** The subsection's Markdown, without its heading. */
  md: string
  nodes: RootContent[]
}

/** A part split at its `###` headings (`depth`): what comes before the first, then each subsection. */
export function splitHeadings(text: string, depth = 3): { intro: string; subs: MdSection[] } {
  const tree = parseMd(text)
  const intro: RootContent[] = []
  const subs: { title: string; nodes: RootContent[] }[] = []
  for (const n of tree.children) {
    if (n.type === 'heading' && n.depth <= depth) subs.push({ title: toString(n).trim(), nodes: [] })
    else (subs.length ? subs[subs.length - 1].nodes : intro).push(n)
  }
  return { intro: sourceOf(text, intro), subs: subs.map((s) => ({ title: s.title, nodes: s.nodes, md: sourceOf(text, s.nodes) })) }
}

const findSub = (subs: MdSection[], re: RegExp) => subs.find((s) => re.test(s.title.replace(/^\d+\.\s*/, '')))

/** A GFM table as header names and rows of cell Markdown. */
export interface MdTable {
  head: string[]
  rows: string[][]
}

function tableOf(text: string, t: Table): MdTable {
  const cell = (c: Table['children'][number]['children'][number]) =>
    c.children.length ? text.slice(c.children[0].position!.start.offset!, c.children[c.children.length - 1].position!.end.offset!).trim() : ''
  const [head, ...rows] = t.children
  return { head: head ? head.children.map((c) => toString(c).trim()) : [], rows: rows.map((r) => r.children.map(cell)) }
}

/** The first table in a subsection. */
function firstTable(text: string, nodes: RootContent[]): MdTable | null {
  const t = nodes.find((n): n is Table => n.type === 'table')
  return t ? tableOf(text, t) : null
}

/** The column whose header matches, else the fallback position. */
const col = (head: string[], re: RegExp, fallback: number) => {
  const i = head.findIndex((h) => re.test(h))
  return i >= 0 ? i : fallback
}

/** Plain text of a bit of Markdown (for comparisons and one-line answers). */
export const plain = (md: string): string => toString(parseMd(md)).replace(/\s+/g, ' ').trim()

// ------------------------------------------------------------------------------------------------ the four questions

export type Question = 'behaves' | 'looks' | 'feels' | 'rules'
export const QUESTIONS: Question[] = ['behaves', 'looks', 'feels', 'rules']

/** A question as the engine names it (plan criteria, findings, decisions), or null. */
export function toQuestion(v: unknown): Question | null {
  const s = typeof v === 'string' ? v.toLowerCase().trim() : ''
  if (/^behav/.test(s)) return 'behaves'
  if (/^look/.test(s)) return 'looks'
  if (/^feel/.test(s)) return 'feels'
  if (/^rule/.test(s)) return 'rules'
  return null
}

/** Items grouped by the question they name, in the questions' order; those naming none come last, under null. */
export function groupByQuestion<T>(items: T[], of: (t: T) => unknown): { question: Question | null; items: T[] }[] {
  const groups = new Map<Question | null, T[]>()
  for (const it of items) {
    const q = toQuestion(of(it))
    groups.set(q, [...(groups.get(q) ?? []), it])
  }
  return [...QUESTIONS, null].filter((q) => groups.has(q)).map((q) => ({ question: q, items: groups.get(q)! }))
}

// ------------------------------------------------------------------------------------------------ overview

export type Level = 'low' | 'medium' | 'high' | 'none' | 'attention' | null

export interface Glance {
  label: string
  text: string
  level: Level
}

export interface Overview {
  /** The status strip: Stakes, Client surface, Platform risk, Database. */
  glance: Glance[]
  /** "What this change does", and anything else the overview holds. */
  rest: string
  /** The first bullet of "What this change does", in plain words: Behaviour's one-line answer. */
  lead: string | null
  /** What the change is, in one sentence (Markdown): the overview's `**Headline:**`, else its "Fix:" bullet. */
  headline: string | null
  /** Where it reaches and what it leaves alone, in a line: `**Scope:**`, else the "Unchanged:" bullet. */
  scope: string | null
  /** "What each input gets": the one before/after table, kept apart from `rest` so it is shown once. */
  inputs: string | null
}

/** The overview's bold lead-ins ("**Fix:** …", "- **Unchanged:** …"), by lead-in in lower case; the first of each. */
function leadIns(md: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of md.split('\n')) {
    const m = /^\s*(?:[-*+]\s+)?\*\*([^*]+?):?\*\*:?\s*(.+)$/.exec(line)
    const k = m?.[1].trim().toLowerCase()
    if (m && k && !out.has(k)) out.set(k, m[2].trim())
  }
  return out
}

function levelOf(text: string): Level {
  const w = text.toLowerCase()
  if (/^(high)\b/.test(w)) return 'high'
  if (/^(medium)\b/.test(w)) return 'medium'
  if (/^needs attention\b/.test(w)) return 'attention'
  if (/^(low)\b/.test(w)) return 'low'
  if (/^(none)\b/.test(w)) return 'none'
  return null
}

export function parseOverview(md: string): Overview {
  const { intro, subs } = splitHeadings(md)
  const glanceSub = findSub(subs, /^at a glance/i)
  const glance: Glance[] = []
  for (const line of (glanceSub?.md ?? '').split(/\n+/)) {
    const m = /^\s*\*\*([^*]+?):?\*\*:?\s*(.+)$/.exec(line)
    if (m) glance.push({ label: m[1].replace(/:$/, ''), text: m[2].trim(), level: levelOf(m[2].trim()) })
  }
  // "In one line" holds the headline and scope; "What each input gets" is the before/after table, shown on its own.
  const oneLine = findSub(subs, /^in one line/i)
  const inputsSub = findSub(subs, /^what each input gets/i)
  const rest = [intro, ...subs.filter((s) => s !== glanceSub && s !== oneLine && s !== inputsSub).map((s) => `### ${s.title}\n\n${s.md}`)].filter(Boolean).join('\n\n')
  const does = findSub(subs, /^what this change does/i)
  const ins = leadIns(md)
  const unchanged = ins.get('unchanged')
  const headline = ins.get('headline') ?? ins.get('fix') ?? ins.get('now') ?? null
  const scope = ins.get('scope') ?? (unchanged ? `Unchanged: ${unchanged}` : null)
  const first = does?.nodes.find((n) => n.type === 'list')
  let lead: string | null = null
  if (first && first.type === 'list' && first.children[0]) {
    const item = first.children[0].children[0]
    if (item && item.type === 'paragraph') {
      const kids = item.children as PhrasingContent[]
      const body = kids[0]?.type === 'strong' ? kids.slice(1) : kids
      lead = body.map((k) => toString(k)).join('').replace(/^[:\s]+/, '').trim() || null
    }
  } else if (does) lead = plain(does.md).split(/(?<=\.)\s/)[0] || null
  return { glance: glanceSub ? glance : [], rest, lead, headline, scope, inputs: inputsSub?.md.trim() || null }
}

// ------------------------------------------------------------------------------------------------ surface

export type ChangeKind = 'new' | 'changed' | 'removed' | 'same'

export interface InventoryRow {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  surface: string
  change: string
  kind: ChangeKind
  why: string
  who: string
  /** An API endpoint or field, a CLI flag, a Terraform attribute, an SDK method, a webhook or event. */
  public: boolean
}

export interface Shot {
  src: string
  caption: string
  phase: 'before' | 'after' | null
}

export interface Screen {
  /** D2's id for the screen (S1…), when the walkthrough's block gives one. */
  id?: string | null
  journey: string | null
  /** The screen, the control and what changes (Markdown). */
  text: string
  shots: Shot[]
  /** The path in the running app to open it at, when the text names one. */
  path: string | null
  /** The states a reviewer judges it in (default, empty, loading, error, no permission, after), when D2 names them. */
  states: string[]
}

export interface ContractPart {
  /** Request, Response, Errors, or null for the whole block. */
  label: string | null
  code: string
  lang: string | null
}

export interface Comparison {
  items: string[]
  aspects: { name: string; values: string[]; differs: boolean }[]
}

export interface ContractCard {
  /** D2's id for the contract (C1…), when the walkthrough's block gives one. */
  id?: string | null
  /** The criteria the contract belongs to, as the block names them; undefined when it names none. */
  criteria?: string[]
  title: string
  kind: ChangeKind
  method: string | null
  path: string | null
  parts: ContractPart[]
  /** A changed contract's shape before and after. */
  before: string | null
  after: string | null
  who: string | null
  /** Each error with its status or exit code (D2). */
  errors: { status: string; when: string }[]
  /** Fields only some roles see (D2). */
  byRole: { field: string; roles: string }[]
  /** The nearest existing contract as a table of aspects (Markdown) ... */
  sibling: Comparison | null
  /** ... or as D2 gives it: its name, its shape, and every difference. */
  nearest: { name: string; shape: string; differences: string[] } | null
  notes: string
}

export interface ExistingRow {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  /** The criteria (or a rule, R1) the row belongs to, as the block names them; undefined when it names none. */
  criteria?: string[]
  situation: string
  before: string
  after: string
  /** Its title: who, what changes for them and what they notice (the block's `statement`); none on a walkthrough
   * from before rows had one, or a row read from the page's table (existingTitle stands in). */
  statement?: string
}

export interface Output {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  label: string | null
  code: string
  lang: string | null
}

export interface Surface {
  intro: string
  inventory: InventoryRow[] | null
  screens: Screen[] | null
  contracts: ContractCard[] | null
  existing: ExistingRow[] | null
  outputs: Output[] | null
  /** Subsections this file does not read as components, and those that did not match their shape: shown as Markdown. */
  other: { title: string; md: string }[]
}

const PUBLIC = /^(GET|POST|PUT|PATCH|DELETE|HEAD)\s|(^|\s)--[\w-]+|\b(endpoint|field|flag|cli|terraform|resource|attribute|sdk|webhook|event|payload|api|header|crd|helm)\b/i

export function changeKind(text: string): ChangeKind {
  const t = plain(text).toLowerCase()
  if (/^new\b/.test(t)) return 'new'
  if (/^(removed?|deleted|dropped)\b/.test(t)) return 'removed'
  if (/^(unchanged|same)\b/.test(t)) return 'same'
  return 'changed'
}

export function parseInventory(text: string, nodes: RootContent[]): InventoryRow[] | null {
  const t = firstTable(text, nodes)
  if (!t || t.head.length < 2) return null
  const [s, c, w, who] = [col(t.head, /surface/i, 0), col(t.head, /change/i, 1), col(t.head, /why/i, 2), col(t.head, /who/i, 3)]
  const rows = t.rows.map((r) => ({
    surface: r[s] ?? '', change: r[c] ?? '', why: r[w] ?? '', who: r[who] ?? '',
    kind: changeKind(r[c] ?? ''), public: PUBLIC.test(plain(r[s] ?? ''))
  }))
  // Public contracts first, as the skill lists them; otherwise in the order written.
  return [...rows.filter((r) => r.public), ...rows.filter((r) => !r.public)]
}

const PATH_IN_TEXT = /(?:^|[\s(`"'])(\/[a-z0-9][\w\-./:]*)/i

/** The first app path a screen's words name ("On /settings/members, …"), for "Open in the app". */
export function screenPath(text: string): string | null {
  const m = PATH_IN_TEXT.exec(plain(text))
  return m ? m[1].replace(/[.,:;]+$/, '') : null
}

const imagesOnly = (n: RootContent) =>
  n.type === 'paragraph' && n.children.length > 0 && n.children.every((c) => c.type === 'image' || (c.type === 'text' && !c.value.trim()) || c.type === 'break')

const shotPhase = (caption: string): Shot['phase'] => (/^\s*before\b/i.test(caption) ? 'before' : /^\s*(after|now)\b/i.test(caption) ? 'after' : null)

/** A paragraph that is only a bold label ("**Admin invites a member**", "**Before:**"). */
function boldLabel(n: RootContent): string | null {
  if (n.type === 'heading' && n.depth >= 4) return toString(n).trim()
  if (n.type !== 'paragraph') return null
  const kids = n.children.filter((c) => !(c.type === 'text' && !c.value.trim()))
  return kids.length === 1 && kids[0].type === 'strong' ? toString(kids[0]).replace(/:$/, '').trim() : null
}

export function parseScreens(text: string, nodes: RootContent[]): Screen[] | null {
  const screens: Screen[] = []
  let journey: string | null = null
  const add = (md: string) => screens.push({ journey, text: md, shots: [], path: screenPath(md), states: [] })
  for (const n of nodes) {
    const label = boldLabel(n)
    if (label) {
      journey = label
      continue
    }
    if (imagesOnly(n) && n.type === 'paragraph') {
      if (!screens.length || screens[screens.length - 1].journey !== journey) add('')
      const last = screens[screens.length - 1]
      for (const c of n.children)
        if (c.type === 'image') last.shots.push({ src: c.url, caption: c.alt ?? '', phase: shotPhase(c.alt ?? '') })
      continue
    }
    if (n.type === 'list') for (const item of n.children) add(sourceOf(text, item.children as RootContent[]))
    else if (n.type === 'paragraph') add(sourceOf(text, [n]))
    else if (screens.length) screens[screens.length - 1].text += '\n\n' + sourceOf(text, [n])
    else add(sourceOf(text, [n]))
  }
  return screens.length ? screens : null
}

const METHOD_PATH = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)/

/** A contract's code split at its Request / Response / Errors markers (`# Response 200`, `// Errors`). */
export function contractParts(code: string, lang: string | null): ContractPart[] {
  const parts: ContractPart[] = []
  let cur: ContractPart = { label: null, code: '', lang }
  for (const line of code.split('\n')) {
    const m = /^\s*(?:#|\/\/|--)?\s*(Request|Response|Errors?|Returns|Output)\b[^\n]*$/i.exec(line)
    if (m && line.trim().length < 60) {
      if (cur.code.trim() || cur.label) parts.push(cur)
      cur = { label: line.replace(/^\s*(?:#|\/\/|--)\s*/, '').replace(/:\s*$/, '').trim(), code: '', lang }
      continue
    }
    cur.code += (cur.code ? '\n' : '') + line
  }
  parts.push(cur)
  return parts.map((p) => ({ ...p, code: p.code.replace(/^\n+|\s+$/g, '') })).filter((p) => p.code || p.label)
}

/** A comparison table, as aspects (rows) by items (columns), each aspect marked when its values differ. */
export function comparison(t: MdTable): Comparison | null {
  if (t.head.length < 2 || !t.rows.length) return null
  // "Name | Shape | Behavior" tables list one item per row; anything else lists one aspect per row.
  const itemsAreRows = /^(name|endpoint|contract|resource|command|what)$/i.test(t.head[0].trim())
  const items = itemsAreRows ? t.rows.map((r) => r[0] ?? '') : t.head.slice(1)
  const aspects = itemsAreRows
    ? t.head.slice(1).map((name, i) => ({ name, values: t.rows.map((r) => r[i + 1] ?? '') }))
    : t.rows.map((r) => ({ name: r[0] ?? '', values: r.slice(1) }))
  return {
    items,
    aspects: aspects.map((a) => ({ ...a, differs: new Set(a.values.map((v) => plain(v).toLowerCase())).size > 1 }))
  }
}

export function parseContracts(text: string, nodes: RootContent[], inventory: InventoryRow[] | null): ContractCard[] | null {
  const cards: ContractCard[] = []
  let label: string | null = null
  const blank = (title: string): ContractCard => ({ title, kind: 'new', method: null, path: null, parts: [], before: null, after: null, who: null, errors: [], byRole: [], sibling: null, nearest: null, notes: '' })
  const current = () => cards[cards.length - 1] ?? (cards.push(blank('')), cards[0])
  for (const n of nodes) {
    const bold = boldLabel(n)
    const words = n.type === 'paragraph' ? plain(sourceOf(text, [n])) : ''
    if (bold && /^(before|after|now)\b/i.test(bold)) {
      label = bold.toLowerCase().startsWith('before') ? 'before' : 'after'
      continue
    }
    if (n.type === 'paragraph' && /^(who can (call|use)|callers?|only\b|roles?\b|permissions?\b)/i.test(words)) {
      current().who = sourceOf(text, [n])
      continue
    }
    if (bold || (n.type === 'heading' && n.depth >= 4)) {
      cards.push(blank(bold ?? toString(n)))
      label = null
      continue
    }
    if (n.type === 'code' && n.lang !== 'mermaid') {
      const card = /^(before|after)$/.test(label ?? '') ? current() : (cards.length && !current().parts.length && !current().before ? current() : (cards.push(blank('')), current()))
      const mp = METHOD_PATH.exec(n.value) ?? METHOD_PATH.exec(card.title)
      if (mp && !card.method) [card.method, card.path] = [mp[1], mp[2]]
      if (label === 'before') card.before = n.value
      else if (label === 'after') card.after = n.value
      else card.parts = contractParts(n.value, n.lang ?? null)
      if (label === 'after' && !card.parts.length) card.parts = contractParts(n.value, n.lang ?? null)
      label = null
      continue
    }
    if (n.type === 'table') {
      const c = comparison(tableOf(text, n))
      if (c && cards.length) current().sibling = c
      else if (c) cards.push({ ...blank(''), sibling: c })
      continue
    }
    if (cards.length) current().notes += (current().notes ? '\n\n' : '') + sourceOf(text, [n])
  }
  const done = cards.filter((c) => c.parts.length || c.before || c.after)
  for (const c of done) {
    if (!c.title) c.title = c.method && c.path ? `${c.method} ${c.path}` : 'Contract'
    const t = plain(c.title).toLowerCase()
    const row = c.path ? inventory?.find((r) => plain(r.surface).includes(c.path!)) : undefined
    c.kind = /\bremoved?\b/.test(t) ? 'removed' : c.before || /\bchanged?\b/.test(t) ? 'changed' : row ? row.kind : /\bnew\b/.test(t) ? 'new' : 'new'
  }
  return done.length ? done : null
}

export function parseExisting(text: string, nodes: RootContent[]): ExistingRow[] | null {
  const t = firstTable(text, nodes)
  if (!t || t.head.length < 3) return null
  const [s, b, a] = [col(t.head, /situation|who|case/i, 0), col(t.head, /before/i, 1), col(t.head, /after|now/i, 2)]
  return t.rows.map((r) => ({ situation: r[s] ?? '', before: r[b] ?? '', after: r[a] ?? '' }))
}

export function parseOutputs(text: string, nodes: RootContent[]): Output[] | null {
  const out: Output[] = []
  let label: string | null = null
  for (const n of nodes) {
    if (n.type === 'code') {
      out.push({ label, code: n.value, lang: n.lang ?? null })
      label = null
    } else if (n.type === 'paragraph' || n.type === 'heading') label = plain(sourceOf(text, [n])).replace(/:$/, '')
  }
  return out.length ? out : null
}

/** "What users and clients touch", read into its five subsections; any that does not match stays Markdown. */
export function parseSurface(md: string): Surface {
  const { intro, subs } = splitHeadings(md)
  const used = new Set<MdSection>()
  const read = <T>(re: RegExp, f: (s: MdSection) => T | null): T | null => {
    const s = findSub(subs, re)
    const v = s ? f(s) : null
    if (s && v) used.add(s)
    return v
  }
  const inventory = read(/^inventory/i, (s) => parseInventory(s.md, parseMd(s.md).children))
  const screens = read(/^screens?/i, (s) => parseScreens(s.md, parseMd(s.md).children))
  const contracts = read(/^(api|contracts?)/i, (s) => parseContracts(s.md, parseMd(s.md).children, inventory))
  const existing = read(/^what changes for existing/i, (s) => parseExisting(s.md, parseMd(s.md).children))
  const outputs = read(/^outputs?/i, (s) => parseOutputs(s.md, parseMd(s.md).children))
  // The change leads the Behaviour page (record.page.change), never a part of How it's built too.
  read(/^the change/i, () => true)
  return { intro, inventory, screens, contracts, existing, outputs, other: subs.filter((s) => !used.has(s)).map((s) => ({ title: s.title, md: s.md })) }
}

/** D2: surface's structured block, when the skill wrote one; Markdown otherwise. */
export function surfaceOf(sec: DocSection | undefined): Surface | null {
  if (!sec) return null
  const j = obj(sec.json)
  if (sec.json && (Array.isArray(j.inventory) || Array.isArray(j.contracts) || Array.isArray(j.screens))) return surfaceFromJson(j, sec.md)
  return sec.md.trim() ? parseSurface(sec.md) : null
}

const KINDS: ChangeKind[] = ['new', 'changed', 'removed', 'same']
const kindOf = (v: unknown, fallback = ''): ChangeKind => (v === 'kept' ? 'same' : KINDS.includes(v as ChangeKind) ? (v as ChangeKind) : changeKind(fallback))

/** A contract as D2's surface block gives it: request, response and errors as text, the sibling and its differences. */
function contractFromJson(c: Record<string, unknown>): ContractCard {
  const method = strOrNull(c.method)
  const path = strOrNull(c.path)
  const parts = [['Request', c.request], ['Response', c.response]].filter(([, v]) => str(v)).map(([label, v]) => ({ label: label as string, code: str(v), lang: c.kind === 'http' || !c.kind ? 'json' : 'text' }))
  const before = obj(c.before)
  const shape = (x: Record<string, unknown>) => [str(x.request), str(x.response)].filter(Boolean).join('\n\n')
  const sib = obj(c.sibling)
  return {
    id: strOrNull(c.id),
    ...criteriaOf(c.criteria),
    title: method && path ? `${method} ${path}` : path ?? (str(c.id) || 'Contract'),
    kind: kindOf(c.change ?? c.kind_of_change), method, path, parts,
    before: c.before ? shape(before) || null : null,
    after: c.before ? shape(c) || null : null,
    who: strOrNull(c.who),
    errors: arr(c.errors).map(obj).map((e) => ({ status: String(e.status ?? e.code ?? ''), when: str(e.when ?? e.message) })),
    byRole: arr(c.fields_by_role).map(obj).map((f) => ({ field: str(f.field), roles: Array.isArray(f.roles) ? f.roles.map(str).join(', ') : str(f.roles) })),
    sibling: null,
    nearest: sib.name ? { name: str(sib.name), shape: str(sib.shape), differences: arr(sib.differences).map(str).filter(Boolean) } : null,
    notes: ''
  }
}

/**
 * D2's surface block (skills/walkthrough-doc "Client surface"). Screens keep the Markdown's: that is where flow places
 * the screenshots; the block adds the states each one is judged in.
 */
function surfaceFromJson(j: Record<string, unknown>, md: string): Surface {
  const fromMd = md.trim() ? parseSurface(md) : null
  const inventory = arr(j.inventory).map(obj).map((r) => ({
    id: strOrNull(r.id),
    surface: str(r.surface), change: str(r.what) || str(r.change), why: str(r.why), who: str(r.who),
    kind: kindOf(r.change, str(r.what)), public: typeof r.public === 'boolean' ? r.public : PUBLIC.test(str(r.surface))
  }))
  const jsonScreens = arr(j.screens).map(obj).map((x) => ({
    id: strOrNull(x.id),
    journey: strOrNull(x.journey), text: [x.screen && `**${str(x.screen)}**`, str(x.what)].filter(Boolean).join(': '),
    shots: arr(x.shots).map(obj).filter((sh) => str(sh.shot ?? sh.src)).map((sh): Shot => {
      const state = str(sh.state).toLowerCase()
      const caption = str(sh.caption)
      const phase = state === 'before' || /^\s*before\b/i.test(caption) ? 'before' : state === 'after' || /^\s*(after|now)\b/i.test(caption) ? 'after' : null
      return { src: str(sh.shot ?? sh.src), caption, phase }
    }),
    path: strOrNull(x.path) ?? screenPath(str(x.what)), states: arr(x.states).map(str)
  }))
  // The Markdown's screens carry the prose and the screenshots; the block's ids, states and (flow fills them from the
  // part's illustrations) shots lay over them where they line up. Where they don't, the block's screens stand alone.
  const mdScreens = fromMd?.screens ?? []
  const screens = mdScreens.length && (!jsonScreens.length || jsonScreens.length === mdScreens.length)
    ? mdScreens.map((sc, i) => (jsonScreens[i] ? { ...sc, id: jsonScreens[i].id, states: jsonScreens[i].states, shots: sc.shots.length ? sc.shots : jsonScreens[i].shots } : sc))
    : jsonScreens
  const contracts = arr(j.contracts).map(obj).map(contractFromJson)
  const existing = arr(j.existing_users ?? j.existing).map(obj).map((r) => ({ id: strOrNull(r.id), ...criteriaOf(r.criteria), situation: str(r.situation), before: str(r.before), after: str(r.after), ...(str(r.statement).trim() ? { statement: str(r.statement).trim() } : {}) }))
  const outputs = arr(j.outputs).map(obj).map((o) => ({ id: strOrNull(o.id), label: strOrNull(o.name) ?? strOrNull(o.kind), code: str(o.sample ?? o.code), lang: 'text' }))
  return {
    intro: fromMd?.intro ?? str(j.summary),
    inventory: inventory.length ? [...inventory.filter((r) => r.public), ...inventory.filter((r) => !r.public)] : null,
    screens: screens.length ? screens : null,
    contracts: contracts.length ? contracts : null,
    existing: existing.length ? existing : null,
    outputs: outputs.length ? outputs : null,
    other: []
  }
}

// ------------------------------------------------------------------------------------------------ flows

export interface DecisionRow {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  choice: string
  instead: string
  why: string
  precedent: string
  /** Where the choice is in this change, `path:line` or `path:start-end` (the walkthrough's `code`). */
  code: string[]
  /** Where the existing code it copies is (`precedent_code`): anywhere in the repository. */
  precedentCode: string[]
}

export interface Flows {
  intro: string
  /** The journeys and their diagrams, in the order written; D2's journey id (J1…) and statement where they line up. */
  subs: { id?: string | null; title: string; md: string; statement?: string | null }[]
  decisions: DecisionRow[] | null
  /** Rules the part states (Status changes, Guarantees, What it commits us to): shown under Rules, not here. */
  status: string | null
  guarantees: string | null
  commits: string | null
}

/**
 * How the parts touch: the Markdown's journeys (they carry the diagrams) with D2's `flows` block laid over them,
 * its journey ids and statements where they line up and its decisions in place of the Markdown's table. A journey
 * the Markdown does not have shows from the block alone.
 */
export function flowsOf(sec: DocSection | undefined): Flows | null {
  if (!sec) return null
  const j = obj(sec.json)
  const fromMd = sec.md.trim() ? parseFlows(sec.md) : null
  const journeys = arr(j.journeys).map(obj).map((x) => ({
    id: strOrNull(x.id), title: str(x.title), statement: strOrNull(x.statement),
    md: [str(x.statement), x.before ? `**Before:** ${str(x.before)}` : '', x.after ? `**Now:** ${str(x.after)}` : ''].filter(Boolean).join('\n\n')
  }))
  const decisions: DecisionRow[] = arr(j.decisions).map(obj).map((d) => ({
    id: strOrNull(d.id), choice: str(d.choice), instead: str(d.instead_of ?? d.instead), why: str(d.why), precedent: str(d.precedent),
    code: arr(d.code).map(str).filter(Boolean),
    // A walkthrough written before `precedent_code`: the `path:line` its precedent names, if it names one.
    precedentCode: d.precedent_code === undefined ? pathsIn(str(d.precedent)) : arr(d.precedent_code).map(str).filter(Boolean)
  })).filter((d) => d.choice)
  if (!fromMd && !journeys.length && !decisions.length) return null
  const base: Flows = fromMd ?? { intro: '', subs: [], decisions: null, status: null, guarantees: null, commits: null }
  const norm = (t: string) => plain(t).toLowerCase().replace(/^\d+[.)]\s*/, '')
  const used = new Set<number>()
  const subs = base.subs.map((sub, i) => {
    let k = journeys.findIndex((x, n) => !used.has(n) && x.title && norm(x.title) === norm(sub.title))
    if (k < 0 && journeys.length === base.subs.length) k = i
    if (k < 0) return sub
    used.add(k)
    return { ...sub, id: journeys[k].id, statement: journeys[k].statement }
  })
  const extra = journeys.filter((_, n) => !used.has(n)).map((x) => ({ id: x.id, title: x.title, md: x.md, statement: x.statement }))
  return { ...base, subs: [...subs, ...extra], decisions: decisions.length ? decisions : base.decisions }
}

export function parseFlows(md: string): Flows {
  const { intro, subs } = splitHeadings(md)
  const dec = findSub(subs, /^decisions/i)
  const t = dec ? firstTable(dec.md, parseMd(dec.md).children) : null
  const decisions = t && t.head.length >= 2
    ? t.rows.map((r) => {
      const precedent = r[col(t.head, /precedent/i, 3)] ?? ''
      return { choice: r[col(t.head, /choice/i, 0)] ?? '', instead: r[col(t.head, /instead/i, 1)] ?? '', why: r[col(t.head, /why/i, 2)] ?? '', precedent, code: [], precedentCode: pathsIn(precedent) }
    })
    : null
  const status = findSub(subs, /^status changes/i)
  const guarantees = findSub(subs, /^guarantees/i)
  const commits = findSub(subs, /^what it commits/i)
  const lifted = new Set([decisions ? dec : null, status, guarantees, commits].filter(Boolean))
  return {
    intro,
    subs: subs.filter((s) => !lifted.has(s)).map((s) => ({ title: s.title, md: s.md })),
    decisions,
    status: status?.md ?? null,
    guarantees: guarantees?.md ?? null,
    commits: commits?.md ?? null
  }
}

// ------------------------------------------------------------------------------------------------ rules

export type RuleType = 'permission' | 'limit' | 'validation' | 'default' | 'state' | 'invariant' | 'contract'

export interface Evidence {
  /** A test scenario that exercised it. */
  scenario?: string | null
  /** The code that enforces it. */
  ref?: string | null
  /** The rule could only be inferred: "(not confirmed in the code)". */
  unconfirmed?: boolean
}

export interface RuleItem {
  /** D2's id for the rule (R1…), when the walkthrough's block gives one. */
  id?: string | null
  /** The criteria the rule belongs to, as the block names them; undefined when it names none. */
  criteria?: string[]
  type: RuleType
  rule: string
  before: string | null
  after: string | null
  kind: ChangeKind
  evidence: Evidence[]
}

export interface Permissions {
  roles: string[]
  rows: { action: string; cells: string[]; changed: boolean }[]
}

export interface StateRule {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  /** The criteria the states belong to, as the block names them; undefined when it names none. */
  criteria?: string[]
  thing: string | null
  diagram: string | null
  /** The changed moves, when the states stay and only when or why a thing moves changes. */
  moves: { move: string; when: string; before: string }[]
  /** An older walkthrough's "Status changes" Markdown. */
  md: string | null
}

export interface Rules {
  summary: string | null
  permissions: Permissions | null
  /** Every rule, in the order written. */
  items: RuleItem[]
  states: StateRule[]
  /** Contracts integrators build on, with the inventory and what changes for existing users. */
  inventory: InventoryRow[] | null
  contracts: ContractCard[] | null
  existing: ExistingRow[] | null
  /** A `rules` part with no structured block: its Markdown. */
  md: string | null
}

export const RULE_GROUPS: { title: string; types: RuleType[] }[] = [
  { title: 'Who can do what', types: ['permission'] },
  { title: 'Limits, validation and defaults', types: ['limit', 'validation', 'default'] },
  { title: 'Invariants', types: ['invariant'] },
  { title: 'Promises to integrators', types: ['contract'] }
]

/** Bold one-line rules ("**A reconnect always beats a racing refresh.** Because…"), an older walkthrough's Guarantees. */
export function boldRules(md: string | null): RuleItem[] {
  if (!md) return []
  const out: RuleItem[] = []
  for (const n of parseMd(md).children) {
    const items = n.type === 'list' ? n.children.map((li) => li.children[0]).filter(Boolean) : [n]
    for (const p of items) {
      if (p.type !== 'paragraph') continue
      const s = p.children[0]
      const bold = s?.type === 'strong'
      const rest = bold ? p.children.slice(1).map((c) => toString(c)).join('').replace(/^[:\s]+/, '').trim() : ''
      const text = bold ? toString(s).trim() : toString(p).trim()
      out.push({ type: 'invariant', rule: text, before: null, after: rest || null, kind: 'new', evidence: text.includes(UNCONFIRMED) || rest.includes(UNCONFIRMED) ? [{ unconfirmed: true }] : [] })
    }
  }
  return out
}

const mermaidIn = (md: string | null): string | null => {
  if (!md) return null
  const c = parseMd(md).children.find((n) => n.type === 'code' && n.lang === 'mermaid')
  return c && c.type === 'code' ? c.value : null
}

const RULE_TYPES: RuleType[] = ['permission', 'limit', 'validation', 'default', 'state', 'invariant', 'contract']

function ruleFromJson(r: Record<string, unknown>): RuleItem {
  const ev = obj(r.evidence)
  const statement = str(r.statement ?? r.rule)
  return {
    id: strOrNull(r.id),
    ...criteriaOf(r.criteria),
    type: RULE_TYPES.includes(r.kind as RuleType) ? (r.kind as RuleType) : 'invariant',
    rule: statement, before: strOrNull(r.before), after: strOrNull(r.after), kind: kindOf(r.change),
    evidence: [
      ...arr(ev.scenarios).map((x) => ({ scenario: str(x) })),
      ...arr(ev.refs).map((x) => ({ ref: str(x) })),
      ...(statement.includes(UNCONFIRMED) || str(r.after).includes(UNCONFIRMED) ? [{ unconfirmed: true }] : [])
    ]
  }
}

/** A Who-can-do-what row's cells by role, and whether any changed ("no (was yes)"). */
function permissionsFromJson(p: Record<string, unknown>): Permissions | null {
  const roles = arr(p.roles).map(str).filter(Boolean)
  if (!roles.length) return null
  return {
    roles,
    rows: arr(p.rows).map(obj).map((r) => {
      const c = r.cells
      const cells = Array.isArray(c) ? c.map(str) : roles.map((role) => str(obj(c)[role]))
      return { action: str(r.action), cells, changed: cells.some((x) => /\(was\b/i.test(x)) }
    })
  }
}

/**
 * The rules: the `rules` part's block when the walkthrough has one, else the rules an older walkthrough states across
 * `surface` (contracts, the inventory, existing users) and `flows` (status changes, guarantees, commitments). The
 * contracts' shapes always come from the Contract part.
 */
export function rulesOf(w: Walkthrough, surface: Surface | null, flows: Flows | null): Rules {
  const sec = w.sections.find((s) => s.id === 'rules')
  const j = obj(sec?.json)
  const fromSurface = { inventory: surface?.inventory ?? null, contracts: surface?.contracts ?? null, existing: surface?.existing ?? null }
  const status = flows?.status ?? null
  const flowStates: StateRule[] = status ? [{ thing: null, diagram: mermaidIn(status), moves: [], md: status }] : []
  const flowInvariants = [...boldRules(flows?.guarantees ?? null), ...boldRules(flows?.commits ?? null)]
  if (sec?.json && Array.isArray(j.rules)) {
    const items = arr(j.rules).map(obj).map(ruleFromJson).filter((r) => r.rule)
    const states = arr(j.states).map(obj).map((x) => ({
      id: strOrNull(x.id),
      ...criteriaOf(x.criteria),
      thing: strOrNull(x.thing), diagram: strOrNull(x.diagram), md: null,
      moves: arr(x.moves).map(obj).map((m) => ({ move: str(m.move), when: str(m.when), before: str(m.before) }))
    }))
    return { summary: strOrNull(j.summary), permissions: permissionsFromJson(obj(j.permissions)), items, states, ...fromSurface, md: null }
  }
  return {
    summary: null,
    permissions: null,
    items: flowInvariants,
    states: flowStates,
    ...fromSurface,
    md: sec?.md.trim() ? sec.md : null
  }
}

/** Rules' one-line answer: the part's own summary, else what the inventory counts ("2 new, 1 changed"). */
export function rulesAnswer(r: Rules): string {
  if (r.summary) return r.summary
  const all = [...(r.inventory ?? []).map((x) => x.kind), ...r.items.filter((x) => x.type !== 'invariant').map((x) => x.kind)]
  const n = (k: ChangeKind) => all.filter((x) => x === k).length
  const counts = [n('new') && `${n('new')} new`, n('changed') && `${n('changed')} changed`, n('removed') && `${n('removed')} removed`].filter(Boolean)
  return counts.length ? `${counts.join(', ')}.` : r.items.length || r.states.length ? 'No contract changes; the rules it keeps are below.' : 'Nothing a client builds on changes.'
}

// ------------------------------------------------------------------------------------------------ feel

export interface Journey {
  id: string
  name: string
  video: string | null
  result: string | null
  steps: { name: string; ms: number | null }[]
  total: number | null
}

export interface Wait {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  step: string
  ms: number | null
  shows: string
  scenario: string | null
  slow: boolean
  /** Its scenario's result when that did not pass (fail, needs-you, untestable); `shows` is then what the test saw. */
  result?: string | null
  /** The real-world condition a setup made by hand stood in for ("a server clock running behind the database"). */
  standsIn?: string | null
}

export interface StateMet {
  /** D2's id (docs/shapes-behaviour.md), when the walkthrough's block gives one. */
  id?: string | null
  state: string
  where: string | null
  /** What the user sees, as shown. */
  shows: string | null
  /** The scenario that met it; null when the test pass never did. */
  scenario: string | null
  /** As a wait's: its scenario's result when that did not pass. */
  result?: string | null
  /** As a wait's: what a staged setup stood in for. */
  standsIn?: string | null
}

/**
 * How a Feel row's test went, when it is not a step that worked under real conditions: the words for its result
 * ("Failed in testing") and their tone, and the condition its setup stood in for. Null for a passing, unstaged row,
 * which shows as it always has.
 */
export function feelOutcome(x: { result?: string | null; standsIn?: string | null }): { label: string; tone: 'failed' | 'needs' | 'neutral'; standsIn: string | null } | null {
  const standsIn = x.standsIn?.trim() || null
  const result = x.result?.trim() || null
  if (!result && !standsIn) return null
  if (result === 'fail') return { label: 'Failed in testing', tone: 'failed', standsIn }
  if (result === 'needs-you') return { label: 'Waiting on your step', tone: 'needs', standsIn }
  if (result) return { label: result === 'untestable' ? 'Skipped in testing' : `Not passed: ${result}`, tone: 'neutral', standsIn }
  return { label: 'Staged', tone: 'neutral', standsIn }
}

export interface Feel {
  summary: string | null
  journeys: Journey[]
  waits: Wait[]
  states: StateMet[]
  copy: { id?: string | null; where: string; text: string }[]
  /** A `feel` part with no structured block: its Markdown. */
  md: string | null
}

/** The states a reviewer judges every screen in (design.md section 18). */
export const STATES = ['loading', 'empty', 'error', 'no permission'] as const

export const stateName = (s: string) => {
  const n = s.toLowerCase().replace(/[-_]/g, ' ').trim()
  return /^(forbidden|unauthori[sz]ed|no access|permission denied|not allowed)$/.test(n) ? 'no permission' : n
}

/** A Feel row's `result` and `stands_in` (bin/flow `feel_outcomes`), only when it has them. */
function outcomeOf(x: Record<string, unknown>): { result?: string; standsIn?: string } {
  const result = strOrNull(x.result)
  const standsIn = strOrNull(x.stands_in)
  return { ...(result && result !== 'pass' ? { result } : {}), ...(standsIn ? { standsIn } : {}) }
}

/**
 * How it feels: the `feel` part's block (waits, states, words as shown) when the walkthrough has one, and the test
 * pass's journeys as videos with each step's time (test-report.md's `steps`) and the states it met (`states_seen`).
 */
export function feelOf(w: Walkthrough): Feel {
  const sec = w.sections.find((s) => s.id === 'feel')
  const j = obj(sec?.json)
  const journeys = w.tests.filter((t) => t.video || t.steps?.length).map((t) => {
    const steps = (t.steps ?? []).map((x) => obj(x)).map((x) => ({ name: str(x.name ?? x.label), ms: num(x.ms) })).filter((x) => x.name)
    const total = steps.some((x) => x.ms != null) ? steps.reduce((a, x) => a + (x.ms ?? 0), 0) : null
    return { id: t.id, name: nameOf(t.name, 'A test'), video: t.video, result: t.result ?? null, steps, total }
  })
  const seen: StateMet[] = w.tests.flatMap((t) => (t.states_seen ?? []).map((x) => ({ state: stateName(x), where: null, shows: null, scenario: t.id })))
  const states: StateMet[] = Array.isArray(j.states)
    ? arr(j.states).map(obj).map((x) => ({ id: strOrNull(x.id), state: stateName(str(x.state)), where: strOrNull(x.where), shows: strOrNull(x.shows), scenario: strOrNull(x.scenario), ...outcomeOf(x) }))
    : seen
  return {
    summary: strOrNull(j.summary),
    journeys,
    waits: arr(j.waits).map(obj).map((x) => ({ id: strOrNull(x.id), step: str(x.step), ms: num(x.ms), shows: str(x.shows), scenario: strOrNull(x.scenario), slow: x.slow === true, ...outcomeOf(x) })),
    states,
    copy: arr(j.copy).map(obj).map((c) => ({ id: strOrNull(c.id), where: str(c.where), text: str(c.text) })).filter((c) => c.text),
    md: sec && !sec.json && sec.md.trim() ? sec.md : null
  }
}

export const seconds = (ms: number | null): string => (ms == null ? 'not measured' : ms < 1000 ? `${Math.round(ms / 10) * 10} ms` : `${(ms / 1000).toFixed(1)} s`)

export function feelAnswer(f: Feel): string {
  if (f.summary) return f.summary
  const slow = f.waits.filter((x) => x.slow)
  const timed = f.journeys.filter((x) => x.total != null)
  const met = new Set(f.states.filter((x) => x.scenario).map((x) => x.state))
  const parts = [
    slow.length ? `${slow[0].step} waits ${seconds(slow[0].ms)}` : timed.length ? timed.slice(0, 2).map((x) => `${x.name} takes ${seconds(x.total)}`).join('; ') : '',
    met.size ? `${met.size} state${met.size === 1 ? '' : 's'} seen` : ''
  ].filter(Boolean)
  if (parts.length) return parts.join(' · ') + '.'
  return f.journeys.length ? `${f.journeys.length} journey${f.journeys.length === 1 ? '' : 's'} recorded; no timings yet.` : 'Nothing was recorded to show it.'
}

// ------------------------------------------------------------------------------------------------ what changed underneath

export interface SchemaChange {
  id: string | null
  /** table, column (`table.column`), index, constraint or enum. */
  object: string
  name: string
  kind: ChangeKind
  before: string | null
  after: string | null
}

export interface Migration {
  id: string | null
  name: string
  /** null when the repository has no way down. */
  reversible: boolean | null
  down: string | null
}

export interface Backfill {
  id: string | null
  what: string
  rows: string | null
  locks: boolean | null
}

export interface JsonKey {
  id: string | null
  column: string
  key: string
  kind: ChangeKind
  what: string
}

export interface RouteChange {
  id: string | null
  method: string | null
  path: string
  kind: ChangeKind
  what: string
  /** The Contract part's card with the route's request and response, before and after, when it shows one. */
  contract: ContractCard | null
  /** The nearest existing route, for a new one. */
  sibling: string | null
}

export type UnderneathArea = 'config' | 'permissions' | 'jobs' | 'services' | 'dependencies' | 'other'

export interface OtherChange {
  id: string | null
  area: UnderneathArea
  name: string
  kind: ChangeKind
  what: string
}

/** What changed under the screens (skills/walkthrough-doc "What changed underneath"): the database, the API routes, and
 * config, permissions, jobs, outside services and dependencies, each list empty when the diff changes none. */
export interface Underneath {
  summary: string | null
  schema: SchemaChange[]
  migrations: Migration[]
  backfills: Backfill[]
  jsonKeys: JsonKey[]
  routes: RouteChange[]
  also: OtherChange[]
  /** The part's Markdown, for a part written without its block. */
  md: string | null
}

const AREAS: UnderneathArea[] = ['config', 'permissions', 'jobs', 'services', 'dependencies']
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)

/** The underneath part, with each route beside its contract; null for a walkthrough written before the part. */
export function underneathOf(sec: DocSection | undefined, surface: Surface | null): Underneath | null {
  if (!sec || (!sec.json && !sec.md.trim())) return null
  const j = obj(sec.json)
  const contracts = surface?.contracts ?? []
  const routes = arr(j.routes).map(obj).map((r): RouteChange => {
    const method = strOrNull(r.method)
    const path = str(r.path)
    const contract = contracts.find((c) => c.id && c.id === r.contract) ?? contracts.find((c) => c.path === path && (!method || c.method === method)) ?? null
    return { id: strOrNull(r.id), method, path, kind: kindOf(r.change), what: str(r.what), contract, sibling: strOrNull(r.sibling) }
  }).filter((r) => r.path)
  return {
    summary: strOrNull(j.summary),
    schema: arr(j.schema).map(obj).map((x) => ({ id: strOrNull(x.id), object: str(x.object), name: str(x.name), kind: kindOf(x.change), before: strOrNull(x.before), after: strOrNull(x.after) })).filter((x) => x.name),
    migrations: arr(j.migrations).map(obj).map((x) => ({ id: strOrNull(x.id), name: str(x.name), reversible: bool(x.reversible), down: strOrNull(x.down) })).filter((x) => x.name),
    backfills: arr(j.backfills).map(obj).map((x) => ({ id: strOrNull(x.id), what: str(x.what), rows: strOrNull(x.rows), locks: bool(x.locks) })).filter((x) => x.what),
    jsonKeys: arr(j.json_keys).map(obj).map((x) => ({ id: strOrNull(x.id), column: str(x.column), key: str(x.key), kind: kindOf(x.change), what: str(x.what) })).filter((x) => x.key),
    routes,
    also: arr(j.also).map(obj).map((x) => ({ id: strOrNull(x.id), area: AREAS.includes(x.area as UnderneathArea) ? (x.area as UnderneathArea) : 'other', name: str(x.name), kind: kindOf(x.change), what: str(x.what) })).filter((x) => x.name || x.what),
    md: sec.json ? null : sec.md
  }
}

/** Whether the part lists anything about the database. */
export const touchesDatabase = (u: Underneath) => u.schema.length + u.migrations.length + u.backfills.length + u.jsonKeys.length > 0

// Changed files that, by their path, are a migration or schema, or serve API routes: what a "none" is checked against.
const DATABASE_FILE = /(^|\/)(migrations?|migrate|alembic|db\/schema)\/|\.sql$|(^|\/)(schema\.prisma|schema\.rb|structure\.sql)$/i
const ROUTE_FILE = /(^|\/)(routes?|routers?|controllers?|endpoints?)(\/|\.)|(^|\/)api\/.*\.(ts|js|py|go|rb)$|-router\.(ts|js)$/i

/** The changed files that look like a migration or schema, and like API routes. */
export function underneathFiles(files: string[]): { database: string[]; routes: string[] } {
  return { database: files.filter((f) => DATABASE_FILE.test(f)), routes: files.filter((f) => ROUTE_FILE.test(f) && !DATABASE_FILE.test(f)) }
}

/** The changed files that look like what the part says did not change: a migration under "No database change", a
 * route file under "No API route changed". */
export function underneathDoubts(u: Underneath, files: string[]): string[] {
  const f = underneathFiles(files)
  return [...(touchesDatabase(u) ? [] : f.database), ...(u.routes.length ? [] : f.routes)]
}

/** The section's one-line answer: the part's own summary, else counted from its lists. */
export function underneathAnswer(u: Underneath | null): string {
  if (!u) return 'Not in this walkthrough yet: Update lists the database and API changes from the diff.'
  if (u.summary) return u.summary
  const n = (k: number, one: string) => (k ? `${k} ${one}${k === 1 ? '' : 's'}` : '')
  const parts = [n(u.schema.length, 'schema change'), n(u.migrations.length, 'migration'), n(u.routes.length, 'route'), n(u.also.length, 'other change')].filter(Boolean)
  return parts.length ? parts.join(', ') + '.' : 'Nothing underneath changes.'
}

// ------------------------------------------------------------------------------------------------ risks and raising

export interface RiskRow {
  /** Its key in the part's JSON block (`RK2`): the same risk keeps it when a later pass rewords or moves it, and the
   * person's answer is recorded under it. Null for a walkthrough written before risks had keys. */
  id: string | null
  risk: string
  level: string
  what: string
  tone: 'needs' | 'neutral'
  /** When the walkthrough first asked it (bin/flow risk_since), as the record's times read; null when not known. */
  since: string | null
  /** When it starts happening and to whom, and what fixing it first or accepting it means (the walkthrough-doc
   * skill's `when`, `if_fix`, `if_accept`); null on a page written before them. */
  when?: string | null
  ifFix?: string | null
  ifAccept?: string | null
}

export interface Risks {
  intro: string
  decide: RiskRow[] | null
  /** "None need a decision", when that is what the table's place says. */
  none: string | null
  rest: string
}

/** A line of a walkthrough block that gives a choice its context, in plain text: null when it is not there. */
const contextLine = (v: unknown): string | null => (typeof v === 'string' && plain(v) ? plain(v) : null)

/** The Risks part's JSON block (`{"part": "risk", "decide": [{id, risk, since, when, if_fix, if_accept}]}`): each
 * risk's key, by its words, and what the row says beyond the table. */
function riskKeys(data: unknown): { id: string; words: string; since: string | null; when: string | null; ifFix: string | null; ifAccept: string | null }[] {
  const seen = new Set<string>()
  return arr(obj(data).decide).map(obj).map((x) => ({ id: str(x.id).trim(), words: sameWords(plain(str(x.risk))), since: strOrNull(x.since),
    when: contextLine(x.when), ifFix: contextLine(x.if_fix), ifAccept: contextLine(x.if_accept) }))
    // A key given twice names the first risk only.
    .filter((x) => /^[A-Z]{1,3}\d+$/.test(x.id) && !seen.has(x.id) && Boolean(seen.add(x.id)))
}

export function parseRisks(md: string, data: unknown = null): Risks {
  const { intro, subs } = splitHeadings(md)
  const dec = findSub(subs, /^needs a decision/i)
  const t = dec ? firstTable(dec.md, parseMd(dec.md).children) : null
  // Each row's key: the block's row with the same words, else the one in its place when the two list as many.
  const keys = riskKeys(data)
  const risks = (t?.rows ?? []).map((r) => r[col(t!.head, /risk/i, 0)] ?? '')
  const taken = new Set<string>()
  const keyed: (ReturnType<typeof riskKeys>[number] | null)[] = risks.map((risk) => {
    const k = keys.find((x) => !taken.has(x.id) && x.words === sameWords(plain(risk))) ?? null
    if (k) taken.add(k.id)
    return k
  })
  if (keys.length === risks.length) keyed.forEach((k, i) => !k && !taken.has(keys[i].id) && (taken.add(keys[i].id), (keyed[i] = keys[i])))
  const decide = t
    ? t.rows.map((r, i) => {
        const level = r[col(t.head, /level|answer/i, 1)] ?? ''
        const k = keyed[i]
        return { id: k?.id ?? null, risk: risks[i], level, what: r[col(t.head, /what happens|if it goes wrong|why/i, 2)] ?? '', tone: (/attention|high|medium/i.test(level) ? 'needs' : 'neutral') as RiskRow['tone'], since: k?.since ?? null,
          when: k?.when ?? null, ifFix: k?.ifFix ?? null, ifAccept: k?.ifAccept ?? null }
      })
    : null
  const decMd = dec?.md ?? ''
  const fold = decMd.search(/<details/i)
  // What sits under "Needs a decision" besides its table: the folded "everything else checked".
  const below = fold >= 0 ? decMd.slice(fold) : ''
  const none = dec && !t ? (fold >= 0 ? decMd.slice(0, fold) : decMd).trim() || null : null
  const others = subs.filter((s) => s !== dec).map((s) => `### ${s.title}\n\n${s.md}`)
  return { intro, decide, none, rest: [below, ...others].filter((x) => x.trim()).join('\n\n') }
}

export type Stake = 'Could take down the platform' | 'Reaches outside the feature' | 'Breaks existing clients' | 'Changes what people rely on'
const STAKES: Stake[] = ['Could take down the platform', 'Reaches outside the feature', 'Breaks existing clients', 'Changes what people rely on']

export interface RaisePoint {
  claim: string
  stake: Stake | null
  /** What follows the claim (Markdown), without the "Ask:" line. */
  body: string
  ask: string | null
  ref: string | null
  /** The point as written, for its conversation. */
  md: string
  /** Its key as flow names it (walkthrough.json `items`): `raise:RP1`, kept across versions, or `raise:2` by place on
   * a page from before those keys. Absent before the model reads the items. */
  key?: string | null
  /** When the walkthrough first raised it (its block's `since`); absent when not known. */
  since?: string | null
  /** When it happens and to whom, and what raising or dropping it means (its block's `when`, `if_raise`, `if_drop`);
   * absent on a page written before them. */
  when?: string | null
  ifRaise?: string | null
  ifDrop?: string | null
}

/**
 * A choice the walkthrough leaves the person, for the Decisions tab (QA 2026-12-13: what needs a choice is there): a
 * risk that needs a decision, or a point worth raising, worded as the choice. `question` is the title of the decision
 * that settles it, so a choice already made is found by it; `options` is what to do first, then letting it go.
 */
export interface ChangeChoice {
  id: string
  kind: 'risk' | 'raise'
  /** "Accept this risk?", "Raise this?" */
  ask: string
  question: string
  /** What it is, in a line. */
  title: string
  /** What follows from it (plain text): a risk's "what happens", a point's first sentence; null when there is nothing
   * more. */
  detail: string | null
  /** The question a point worth raising puts (its "Ask:" line, plain text); absent for a risk, or a point with none. */
  askLine?: string | null
  /** When it matters and to whom (plain text); absent where the walkthrough did not say (a page from before 0.4.3). */
  when?: string | null
  /** What each answer means, in the options' order: only those the walkthrough says. */
  outcomes?: DecisionOutcome[]
  options: [string, string]
  /** As written, for its conversation. */
  md: string
  /** It has a stake (a risk toned as needing the person, a point opening with what is at stake): an amber dot. */
  stake: boolean
  /** The code a point worth raising names (`src/a.ts:12`), and what it says after its claim, in plain text: a review's
   * Findings tab finds the finding it restates by them (shared/findings.ts). */
  ref?: string | null
  body?: string
  /** What its answer is recorded under (the decision's `subject`): a risk's key, `risk:RK2`, which a later pass keeps
   * for the same risk however it rewords it; null when the walkthrough gave it none (found by its words then). */
  subject?: string | null
  /** When the walkthrough first asked it; null when not known. */
  since?: string | null
}

/** The risks to decide, then the points worth raising, each as a choice: on a review, raising one is a comment. */
/** The choice a risk to decide is asked as: its key, else its place on the page. */
export const riskChoiceId = (r: Pick<RiskRow, 'id'>, i: number): string => (r.id ? `risk:${r.id}` : `risk:${i + 1}`)

/** Each answer with what it means, where the walkthrough says. */
const outcomesOf = (options: [string, string], then: [string | null | undefined, string | null | undefined]): DecisionOutcome[] =>
  options.flatMap((option, i) => (then[i] ? [{ option, then: then[i]! }] : []))

export function changeChoices(m: Pick<BehaviourModel, 'risks' | 'raise'>, kind: 'build' | 'review'): ChangeChoice[] {
  const risks = (m.risks?.decide ?? []).map((r, i): ChangeChoice => {
    const options: [string, string] = kind === 'review' ? ['Comment on it', 'Drop it'] : ['Fix it first', 'Accept it']
    return {
      id: riskChoiceId(r, i), kind: 'risk', ask: 'Accept this risk?', question: `Risk: ${plain(r.risk)}`, title: plain(r.risk),
      detail: plain(r.what) || null, when: r.when ?? null, outcomes: outcomesOf(options, [r.ifFix, r.ifAccept]), options,
      md: `Risk: ${r.risk} (${r.level}). ${r.what}`, stake: r.tone === 'needs', subject: r.id ? `risk:${r.id}` : null, since: r.since
    }
  })
  const raise = m.raise.map((p, i): ChangeChoice => {
    const rest = p.stake ? p.claim.slice(p.stake.length).replace(/^[:\s]+/, '') : ''
    const title = plain(rest || p.claim).replace(/^./, (x) => x.toUpperCase())
    const options: [string, string] = kind === 'review' ? ['Comment on it', 'Drop it'] : ['Raise it', 'Drop it']
    return {
      // Its key (raise:RP1, durable) when flow gave one, else its place; only a durable key is what its answer is
      // recorded under (`subject`).
      id: p.key || `raise:${i + 1}`, subject: p.key && /^raise:[A-Z]/.test(p.key) ? p.key : null, since: p.since ?? null, kind: 'raise', ask: kind === 'review' ? 'Comment on this?' : 'Raise this?', question: `Raise: ${title}`, title,
      // What happens and to whom: its body (one or two sentences, the skill says), never only the question it asks,
      // which goes on a line of its own.
      detail: plain(p.body).replace(/^./, (x) => x.toUpperCase()) || null, askLine: p.ask ? plain(p.ask) : null,
      when: p.when ?? null, outcomes: outcomesOf(options, [p.ifRaise, p.ifDrop]),
      options, md: p.md, stake: Boolean(p.stake), ref: p.ref, body: plain(p.body)
    }
  })
  return [...risks, ...raise]
}

// ------------------------------------------------------------------------------------------------ earlier answers

/** An answer the record holds to one of the walkthrough's choices ("Risk: …", "Raise: …"), as matchChoices reads it. */
export interface ChoiceAnswer {
  id: string
  kind: 'risk' | 'raise'
  /** What it answered, in the words of the time, without "Risk: ". */
  title: string
  chosen: string
  /** The risk's key it was recorded under (`risk:RK2`); null for an answer from before keys. */
  subject: string | null
  at: string | null
  /** What the choice said beyond its title when it was answered (a risk's detail, kept as the decision's quote). */
  then?: string | null
}

/**
 * How one of the walkthrough's choices stands against the answers the record already holds (design.md, "Earlier
 * answers to the walkthrough's choices"):
 * - `answered`: its answer is recorded, under its key (the same risk, reworded, its words still close), in its words,
 *   or in other words that the meaning check found to mean the same (`meaning`);
 * - `earlier`: answered before in other words: the closest earlier answer, to keep in one click or change. `change`:
 *   what the meaning check found changed. `meaning`: the check is still to say whether it means the same (`ifOther`:
 *   what it is if the check finds it another item);
 * - `new`: the walkthrough first asked it after the person first answered its choices, and no answer is about it;
 * - `open`: not answered, and not new (nothing answered yet, it was there when the others were answered, or when it
 *   was first asked is not known).
 */
export type ChoiceStanding =
  | { state: 'answered'; by: 'key' | 'words' | 'meaning'; earlier: ChoiceAnswer }
  | { state: 'earlier'; earlier: ChoiceAnswer; change?: string; meaning?: MeaningAsk; ifOther?: 'new' | 'open' }
  | { state: 'new' }
  | { state: 'open' }

/** Whether a choice waits on the meaning check: shown quietly, and not counted as needing the person. */
export const choiceChecking = (s: ChoiceStanding | undefined): boolean => s?.state === 'earlier' && Boolean(s.meaning)

/** Where a choice that restates something already asked goes (the engine's `under`, bin/flow fold_choices): under a
 * finding (its key), which the person decides once, or a point worth raising under the risk it restates (its id). */
export interface ChoiceUnder {
  finding?: string
  choice?: string
}

export interface ChoiceMatches {
  /** Each choice's standing, by its id. */
  of: Map<string, ChoiceStanding>
  /** The choices the engine placed under a finding or a risk, by id: not asked on their own. */
  under?: Map<string, ChoiceUnder>
  /** Earlier answers no choice on the page is about any more. */
  orphans: ChoiceAnswer[]
}

type AnswerDecision = Pick<RecDecision, 'id' | 'title' | 'chosen' | 'superseded_by'> & { supersedes?: string | null; subject?: string | null; at?: string | null; from?: { quote: string | null } | null }

const CHOICE_ANSWER = /^(Risk|Raise): /
// The engine matches the choices (lib/flowcarry.py, design.md "Answered once") and the record carries the result
// (matchChoices reads it); what follows mirrors its words, likeness and thresholds for an engine that does not send it.
/** A key's match counts as answered while the two wordings still share this much; below it, the person confirms
 * (lib/flowcarry.py KEY_FLOOR). */
export const KEY_LIKENESS = 0.2
/** The least likeness for an earlier answer to be offered for a choice in other words (lib/flowcarry.py OFFER). */
export const EARLIER_LIKENESS = 0.35

/** Text as compared word for word: case, apostrophes, spaces and punctuation aside. */
const sameWords = (s: string) => s.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

// lib/flowcarry.py STOP: words that carry no meaning for "is it the same thing"; negations are kept.
const STOP = new Set(('a an and any are as at be been but by can could do does for from had has have if in into is it its may might ' +
  'of on or so than that the then them there they this to too was were what when which who will with would you your their these ' +
  'those also about after before while where other still even just like each every more some same only out now all one how why ' +
  'our we us here very much such being because instead code change changes problem fix').split(' '))

/** A word's stem, so "orders", "ordered" and "order" are one word: a plural, then -ing, -ed or -er (twice at most), off. */
function stem(w: string): string {
  let s = w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w
  let cut = false
  for (let k = 0; k < 2; k++) {
    const suffix = ['ing', 'ed', 'er'].find((x) => s.endsWith(x) && s.length - x.length >= 3)
    if (!suffix) break
    s = s.slice(0, -suffix.length)
    cut = true
  }
  return cut && /([b-df-hj-np-tv-z])\1$/.test(s) ? s.slice(0, -1) : s
}

/** The words that carry a choice's meaning, stemmed, each once. */
export function choiceWords(text: string): string[] {
  return [...new Set(sameWords(plain(text)).split(' ').filter((w) => w && !STOP.has(w)).map(stem))]
}

/** How alike two wordings of a choice are, from 0 to 1: the share of meaning words they have in common (Dice). */
export function choiceLikeness(a: string, b: string): number {
  const x = new Set(choiceWords(a))
  const y = choiceWords(b)
  if (!x.size || !y.length) return 0
  return (2 * y.filter((w) => x.has(w)).length) / (x.size + y.length)
}

/** The record's current answers to the walkthrough's choices, oldest first; one answered again counts once. */
export function choiceAnswers(decisions: AnswerDecision[]): ChoiceAnswer[] {
  const replaced = new Set(decisions.map((d) => d.supersedes).filter(Boolean))
  const out: ChoiceAnswer[] = []
  for (const d of decisions) {
    const m = CHOICE_ANSWER.exec(d.title)
    if (!m || d.chosen === null || d.superseded_by || replaced.has(d.id)) continue
    const a: ChoiceAnswer = { id: d.id, kind: m[1] === 'Risk' ? 'risk' : 'raise', title: d.title.slice(m[0].length), chosen: d.chosen, subject: d.subject ?? null, at: d.at ?? null, then: d.from?.quote || null }
    // Answered again where the engine did not mark the earlier one: the newer answer stands.
    const again = out.findIndex((x) => x.kind === a.kind && ((a.subject && x.subject === a.subject) || sameWords(x.title) === sameWords(a.title)))
    if (again >= 0) out.splice(again, 1)
    out.push(a)
  }
  return out
}

/** An answer as the engine sends it in the record's `choices`, or null when it is not one. */
function engineAnswer(v: unknown): ChoiceAnswer | null {
  const a = v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  if (!a || typeof a.id !== 'string' || typeof a.chosen !== 'string' || (a.kind !== 'risk' && a.kind !== 'raise')) return null
  return { id: a.id, kind: a.kind, title: typeof a.title === 'string' ? a.title : '', chosen: a.chosen, subject: typeof a.subject === 'string' ? a.subject : null, at: typeof a.at === 'string' ? a.at : null, then: typeof a.then === 'string' ? a.then : null }
}

/** The meaning check the engine waits on for a choice (`{key, kind: choice, was, now}`), or null when it is not one. */
function engineAsk(v: unknown): MeaningAsk | null {
  const a = v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  if (!a || typeof a.key !== 'string' || !a.was || typeof a.was !== 'object' || !a.now || typeof a.now !== 'object') return null
  return { key: a.key, kind: 'choice', was: a.was as MeaningWords, now: a.now as MeaningWords }
}

/**
 * The engine's standing of each choice (the record's `choices`, lib/flowcarry.py choice_standing): {cards: {id:
 * {carried, by} | {earlier} | {isNew} | {}}, orphans}. Null when it is absent, malformed, or not about every choice on
 * the page (another walkthrough than the one the page shows): the app matches them itself then.
 */
export function engineChoices(given: unknown, choices: Pick<ChangeChoice, 'id'>[]): ChoiceMatches | null {
  const g = given && typeof given === 'object' ? (given as { cards?: unknown; orphans?: unknown }) : null
  const cards = g?.cards && typeof g.cards === 'object' ? (g.cards as Record<string, Record<string, unknown> | undefined>) : null
  if (!cards || !Array.isArray(g!.orphans) || !choices.every((c) => cards[c.id] && typeof cards[c.id] === 'object')) return null
  const of = new Map<string, ChoiceStanding>()
  for (const c of choices) {
    const s = cards[c.id]!
    const carried = engineAnswer(s.carried)
    const earlier = engineAnswer(s.earlier)
    const ask = engineAsk(s.meaning)
    of.set(c.id, carried ? { state: 'answered', by: s.by === 'key' || s.by === 'meaning' ? s.by : 'words', earlier: carried }
      : earlier ? { state: 'earlier', earlier, ...(typeof s.change === 'string' && s.change ? { change: s.change } : {}), ...(ask ? { meaning: ask, ifOther: s.isNew ? 'new' : 'open' } : {}) }
        : s.isNew ? { state: 'new' } : { state: 'open' })
  }
  const under = new Map<string, ChoiceUnder>()
  for (const c of choices) {
    const u = cards[c.id]!.under as Record<string, unknown> | undefined
    if (u && typeof u === 'object' && (typeof u.finding === 'string' || typeof u.choice === 'string')) {
      under.set(c.id, typeof u.finding === 'string' ? { finding: u.finding } : { choice: u.choice as string })
    }
  }
  return { of, under, orphans: (g!.orphans as unknown[]).map(engineAnswer).filter((a): a is ChoiceAnswer => a !== null) }
}

/**
 * Each choice's standing against the answers already recorded, and the answers nothing on the page is about any more.
 * The engine decides it (design.md "Answered once") and the record carries it (`given`, the record's `choices`);
 * this reads it. For an engine that does not send it, the same model runs here: a later pass rewords and reorders the
 * walkthrough's risks, so an answer is found by the risk's key first (when its words have not moved too far), then by
 * the same words, then by the closest earlier answer in other words; a choice never takes an answer another one took.
 * Pure and deterministic: it runs on every read and asks no model.
 */
export function matchChoices(choices: (Pick<ChangeChoice, 'id' | 'kind' | 'title' | 'subject' | 'since'> & { detail?: string | null })[], decisions: AnswerDecision[], given?: unknown): ChoiceMatches {
  const engine = given === undefined ? null : engineChoices(given, choices)
  if (engine) return engine
  const answers = choiceAnswers(decisions)
  const of = new Map<string, ChoiceStanding>()
  const used = new Set<string>()
  const take = (id: string, s: ChoiceStanding) => (of.set(id, s), 'earlier' in s && used.add(s.earlier.id))
  // New: the walkthrough first asked it after the person first answered its choices (any answer, kept or replaced
  // since, so answering others now leaves it new).
  const times = decisions.filter((d) => CHOICE_ANSWER.test(d.title) && d.chosen !== null && d.at).map((d) => Date.parse(d.at!)).filter((t) => !Number.isNaN(t))
  const first = times.length ? Math.min(...times) : null
  const after = (since: string | null | undefined) => Boolean(since) && first !== null && Date.parse(since!) > first
  // Answered in other words: the meaning check says whether the answer still fits it (withMeaning).
  const checked = (c: (typeof choices)[number], a: ChoiceAnswer): ChoiceStanding =>
    ({ state: 'earlier', earlier: a, meaning: choiceAsk(a, c), ifOther: after(c.since) ? 'new' : 'open' })
  // Its key: the same risk, however it is worded now.
  for (const c of choices) {
    const a = c.subject ? answers.find((x) => x.subject === c.subject && !used.has(x.id)) : undefined
    if (a) take(c.id, choiceLikeness(a.title, c.title) >= KEY_LIKENESS ? { state: 'answered', by: 'key', earlier: a } : checked(c, a))
  }
  // Its words, as an answer from before keys is found.
  for (const c of choices) {
    if (of.has(c.id)) continue
    const a = answers.find((x) => !used.has(x.id) && x.kind === c.kind && sameWords(x.title) === sameWords(c.title))
    if (a) take(c.id, { state: 'answered', by: 'words', earlier: a })
  }
  // In other words: the closest earlier answer of the same kind, the closest pair first.
  const pairs = choices.flatMap((c, i) => (of.has(c.id) ? [] : answers.flatMap((a, j) => {
    if (used.has(a.id) || a.kind !== c.kind) return []
    const score = choiceLikeness(a.title, c.title)
    return score >= EARLIER_LIKENESS ? [{ c, a, score, i, j }] : []
  }))).sort((x, y) => y.score - x.score || x.i - y.i || x.j - y.j)
  for (const p of pairs) if (!of.has(p.c.id) && !used.has(p.a.id)) take(p.c.id, checked(p.c, p.a))
  // The rest: new, else open: it was there when they went through them, or when it was first asked is not known (a
  // point worth raising, a page from before keys).
  for (const c of choices) if (!of.has(c.id)) of.set(c.id, after(c.since) ? { state: 'new' } : { state: 'open' })
  return { of, orphans: answers.filter((a) => !used.has(a.id)) }
}

/** What the meaning check (skills/same-meaning, kind `choice`) is asked about a choice paired in other words with an
 * earlier answer, as the engine asks it (lib/flowcarry.py meaning_ask), under a key of the app's own. */
export function choiceAsk(a: ChoiceAnswer, c: { title: string; detail?: string | null }): MeaningAsk {
  const was: MeaningWords = { words: a.title, answer: a.chosen, ...(a.then ? { why: a.then } : {}) }
  const now: MeaningWords = { words: c.title, ...(c.detail ? { why: c.detail } : {}) }
  const json = JSON.stringify([was, now])
  return { key: contentHash(['choice', json]) + contentHash([json, 'choice']), kind: 'choice', was, now }
}

/**
 * The choices' standing with the meaning check's verdicts the app holds (the card's read marks' `meaning`), for a
 * choice still waiting on one: the same meaning carries the earlier answer silently; another item drops the pair (the
 * choice is new or open, the answer an orphan); a change asks again with what changed; a failed check asks again as
 * before. The engine does the same once it reads the verdict (lib/flowcarry.py choice_standing).
 */
export function withMeaning(m: ChoiceMatches, verdicts: MeaningMap | null | undefined): ChoiceMatches {
  if (!verdicts) return m
  let of: Map<string, ChoiceStanding> | null = null
  const orphans = [...m.orphans]
  for (const [id, s] of m.of) {
    const v = s.state === 'earlier' && s.meaning ? verdicts[s.meaning.key] : undefined
    if (!v || s.state !== 'earlier') continue
    of ??= new Map(m.of)
    if (v.same) of.set(id, { state: 'answered', by: 'meaning', earlier: s.earlier })
    else if (v.other) (of.set(id, { state: s.ifOther ?? 'open' }), orphans.push(s.earlier))
    else of.set(id, { state: 'earlier', earlier: s.earlier, ...(v.change ? { change: v.change } : {}) })
  }
  return of ? { ...m, of, orphans } : m
}

/** "2 earlier answers no longer match a risk on the page": the answers matchChoices found nothing for, in a line. */
export function orphanLine(orphans: Pick<ChoiceAnswer, 'kind'>[]): string {
  const n = orphans.length
  const what = orphans.every((a) => a.kind === 'risk') ? 'a risk' : orphans.every((a) => a.kind === 'raise') ? 'a point worth raising' : 'a risk or point'
  return `${n} earlier ${n === 1 ? 'answer no longer matches' : 'answers no longer match'} ${what} on the page`
}

/** Worth raising, one point each: a bold claim, a sentence or two, "Ask:", and the code to attach it to. */
export function parseRaise(md: string): RaisePoint[] {
  const tree = parseMd(md)
  const chunks: string[] = []
  for (const n of tree.children) {
    if (n.type === 'heading') continue
    if (n.type === 'list') for (const item of n.children) chunks.push(sourceOf(md, item.children as RootContent[]))
    else if (n.type === 'paragraph' && n.children[0]?.type === 'strong') chunks.push(sourceOf(md, [n]))
    else if (chunks.length) chunks[chunks.length - 1] += '\n\n' + sourceOf(md, [n])
  }
  return chunks.map((c) => {
    const claimMd = /^\s*\*\*([\s\S]+?)\*\*/.exec(c)
    const claim = claimMd ? plain(claimMd[1]).replace(/[:.]$/, '') : plain(c).split(/(?<=\.)\s/)[0]
    let body = claimMd ? c.slice(claimMd[0].length).replace(/^[\s:.—-]+/, '') : c
    // The code to attach it to comes last.
    const refM = /\s*`([^`\s]+:\d+(?:-\d+)?)`\.?\s*$/.exec(body)
    const ref = refM ? refM[1] : null
    if (refM) body = body.slice(0, refM.index).trim()
    const askM = /(?:^|\n|\s)\**Ask:\**\s*([^\n]+)/.exec(body)
    const ask = askM ? askM[1].trim() : null
    if (askM) body = body.replace(askM[0], '').trim()
    const stake = STAKES.find((s) => claim.toLowerCase().startsWith(s.toLowerCase())) ?? null
    // A bold opening that is only what is at stake ("**Changes what people rely on:** both exports differ.") says
    // what the point is about in the sentence after it: that sentence is its claim too, so it is never titled by its
    // category (lib/flowrecord.py raise_claim).
    const lead = stake && claim.toLowerCase() === stake.toLowerCase() ? /^([^\n]+?\.)(?:\s+|$)/.exec(body) ?? /^([^\n]+)$/.exec(body) : null
    if (lead) return { claim: `${claim}: ${plain(lead[1]).replace(/\.$/, '')}`, stake, body: body.slice(lead[0].length).trim(), ask, ref, md: c }
    return { claim, stake, body, ask, ref, md: c }
  }).filter((p) => p.claim)
}

// ------------------------------------------------------------------------------------------------ code references

export interface CodeRef {
  repo: string
  path: string
  line: number | null
  end: number | null
  /** GitHub's page at that line, when the walkthrough links to GitHub. */
  github: string | null
}

/** `path:line` (or `repo:path:line` in a linked repository) when it names a file of the change, as the page did. */
export function codeRef(text: string, w: Pick<Walkthrough, 'files' | 'linkBase' | 'linkBases'>): CodeRef | null {
  const files = new Set(w.files)
  const unique = (c: string[]) => (c.length === 1 ? c[0] : null)
  const t = text.trim()
  const linked = /^([\w.-]+):([\w.@/[\]$-]+?)(?::(\d+)(?:-(\d+))?)?$/.exec(t)
  if (linked && linked[1] in w.linkBases) {
    const want = linked[1] + ':' + linked[2]
    const path = files.has(want) ? want : unique(w.files.filter((f) => f.startsWith(linked[1] + ':') && f.endsWith('/' + linked[2])))
    if (!path) return null
    const base = w.linkBases[linked[1]]
    const p = path.slice(linked[1].length + 1)
    return { repo: linked[1], path: p, line: linked[3] ? Number(linked[3]) : null, end: linked[4] ? Number(linked[4]) : null, github: ghLine(base, p, linked[3], linked[4]) }
  }
  const m = /^([\w.@/[\]$-]+?)(?::(\d+)(?:-(\d+))?)?$/.exec(t)
  if (!m) return null
  const path = files.has(m[1]) ? m[1] : unique(w.files.filter((f) => f.endsWith('/' + m[1])))
  if (!path || path.includes(':')) return null
  return { repo: '', path, line: m[2] ? Number(m[2]) : null, end: m[3] ? Number(m[3]) : null, github: ghLine(w.linkBase, path, m[2], m[3]) }
}

/**
 * The `path:line` references a line of text names in backticks (a precedent's "as `src/jobs/renew.ts:41` does"): a
 * file in a folder, so a route (`/api/v1/signup`) or a URL is not taken for one.
 */
export function pathsIn(text: string): string[] {
  return [...text.matchAll(/`((?:[\w.@[\]$-]+\/)+[\w@[\]$-][\w.@[\]$-]*\.\w+(?::\d+(?:-\d+)?)?)`/g)].map((m) => m[1])
}

/**
 * `path:line` anywhere in the repository: a file of the change as codeRef finds it, else a path with a folder in it,
 * as written (the existing code a choice copies, which the change leaves alone). The code sheet reads such a file at
 * the branch's head.
 */
export function repoRef(text: string, w: Pick<Walkthrough, 'files' | 'linkBase' | 'linkBases'>): CodeRef | null {
  const inChange = codeRef(text, w)
  if (inChange) return inChange
  const m = /^([\w.@[\]$-]+(?:\/[\w.@[\]$-]+)+)(?::(\d+)(?:-(\d+))?)?$/.exec(text.trim())
  if (!m) return null
  return { repo: '', path: m[1], line: m[2] ? Number(m[2]) : null, end: m[3] ? Number(m[3]) : null, github: ghLine(w.linkBase, m[1], m[2], m[3]) }
}

function ghLine(base: string | null | undefined, path: string, l1?: string, l2?: string): string | null {
  if (!base || !base.startsWith('https://github.com/')) return null
  return base + path + (l1 ? `#L${l1}` + (l2 ? `-L${l2}` : '') : '')
}

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk'
  text: string
  old: number | null
  new: number | null
}

/** One file's lines from the change (`flow diff --json`), each hunk's header first; null when the change leaves it
 * alone. `repo`: the linked repository the file is in, '' for the card's own. */
export function fileDiff(entries: PatchEntry[], path: string, repo = ''): DiffLine[] | null {
  const f = changeFiles(entries).find((x) => x.path === path && (x.repo ?? '') === repo)
  if (!f) return null
  return f.hunks.flatMap((h): DiffLine[] => [{ kind: 'hunk', text: h.header, old: null, new: null }, ...h.lines.map(({ kind, text, old, new: n }) => ({ kind, text, old, new: n }))])
}

/** Lines in only one of two blocks, for a contract's before → after: a small LCS, marking each side. */
export function lineDiff(before: string, after: string): { before: { text: string; gone: boolean }[]; after: { text: string; added: boolean }[] } {
  const a = before.split('\n')
  const b = after.split('\n')
  const L: number[][] = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const keepA = new Set<number>()
  const keepB = new Set<number>()
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) (keepA.add(i++), keepB.add(j++))
    else if (L[i + 1][j] >= L[i][j + 1]) i++
    else j++
  }
  return { before: a.map((text, i) => ({ text, gone: !keepA.has(i) })), after: b.map((text, j) => ({ text, added: !keepB.has(j) })) }
}

// ------------------------------------------------------------------------------------------------ how the page was checked

export const UNCONFIRMED = '(not confirmed in the code)'
export const DISPUTED = '**Disputed:**'

export interface CheckRow {
  id: string
  title: string
  check: PartCheck | null
}

/** Every part and how Codex's check of it went, as "The page against the code" lists them. */
export function checkRows(w: Walkthrough): CheckRow[] {
  return [
    { id: 'overview', title: 'Overview', check: w.overviewCheck },
    ...w.sections.filter((s) => s.md).map((s) => ({ id: s.id, title: SECTION_TITLE[s.id] ?? s.title, check: s.check })),
    ...w.chapters.map((c, i) => ({ id: c.id, title: `${i + 1}. ${c.title}`, check: c.check })),
    ...(w.testing ? [{ id: 'testing', title: 'Test it yourself', check: w.testingCheck }] : [])
  ]
}

/** The app's names for the walkthrough's reading parts. */
export const SECTION_TITLE: Record<string, string> = {
  surface: 'What users and clients touch',
  flows: 'How the parts touch',
  risk: 'Risks',
  raise: 'Worth raising',
  rules: 'Limits, checks and promises',
  underneath: 'What it touches',
  feel: 'Waits, states and wording'
}

/** The disputed claims in a part's text: each paragraph Codex and Claude disagreed on, for its conversation. */
export function disputedClaims(md: string): string[] {
  return md.split(/\n{2,}/).filter((p) => p.includes(DISPUTED)).map((p) => plain(p).replace(/^Disputed:\s*/, ''))
}

// ------------------------------------------------------------------------------------------------ freshness

export interface Freshness {
  stale: boolean
  /** When the walkthrough was written, as it says. */
  written: string | null
}

const atMs = (s: string | null | undefined) => {
  if (!s) return NaN
  return new Date(/T/.test(s) ? s : s.replace(' ', 'T')).getTime()
}

/**
 * Whether the walkthrough is older than the code. D1's `walkthrough` in the task's status says so; without it, a
 * build, fix or follow-up stage that finished after the page was written means the code moved on.
 */
export function freshness(s: Pick<TaskStatus, 'stages'> & { walkthrough?: unknown }, w: Walkthrough): Freshness {
  const d1 = obj(s.walkthrough)
  if (typeof d1.fresh === 'boolean') return { stale: !d1.fresh, written: w.generated }
  if (typeof d1.stale === 'boolean') return { stale: d1.stale, written: w.generated }
  const written = atMs(w.generated)
  const moved = (s.stages ?? []).some((st: StageInfo) =>
    /^(implement|autofix|fix|discuss|followup)/.test(st.name) && st.finished && atMs(st.finished) > written + 60_000)
  return { stale: Number.isFinite(written) && moved, written: w.generated }
}

// ------------------------------------------------------------------------------------------------ the plan, before the build

export type CriterionStatus = 'proven' | 'partly' | 'stale' | 'failed' | 'untested' | 'planned'

export interface Criterion {
  id: string | null
  /** The row it is, for a behaviour the record holds that is not one of the plan's criteria (a rule R6). */
  row?: RowKind
  text: string
  /** The label its text leads with ("<where>: <sentence>"), the record's `where`: the row shows it as a tag. */
  where?: string
  question: Question | null
  scenarios: string[]
  status: CriterionStatus
  /** The record's facets of it (one behaviour per fact): the screens, states, waits and copy that show it, nested
   * under its row rather than listed as behaviours of their own. */
  facets?: Facet[]
  /** A row of its own the walkthrough gives that the record does not hold (fold.ts): a rule, contract or case for
   * existing users that changes something and belongs to no other row. Not in the record's count. */
  walkthrough?: boolean
}

/** A facet as its nested row shows it: what kind of thing it is, and what it says. */
export interface Facet {
  ref: BehaviourRef
  /** The record's kind: screens, states, waits, copy, existing_users, outputs, journeys, rules … */
  kind: string
  /** The label its statement leads with, the record's `where`: the row shows it as a tag. */
  where?: string
}

export interface PlannedScenario {
  id: string
  name: string
  expected: string | null
  question: Question | null
  result: string | null
}

export interface PlannedDecision {
  /** The plan's decision id (Q1…), when it has one. */
  id?: string | null
  question: string
  answer: string | null
  recommended: string | null
  settles: Question | null
  /** The record files it as how the change is built (where code lives, how it is put together), not as behaviour. */
  build?: boolean
}

export interface Intended {
  answers: Record<Question, string | null>
  criteria: Criterion[]
  scenarios: PlannedScenario[]
  decisions: PlannedDecision[]
  /** True once a test pass has results to tick the criteria with. */
  proven: boolean
}

/**
 * Markdown as people read it: each line through displayText (no engine IDs), keeping the line breaks,
 * indentation, list and quote markers, and fenced code as written.
 */
export function displayMarkdown(md: string): string {
  let fence = false
  return md.split('\n').map((line) => {
    if (/^\s*```/.test(line)) return ((fence = !fence), line)
    if (fence || !line.trim()) return line
    const m = /^(\s*(?:(?:[-*+]|\d+\.)\s+|>\s*|#{1,6}\s+)*)(.*)$/.exec(line)!
    return m[1] + displayText(m[2])
  }).join('\n')
}

/** A question's behaviours (the plan's criteria; one naming no question is about how it behaves), and how many are proven. */
export function questionProof(criteria: Criterion[], q: Question): { items: Criterion[]; proven: number } {
  const items = criteria.filter((c) => (c.question ?? 'behaves') === q)
  return { items, proven: items.filter((c) => c.status === 'proven').length }
}

/** "5 behaviours, all proven", "5 behaviours, 3 proven", or "2 behaviours, not tested yet"; null with none. */
export function proofLine(p: { items: Criterion[]; proven: number }): string | null {
  const n = p.items.length
  if (!n) return null
  const what = `${n} behaviour${n === 1 ? '' : 's'}`
  if (p.proven === n) return n === 1 ? `${what}, proven` : `${what}, all proven`
  if (!p.proven && p.items.every((c) => c.status === 'planned')) return `${what}, not tested yet`
  return `${what}, ${p.proven} proven`
}

/** The row kind a facet's nested row is, by the record's kind. */
const FACET_ROW: Record<string, RowKind> = {
  screens: 'screen', states: 'feel-state', waits: 'wait', copy: 'copy', existing_users: 'existing', outputs: 'output',
  journeys: 'journey', rules: 'rule', contracts: 'contract',
  schema: 'underneath', migrations: 'underneath', backfills: 'underneath', json_keys: 'underneath', routes: 'underneath', also: 'underneath'
}

/** A record behaviour's row, by its kind (a Feel state is a feel-state row), as the view keys it. */
export function recRowRef(b: Pick<RecBehaviour, 'id' | 'kind' | 'question'>, statement: string): BehaviourRef {
  return behaviourRef(FACET_ROW[b.kind ?? ''] ?? 'criterion', b.question ?? 'feels', statement, b.id)
}

/** How it feels without the rows the record files as around the change: those show once, apart (AroundIt). */
export function feelWithout(f: Feel, ids: Set<string>): Feel {
  if (!ids.size) return f
  const keep = <T extends { id?: string | null }>(xs: T[]) => xs.filter((x) => !x.id || !ids.has(x.id))
  return { ...f, waits: keep(f.waits), states: keep(f.states), copy: keep(f.copy) }
}

/** How the one count's state (record.ts evidenceState) reads on a criterion's row. */
const FROM_STATE: Record<EvidenceState, CriterionStatus> = { proven: 'proven', stale: 'stale', fails: 'failed', unproven: 'untested' }

/**
 * The plan's criteria with the card's record as the one source of their status, so the rows read as the headings,
 * the section nav, the card's header and Evidence count (behaviourCount): proven only when every
 * piece of evidence holds and is current. A criterion the record drops is left out, as the count leaves it out; one
 * the record does not hold keeps the plan's reading; one with no evidence reads planned before a test pass. A finding
 * that threatens it reads failed. Without a record, the plan's reading stands.
 */
export function withRecord(plan: Intended, r: (Pick<CardRecord, 'behaviours' | 'evidence'> & { decisions?: RecDecision[] }) | null): Intended {
  if (r?.decisions?.length) plan = { ...plan, decisions: withBuild(plan.decisions, r.decisions) }
  if (!r?.behaviours.length) return plan
  const { states } = behaviourCount(r)
  const criteria = plan.criteria.flatMap((c): Criterion[] => {
    const b = behaviourFor(r, { id: c.id ?? '', kind: 'criterion', statement: c.text })
    if (!b) return [c]
    if (b.status === 'dropped') return []
    const status = b.status === 'threatened' ? 'failed' : FROM_STATE[states.get(b.id) ?? 'unproven']
    const facets = facetItems(r, b, c.question)
    return [{ ...c, status: status === 'untested' && (!plan.proven || b.status === 'intended') ? 'planned' : status, ...(facets.length ? { facets } : {}) }]
  })
  return { ...plan, criteria, proven: plan.proven || criteria.some((c) => c.status === 'proven' || c.status === 'failed' || c.status === 'stale') }
}

/** A behaviour's facets as its nested rows show them, under it. */
function facetItems(r: Pick<CardRecord, 'behaviours'>, b: RecBehaviour, question: Question | null): Facet[] {
  return facetsOf(r, b).filter((f) => f.status !== 'dropped').map((f): Facet => ({
    kind: f.kind ?? '',
    ref: { ...behaviourRef(FACET_ROW[f.kind ?? ''] ?? 'criterion', f.question ?? question ?? 'behaves', behaviourTitle(f), f.id), under: b.id },
    ...(f.where ? { where: plainText(f.where) } : {})
  }))
}

/** The facets of the behaviour a row is, by the row's own id only: a flow or a test named in a criterion's refs is
 * not that criterion, so it never lists the criterion's facets. */
export function rowFacets(r: Pick<CardRecord, 'behaviours'>, row: Pick<BehaviourRef, 'id'>): Facet[] {
  const b = r.behaviours.find((x) => x.id === row.id)
  return b && b.status !== 'dropped' ? facetItems(r, b, b.question) : []
}

/**
 * What the change does, one row per behaviour the one count counts (design.md section 18's first screen): the plan's
 * criteria as withRecord reads them, then the record's other standalone behaviours (a walkthrough rule, a built
 * behaviour the plan did not name), so the list and "N of M proven" agree. Without a record, the plan's criteria.
 */
export function behaviourItems(plan: Intended, r: Pick<CardRecord, 'behaviours' | 'evidence'> | null): Criterion[] {
  if (!r?.behaviours.length) return plan.criteria
  const { states } = behaviourCount(r)
  const counted = r.behaviours.filter(countsAsBehaviour)
  const have = new Set<string>()
  const fromPlan = plan.criteria.filter((c) => {
    const b = behaviourFor(r, { id: c.id ?? '', kind: 'criterion', statement: c.text })
    if (b) have.add(b.id)
    return !b || counted.includes(b)
  })
  const more = counted.filter((b) => !have.has(b.id)).map((b): Criterion => {
    const status = b.status === 'threatened' ? 'failed' : FROM_STATE[states.get(b.id) ?? 'unproven']
    const facets = facetItems(r, b, b.question)
    return { id: b.id, text: behaviourTitle(b), ...(b.where ? { where: plainText(b.where) } : {}), question: b.question, scenarios: b.scenarios, status: status === 'untested' && !plan.proven ? 'planned' : status, row: recRowRef(b, '').kind, ...(facets.length ? { facets } : {}) }
  })
  return [...fromPlan, ...more]
}

export interface ApproveCell {
  id: 'behaviours' | 'database' | 'api' | 'risk'
  label: string
  /** Short: "6 of 7 proven", "None", "1 new route", "Low". */
  text: string
  /** The whole of it, where `text` shortens it. */
  title?: string
  /** A second, quieter line: "3 not tested by Flow" on a card with no way to run the app. */
  note?: string
  tone: 'ready' | 'needs' | 'failed' | 'neutral'
}

const n = (k: number, one: string, many = `${one}s`) => (k ? `${k} ${k === 1 ? one : many}` : '')

/**
 * "Can I approve it" as four cells: how many behaviours are proven, then the database, the API and the platform risk.
 * Database and API come from What changed underneath (never the glance's client surface, which counts screens and
 * messages); a walkthrough without that part takes the glance's Database line and says the API was not checked.
 */
export function approveCells(count: Pick<BehaviourCount, 'behaviours' | 'proven' | 'failing'> | null, u: Underneath | null, glance: Glance[]): ApproveCell[] {
  const glanced = (label: RegExp) => glance.find((g) => label.test(g.label)) ?? null
  const behaviours: ApproveCell = !count?.behaviours
    ? { id: 'behaviours', label: 'Behaviours', text: 'None recorded', tone: 'neutral' }
    : { id: 'behaviours', label: 'Behaviours', text: `${count.proven} of ${count.behaviours} proven`, tone: count.failing ? 'failed' : count.proven === count.behaviours ? 'ready' : 'needs' }
  let database: ApproveCell, api: ApproveCell
  if (u && !u.md) {
    const db = [n(u.schema.length, 'schema change'), n(u.migrations.length, 'migration'), n(u.backfills.length, 'backfill'), n(u.jsonKeys.length, 'JSON key')].filter(Boolean)
    database = { id: 'database', label: 'Database', text: db.length ? db.join(', ') : 'None', tone: u.migrations.length || u.backfills.length ? 'needs' : 'neutral' }
    const kinds = (['new', 'changed', 'removed'] as const).map((k) => [k, u.routes.filter((r) => r.kind === k).length] as const).filter(([, k]) => k)
    api = { id: 'api', label: 'API', text: kinds.length ? kinds.map(([k, c], i) => (i ? `${c} ${k}` : `${c} ${k} route${c === 1 ? '' : 's'}`)).join(', ') : 'None', tone: u.routes.some((r) => r.kind === 'removed' || r.kind === 'changed') ? 'needs' : 'neutral' }
  } else {
    const g = glanced(/^database$/i)
    database = g ? { id: 'database', label: 'Database', text: shortGlance(g.text), title: plain(g.text), tone: 'neutral' } : { id: 'database', label: 'Database', text: 'Not checked', tone: 'neutral' }
    api = { id: 'api', label: 'API', text: 'Not checked', tone: 'neutral' }
  }
  const g = glanced(/risk/i)
  const risk: ApproveCell = g
    ? { id: 'risk', label: 'Risk', text: g.level ? LEVEL_WORD[g.level] : shortGlance(g.text), title: plain(g.text), tone: g.level === 'high' ? 'failed' : g.level === 'medium' || g.level === 'attention' ? 'needs' : 'neutral' }
    : { id: 'risk', label: 'Risk', text: 'Not checked', tone: 'neutral' }
  return [behaviours, database, api, risk]
}

const LEVEL_WORD: Record<NonNullable<Level>, string> = { none: 'None', low: 'Low', medium: 'Medium', high: 'High', attention: 'Needs attention' }

/** A glance line's first sentence, as a cell shows it: "None", "Low", "No schema change". */
function shortGlance(md: string): string {
  const t = plain(md).split(/(?<=[.;])\s|\s[-–—]\s/)[0].replace(/[.;]$/, '')
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

/** The plan's decisions the record files as how it is built (isBuild): the view folds them under "How it's built". */
function withBuild(ds: PlannedDecision[], rec: RecDecision[]): PlannedDecision[] {
  const key = (t: string | null | undefined) => plainText(t).trim().toLowerCase()
  return ds.map((d) => {
    const hit = rec.find((x) => (d.id && x.id === `plan:${d.id}`) || key(x.title) === key(d.question))
    return hit && isBuild(hit) ? { ...d, build: true } : d
  })
}

/** One question's part of the one count; behaviours the record files under no question are read under "behaves", as
 * the plan's criteria are. */
export function questionCount(byQuestion: Record<Question | 'other', BehaviourCount>, q: Question): BehaviourCount {
  if (q !== 'behaves') return byQuestion[q]
  const a = byQuestion.behaves, o = byQuestion.other
  return { behaviours: a.behaviours + o.behaviours, proven: a.proven + o.proven, outOfDate: a.outOfDate + o.outOfDate, notProven: a.notProven + o.notProven, failing: a.failing + o.failing }
}

/** What the main process gives about the plan: the plan as status has it, and plan.md's text when status lacks criteria. */
export interface PlanSource {
  criteria?: unknown
  answers?: unknown
  scenarios?: unknown
}

/**
 * Stopgap until plan JSON's acceptance criteria are in status (D1): the "Acceptance criteria" bullets and the
 * "Test scenarios" lines of plan.md, as plan-task writes them. A criterion naming a question ("Rules: …") or a
 * scenario ("(T2)") keeps it.
 */
export function planFromMarkdown(text: string): PlanSource {
  const { subs } = splitHeadings(text, 2)
  const crit = findSub(subs, /^acceptance criteria/i)
  const scen = findSub(subs, /^test scenarios/i)
  const items = (s: MdSection | undefined) => (s ? parseMd(s.md).children.filter((n) => n.type === 'list').flatMap((l) => (l.type === 'list' ? l.children.map((li) => sourceOf(s.md, li.children as RootContent[])) : [])) : [])
  const criteria = items(crit).map((c) => {
    const q = /^\s*\**(behaves|behaviour|behavior|looks?|feels?|rules?)\**\s*[:—-]\s*/i.exec(c)
    return { text: q ? c.slice(q[0].length) : c, question: q ? q[1] : null }
  })
  const scenarios = items(scen).map((c) => {
    const m = /^\*\*(T\d+):\s*([^*]+?)\.?\*\*\s*([\s\S]*)$/.exec(c)
    const expected = m ? /Expected:\s*([\s\S]+)$/.exec(m[3])?.[1].trim() ?? null : null
    return m ? { id: m[1], name: m[2].trim(), expected } : null
  }).filter(Boolean)
  return { criteria, scenarios }
}

const SCENARIO_ID = /\bT\d+\b/g

/**
 * The plan's intended behaviours, grouped by question, and how far the proof has ticked them off: a criterion is
 * proven when every scenario it names passed, failed when one failed.
 */
/** The engine's one-word outcomes of a review or a discussion, in words. */
const OUTCOME: Record<string, string> = {
  changed: 'Changed the plan', kept: 'Kept the plan', keep: 'Kept the plan', drop: 'Dropped', dropped: 'Dropped',
  deferred: 'Left for later', defer: 'Left for later', fixed: 'Fixed', fix: 'Fixed', accepted: 'Accepted', rejected: 'Turned down'
}

/**
 * A recorded decision as the question it settled and its outcome in words: "misses the empty list" / "Changed the
 * plan", not "changed". A discussion whose reason is its whole question ("drop", because "the list is checked…")
 * reads under the finding it settled, from the decision it replaced: "off by one in average()" / "Dropped: the list
 * is checked…".
 */
function outcome(d: Decision, all: Decision[]): { question: string; answer: string | null } {
  const word = d.answer ? OUTCOME[d.answer.trim().toLowerCase()] : undefined
  if (!word) return { question: d.question, answer: d.answer }
  const why = (d.reason ?? '').trim()
  const earlier = why === d.question.trim() ? all.find((x) => x !== d && x.subject === d.subject && x.question !== d.question) : undefined
  const said = why && !/^round \d+$/i.test(why) && (earlier || why !== d.question.trim()) ? `: ${why}` : ''
  return { question: earlier?.question ?? d.question, answer: `${word}${said}` }
}

export function intended(s: Pick<TaskStatus, 'plan' | 'decisions' | 'test'>, src: PlanSource | null, proof: Pick<Scenario, 'id' | 'result'>[] = []): Intended {
  const planObj = obj(s.plan)
  // D2's `criteria` ({id, text, question}) first; `acceptance_criteria` stays plain strings; plan.md's last.
  const objects = arr(planObj.criteria).filter((c) => c && typeof c === 'object')
  const rawCriteria = objects.length ? objects : arr(planObj.acceptance_criteria).length ? arr(planObj.acceptance_criteria) : arr(src?.criteria)
  // The plan's questions: {behaves: {intended, criteria: [A ids], scenarios: [T ids]}, …}.
  const questions = obj(planObj.questions)
  const questionOf = (key: 'criteria' | 'scenarios', id: string): Question | null =>
    QUESTIONS.find((q) => arr(obj(questions[q])[key]).map(str).includes(id)) ?? null
  const results = new Map<string, string>()
  for (const p of [...(s.test?.scenarios ?? []), ...proof]) if (p.result) results.set(p.id, p.result)
  // What proves each criterion: a scenario's `proves`, from the test pass or the plan.
  const provers = new Map<string, Set<string>>()
  for (const t of [...arr(planObj.scenarios), ...arr(s.test?.scenarios), ...proof].map(obj))
    for (const a of arr(t.proves).map(str)) if (str(t.id)) provers.set(a, (provers.get(a) ?? new Set()).add(str(t.id)))
  const proven = results.size > 0
  const fromSrc = new Map(arr(src?.scenarios).map(obj).map((x) => [str(x.id), x]))
  const scenarios: PlannedScenario[] = [...arr(s.plan?.scenarios), ...arr(src?.scenarios).filter((x) => !(s.plan?.scenarios ?? []).some((p) => p.id === obj(x).id))]
    .map(obj).filter((x) => str(x.id)).map((x) => {
      const more = fromSrc.get(str(x.id)) ?? {}
      return { id: str(x.id), name: str(x.name) || str(more.name) || str(x.id), expected: strOrNull(x.expected) ?? strOrNull(more.expected),
        question: toQuestion(x.question ?? more.question) ?? questionOf('scenarios', str(x.id)), result: results.get(str(x.id)) ?? null }
    })
  const criteria: Criterion[] = rawCriteria.map((c) => {
    const o = typeof c === 'string' ? { text: c } : obj(c)
    const text = str(o.text ?? o.criterion)
    const id = strOrNull(o.id)
    const named = [...arr(o.scenarios).map(str).filter(Boolean), ...(id ? provers.get(id) ?? [] : [])]
    const ids = [...new Set(named.length ? named : text.match(SCENARIO_ID) ?? [])]
    const rs = ids.map((id) => results.get(id))
    const status: CriterionStatus = !proven ? 'planned' : !ids.length || rs.every((r) => !r) ? 'untested'
      : rs.some((r) => r === 'fail') ? 'failed' : rs.every((r) => r === 'pass') ? 'proven' : 'partly'
    return { id, text, question: toQuestion(o.question) ?? (id ? questionOf('criteria', id) : null), scenarios: ids, status }
  }).filter((c) => c.text)
  const answers = { ...obj(planObj.answers ?? src?.answers), ...Object.fromEntries(QUESTIONS.filter((q) => str(obj(questions[q]).intended)).map((q) => [q, str(obj(questions[q]).intended)])) }
  const settles = (d: { subject?: string; question?: string }) => {
    const hit = (s.decisions ?? []).find((x: Decision) => x.subject === d.subject || x.question === d.question) as (Decision & { settles?: unknown; question_kind?: unknown }) | undefined
    return toQuestion(hit?.settles ?? hit?.question_kind)
  }
  const decisions: PlannedDecision[] = [
    ...(s.plan?.open_decisions ?? []).map((d) => ({ id: d.id ?? null, question: d.question, answer: d.answer, recommended: d.recommended, settles: toQuestion((d as unknown as Record<string, unknown>).question_kind ?? (d as unknown as Record<string, unknown>).settles) ?? settles({ question: d.question }) })),
    ...(s.decisions ?? []).filter((d) => d.status === 'current' && d.source !== 'plan' && d.source !== 'review_fix_loop')
      .map((d) => ({ ...outcome(d, s.decisions ?? []), recommended: null, settles: settles(d) }))
  ]
  return {
    answers: Object.fromEntries(QUESTIONS.map((q) => [q, strOrNull(answers[q])])) as Record<Question, string | null>,
    criteria, scenarios, decisions, proven
  }
}

export const CRITERION_LABEL: Record<CriterionStatus, string> = {
  proven: 'Shown by the tests',
  partly: 'Partly shown',
  stale: 'Shown, but the code has changed since',
  failed: 'A test failed',
  untested: 'No test shows this',
  planned: 'Planned'
}

// ------------------------------------------------------------------------------------------------ behaviour ids

/** The kinds of row the Behaviour view shows, each one a behaviour (design.md section 19). */
export type RowKind = 'criterion' | 'scenario' | 'screen' | 'output' | 'rule' | 'permission' | 'state' | 'contract' | 'inventory' | 'existing' | 'journey' | 'wait' | 'feel-state' | 'copy' | 'flow' | 'risk' | 'underneath'

/** One behaviour as a row shows it: the record's chips (decisions, evidence) and conversations hang off its id. */
export interface BehaviourRef {
  /** Stable: D2's own id where it gives one (docs/shapes-behaviour.md: A criteria, T and X scenarios, J journeys,
   * I inventory, S screens, C contracts, U existing users, O outputs, R rules, ST states, FW waits, FS states met,
   * FC copy; underneath: D schema, M migrations, B backfills, K JSON keys, P routes, X other), else the row's kind and its text as a slug, so the same row keeps its id across reads. */
  id: string
  kind: RowKind
  question: Question
  statement: string
  /** A facet's row nested under a criterion: that criterion's id (its chips then say only what is its own). */
  under?: string
  /** The row shows its own result (a test's Passed): its chips leave out where it stands. */
  ownResult?: boolean
}

export const slug = (text: string): string =>
  plain(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'row'

/** A row's behaviour: its own id when D2 gave one, else one made from what it says. */
export function behaviourRef(kind: RowKind, question: Question, statement: string, given?: string | null): BehaviourRef {
  const text = plain(statement)
  return { id: given?.trim() || `${kind}:${slug(text)}`, kind, question, statement: text }
}

// ------------------------------------------------------------------------------------------------ items, comments, files

/**
 * A walkthrough item as flow names it (lib/flowitems.py): `raise:N` (from 1), `disputed:<part>:N` (the Nth Disputed
 * note in a part), or `<part>:<id>` for an item of a part's JSON block. Threads and comment drafts take these keys.
 */
export type ItemKey = string

/** The part of the walkthrough whose block holds a row of this kind. */
const ITEM_PART: Partial<Record<RowKind, string>> = {
  inventory: 'surface', screen: 'surface', contract: 'surface', existing: 'surface', output: 'surface',
  flow: 'flows', rule: 'rules', state: 'rules', wait: 'feel', 'feel-state': 'feel', copy: 'feel', underneath: 'underneath'
}
const ITEM_ID = /^[A-Z]{1,3}\d+$/

/** A row's item key, when the row is an item of a block with D2's own id (not one made from its text). */
export function rowItemKey(b: Pick<BehaviourRef, 'id' | 'kind'> | null | undefined): ItemKey | null {
  const part = b && ITEM_PART[b.kind]
  return part && ITEM_ID.test(b.id) ? `${part}:${b.id}` : null
}

/** An item of walkthrough.json's `items`: flow's key for it, and its text on the page (`quote`). */
export interface WalkItem {
  key: ItemKey
  kind: 'raise' | 'disputed' | 'item'
  part: string
  id: string
  title: string
  /** Worth raising's point, or the Disputed note, as written; null for an item of a JSON block. */
  quote: string | null
  /** The passage a Disputed note disputes. */
  claim?: string | null
}

/** The keys of what the view draws from Markdown, taken from flow's `items`; null when the walkthrough has none. */
export interface ItemKeys {
  raise(p: Pick<RaisePoint, 'md'>): ItemKey | null
  /** A Disputed note, as the page shows it (without "Disputed:"). */
  disputed(note: string): ItemKey | null
}

/** Words only, so the page's text and flow's quote compare whatever Markdown, spacing and case each kept. */
const wordsOf = (md: string) => plain(displayMarkdown(md)).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Matches what the view draws to flow's item by its text: the app never numbers items itself, since flow's
 * numbering is the one its routes resolve. A walkthrough without `items` has no keys (the quote stands in). */
export function itemKeys(w: Walkthrough): ItemKeys {
  const listed = (kind: WalkItem['kind']) => (w.items ?? []).filter((i) => i.kind === kind && i.quote).map((i) => ({ key: i.key, words: wordsOf(i.quote!) })).filter((i) => i.words)
  const raised = listed('raise')
  const disputes = listed('disputed').map((i) => ({ ...i, words: i.words.replace(/^disputed /, '') }))
  const find = (from: { key: ItemKey; words: string }[], md: string) => {
    const want = wordsOf(md).replace(/^disputed /, '')
    if (!want) return null
    return (from.find((i) => i.words === want) ?? from.find((i) => i.words.includes(want) || want.includes(i.words)))?.key ?? null
  }
  return { raise: (p) => find(raised, p.md), disputed: (note) => find(disputes, note) }
}

/** What a comment draft is about (POST /api/tasks/<id>/comment-drafts): an item key, or a quote from the page. */
export type CommentAbout = ItemKey | { part: string; id: string } | { quote: string; part?: string }

/** flow comment-draft's answer. */
export interface CommentDraft {
  point: { id: string; [k: string]: unknown }
  draft: { ids: string[]; file: string | null; line: number | null; body: string; n: number } | null
  anchor: { file: string | null; line: number | null; exact: boolean; how: 'reference' | 'agent' | 'none' }
  item: { key: string | null; kind: string; part: string | null; id: string | null; title: string }
}

/** Where a draft will sit, in words: "Comment on src/x.ts:42", or on the PR as a whole. */
export function anchorWords(a: CommentDraft['anchor']): string {
  if (!a.file) return 'Comment on the PR as a whole'
  return `Comment on ${a.file}${a.line ? `:${a.line}` : ''}${a.file && !a.exact ? ' (the nearest changed line)' : ''}`
}

/** A file of the task's worktrees at a commit (GET /api/tasks/<id>/file). */
export interface FileAt {
  repo: string
  path: string
  rev: string
  commit: string
  size: number
  binary: boolean
  truncated: boolean
  text: string | null
}

// ------------------------------------------------------------------------------------------------ the whole view

export interface BehaviourModel {
  w: Walkthrough
  version: VersionView
  story: string
  overview: Overview
  flows: Flows | null
  surface: Surface | null
  rules: Rules
  /** What changed underneath; null for a walkthrough written before the part. */
  underneath: Underneath | null
  feel: Feel
  risks: Risks | null
  raise: RaisePoint[]
  /** Disputed claims across the reading, each with the part it is in. */
  disputed: { part: string; claim: string }[]
  answers: Record<Question, string>
  counts: Record<string, number>
  /** What the change is, in one sentence (Markdown), and where it reaches: the first screen's lead (design.md 18). */
  headline: string
  scope: string | null
  /** The overview's before/after table ("What each input gets"); a copy in How it works then loses its table. */
  inputs: string | null
}

/**
 * The story's "what happens now": its second sentence when it has one, else its first. A second sentence that leans
 * on the first in its opening words ("This PR replaces them …", "It now …") keeps the first before it, so the
 * headline never starts on a word that points at nothing.
 */
export function storyNow(story: string): string {
  const ss = plain(withoutPageTalk(story)).split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean)
  if (!ss[1]) return ss[0] ?? ''
  const opening = ss[1].split(/[,;:]/)[0].split(/\s+/).slice(0, 5).join(' ')
  return /\b(?:it|its|they|them|their|these|those|there)\b/i.test(opening) ? `${ss[0]} ${ss[1]}` : ss[1]
}

/** Markdown without its first table: a second copy of a before/after table the page already shows. */
export function withoutFirstTable(md: string): string {
  return md.replace(/(?:^|\n)((?:[ \t]*\|.*\|[ \t]*(?:\n|$))+)/, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * Prose without the walkthrough talking about its own pages ("Chapter 1 covers both pages.", "One chapter covers both
 * pages, because …"): the view has no chapters up top, and a reviewer reasons about the change, not the document.
 * Only whole sentences whose subject is a chapter go; code and everything else stay as written.
 */
export function withoutPageTalk(md: string): string {
  const talk = /(^|(?<=[.!?]) +)(?:(?:One|Each|This|The|A single) chapters?|Chapters? \d+(?:(?:,| and) \d+)*) (?:covers?|explains?|walks? through|describes?|is about)\b[^.!?\n]*[.!?]/gm
  return md.split(/(```[\s\S]*?```)/).map((part, i) => (i % 2 ? part : part.replace(talk, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n'))).join('').trim()
}

/** Whether a part is a short "before / now" table (what each input got before and gets now): worth showing open. */
export function isBeforeAfterTable(md: string): boolean {
  if (/```mermaid/.test(md)) return false
  const tables = parseMd(md).children.filter((n): n is Table => n.type === 'table')
  if (tables.length !== 1) return false
  const head = tables[0].children[0]?.children.map((c) => toString(c).toLowerCase()) ?? []
  return head.some((h) => /\b(before|was|old)\b/.test(h)) && head.some((h) => /\b(now|after|new)\b/.test(h)) && tables[0].children.length - 1 <= 10
}

/** The proof's scenarios apart from the existing suites it ran (`via: suite`: lint, format, type checks). */
export function splitChecks<T extends { via?: string; proves?: string[] }>(tests: T[]): { scenarios: T[]; checks: T[] } {
  const check = (t: T) => t.via === 'suite' && !(t.proves ?? []).length
  return { scenarios: tests.filter((t) => !check(t)), checks: tests.filter(check) }
}

/** A one-line answer as a sentence: a capital first, a full stop last. */
const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.') : t)

/** Everything the Behaviour view shows, for one version of the walkthrough. */
/** The latest version's model of each walkthrough, built once: it takes a large walkthrough a tenth of a second or more,
 * and every view of a card (Behaviour, How it's built, Decisions, the read marks) asks for it. */
const models = new WeakMap<Walkthrough, BehaviourModel>()

export function behaviourModel(w: Walkthrough, want?: number | null): BehaviourModel {
  if (want != null) return buildModel(w, want)
  if (!models.has(w)) models.set(w, buildModel(w, null))
  return models.get(w)!
}

function buildModel(w: Walkthrough, want: number | null): BehaviourModel {
  const version = versionView(w, want)
  const part = (id: string) => {
    const sec = w.sections.find((s) => s.id === id)
    if (!sec) return undefined
    if (version.latest) return sec
    const { md, data } = splitData(version.text(id, sec.md))
    return { ...sec, md, json: data }
  }
  const parsed = parseOverview(version.text('overview', w.overview))
  const overview = { ...parsed, rest: withoutPageTalk(parsed.rest) }
  const flowsRead = flowsOf(part('flows'))
  // One before/after table (older walkthroughs wrote it in the overview and again in How it works): the first copy
  // shows, the second loses its table and keeps its words.
  const flows = flowsRead && overview.inputs
    ? { ...flowsRead, subs: flowsRead.subs.map((f) => (isBeforeAfterTable(f.md) ? { ...f, md: withoutFirstTable(f.md) } : f)).filter((f) => f.md.trim()) }
    : flowsRead
  const surface = surfaceOf(part('surface'))
  const rules = rulesOf({ ...w, sections: w.sections.map((s) => part(s.id)!) }, surface, flows)
  const underneath = underneathOf(part('underneath'), surface)
  const feel = version.latest ? feelOf(w) : { summary: null, journeys: [], waits: [], states: [], copy: [], md: null }
  const riskMd = part('risk')?.md ?? ''
  const risks = riskMd.trim() ? parseRisks(riskMd, part('risk')?.json) : null
  // Each point by flow's key for it (walkthrough.json `items`), so its answer, thread and comment draft stay on it when
  // a later pass rewords or reorders the points.
  const raiseKeys = itemKeys(w)
  const raiseRows = ((part('raise')?.json as { points?: unknown } | null | undefined)?.points ?? []) as Record<string, unknown>[]
  const raise = parseRaise(part('raise')?.md ?? '').map((p) => {
    const key = raiseKeys.raise(p)
    const row = key && /^raise:[A-Z]/.test(key) ? (Array.isArray(raiseRows) ? raiseRows : []).find((r) => r && `raise:${String(r.id)}` === key) : undefined
    return { ...p, key, since: typeof row?.since === 'string' ? row.since : null, when: contextLine(row?.when), ifRaise: contextLine(row?.if_raise), ifDrop: contextLine(row?.if_drop) }
  })
  const disputed = ['overview', ...w.sections.map((s) => s.id)].flatMap((id) =>
    disputedClaims(id === 'overview' ? version.text('overview', w.overview) : part(id)?.md ?? '').map((claim) => ({ part: id, claim })))
  const shots = (surface?.screens ?? []).reduce((a, sc) => a + sc.shots.length, 0)
  const outputs = surface?.outputs?.length ?? 0
  const screens = surface?.screens?.length ?? 0
  const looks = screens || outputs
    ? [screens && `${screens} screen${screens === 1 ? '' : 's'}${shots ? `, ${shots} screenshot${shots === 1 ? '' : 's'}` : ''}`, outputs && `${outputs} output${outputs === 1 ? '' : 's'}`].filter(Boolean).join(' · ') + '.'
    : 'Nothing on screen changes.'
  const passed = w.tests.filter((t) => t.result === 'pass').length
  return {
    w, version, story: withoutPageTalk(w.story), overview, flows, surface, rules, underneath, feel, risks, raise, disputed,
    // The story says what was wrong, then what happens now: without a headline, its "now" is the change in a sentence.
    headline: overview.headline ? sentence(overview.headline) : sentence(storyNow(w.story) || w.title || 'What the change does.'),
    scope: overview.scope,
    inputs: overview.inputs,
    answers: {
      behaves: sentence(overview.lead ?? (plain(w.story).split(/(?<=\.)\s/)[0] || 'What the change does, and how its parts hand work to each other.')),
      looks,
      feels: feelAnswer(feel),
      rules: rulesAnswer(rules)
    },
    counts: {
      behaves: w.tests.length ? passed : 0,
      looks: screens + outputs,
      feels: feel.journeys.length,
      rules: (rules.inventory?.length ?? 0) + rules.items.length,
      underneath: underneath ? underneath.schema.length + underneath.migrations.length + underneath.backfills.length + underneath.jsonKeys.length + underneath.routes.length + underneath.also.length : 0,
      risk: risks?.decide?.length ?? 0,
      raise: raise.length,
      chapters: w.chapters.length
    }
  }
}

/** Whether the task has a walkthrough: D1's status says; a review lists its pages; else only reading tells (null). */
export function hasWalkthrough(s: TaskStatus): boolean | null {
  const d1 = (s as { walkthrough?: unknown }).walkthrough
  if (d1 !== undefined) return Boolean(d1)
  if (s.pages) return s.pages.some((p) => p.name === 'walkthrough')
  return null
}
