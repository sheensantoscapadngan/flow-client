import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  alsoKey, alsoReadItem, builtPartsOf, builtReadItems, choiceKey, choiceReadItem, codeKeysOf, contractKey, contractReadItem, contractText, databaseReadItem, DB_KEY, deviationKey,
  deviationReadItem, diagramText, flowKey, flowReadItem, FLOWS_INTRO_KEY, flowsIntroReadItem, hasTouched, INVENTORY_KEY, inventoryReadItem, NO_ALSO_KEY, NO_ROUTES_KEY, routeKey,
  routeReadItem, seamKeys,
  seamReadItem, UNDERNEATH_KEY, underneathTextReadItem, type BuiltParts
} from '@shared/builtread'
import type { BuildChoice } from '@shared/built'
import type { Seam } from '@shared/multi'
import { behaviourModel, toWalkthrough, type ContractCard, type OtherChange, type RouteChange, type Underneath } from '@shared/behaviour'
import { MULTI_CARD, MultiDemo } from '../../src/main/fixtures-multi'
import { readProgress, readState, whatChanged } from '@shared/readmarks'
import { cardRecord, type CardRecord, type RecDecision } from '@shared/record'
import type { TaskStatus } from '@shared/types'

const record = (over: Partial<CardRecord> = {}): CardRecord => ({ ...cardRecord({} as TaskStatus), ...over }) as CardRecord
const decision = (over: Partial<RecDecision> = {}): RecDecision => ({
  id: 'D1', title: 'Where are orders cached?', question: 'rules', options: ['In memory', 'In the shop table'], chosen: 'In memory', recommended: null,
  why: 'Fewer writes', who: 'user', at: '2026-12-10T10:00:00Z', from: null, about: [], supersedes: null, superseded_by: null, conflicts: [], conflictsWith: [],
  source: 'discuss', card: null, ...over
}) as RecDecision

const contract = (over: Partial<ContractCard> = {}): ContractCard => ({
  title: 'GET /api/orders/{id}', kind: 'new', method: 'GET', path: '/api/orders/{id}', parts: [{ label: 'Response', code: '{ "id": 42 }' }],
  before: null, after: null, who: null, errors: [], byRole: [], sibling: null, ...over
}) as ContractCard
const route = (over: Partial<RouteChange> = {}): RouteChange => ({
  id: 'P1', method: 'GET', path: '/api/orders/{id}', kind: 'new', what: 'Returns one order', contract: null, sibling: null, ...over
})
const also = (over: Partial<OtherChange> = {}): OtherChange => ({ id: 'X1', area: 'config', name: 'ORDERS_CACHE_TTL', kind: 'new', what: 'How long an order is cached', ...over })
const underneath = (over: Partial<Underneath> = {}): Underneath => ({
  summary: null, schema: [], migrations: [], backfills: [], jsonKeys: [], routes: [route()], also: [also()], md: null, ...over
})
const choice = (over: Partial<BuildChoice> = {}): BuildChoice => ({
  id: 'F1', ref: 'F1', choice: 'Cache orders in memory', instead: 'a cache table', why: 'Fewer writes', precedent: null, decision: null,
  code: ['shop/orders.js:83-89'], precedentCode: [], ...over
})
const seam = (over: Partial<Seam> = {}): Seam => ({
  sides: ['storefront:src/api/orders.ts:14', 'api/orders/show.ts:22'], what: 'The storefront and the API agree on what an order carries', ok: true,
  finding: null, title: null, ...over
})
/** How it's built with nothing in it but what is given. */
const built = (over: Partial<BuiltParts> = {}): BuiltParts => ({
  u: null, contracts: [], seams: { seams: [], own: null }, touched: { inventory: null, intro: '', other: [] }, deviations: [], choices: [],
  flows: { intro: '', subs: [] }, ...over
})

describe('How it’s built read marks', () => {
  it('reads the database as one row, changed when one of its changes is', () => {
    const none = databaseReadItem(underneath())
    expect(none).toMatchObject({ key: 'h:db', tab: 'built', title: 'No database change' })
    const one = underneath({ schema: [{ id: 'D1', kind: 'new', object: 'table', name: 'order_cache', before: null, after: 'id, order_id' } as never] })
    const item = databaseReadItem(one)
    expect(item.title).toBe('Database: 1 change')
    const marks = { [item.key]: item.hash }
    expect(readState(marks, item)).toBe('read')
    const now = databaseReadItem(underneath({ schema: [{ id: 'D1', kind: 'new', object: 'table', name: 'order_cache', before: null, after: 'id, order_id, at' } as never] }))
    expect(readState(marks, now, { [item.key]: item.seen! })).toBe('changed')
    expect(whatChanged(item.seen, now.seen)).toEqual(['Now: new table order_cache: none → id, order_id, at', 'No longer: new table order_cache: none → id, order_id'])
  })

  it('keys a route by its id, else by its method and path, and says what changed on it', () => {
    expect(routeReadItem(route(), null).key).toBe('h:route:P1')
    expect(routeReadItem(route({ id: null }), null).key).toBe('h:route:GET /api/orders/{id}')
    const was = routeReadItem(route({ contract: contract() }), null)
    const marks = { [was.key]: was.hash }
    const seen = { [was.key]: was.seen! }
    // The same route, read again from a new object, still holds.
    expect(readState(marks, routeReadItem(route({ contract: contract() }), null), seen)).toBe('read')
    const does = routeReadItem(route({ contract: contract(), what: 'Returns one order and its lines' }), null)
    expect(readState(marks, does, seen)).toBe('changed')
    expect(whatChanged(was.seen, does.seen)).toEqual(['What it does was “Returns one order”'])
    const shape = routeReadItem(route({ contract: contract({ parts: [{ label: 'Response', code: '{ "id": 42, "lines": [] }' }] as never }) }), null)
    expect(whatChanged(was.seen, shape.seen)).toEqual(['Its request or response changed'])
    // The same JSON laid out again, or the same words spaced and cased otherwise, is the same contract.
    expect(contractText('Response|{ "id": 42,\n  "lines": [] }')).toBe(contractText('response|{"lines":[],"id":42}'))
    expect(contractText('Admins  only.')).toBe(contractText('admins only'))
    expect(contractText('{"id": 42}')).not.toBe(contractText('{"id": 43}'))
    expect(codeKeysOf({ walkthrough: { code: { 'a.js:3': 'a.js#1a2b3c4d', 'b.js:1': 4 } } })).toEqual({ 'a.js:3': 'a.js#1a2b3c4d' })
    expect(codeKeysOf({})).toEqual({})
  })

  it('keeps a route’s status as its row shows it, from the record', () => {
    const r = record({
      behaviours: [{ id: 'P1', statement: 'GET /api/orders/{id}', refs: [], evidence: ['E1'], decisions: [], scenarios: [], before: null, after: null } as never],
      evidence: [{ id: 'E1', kind: 'scenario', title: 'T1', proves: ['P1'], result: 'holds', fresh: true } as never]
    })
    const proven = routeReadItem(route(), r)
    expect(proven.seen?.status).toBeTruthy()
    const failing = routeReadItem(route(), record({ ...r, evidence: [{ ...r.evidence[0], result: 'fails' }] }))
    expect(failing.hash).not.toBe(proven.hash)
    expect(whatChanged(proven.seen, failing.seen)).toEqual([`${proven.seen!.status} then, ${failing.seen!.status!.toLowerCase()} now`])
  })

  it('reads each other change underneath and everything people and clients touch', () => {
    const x = alsoReadItem(also())
    expect(x).toMatchObject({ key: 'h:also:X1', title: 'Config: ORDERS_CACHE_TTL' })
    expect(alsoReadItem(also({ id: null })).key).toBe('h:also:config:ORDERS_CACHE_TTL')
    expect(whatChanged(x.seen, alsoReadItem(also({ kind: 'changed' })).seen)).toEqual(['New then, changed now'])
    expect(inventoryReadItem(null, '', [])).toBeNull()
    const rows = [{ surface: 'GET /api/orders/{id}', change: 'New', kind: 'new', why: 'Shop pages', who: 'Clients', public: true }] as never
    const inv = inventoryReadItem(rows, '', [])!
    expect(inv).toMatchObject({ key: 'h:inventory', title: 'Everything people and clients touch' })
    expect(inv.hash).not.toBe(inventoryReadItem(rows, 'One new endpoint.', [])!.hash)
    expect(underneathTextReadItem('- New route').key).toBe('h:underneath')
  })

  it('reads a choice by its decision where the record holds one, and its code by what stands there', () => {
    expect(choiceReadItem(choice(), null).key).toBe('h:choice:F1')
    const d = decision({ kind: 'build' } as Partial<RecDecision>)
    expect(choiceReadItem(choice({ decision: d }), record({ decisions: [d] })).key).toBe('d:D1')
    // By the engine's keys (lib/flowcarry.py code_ref_key): a line that only moved keeps its key, and stays read.
    const keys = { 'shop/orders.js:83-89': 'shop/orders.js#1a2b3c4d', 'shop/orders.js:95-101': 'shop/orders.js#1a2b3c4d' }
    const was = choiceReadItem(choice(), null, keys)
    const marks = { [was.key]: was.hash }
    const shifted = choiceReadItem(choice({ code: ['shop/orders.js:95-101'] }), null, keys)
    expect(readState(marks, shifted, { [was.key]: was.seen! })).toBe('read')
    expect(whatChanged(was.seen, shifted.seen)).toEqual([])
    const edited = choiceReadItem(choice(), null, { 'shop/orders.js:83-89': 'shop/orders.js#99999999' })
    expect(readState(marks, edited, { [was.key]: was.seen! })).toBe('changed')
    expect(whatChanged(was.seen, edited.seen)).toEqual(['The code at shop/orders.js changed'])
    const moved = choiceReadItem(choice({ code: ['shop/cache.js:12-30'] }), null, { 'shop/cache.js:12-30': 'shop/cache.js#5e6f7a8b' })
    expect(whatChanged(was.seen, moved.seen)).toEqual(['Now points at shop/cache.js', 'No longer points at shop/orders.js'])
    // A mark kept with a bare `path:line` (before the keys) is not compared with a key: nothing to say.
    expect(whatChanged(choiceReadItem(choice(), null).seen, shifted.seen)).toEqual([])
    const reworded = choiceReadItem(choice({ instead: 'a Redis cache', why: 'Nothing new to run' }), null)
    expect(whatChanged(was.seen, reworded.seen)).toEqual(['Why was “Fewer writes”', 'Rather than “a cache table” then'])
    // A mark kept before the code was kept with it has nothing to compare.
    expect(whatChanged({ ...was.seen, code: undefined }, moved.seen)).toEqual([])
  })

  it('lists the tab’s items in page order, each key once', () => {
    const parts = built({
      u: underneath({ routes: [route(), route({ id: null, method: 'POST', path: '/api/orders' })] }), contracts: [contract({ id: 'C2', kind: 'new', method: null, path: 'shop orders --since' })],
      seams: { seams: [seam()], own: 'shop' }, touched: { inventory: null, intro: 'One new endpoint.', other: [] },
      deviations: [{ summary: 'Kept the old route', reason: null }], choices: [choice(), choice({ id: 'F2', ref: 'F2', choice: 'Expire after a minute' })]
    })
    const items = builtReadItems(parts, null)
    expect(items.map((i) => i.key)).toEqual(['h:db', 'h:route:P1', 'h:route:POST /api/orders', 'h:also:X1', 'h:contract:C2', seamKeys([seam()])[0], 'h:inventory',
      'h:deviation:1', 'h:choice:F1', 'h:choice:F2'])
    expect(items.every((i) => i.tab === 'built')).toBe(true)
    // Written as Markdown, What it touches is one row.
    expect(builtReadItems(built({ ...parts, u: underneath({ md: '- New route' }), contracts: [], seams: { seams: [], own: null }, deviations: [], choices: [] }), null).map((i) => i.key))
      .toEqual(['h:underneath', 'h:inventory'])
    expect(builtReadItems(built(), null)).toEqual([])
    // An area with nothing in it says so in a line, read as one, as the database's is.
    const none = builtReadItems(built({ u: underneath({ routes: [], also: [] }) }), null)
    expect(none.map((i) => [i.key, i.title])).toEqual([['h:db', 'No database change'], ['h:routes', 'No API route changed'],
      ['h:also', 'No config, permission, job, outside service or dependency change']])
    const p = readProgress(items, { 'h:db': items[0].hash, 'h:choice:F1': items[8].hash })
    expect(p).toMatchObject({ total: 10, read: 2 })
  })

  it('reads each journey of How the parts fit together with its diagrams, and says when the diagram or its words changed', () => {
    const diagram = (to: string) => ['Before:', '', '```mermaid', 'flowchart TD', `  A[Admin submits the form] --> B[${to}]`, '```'].join('\n')
    const j = { id: 'J1', title: '1. Submitting the form: before and after', md: diagram('Sends the request'), statement: 'An empty name is refused.' }
    const was = flowReadItem(j)
    expect(was.key).toBe('h:flow:J1')
    expect(was.seen?.rules).toEqual(['Before:'])
    // The diagram alone changed: the row says so, without the diagram's source.
    const redrawn = flowReadItem({ ...j, md: diagram('Shows "Name is required"') })
    expect(redrawn.hash).not.toBe(was.hash)
    expect(whatChanged(was.seen, redrawn.seen)).toEqual(['The diagram changed'])
    expect(readState({ 'h:flow:J1': was.hash }, redrawn, { 'h:flow:J1': was.seen! })).toBe('changed')
    // Its words changed around the same diagram.
    const reworded = flowReadItem({ ...j, md: j.md.replace('Before:', 'Before this change:') })
    expect(whatChanged(was.seen, reworded.seen)).toEqual(['Now: Before this change:', 'No longer: Before:'])
    // The same diagram written out again (spacing, quotes, a comment, case) is the same diagram: nothing to say.
    const relaid = flowReadItem({ ...j, md: ['Before:', '', '```mermaid', 'flowchart td', '  %% the form', '  A["Admin submits the form"]-->B[Sends the request]', '```'].join('\n') })
    expect(whatChanged(was.seen, relaid.seen)).toEqual([])
    expect(readState({ 'h:flow:J1': was.hash }, relaid, { 'h:flow:J1': was.seen! })).toBe('read')
    expect(diagramText('```mermaid\nA -->  B\n%% note\n```')).toBe(diagramText('```mermaid\na-->b\n```'))
    // A journey with no id is keyed by its title.
    expect(flowReadItem({ ...j, id: null }).key).toMatch(/^h:flow:[0-9a-z]+$/)
    expect(flowsIntroReadItem('  ')).toBeNull()
    const items = builtReadItems(built({ choices: [choice()], flows: { intro: 'The form talks to the API.', subs: [j, { ...j, id: 'J2', title: '2. Signing in' }] } }), null)
    expect(items.map((i) => i.key)).toEqual(['h:choice:F1', 'h:flows', 'h:flow:J1', 'h:flow:J2'])
  })
})

describe('How it’s built: contracts, where the repositories meet, and the changes from the plan', () => {
  it('reads a contract no route opens to as one, as a route is, by its request and response', () => {
    const cli = contract({ id: 'C2', title: 'shop orders --since', method: null, path: 'shop orders --since', parts: [{ label: 'Output', code: 'id,total' }] as never })
    const was = contractReadItem(cli, null)
    expect(was).toMatchObject({ key: 'h:contract:C2', tab: 'built', id: 'touch:C2', title: 'shop orders --since' })
    expect(contractKey({ ...cli, id: null })).toBe('h:contract:shop orders --since')
    expect(contractKey(contract({ id: null }))).toBe('h:contract:GET /api/orders/{id}')
    const marks = { [was.key]: was.hash }
    const seen = { [was.key]: was.seen! }
    // Laid out again, the same contract stays read; one whose output changed says so.
    expect(readState(marks, contractReadItem({ ...cli, parts: [{ label: 'output', code: 'id, total' }] as never }, null), seen)).toBe('read')
    const now = contractReadItem({ ...cli, parts: [{ label: 'Output', code: 'id,total,currency' }] as never }, null)
    expect(readState(marks, now, seen)).toBe('changed')
    expect(whatChanged(was.seen, now.seen)).toEqual(['Its request or response changed'])
    // A route reads its contract the same way, so a mark kept before stays as it was.
    expect(routeReadItem(route({ contract: cli }), null).seen?.contract).toBe(was.seen?.contract)
  })

  it('keys each place the repositories meet by its two files, so a review written again keeps its marks', () => {
    const a = seam()
    const b = seam({ sides: ['cli:src/orders.ts:30', 'docs/api/orders.md:12'], what: 'The CLI and the docs on which formats an export takes' })
    const [ka, kb] = seamKeys([a, b])
    expect(ka).toMatch(/^h:seam:[0-9a-f]{8}$/)
    // In another order, its lines moved: the same keys.
    expect(seamKeys([{ ...b, sides: ['docs/api/orders.md:15', 'cli:src/orders.ts:31-40'] }, { ...a, sides: [...a.sides].reverse() }])).toEqual([kb, ka])
    // Two between the same two files are told apart by their turn.
    const [k1, k2] = seamKeys([a, { ...a, sides: ['storefront:src/api/orders.ts:40', 'api/orders/show.ts:60'], what: 'They agree on the totals' }])
    expect(k1).toBe(ka)
    expect(k2).toBe(`${ka}:2`)
    const was = seamReadItem(a, ka)
    expect(was).toMatchObject({ key: ka, tab: 'built', title: a.what })
    const now = seamReadItem({ ...a, ok: false, finding: 'XR-1', title: 'XR-1: The storefront drops the order’s currency' }, ka)
    expect(readState({ [ka]: was.hash }, now, { [ka]: was.seen! })).toBe('changed')
    expect(whatChanged(was.seen, now.seen)).toEqual(['Agree then, disagree now', 'Now: The storefront drops the order’s currency'])
    const decided = seamReadItem({ ...a, ok: false, finding: 'XR-1', title: 'XR-1: The storefront drops the order’s currency', decided: 'drop' }, ka)
    expect(whatChanged(now.seen, decided.seen)).toEqual(['Disagree then, disagree, decided now', 'Now: You dropped it'])
  })

  it('reads each change from the plan by its place in the build’s list, with why', () => {
    const d = { summary: 'Kept the old export route', reason: 'Two clients still call it' }
    const was = deviationReadItem(d, 0)
    expect(was).toMatchObject({ key: 'h:deviation:1', tab: 'built', title: 'Kept the old export route' })
    expect(deviationKey(1)).toBe('h:deviation:2')
    const now = deviationReadItem({ ...d, reason: 'One client still calls it' }, 0)
    expect(readState({ [was.key]: was.hash }, now, { [was.key]: was.seen! })).toBe('changed')
    expect(whatChanged(was.seen, now.seen)).toEqual(['Why was “Two clients still call it”'])
  })

  it('lists apart only the contracts no route opens to, the changes from the plan on a build card, and where repositories meet once they are several', () => {
    const opened = contract({ id: 'C1' })
    const cli = contract({ id: 'C2', method: null, path: 'shop orders --since' })
    const m = { underneath: underneath({ routes: [route({ contract: opened })] }), surface: { intro: '', inventory: null, contracts: [opened, cli], other: [] }, flows: null }
    const run = { run: { deviations: [{ summary: 'Kept the old route', reason: null }] } } as never
    const parts = builtPartsOf(m, run, 'build', null)
    expect(parts.contracts).toEqual([cli])
    expect(parts.deviations).toHaveLength(1)
    expect(builtPartsOf(m, run, 'review', null).deviations).toEqual([])
    // Written as Markdown, What it touches opens no route: every contract is listed.
    expect(builtPartsOf({ ...m, underneath: underneath({ md: '- New route' }) }, null, 'build', null).contracts).toEqual([opened, cli])
    expect(builtPartsOf(m, run, 'build', null).seams.seams).toEqual([])
    // Before the walkthrough: nothing it touches, the build's own changes from the plan still.
    const before = builtPartsOf(null, run, 'build', null)
    expect([before.u, before.contracts, before.seams.seams, hasTouched(before.touched)]).toEqual([null, [], [], false])
    expect(before.deviations).toHaveLength(1)
  })
})

// ------------------------------------------------------------------------------------------------ the guard

/**
 * The rows How it's built draws for each part, each by the key its row looks its mark up by (the rows' own, in
 * HowBuilt.tsx, Underneath.tsx and CrossRepo.tsx): the database as one, each route and each other change underneath
 * (an area with none, its line saying so), each contract no route opens to, each place the repositories meet, everything people and clients touch as one, each
 * change from the plan, each choice, the words over the journeys as one, and each journey. Typed over every part, so a
 * part added to the tab must say here what rows it draws.
 */
const ROWS: { [K in keyof BuiltParts]: (p: BuiltParts[K]) => string[] } = {
  u: (u) => (!u ? [] : u.md ? [UNDERNEATH_KEY] : [DB_KEY, ...(u.routes.length ? u.routes.map(routeKey) : [NO_ROUTES_KEY]), ...(u.also.length ? u.also.map(alsoKey) : [NO_ALSO_KEY])]),
  contracts: (cs) => cs.map(contractKey),
  seams: ({ seams }) => seamKeys(seams),
  touched: (t) => (hasTouched(t) ? [INVENTORY_KEY] : []),
  deviations: (ds) => ds.map((_, i) => deviationKey(i)),
  choices: (cs) => cs.map(choiceKey),
  flows: (f) => [...(f.intro ? [FLOWS_INTRO_KEY] : []), ...f.subs.map(flowKey)]
}
const rowsOf = (p: BuiltParts) => (Object.keys(ROWS) as (keyof BuiltParts)[]).flatMap((k) => ROWS[k](p[k] as never).map((key) => ({ part: k, key })))

describe('every part How it’s built shows is read', () => {
  const fx = join(import.meta.dirname, '..', '..', 'fixtures')
  const json = (p: string) => JSON.parse(readFileSync(join(fx, p), 'utf8'))
  const model = (card: string) => behaviourModel(toWalkthrough(json(`behaviour/${card}/walkthrough.json`))!)
  // The demo's card across three repositories (FLOW_APP_DEMO_MULTI): its walkthrough, its changes from the plan and
  // where its repositories meet; and the review whose walkthrough has a contract no route opens to.
  vi.stubEnv('FLOW_APP_DEMO_MULTI', '1')
  const multi = new MultiDemo()
  vi.unstubAllEnvs()
  const cards: [string, BuiltParts][] = [
    [MULTI_CARD, builtPartsOf(model(MULTI_CARD), multi.status(MULTI_CARD, json(`behaviour/${MULTI_CARD}/status.json`) as TaskStatus), 'build', null)],
    ['review-shop-orders', builtPartsOf(model('review-shop-orders'), {} as TaskStatus, 'review', null)]
  ]

  it('between them, the demo cards show every part', () => {
    for (const part of Object.keys(ROWS) as (keyof BuiltParts)[]) expect(cards.some(([, p]) => ROWS[part](p[part] as never).length > 0), part).toBe(true)
  })

  it('gives every row the tab draws a read item under the key its row looks up, and reads nothing it does not draw', () => {
    for (const [card, parts] of cards) {
      const items = builtReadItems(parts, null).map((i) => i.key)
      const rows = rowsOf(parts)
      for (const r of rows) expect(items, `${card}: ${r.part} ${r.key}`).toContain(r.key)
      expect(items, card).toEqual(rows.map((r) => r.key))
    }
  })
})
