// Read marks on How it's built (design.md sections 19 and 28): each row of What it touches (the database, each API
// route, each other change underneath, everything people and clients touch) and each choice made while building can be
// marked read, as on Behaviour, Decisions and Evidence, so a later round shows only what changed in how it is built.
// For progress only: the tab's "N of M read" and its quiet count; these never hold up opening the PR or posting a
// review. Each item hashes what the person reads on it and keeps it in words, so a changed one can say what changed.
import { behaviourRef, type BehaviourModel, type Flows, type InventoryRow, type OtherChange, type RouteChange, type Underneath } from './behaviour'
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
export const FLOWS_INTRO_KEY = 'h:flows'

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
  // Its request and response by their normalised text (contractText): the same JSON laid out again, or the same words
  // spaced or cased otherwise, is the same contract.
  const contract = c ? `${NORMAL}${contentHash([c.kind, c.method, c.path, c.before, c.after, c.who, ...c.parts.map((p) => `${p.label}|${p.code}`),
    ...c.errors.map((e) => `${e.status}|${e.when}`), ...c.byRole.map((b) => `${b.field}|${b.roles}`)].map(contractText))}` : null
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
 * list of everything people and clients touch, each choice made while building, then How the parts fit together (its
 * words over the journeys, then each journey with its diagrams). */
export function builtReadItems(parts: BuiltParts | null, choices: BuildChoice[], record: CardRecord | null,
  flows: Pick<Flows, 'intro' | 'subs'> | null = null, codeKeys: CodeKeys = {}): ReadItem[] {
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
  out.push(...choices.map((c) => choiceReadItem(c, record, codeKeys)))
  const intro = flows ? flowsIntroReadItem(flows.intro) : null
  if (intro) out.push(intro)
  out.push(...(flows?.subs ?? []).map(flowReadItem))
  // A key twice (two routes with neither id nor path apart) is read once.
  const seen = new Set<string>()
  return out.filter((i) => !seen.has(i.key) && Boolean(seen.add(i.key)))
}
