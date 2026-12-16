// Read marks on How it's built (design.md sections 19 and 28): each row of What it touches (the database, each API
// route, each other change underneath, everything people and clients touch) and each choice made while building can be
// marked read, as on Behaviour, Decisions and Evidence, so a later round shows only what changed in how it is built.
// For progress only: the tab's "N of M read" and its quiet count; these never hold up opening the PR or posting a
// review. Each item hashes what the person reads on it and keeps it in words, so a changed one can say what changed.
import { behaviourRef, type BehaviourModel, type InventoryRow, type OtherChange, type RouteChange, type Underneath } from './behaviour'
import type { BuildChoice } from './built'
import { chipsFor, followedOf, type CardRecord } from './record'
import { contentHash, type ReadItem } from './readmarks'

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
export const UNDERNEATH_KEY = 'h:underneath'
export const INVENTORY_KEY = 'h:inventory'

/** A route's key: its id where the walkthrough gives one, else its method and path. */
const routeId = (r: RouteChange) => r.id || [r.method, r.path].filter(Boolean).join(' ')
export const routeKey = (r: RouteChange) => `h:route:${routeId(r)}`
export const alsoKey = (x: OtherChange) => `h:also:${x.id || `${x.area}:${x.name}`}`
/** A choice the record holds as a decision is read as that decision (`d:<id>`); another by its walkthrough id. */
export const choiceKey = (c: BuildChoice) => (c.decision ? `d:${c.decision.id}` : `h:choice:${c.ref || contentHash([c.choice])}`)

/** One API route: its method and path, what it does, its request and response, and whether it is proven. */
export function routeReadItem(r: RouteChange, record: Pick<CardRecord, 'behaviours' | 'evidence' | 'decisions'> | null): ReadItem {
  const title = [r.method, r.path].filter(Boolean).join(' ')
  const c = r.contract
  const contract = c ? contentHash([c.kind, c.method, c.path, c.before, c.after, c.who, ...c.parts.map((p) => `${p.label}|${p.code}`),
    ...c.errors.map((e) => `${e.status}|${e.when}`), ...c.byRole.map((b) => `${b.field}|${b.roles}`)]) : null
  // The row's own status chip (Proven, Not proven …), from the record, as the row shows it.
  const status = record ? chipsFor(record as CardRecord, behaviourRef('underneath', 'rules', title, r.id))?.label ?? null : null
  const key = routeKey(r)
  return {
    key, tab: 'built', id: key, title,
    hash: contentHash(['route', r.method, r.path, r.kind, r.what, r.sibling, contract, status]),
    seen: { words: title, does: cut(r.what), contract, status }
  }
}

/** One other change underneath (config, permissions, jobs, outside services, dependencies). */
export function alsoReadItem(x: OtherChange): ReadItem {
  const title = `${AREA[x.area]}: ${x.name}`
  const key = alsoKey(x)
  return { key, tab: 'built', id: key, title, hash: contentHash(['also', x.area, x.name, x.kind, x.what]),
    seen: { words: title, status: KIND[x.kind] ?? x.kind, does: cut(x.what) } }
}

/** Everything people and clients touch, read as one group: each row, and what the part says around them. */
export function inventoryReadItem(rows: InventoryRow[] | null, intro: string, other: { title: string; md: string }[]): ReadItem | null {
  if (!rows?.length && !intro && !other.length) return null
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
export function choiceReadItem(c: BuildChoice, record: Pick<CardRecord, 'evidence'> | null): ReadItem {
  const f = c.decision && record ? followedOf(record, c.decision) : null
  const code = [...c.code].sort()
  return {
    key: choiceKey(c), tab: 'built', id: c.id, title: c.choice,
    hash: contentHash(['choice', c.choice, c.instead, c.why, c.precedent?.text, c.decision?.chosen, c.decision?.why, f?.state, ...code]),
    seen: { words: cut(c.choice) ?? '', instead: cut(c.instead), why: cut(c.why), followed: f?.state ?? null, code: code.slice(0, 20).map((x) => cut(x, 200)!) }
  }
}

/** What How it's built reads from the walkthrough: what it touches underneath, and everything people and clients touch. */
export interface BuiltParts {
  u: Underneath | null
  inventory: InventoryRow[] | null
  intro: string
  other: { title: string; md: string }[]
}

/** The parts of the walkthrough's model How it's built shows under What it touches. */
export function builtPartsOf(m: Pick<BehaviourModel, 'underneath' | 'rules' | 'surface'>): BuiltParts {
  return { u: m.underneath, inventory: m.rules.inventory ?? null, intro: m.surface?.intro ?? '', other: m.surface?.other ?? [] }
}

/** The tab's read items in page order: the database (or the part as written), each route, each other change, the
 * list of everything people and clients touch, then each choice made while building. */
export function builtReadItems(parts: BuiltParts | null, choices: BuildChoice[], record: CardRecord | null): ReadItem[] {
  const out: ReadItem[] = []
  const u = parts?.u ?? null
  if (u?.md) out.push(underneathTextReadItem(u.md))
  else if (u) {
    out.push(databaseReadItem(u))
    out.push(...u.routes.map((r) => routeReadItem(r, record)))
    out.push(...u.also.map(alsoReadItem))
  }
  const inv = parts ? inventoryReadItem(parts.inventory, parts.intro, parts.other) : null
  if (inv) out.push(inv)
  out.push(...choices.map((c) => choiceReadItem(c, record)))
  // A key twice (two routes with neither id nor path apart) is read once.
  const seen = new Set<string>()
  return out.filter((i) => !seen.has(i.key) && Boolean(seen.add(i.key)))
}
