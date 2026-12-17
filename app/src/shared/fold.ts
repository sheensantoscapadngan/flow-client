// Behaviour answers "what does it do for people?", How it's built "how does the code do it, and what does it touch?"
// (2026-12-14). The walkthrough's rules, contracts, cases for existing users, state diagrams and who-can-do-what
// table are not sections of their own on the Behaviour tab: each is folded into the behaviour row it belongs to (its
// Before / Now, who it affects, its proof). One that belongs to no row is a row of its own when it changes something
// people or clients see, or one of the things around the change when it keeps something as it was.
//
// Which row an entry belongs to is read from the links the walkthrough and the record already hold, in this order: the
// row is the entry (a rule standing alone); the record files it as a facet of rows (`shows`, the criterion's `facets`);
// the record files it around the change; the walkthrough's own `criteria` on it (a criterion, or a rule that names its
// rows); a row that goes by its id too (`refs`); for a contract, the rows of the API route that shows its shapes. Only an entry nothing links (an older walkthrough without ids) is
// matched by its words, and then only to one row it clearly shares rare words with. Pure: tests/unit/fold.test.ts.
import { behaviourItems, plain, slug, type BehaviourModel, type ContractCard, type Criterion, type CriterionStatus, type ExistingRow, type Intended,
  type InventoryRow, type Permissions, type RuleItem, type RowKind, type Rules, type StateRule, type Underneath } from './behaviour'
import { existingTitle, facetsOf, isAround, saysUnchanged, type CardRecord, type RecBehaviour } from './record'

export interface FoldedContract {
  contract: ContractCard
  /** The inventory's line for it ("API clients and scripts"), when the walkthrough lists one. */
  inventory: InventoryRow | null
}

/** What one behaviour row holds of the walkthrough's rules, contracts, cases for existing users, states and permissions. */
export interface RowFold {
  rules: RuleItem[]
  contracts: FoldedContract[]
  existing: ExistingRow[]
  states: StateRule[]
  permissions: Permissions | null
}

/** One of the things around the change the record does not hold: a rule it keeps, a case that stays the same. */
export interface AroundEntry {
  id: string
  /** The row it is, as the view keys it. */
  row: RowKind
  /** What it is, in a word or two: "Still holds", "Existing users", "Who can do what". */
  label: string
  statement: string
}

export interface Folded {
  /** Each row's share, by rowKey. */
  rows: Map<string, RowFold>
  /** Rows of their own, after the record's: a change people or clients see that belongs to no row. */
  extra: Criterion[]
  /** Unchanged entries that belong to no row and that the record does not already list around the change. */
  around: AroundEntry[]
}

export interface FoldInput {
  rules: Pick<Rules, 'items' | 'contracts' | 'existing' | 'inventory' | 'states' | 'permissions'> | null
  /** What changed underneath: a contract goes where the API route that shows its request and response goes. */
  underneath?: Pick<Underneath, 'routes'> | null
  /** The rows of What it does, as behaviourItems gives them. */
  items: Criterion[]
  record: Pick<CardRecord, 'behaviours'> | null
  /** The test pass, for an extra row's status. */
  tests?: { id: string; result?: string | null }[]
  /** Whether a test pass has results yet: an extra row without proof reads planned before one. */
  proven?: boolean
}

/** The key a row's share goes by: its id, else its words. */
export const rowKey = (c: Pick<Criterion, 'id' | 'text'>): string => c.id ?? `text:${plain(c.text)}`

const empty = (): RowFold => ({ rules: [], contracts: [], existing: [], states: [], permissions: null })

export const UNCONFIRMED_NOTE = /\s*\(not confirmed in the code\)\s*/g
const clean = (s: string) => s.replace(UNCONFIRMED_NOTE, ' ').trim()

// ------------------------------------------------------------------------------------------------ words, for unlinked entries

const STOP = new Set(('a an and are as at be by can could did do does for from had has have how if in is it its of on or so that the their them ' +
  'then there they this to was we were what when where which who why will with would you your no not now still same new old also just every each any ' +
  'all only gets get see sees shows show told says').split(' '))
const stem = (w: string) => (w.length <= 4 ? w : w.replace(/(ing|ed|es|s)$/, ''))
const stems = (text: string) => new Set(plain(text).toLowerCase().replace(/`[^`]*`/g, ' ').split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)).map(stem))

/**
 * The one row an unlinked entry's words clearly belong to: it shares at least two words with it, rare among the
 * rows, three in five of the entry's words at least, and no other row comes close. Null when in doubt.
 */
export function closestRow(text: string, rows: Pick<Criterion, 'id' | 'text'>[]): string | null {
  const mine = stems(text)
  if (mine.size < 2 || !rows.length) return null
  const sets = rows.map((r) => stems(r.text))
  const df = new Map<string, number>()
  for (const s of sets) for (const w of s) df.set(w, (df.get(w) ?? 0) + 1)
  const n = rows.length + 1
  const scored = rows.map((r, i) => {
    const shared = [...mine].filter((w) => sets[i].has(w))
    return { key: rowKey(r), shared: shared.length, score: shared.reduce((a, w) => a + Math.log(n / (df.get(w) ?? 1)), 0) }
  }).sort((a, b) => b.score - a.score)
  const [best, next] = scored
  if (best.shared < 2 || best.shared / mine.size < 0.6 || best.score <= 0) return null
  if (next && next.score >= best.score * 0.8) return null
  return best.key
}

// ------------------------------------------------------------------------------------------------ the fold

type Kind = 'rule' | 'contract' | 'existing' | 'states'

interface Entry {
  kind: Kind
  id: string | null
  criteria: string[] | undefined
  /** Other items that stand for it: the API routes that show a contract's request and response. */
  via?: { id: string | null; criteria?: string[] }[]
  /** Its words, for an entry nothing links. */
  text: string
  /** It keeps something as it was. */
  unchanged: boolean
  put: (f: RowFold) => void
  /** A row of its own. */
  row: () => Criterion
  around: () => AroundEntry
}

/** Where an entry belongs: rows, around the change (already listed by the record), gone (dropped), or nowhere yet. */
type Place = { rows: string[] } | 'around' | 'gone' | null

/**
 * Each row's share of the walkthrough's rules, contracts, cases for existing users, states and permissions; the rows
 * of their own for what belongs to none and changes something; and what belongs to none and keeps things as they were.
 */
export function foldIntoRows({ rules, underneath, items, record, tests = [], proven = false }: FoldInput): Folded {
  const rows = new Map<string, RowFold>()
  const out: Folded = { rows, extra: [], around: [] }
  if (!rules) return out
  const recs = new Map<string, RecBehaviour>((record?.behaviours ?? []).map((b) => [b.id, b]))
  const byId = new Map<string, string>()
  const facetOwners = new Map<string, string[]>()
  const refOwners = new Map<string, string[]>()
  const push = (m: Map<string, string[]>, k: string, v: string) => m.set(k, [...new Set([...(m.get(k) ?? []), v])])
  for (const c of items) {
    const key = rowKey(c)
    if (c.id) byId.set(c.id, key)
    for (const f of c.facets ?? []) push(facetOwners, f.ref.id, key)
    const rec = c.id ? recs.get(c.id) : undefined
    for (const r of rec?.refs ?? []) push(refOwners, r, key)
    // The record's facets of it, whether or not the row was handed them.
    if (rec && record) for (const f of facetsOf(record, rec)) push(facetOwners, f.id, key)
  }
  const result = (status: CriterionStatus) => (status === 'untested' && !proven ? 'planned' : status)
  const statusOf = (scenarios: string[]): CriterionStatus => {
    const rs = scenarios.map((id) => tests.find((t) => t.id === id)?.result).filter(Boolean)
    if (rs.some((r) => r === 'fail')) return 'failed'
    return result(rs.length && rs.length === scenarios.length && rs.every((r) => r === 'pass') ? 'proven' : 'untested')
  }

  const entries: Entry[] = []
  const inventory = rules.inventory ?? []
  for (const c of rules.contracts ?? []) {
    const bare = (s: string) => s.replace(/`/g, '').trim()
    const inv = inventory.find((r) => (r.id && r.id === c.id) || bare(r.surface) === bare(c.title) || (c.path && bare(r.surface).endsWith(c.path))) ?? null
    const what = inv?.change.replace(/^(new|changed values?|changed|removed)\s*:\s*/i, '').trim()
    const text = what ? `${c.title}: ${what}` : `What ${c.title} accepts and answers`
    const id = c.id ?? `contract:${slug(c.title)}`
    const routes = (underneath?.routes ?? []).filter((r) => r.contract === c || (c.id && r.contract?.id === c.id))
    entries.push({
      kind: 'contract', id: c.id ?? null, criteria: c.criteria, text, unchanged: c.kind === 'same', via: routes.map((r) => ({ id: r.id })),
      put: (f) => f.contracts.push({ contract: c, inventory: inv }),
      row: () => ({ id, row: 'contract', text, question: 'rules', scenarios: [], status: result('untested') }),
      around: () => ({ id, row: 'contract', label: 'Contract', statement: text })
    })
  }
  for (const e of rules.existing ?? []) {
    const id = e.id ?? `existing:${slug(e.situation)}`
    // Its title says what changes for them, never only who: its own, else who and what they get now.
    const title = e.statement ?? existingTitle(e.situation, e.after)
    entries.push({
      kind: 'existing', id: e.id ?? null, criteria: e.criteria, text: `${e.situation} ${e.after}`, unchanged: saysUnchanged(e.before, e.after),
      put: (f) => f.existing.push(e),
      row: () => ({ id, row: 'existing', text: title, question: 'behaves', scenarios: [], status: result('untested') }),
      around: () => ({ id, row: 'existing', label: 'Existing users', statement: e.statement ?? `${e.situation}: ${e.after}` })
    })
  }
  for (const r of rules.items) {
    const text = clean(r.rule)
    const id = r.id ?? `rule:${slug(text)}`
    const scenarios = r.evidence.map((e) => e.scenario).filter((x): x is string => Boolean(x))
    entries.push({
      kind: 'rule', id: r.id ?? null, criteria: r.criteria, text, unchanged: r.kind === 'same',
      put: (f) => f.rules.push(r),
      row: () => ({ id, row: 'rule', text, question: 'rules', scenarios, status: statusOf(scenarios) }),
      around: () => ({ id, row: 'rule', label: 'Still holds', statement: text })
    })
  }
  for (const st of rules.states) {
    if (!st.diagram && !st.md && !st.moves.length) continue
    const text = `The states ${st.thing ?? 'it'} moves through`
    const id = st.id ?? `state:${slug(text)}`
    entries.push({
      kind: 'states', id: st.id ?? null, criteria: st.criteria, text, unchanged: false,
      put: (f) => f.states.push(st),
      row: () => ({ id, row: 'state', text, question: 'rules', scenarios: [], status: result('untested') }),
      around: () => ({ id, row: 'state', label: 'States', statement: text })
    })
  }
  const entryById = new Map(entries.filter((e) => e.id).map((e) => [e.id!, e]))

  const place = (e: Entry, depth = 0): Place => {
    const id = e.id
    const rec = id ? recs.get(id) : undefined
    if (id && byId.has(id)) return { rows: [byId.get(id)!] }
    if (rec?.status === 'dropped') return 'gone'
    if (id && facetOwners.has(id)) return { rows: facetOwners.get(id)! }
    if (rec && isAround(rec)) return 'around'
    const shown = (rec?.shows ?? []).filter((x) => byId.has(x)).map((x) => byId.get(x)!)
    if (shown.length) return { rows: [...new Set(shown)] }
    const named: string[] = []
    for (const c of e.criteria ?? []) {
      if (byId.has(c)) named.push(byId.get(c)!)
      else if (depth === 0 && entryById.has(c) && entryById.get(c) !== e) {
        const p = place(entryById.get(c)!, depth + 1)
        if (p && typeof p === 'object') named.push(...p.rows)
      }
    }
    if (named.length) return { rows: [...new Set(named)] }
    if (id && refOwners.has(id)) return { rows: refOwners.get(id)! }
    // A contract goes where the route that shows its shapes goes (the record files the route under its criteria).
    const via = (e.via ?? []).flatMap((v) => (v.id ? facetOwners.get(v.id) ?? (byId.has(v.id) ? [byId.get(v.id)!] : []) : []))
    if (via.length) return { rows: [...new Set(via)] }
    // Words only when nothing links it: no id the record knows, and no list of its own.
    if (!rec && e.criteria === undefined) {
      const k = closestRow(e.text, items)
      if (k) return { rows: [k] }
    }
    return null
  }

  for (const e of entries) {
    const p = place(e)
    if (p === 'gone' || p === 'around') continue
    if (p) {
      for (const k of p.rows) {
        if (!rows.has(k)) rows.set(k, empty())
        e.put(rows.get(k)!)
      }
    } else if (e.unchanged) out.around.push(e.around())
    else {
      const c = { ...e.row(), walkthrough: true }
      out.extra.push(c)
      const f = empty()
      e.put(f)
      rows.set(rowKey(c), f)
    }
  }

  // Who can do what: with the first row that holds a permission (or is one), else a row of its own when it changes,
  // else around the change.
  const p = rules.permissions
  if (p?.rows.length) {
    const all = [...items, ...out.extra]
    const holder = all.find((c) => rows.get(rowKey(c))?.rules.some((r) => r.type === 'permission'))
    if (holder) rows.get(rowKey(holder))!.permissions = p
    else if (p.rows.some((r) => r.changed)) {
      const c: Criterion = { id: 'permissions', row: 'permission', text: 'Who can do what changes', question: 'rules', scenarios: [], status: result('untested'), walkthrough: true }
      out.extra.push(c)
      rows.set(rowKey(c), { ...empty(), permissions: p })
    } else out.around.push({ id: 'permissions', row: 'permission', label: 'Who can do what', statement: `Who can do what stays as it was for ${p.roles.join(', ')}` })
  }
  return out
}

/**
 * What a row's share says, for its read mark: each folded entry by its stable id (its words where it has none) and
 * what it says, sorted, so a round that rewrites the walkthrough reopens only the rows whose share really changed.
 */
export function foldPrint(f: RowFold | undefined): string[] {
  if (!f) return []
  const key = (id: string | null | undefined, words: string) => id || `~${plain(words).toLowerCase()}`
  return [
    ...f.rules.map((r) => `${key(r.id, r.rule)}|${r.kind}|${r.rule}|${r.before ?? ''}|${r.after ?? ''}`),
    ...f.contracts.map(({ contract: c, inventory: i }) => `${key(c.id, c.title)}|${c.kind}|${c.before ?? ''}|${c.after ?? ''}|${c.parts.map((x) => x.code).join('\n')}|${c.who ?? ''}|${i?.who ?? ''}`),
    ...f.existing.map((e) => `${key(e.id, e.situation)}|${e.situation}|${e.before}|${e.after}`),
    ...f.states.map((s) => `${key(s.id, s.thing ?? 'states')}|${s.diagram ?? s.md ?? ''}|${s.moves.map((m) => m.move + m.when).join(',')}`),
    ...(f.permissions ? [`permissions|${f.permissions.roles.join(',')}|${f.permissions.rows.map((r) => `${r.action}:${r.cells.join(',')}`).join(';')}`] : [])
  ].sort()
}

/**
 * What a row's share says, in words, as the person reads it under the row: each rule, contract and case for existing
 * users by what it says now. Kept with a read mark, so a round that changes one can say so on the row (whatChanged).
 */
export function foldWords(f: RowFold | undefined): string[] {
  if (!f) return []
  const line = (what: string, now: string | null | undefined) => plain(now && now.trim() && now.trim() !== what.trim() ? `${what}: ${now}` : what)
  return [
    ...f.rules.map((r) => line(r.rule, r.after)),
    ...f.contracts.map(({ contract: c }) => line(c.title, c.after)),
    ...f.existing.map((e) => line(e.situation, e.after))
  ].filter(Boolean)
}

/**
 * What it does, whole: the record's rows (behaviourItems), then the rows of their own the fold adds, and each row's
 * share. What the Behaviour tab lists and what the card's read marks count, from the same call.
 */
export function behaviourRows(plan: Intended, record: Pick<CardRecord, 'behaviours' | 'evidence'> | null, m: Pick<BehaviourModel, 'rules' | 'underneath'> | null,
  tests: FoldInput['tests'] = []): { items: Criterion[]; folded: Folded } {
  const base = behaviourItems(plan, record)
  const folded = foldIntoRows({ rules: m?.rules ?? null, underneath: m?.underneath, items: base, record, tests, proven: plan.proven })
  return { items: [...base, ...folded.extra], folded }
}
