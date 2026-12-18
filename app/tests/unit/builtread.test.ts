import { describe, expect, it } from 'vitest'
import {
  alsoReadItem, builtReadItems, choiceReadItem, codeKeysOf, contractText, databaseReadItem, diagramText, flowReadItem, flowsIntroReadItem, inventoryReadItem, routeReadItem, underneathTextReadItem,
  type BuiltParts
} from '@shared/builtread'
import type { BuildChoice } from '@shared/built'
import type { ContractCard, OtherChange, RouteChange, Underneath } from '@shared/behaviour'
import { decisionReadItems, readProgress, readState, whatChanged } from '@shared/readmarks'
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
    const parts: BuiltParts = { u: underneath({ routes: [route(), route({ id: null, method: 'POST', path: '/api/orders' })] }), inventory: null, intro: 'One new endpoint.', other: [] }
    const items = builtReadItems(parts, [choice(), choice({ id: 'F2', ref: 'F2', choice: 'Expire after a minute' })], null)
    expect(items.map((i) => i.key)).toEqual(['h:db', 'h:route:P1', 'h:route:POST /api/orders', 'h:also:X1', 'h:inventory', 'h:choice:F1', 'h:choice:F2'])
    expect(items.every((i) => i.tab === 'built')).toBe(true)
    // Written as Markdown, What it touches is one row.
    expect(builtReadItems({ ...parts, u: underneath({ md: '- New route' }) }, [], null).map((i) => i.key)).toEqual(['h:underneath', 'h:inventory'])
    expect(builtReadItems(null, [], null)).toEqual([])
    const p = readProgress(items, { 'h:db': items[0].hash, 'h:choice:F1': items[5].hash })
    expect(p).toMatchObject({ total: 7, read: 2 })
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
    const items = builtReadItems(null, [choice()], null, { intro: 'The form talks to the API.', subs: [j, { ...j, id: 'J2', title: '2. Signing in' }] })
    expect(items.map((i) => i.key)).toEqual(['h:choice:F1', 'h:flows', 'h:flow:J1', 'h:flow:J2'])
  })

  it('leaves decisions about the code out of what Decisions counts: they are read on How it’s built', () => {
    const r = record({ decisions: [decision(), decision({ id: 'D2', kind: 'build' } as Partial<RecDecision>), decision({ id: 'D3', kind: 'process' } as Partial<RecDecision>)] })
    expect(decisionReadItems(r).map((i) => i.id).sort()).toEqual(['D1', 'D3'])
  })
})
