// Read marks on How it's built (design.md sections 19 and 28): every part the tab shows a person can be marked read,
// as on Behaviour, so a later round shows only what changed in how it is built. The tab draws its parts from one list
// (BuiltParts) and its read items come from that list, each part saying how it is read (READ), so a part shown is never
// without its mark. For progress only: the tab's "N of M read" and its quiet count; these never hold up opening the PR
// or posting a review. Each item hashes what the person reads on it and keeps it in words, so a changed one can say
// what changed.
import { behaviourRef, type BehaviourModel, type ContractCard, type Flows, type InventoryRow, type OtherChange, type RouteChange, type Underneath } from './behaviour'
import { buildChoices, deviationsOf, type BuildChoice, type Deviation } from './built'
import { seamDecided, seamReason, seamsOf, seamVerdict, seamWhat, type Seam } from './multi'
import { chipsFor, followedOf, type CardRecord } from './record'
import { contentHash, type ReadItem } from './readmarks'
import type { TaskStatus } from './types'

const cut = (t: string | null | undefined, n = 300) => (t == null ? null : t.length > n ? `${t.slice(0, n - 1)}…` : t)
/** At most this many lines of a list are kept with a mark (the engine keeps a mark's words within a few kilobytes). */
const LINES = 24

/** A change's kind as its badge says it. */
const KIND: Record<OtherChange['kind'], string> = { new: 'New', changed: 'Changed', removed: 'Removed', same: 'Kept' }

const AREA: Record<OtherChange['area'], string> = {
  config: 'Config', permissions: 'Permissions', jobs: 'Jobs', services: 'Outside services', dependencies: 'Dependencies', other: 'Other'
}

/** Each database change in a line, as the rows show it. */
function databaseLines(u: Underneath): string[] {
  return [
    ...u.schema.map((x) => `${x.kind} ${x.object} ${x.name}: ${x.before ?? 'none'} → ${x.after ?? 'gone'}`),
    ...u.migrations.map((x) => `Migration ${x.name}: ${x.reversible === true ? 'reversible' : x.reversible === false ? 'not reversible' : 'no way back'}${x.down ? `, rolling back ${x.down}` : ''}`),
    ...u.backfills.map((x) => `Backfill: ${x.what}${x.rows ? ` (${x.rows})` : ''}${x.locks === true ? ', locks the table' : ''}`),
    ...u.jsonKeys.map((x) => `${x.kind} JSON key ${x.column}.${x.key}: ${x.what}`)
  ]
}

/** The database, in one row: what changes there, or that nothing does. */
export function databaseReadItem(u: Underneath): ReadItem {
  const lines = databaseLines(u)
  const title = lines.length ? `Database: ${lines.length} ${lines.length === 1 ? 'change' : 'changes'}` : 'No database change'
  return { key: DB_KEY, tab: 'built', id: DB_KEY, title, hash: contentHash(['db', ...lines]),
    seen: { words: title, rules: lines.map((l) => cut(l, 200)!).slice(0, LINES) } }
}

/** What it touches written as Markdown, before the part had its block: read as a whole. */
export function underneathTextReadItem(md: string): ReadItem {
  return { key: UNDERNEATH_KEY, tab: 'built', id: UNDERNEATH_KEY, title: 'What changed underneath', hash: contentHash(['md', md]),
    seen: { words: 'What changed underneath', rules: md.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => cut(l, 200)!).slice(0, LINES) } }
}

/** The keys of the tab's single rows. */
export const DB_KEY = 'h:db'
export const NO_ROUTES_KEY = 'h:routes'
export const NO_ALSO_KEY = 'h:also'
export const UNDERNEATH_KEY = 'h:underneath'
export const INVENTORY_KEY = 'h:inventory'
export const FLOWS_INTRO_KEY = 'h:flows'

/** What API routes and Also underneath say when nothing changes in them. */
export const NO_ROUTES = 'No API route changed'
export const NO_ALSO = 'No config, permission, job, outside service or dependency change'

/** An area of What it touches that says nothing changes in it, read as that one line, as the database is. */
export function noneReadItem(key: typeof NO_ROUTES_KEY | typeof NO_ALSO_KEY): ReadItem {
  const words = key === NO_ROUTES_KEY ? NO_ROUTES : NO_ALSO
  return { key, tab: 'built', id: key, title: words, hash: contentHash(['none', words]), seen: { words } }
}

/** A route's key: its id where the walkthrough gives one, else its method and path. */
const routeId = (r: RouteChange) => r.id || [r.method, r.path].filter(Boolean).join(' ')
export const routeKey = (r: RouteChange) => `h:route:${routeId(r)}`
export const alsoKey = (x: OtherChange) => `h:also:${x.id || `${x.area}:${x.name}`}`
/** A choice the record holds as a decision is read as that decision (`d:<id>`); another by its walkthrough id. */
export const choiceKey = (c: BuildChoice) => (c.decision ? `d:${c.decision.id}` : `h:choice:${c.ref || contentHash([c.choice])}`)

type Chips = Pick<CardRecord, 'behaviours' | 'evidence' | 'decisions'>

/** A row's own status chip (Proven, Not proven …), from the record, as the row shows it. */
const statusOf = (record: Chips | null, b: ReturnType<typeof behaviourRef>) => (record ? chipsFor(record as CardRecord, b)?.label ?? null : null)

/** A contract's request and response, before and after, who calls it, its errors and its fields by role, as one short
 * hash of their normalised text (contractText): the same JSON laid out again, or the same words spaced or cased
 * otherwise, is the same contract. */
export const contractShape = (c: ContractCard): string => `${NORMAL}${contentHash([c.kind, c.method, c.path, c.before, c.after, c.who,
  ...c.parts.map((p) => `${p.label}|${p.code}`), ...c.errors.map((e) => `${e.status}|${e.when}`), ...c.byRole.map((b) => `${b.field}|${b.roles}`)].map(contractText))}`

/** One API route: its method and path, what it does, its request and response, and whether it is proven. */
export function routeReadItem(r: RouteChange, record: Chips | null): ReadItem {
  const title = [r.method, r.path].filter(Boolean).join(' ')
  const contract = r.contract ? contractShape(r.contract) : null
  const status = statusOf(record, behaviourRef('underneath', 'rules', title, r.id))
  const key = routeKey(r)
  return {
    key, tab: 'built', id: key, title,
    hash: contentHash(['route', r.method, r.path, r.kind, r.what, r.sibling, contract, status]),
    seen: { words: title, does: cut(r.what), contract, status }
  }
}

/** A contract's line: its method and path, else its name as written (without "New:" and backticks). */
export const contractName = (c: ContractCard): string =>
  [c.method, c.path ?? c.title.replace(/^(new|changed|removed)\s*:\s*/i, '').replace(/`/g, '')].filter(Boolean).join(' ')

/** A contract no route opens to: its id where the walkthrough gives one, else its line. */
export const contractKey = (c: ContractCard) => `h:contract:${c.id || contractName(c)}`

/**
 * One contract no route opens to (a CLI flag, an event, an older walkthrough's API), read as one, as a route is: its
 * line, its request and response, and its status chip. Its id is the row's (`touch:<id>`), so a Behaviour row asking
 * for it opens it, still read.
 */
export function contractReadItem(c: ContractCard, record: Chips | null): ReadItem {
  const title = contractName(c)
  const contract = contractShape(c)
  const status = statusOf(record, behaviourRef('contract', 'rules', c.title, c.id))
  return {
    key: contractKey(c), tab: 'built', id: `touch:${c.id ?? c.title}`, title,
    hash: contentHash(['contract', title, contract, status]),
    seen: { words: title, contract, status }
  }
}

/** A seam's two places by file: a side's line moves as the code above it changes. */
const seamFiles = (s: Seam) => s.sides.map((x) => x.replace(/:\d+(?:-\d+)?$/, '')).sort()

/** Each seam's key, in order: its two files, and, after the first, its turn among the seams between the same two. The
 * review writes its ledger again each round, in other words and maybe another order; the files stay. */
export function seamKeys(seams: Seam[]): string[] {
  const n = new Map<string, number>()
  return seams.map((s) => {
    const files = contentHash(seamFiles(s))
    const i = (n.get(files) ?? 0) + 1
    n.set(files, i)
    return `h:seam:${files}${i > 1 ? `:${i}` : ''}`
  })
}

/** One place the repositories meet: what was compared, whether they agree, and why not or what was decided. */
export function seamReadItem(s: Seam, key: string): ReadItem {
  const what = seamWhat(s)
  const lines = [seamReason(s), seamDecided(s)].filter((x): x is string => Boolean(x))
  return { key, tab: 'built', id: key, title: what, hash: contentHash(['seam', what, seamVerdict(s), ...lines]),
    seen: { words: cut(what) ?? '', status: seamVerdict(s), rules: lines.map((l) => cut(l, 200)!) } }
}

/** A change the build made from the plan, by its place in the build's list, as the record numbers it (`deviation:<n>`). */
export const deviationKey = (i: number) => `h:deviation:${i + 1}`

/** One change from the plan: what the build did, and why. */
export function deviationReadItem(d: Deviation, i: number): ReadItem {
  const key = deviationKey(i)
  return { key, tab: 'built', id: key, title: d.summary, hash: contentHash(['deviation', d.summary, d.reason]),
    seen: { words: cut(d.summary) ?? '', why: cut(d.reason) } }
}

/** One other change underneath (config, permissions, jobs, outside services, dependencies). */
export function alsoReadItem(x: OtherChange): ReadItem {
  const title = `${AREA[x.area]}: ${x.name}`
  const key = alsoKey(x)
  return { key, tab: 'built', id: key, title, hash: contentHash(['also', x.area, x.name, x.kind, x.what]),
    seen: { words: title, status: KIND[x.kind] ?? x.kind, does: cut(x.what) } }
}

/** Everything people and clients touch: its rows, the words around them, and the subsections shown as written. */
export interface Touched {
  inventory: InventoryRow[] | null
  intro: string
  other: { title: string; md: string }[]
}

/** Whether there is anything of everything people and clients touch to show. */
export const hasTouched = (t: Touched): boolean => Boolean(t.inventory?.length || t.intro || t.other.length)

/** Everything people and clients touch, read as one group: each row, and what the part says around them. */
export function inventoryReadItem(rows: InventoryRow[] | null, intro: string, other: { title: string; md: string }[]): ReadItem | null {
  if (!hasTouched({ inventory: rows, intro, other })) return null
  const lines = (rows ?? []).map((r) => `${r.surface}: ${r.change}${r.who ? ` (${r.who})` : ''}${r.why ? `. ${r.why}` : ''}`)
  const title = 'Everything people and clients touch'
  return { key: INVENTORY_KEY, tab: 'built', id: INVENTORY_KEY, title,
    hash: contentHash(['inventory', ...lines, ...(rows ?? []).map((r) => r.kind), intro, ...other.map((o) => `${o.title}|${o.md}`)]),
    seen: { words: title, rules: lines.map((l) => cut(l, 200)!).slice(0, LINES) } }
}

/**
 * One choice made while building: what was chosen, what else was weighed, why, where it is in the code and whether
 * it is followed. One the record holds as a decision keeps its mark under the decision (`d:<id>`), as the Decisions tab
 * would, so the same decision is one mark wherever it is read.
 */
export function choiceReadItem(c: BuildChoice, record: Pick<CardRecord, 'evidence'> | null, codeKeys: CodeKeys = {}): ReadItem {
  const f = c.decision && record ? followedOf(record, c.decision) : null
  // Where it is in the code by what stands there (the engine's key, lib/flowcarry.py code_ref_key): a line that only
  // moved keeps its key, so the mark stays read; code that changed there gets another. Without a key, its `path:line`.
  const code = c.code.map((r) => codeKeys[r] ?? r).sort()
  return {
    key: choiceKey(c), tab: 'built', id: c.id, title: c.choice,
    hash: contentHash(['choice', c.choice, c.instead, c.why, c.precedent?.text, c.decision?.chosen, c.decision?.why, f?.state, ...code]),
    seen: { words: cut(c.choice) ?? '', instead: cut(c.instead), why: cut(c.why), followed: f?.state ?? null, code: code.slice(0, 20).map((x) => cut(x, 200)!) }
  }
}

type Journey = Flows['subs'][number]
/** A journey's key: D2's id (J1…) where the walkthrough gives one, else its title. */
export const flowKey = (f: Journey) => `h:flow:${f.id || contentHash([f.title])}`

/** What marks a diagram's or a contract's hash as one of normalised text: a mark kept before has a bare hash, which is
 * not compared with it (readmarks.ts whatChanged), so normalising never reads as a change. */
export const NORMAL = 'n:'

/** {`path:line`: key} for the code the walkthrough's choices name, as the engine gives it (status walkthrough.code). */
export type CodeKeys = Record<string, string>

/** The walkthrough's code keys from a card's status; none from an engine that does not send them. */
export function codeKeysOf(s: object | null | undefined): CodeKeys {
  const code = ((s as { walkthrough?: unknown } | null | undefined)?.walkthrough as { code?: unknown } | null | undefined)?.code
  if (!code || typeof code !== 'object' || Array.isArray(code)) return {}
  return Object.fromEntries(Object.entries(code as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'))
}

/** A diagram's source as compared for "changed": comments, quotes around labels, spacing and case aside, so a
 * diagram written out again the same way is the same diagram (design.md "Answered once", out of date only on a real
 * change). */
export function diagramText(block: string): string {
  return block.replace(/^```mermaid\s*|```\s*$/g, '').split('\n').map((l) => l.replace(/%%.*$/, '').trim()).filter(Boolean)
    .join('\n').replace(/["'`]/g, '').replace(/[ \t]+/g, ' ').replace(/\s*(-->|---|-\.->|==>|->>|-->>|->|:)\s*/g, '$1').toLowerCase()
}

/** A piece of a contract as compared for "changed": JSON by its values (keys sorted, laid out alike), anything else by
 * its words (lib/flowcarry.py same_words: case, punctuation and spacing aside). */
export function contractText(v: string | number | boolean | null | undefined): string {
  const t = v == null ? '' : String(v)
  const json = (x: string): string | null => {
    try {
      return JSON.stringify(JSON.parse(x), (_k, val) => (val && typeof val === 'object' && !Array.isArray(val)
        ? Object.fromEntries(Object.keys(val).sort().map((k) => [k, (val as Record<string, unknown>)[k]])) : val))
    } catch {
      return null
    }
  }
  const at = t.indexOf('|')
  const head = at >= 0 ? t.slice(0, at + 1) : ''
  const body = at >= 0 ? t.slice(at + 1) : t
  return `${sameWords(head)}${json(body.trim()) ?? sameWords(body)}`
}

/** A wording as lib/flowcarry.py same_words compares it: case, apostrophes, spaces and punctuation aside. */
export const sameWords = (t: string): string => (t.toLowerCase().replace(/['’]/g, '').match(/[a-z0-9]+/g) ?? []).join(' ')

/** A part's words and its diagrams apart: the prose by line, and the diagrams (```mermaid blocks) as one hash of their
 * normalised source (diagramText), since a diagram's source is no line to show a person. */
function prose(md: string): { lines: string[]; diagram: string | null } {
  const blocks = md.match(/```mermaid[\s\S]*?(?:```|$)/g) ?? []
  const lines = md.replace(/```mermaid[\s\S]*?(?:```|$)/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean)
  return { lines: lines.map((l) => cut(l, 200)!).slice(0, LINES), diagram: blocks.length ? `${NORMAL}${contentHash(blocks.map(diagramText))}` : null }
}

/** One journey of How the parts fit together ("Submitting the form: before and after"): its words and its diagrams. */
export function flowReadItem(f: Journey): ReadItem {
  const key = flowKey(f)
  const { lines, diagram } = prose(f.md)
  return { key, tab: 'built', id: key, title: f.title, hash: contentHash(['flow', f.title, f.statement ?? null, f.md.trim()]),
    seen: { words: cut(f.title) ?? '', does: cut(f.statement ?? null), rules: lines, diagram } }
}

/** How the parts touch, the words over the journeys, read as one. */
export function flowsIntroReadItem(md: string): ReadItem | null {
  if (!md.trim()) return null
  const { lines, diagram } = prose(md)
  const title = 'How the parts touch'
  return { key: FLOWS_INTRO_KEY, tab: 'built', id: FLOWS_INTRO_KEY, title, hash: contentHash(['flows', md.trim()]),
    seen: { words: title, rules: lines, diagram } }
}

/**
 * Everything How it's built shows a person, part by part in page order (design.md section 19): the tab draws these
 * parts from here and nothing else that is read, and its read items come from here (READ), so a part it shows is
 * never without its mark. Details by area, at the tab's end, is not here: the walkthrough's reference, looked things up
 * in rather than read through, as Behaviour's "All N tests Flow ran" is.
 */
export interface BuiltParts {
  /** What it touches underneath: the database, the API routes and the rest, or the part as written; null for a
   * walkthrough written before the part. */
  u: Underneath | null
  /** The contracts no API route of `u` opens to (a CLI flag, an event, an older walkthrough's API). */
  contracts: ContractCard[]
  /** Where the card's repositories meet; `own`, the card's own repository (a side without a prefix is in it). */
  seams: { seams: Seam[]; own: string | null }
  touched: Touched
  /** Where a build card's build differs from the approved plan (implement-plan's deviations), each with why. */
  deviations: Deviation[]
  choices: BuildChoice[]
  /** How the parts fit together: the words over the journeys, then each journey with its diagrams. */
  flows: Pick<Flows, 'intro' | 'subs'>
}

/**
 * How it's built's parts: from the walkthrough's model what it touches and how the parts fit together (none before it
 * is written), from the card's status where its repositories meet and, on a build card, its changes from the plan, and
 * the choices made while building from both, with the record's.
 */
export function builtPartsOf(m: Pick<BehaviourModel, 'underneath' | 'surface' | 'flows'> | null, s: Pick<TaskStatus, 'run'> | null | undefined,
  kind: 'build' | 'review', record: CardRecord | null): BuiltParts {
  const u = m?.underneath ?? null
  // A route opens to its own contract: only the others are listed apart.
  const shown = new Set((u?.md ? [] : u?.routes ?? []).map((r) => r.contract).filter(Boolean))
  return {
    u,
    contracts: (m?.surface?.contracts ?? []).filter((c) => !shown.has(c)),
    seams: m ? seamsOf(s) : { seams: [], own: null },
    touched: { inventory: m?.surface?.inventory ?? null, intro: m?.surface?.intro ?? '', other: m?.surface?.other ?? [] },
    deviations: kind === 'build' && s ? deviationsOf(s) : [],
    choices: buildChoices(m?.flows?.decisions, record),
    // The words over the journeys trimmed, so a row shows only where there is something to read.
    flows: { intro: m?.flows?.intro.trim() ?? '', subs: m?.flows?.subs ?? [] }
  }
}

/** Whether What it touches has anything to show: the underneath part (its "nothing changes" line counts), a contract,
 * where the repositories meet, or everything people and clients touch. */
export const hasTouches = (p: BuiltParts): boolean => Boolean(p.u || p.contracts.length || p.seams.seams.length || hasTouched(p.touched))

interface ReadWith {
  record: CardRecord | null
  codeKeys: CodeKeys
}

/**
 * How each part is read, in page order: one item for the part, or one per row, each said why. Typed over every part,
 * so a part added to the tab does not build until it says how it is read.
 */
const READ: { [K in keyof BuiltParts]: (part: BuiltParts[K], w: ReadWith) => ReadItem[] } = {
  // The database as one: its tables, migrations, backfills and JSON keys are one change to the data, read together.
  // Each route its own, opening to its own request and response, and each other change underneath its own; an area
  // with none says so in a line, read as one, as the database's is. Written as Markdown, the part is one.
  u: (u, w) => (!u ? [] : u.md ? [underneathTextReadItem(u.md)] : [
    databaseReadItem(u),
    ...(u.routes.length ? u.routes.map((r) => routeReadItem(r, w.record)) : [noneReadItem(NO_ROUTES_KEY)]),
    ...(u.also.length ? u.also.map(alsoReadItem) : [noneReadItem(NO_ALSO_KEY)])
  ]),
  // Each contract its own, as a route is.
  contracts: (cs, w) => cs.map((c) => contractReadItem(c, w.record)),
  // Each place the repositories meet its own: each agrees or not, and is decided, apart from the others.
  seams: ({ seams }) => {
    const keys = seamKeys(seams)
    return seams.map((s, i) => seamReadItem(s, keys[i]))
  },
  // The list as one: a table of short lines, read together.
  touched: (t) => [inventoryReadItem(t.inventory, t.intro, t.other)].filter((i): i is ReadItem => Boolean(i)),
  // Each change from the plan its own, with its why, as a choice is.
  deviations: (ds) => ds.map(deviationReadItem),
  choices: (cs, w) => cs.map((c) => choiceReadItem(c, w.record, w.codeKeys)),
  // The words over the journeys as one, then each journey with its diagrams.
  flows: (f) => [flowsIntroReadItem(f.intro), ...f.subs.map(flowReadItem)].filter((i): i is ReadItem => Boolean(i))
}

/** The tab's read items in page order (READ): what it touches (the database or the part as written, each route, each
 * other change, each other contract, each place the repositories meet, everything people and clients touch), each
 * change from the plan, each choice made while building, then How the parts fit together. */
export function builtReadItems(parts: BuiltParts, record: CardRecord | null, codeKeys: CodeKeys = {}): ReadItem[] {
  const w = { record, codeKeys }
  const read = <K extends keyof BuiltParts>(k: K) => READ[k](parts[k], w)
  const out = (Object.keys(READ) as (keyof BuiltParts)[]).flatMap((k) => read(k))
  // A key twice (two routes with neither id nor path apart) is read once.
  const seen = new Set<string>()
  return out.filter((i) => !seen.has(i.key) && Boolean(seen.add(i.key)))
}
