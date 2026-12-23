// Change on anything a card shows (design.md section 49; src/shared/changethis.ts): the offer a conversation makes, where
// it stands on the item, and the card as the click shows it at once.
import { reworded } from '../../src/shared/worddiff'
import { describe, expect, it } from 'vitest'
import { cardLines, changeAnswerRequest, keptLines, changeLine, changeMessage, itemLines, offerNote, offerOf, proposedIn, threadKey, withChangeAnswered, type ItemChange } from '../../src/shared/changethis'
import { beforeAfter } from '../../src/shared/worddiff'
import { itemAsk, itemThread, type Page, type PageItem } from '../../src/shared/page'
import { cardRecord, passageKey } from '../../src/shared/record'
import type { StreamLine, TaskStatus } from '../../src/shared/types'

const change = (over: Partial<ItemChange> = {}): ItemChange => ({ id: 'ch-0000000001', key: 'ask:one', state: 'open', summary: 'The total is in the answer', ...over })
const proposal = { id: 'ch-0000000001', summary: 'The total is in the answer', form: 'code', language: 'json', before: '{}', after: '{ "total": 1 }', also: ['The page shows it'], stays: [], breaks: '' }
const line = (l: Record<string, unknown>) => l as StreamLine
const built = (over: Record<string, unknown> = {}) => ({ task: { kind: 'build' }, phase: 'discussion', stages: [{ name: 'implement', status: 'done' }], record: { decisions: [], evidence: [] }, discuss: { points: [] }, changes: { 'ask:one': [change()] }, ...over }) as unknown as TaskStatus
const planning = (over: Record<string, unknown> = {}) => built({ phase: 'planning', stages: [{ name: 'implement', status: 'pending' }], plan: { exists: true, approved: false }, ...over })
const none = { s: null, record: null }

describe('the offer', () => {
  it('is the newest change the conversation proposed, whole', () => {
    const said = [line({ type: 'user_message', text: 'Change this: x' }), line({ type: 'flow', event: 'change_proposed', change: { ...proposal, id: 'ch-0000000000' } }),
      line({ type: 'user_message', text: 'and the currency' }), line({ type: 'flow', event: 'change_proposed', change: proposal }), line({ type: 'flow', event: 'result' })]
    const p = proposedIn(said)!
    expect(p.change).toMatchObject({ id: 'ch-0000000001', form: 'code', also: ['The page shows it'] })
    expect(p.last).toBe(true)
    expect(proposedIn([...said, line({ type: 'user_message', text: 'why?' })])!.last).toBe(false)
    expect(proposedIn([line({ type: 'flow', event: 'answered' })])).toBeNull()
  })
  it('shows at once, before the card lists it, and never once it was answered or is too old to be listed', () => {
    const p = proposedIn([line({ type: 'flow', event: 'change_proposed', change: proposal })])!
    expect(offerOf(p, [])!.state).toBe('open')
    expect(offerOf(p, [change({ state: 'decision' })])!.state).toBe('decision')
    expect(offerOf({ ...p, last: false }, [])).toBeNull()
    expect(offerOf(null, [change()])).toBeNull()
  })
  it('says when an approved plan opens again, and that a first build is waited for; nothing once built', () => {
    expect(offerNote(planning())).toBeNull()
    expect(offerNote(planning({ phase: 'building', plan: { exists: true, approved: true } }))).toMatch(/approve it again/)
    expect(offerNote(planning({ phase: 'building', plan: { exists: true, approved: true }, running: [{ lock: 'run', command: 'run', pid: 1 }] }))).toMatch(/right after the build/)
    expect(offerNote(built())).toBeNull()
  })
})

describe('where a change stands on its item', () => {
  const at = (c: Partial<ItemChange>, turn: Parameters<typeof changeLine>[2] = null, card: Parameters<typeof changeLine>[1] = none) => changeLine(change(c), card, turn)
  it('waits for the person, for the first build, or for the plan, each with the one thing to do', () => {
    expect(at({})).toMatchObject({ state: 'offer', act: 'read' })
    expect(at({ state: 'waits' })).toMatchObject({ state: 'waiting', act: 'cancel' })
    expect(at({ state: 'plan' }, 'queued')).toMatchObject({ state: 'waiting', act: 'cancel' })
    expect(at({ state: 'plan' }, 'opening')).toMatchObject({ state: 'making', act: null })
    expect(at({ state: 'plan' }, 'running')).toMatchObject({ state: 'making', act: null })
    expect(at({ state: 'plan', clicked: true })).toMatchObject({ state: 'making' })
    expect(at({ state: 'plan' }, 'failed')).toMatchObject({ state: 'stuck', act: 'retry' })
    expect(at({ state: 'plan' })).toMatchObject({ state: 'stuck', act: 'resend' })
    expect(at({ state: 'planned' })).toMatchObject({ state: 'made', act: null })
    expect(at({ state: 'dismissed' })).toBeNull()
  })
  it('said yes to during the first build: waits for it, is made once it is written, and never waits on a build that is not there', () => {
    const run = [{ lock: 'run', command: 'run', pid: 1 }]
    const approved = { phase: 'building', plan: { exists: true, approved: true } }
    const on = (s: TaskStatus) => at({ state: 'waits' }, null, { s, record: null })
    expect(on(planning({ ...approved, running: run }))).toMatchObject({ state: 'waiting', act: 'cancel' })
    expect(on(built({ running: run }))).toMatchObject({ state: 'making', act: null })
    expect(on(built())).toMatchObject({ state: 'stuck', act: 'retry' })
    expect(on(planning(approved))).toMatchObject({ state: 'stuck', act: 'resend' })
  })
  it('then says what its decision says: being made, held, already so, made, or not what a test saw', () => {
    const decided = (d: Record<string, unknown>, fix?: string) => {
      const s = built({ record: { decisions: [{ id: 'rec:1', question: 'What should be different?', chosen: 'x', source: 'recorded', status: 'current', after_build: 'asked', ...d }], evidence: [] },
        discuss: { points: fix ? [{ id: 'D1', decision: 'change', change_of: 'rec:1', status: fix }] : [] } })
      return at({ state: 'decision', decision: 'rec:1' }, null, { s, record: cardRecord(s) })
    }
    expect(at({ state: 'decision' })).toMatchObject({ state: 'making' })
    expect(decided({}, 'pending')).toMatchObject({ state: 'making' })
    expect(decided({ check: { verdict: 'clear', direction: 'another change' } })).toMatchObject({ state: 'held', act: 'decision', decision: 'rec:1' })
    expect(decided({ check: { verdict: 'clear', already: 'it does' } })).toMatchObject({ state: 'made', lead: 'The code already does this' })
    expect(decided({}, 'applied')).toMatchObject({ state: 'made', lead: 'Changed to' })
    expect(decided({ followed: { state: 'not_followed', why: '', refs: [], instead: 'No total' } }, 'applied')).toMatchObject({ state: 'unseen', note: 'A test saw something else: No total', act: 'decision' })
  })
  it('shows every one under way, and the newest made one only when nothing is', () => {
    const made = change({ id: 'ch-0000000002', state: 'planned' })
    expect(itemLines([made, change()], none).map((l) => l.id)).toEqual(['ch-0000000001'])
    expect(itemLines([change({ id: 'ch-0000000003', state: 'planned' }), made, change({ state: 'dismissed' })], none).map((l) => l.id)).toEqual(['ch-0000000002'])
    expect(cardLines({ changes: {} } as TaskStatus, null, () => null)).toBeNull()
  })
  it('on a finished card says only what was changed', () => {
    const s = (state: ItemChange['state']) => ({ changes: { 'ask:one': [change({ state })] } }) as unknown as TaskStatus
    for (const state of ['open', 'waits', 'plan'] as const) {
      expect(cardLines(s(state), null, () => null)?.size).toBe(1)
      expect(cardLines(s(state), null, () => null, true)).toBeNull()
    }
    expect(cardLines(s('planned'), null, () => null, true)?.size).toBe(1)
  })
  it('are the same value while they say the same, so a status that changes something else redraws no row', () => {
    const s = (summary: string) => cardLines({ changes: { 'ask:one': [change({ summary })] } } as unknown as TaskStatus, null, () => null)
    const was = s('One')
    expect(keptLines(was, s('One'))).toBe(was)
    expect(keptLines(was, s('Two'))).not.toBe(was)
    expect(keptLines(was, null)).toBeNull()
  })
  it('offers one change per conversation, the newest: an earlier one never answered was replaced by it', () => {
    const newer = change({ id: 'ch-0000000002', summary: 'Adjusted' })
    expect(itemLines([change(), newer], none).map((l) => l.id)).toEqual(['ch-0000000002'])
    // The click is ahead of the card, which still lists only the one it replaced.
    const made = withChangeAnswered(built({ changes: { 'ask:one': [change()] } }), newer, 'make')
    expect(itemLines(made.changes!['ask:one'], none).map((l) => [l.id, l.state])).toEqual([['ch-0000000002', 'making']])
    const put = withChangeAnswered(built({ changes: { 'ask:one': [change()] } }), newer, 'dismiss')
    expect(itemLines(put.changes!['ask:one'], none)).toEqual([])
    expect(offerOf({ change: { ...newer, form: 'text', language: '', before: '', after: '', also: [], stays: [], breaks: '' }, last: true }, put.changes!['ask:one'])).toMatchObject({ state: 'dismissed' })
  })
})

describe('the click', () => {
  it('shows at once, and gives way once the card holds it', () => {
    const s = withChangeAnswered(built(), change(), 'make')
    expect(s.changes!['ask:one'][0]).toMatchObject({ state: 'decision', clicked: true })
    expect(withChangeAnswered(s, change(), 'make')).toBe(s)
    expect(withChangeAnswered(planning(), change(), 'make').changes!['ask:one'][0].state).toBe('plan')
    expect(withChangeAnswered(planning({ phase: 'building', plan: { exists: true, approved: true }, running: [{ lock: 'run', command: 'run', pid: 1 }] }), change(), 'make').changes!['ask:one'][0].state).toBe('waits')
    const put = withChangeAnswered(built(), change(), 'dismiss')
    expect(put.changes!['ask:one'][0].state).toBe('dismissed')
    expect(withChangeAnswered(put, change(), 'dismiss')).toBe(put)
    const waits = planning({ changes: { 'ask:one': [change({ state: 'plan' })] } })
    expect(withChangeAnswered(waits, change(), 'undo').changes!['ask:one'][0].state).toBe('open')
    // Made meanwhile: Cancel came too late, and the card's own word stands.
    expect(withChangeAnswered(built({ changes: { 'ask:one': [change({ state: 'decision' })] } }), change(), 'undo').changes!['ask:one'][0].state).toBe('decision')
    // Yes before the card listed it (its reply just ended).
    expect(withChangeAnswered(built({ changes: {} }), change(), 'make').changes!['ask:one']).toHaveLength(1)
  })
  it('waits for the first build from the moment the plan is being approved, as the engine has it', () => {
    const to = (over: Record<string, unknown>) => withChangeAnswered(planning(over), change(), 'make').changes!['ask:one'][0].state
    expect(to({ running: [{ lock: 'run', command: 'approve', pid: 1 }] })).toBe('waits')
    // Asked for and not started yet: the owner keeps its place.
    expect(to({ entries: [{ id: 'e1', reserve: true, kind: 'start.approve', what: { code: 'running.approve' } }] })).toBe('waits')
    // A plan still being written is changed, whatever else runs.
    expect(to({ running: [{ lock: 'run', command: 'plan', pid: 1 }] })).toBe('plan')
  })
  it('said yes to again (Try again, Update the plan) shows from the click, once', () => {
    const stuck = planning({ changes: { 'ask:one': [change({ state: 'plan' })] } })
    expect(changeLine(stuck.changes!['ask:one'][0], { s: stuck, record: null })).toMatchObject({ state: 'stuck' })
    const again = withChangeAnswered(stuck, change(), 'make')
    expect(changeLine(again.changes!['ask:one'][0], { s: again, record: null })).toMatchObject({ state: 'making' })
    expect(withChangeAnswered(again, change(), 'make')).toBe(again)
  })
  it('names the decision it makes on a built change, so the card shows it as every change after the build', () => {
    expect(changeAnswerRequest('t', change(), 'make', built(), ['A1'])).toMatchObject({ thread_change: { id: 'ch-0000000001', answer: 'make', about: ['A1'] }, chosen: 'The total is in the answer', after_build: 'asked' })
    expect(changeAnswerRequest('t', change(), 'make', planning())).toEqual({ task: 't', thread_change: { id: 'ch-0000000001', answer: 'make', about: [] } })
    expect(changeAnswerRequest('t', change(), 'undo', built())).toEqual({ task: 't', thread_change: { id: 'ch-0000000001', answer: 'undo' } })
    expect(changeMessage('leave out archived orders')).toBe('Change this: leave out archived orders')
  })
})

describe('one conversation an item', () => {
  it('is the same for Ask, Change and the item on the page', () => {
    const page = { detail: { A1: { id: 'A1', kind: 'criterion', title: 'x', lines: [] } }, working: [], broken: [], unseen: [], gone: [], unchanged: { items: [] }, change: [], coverage: null, observations: {} } as unknown as Page
    const item = { kind: 'row', key: 'item:A1', row: { key: 'item:A1', title: 'x', frames: [], obs: [], items: [] } } as unknown as PageItem
    expect(itemThread('item:A1')).toBe(passageKey('behaviour A1', ''))
    expect(itemThread('group:x')).toBe(passageKey('page group:x', ''))
    const q = itemAsk(page, item)
    expect(threadKey(q)).toBe(itemThread(item.key))
    expect(threadKey({ text: 'a', where: 'b' })).toBe(passageKey('b', 'a'))
  })
})

describe('cost', () => {
  it('a card with every change it can keep, on a long record, is worked out once, in a moment', () => {
    const decisions = Array.from({ length: 400 }, (_, i) => ({ id: `rec:${i}`, question: 'What should be different?', chosen: `x ${i}`, source: 'recorded', status: 'current', after_build: 'asked' }))
    const s = built({ record: { decisions, evidence: [] }, discuss: { points: decisions.map((d, i) => ({ id: `D${i}`, decision: 'change', change_of: d.id, status: 'applied' })) },
      changes: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`ask:${i}`, [change({ id: `ch-${i}`, key: `ask:${i}`, state: 'decision', decision: `rec:${i}` })]])) })
    const record = cardRecord(s)
    const began = performance.now()
    expect(cardLines(s, record, () => null)!.size).toBe(60)
    expect(performance.now() - began).toBeLessThan(100)
  })
  it('the longest change Flow keeps (200 lines, 8,000 characters) is compared in a moment', () => {
    const lines = (x: string) => Array.from({ length: 200 }, (_, i) => `  "field_${i}": "${x} ${i % 7} some words"`).join('\n').slice(0, 8000)
    const began = performance.now()
    beforeAfter(lines('was'), lines('is'))
    expect(performance.now() - began).toBeLessThan(500)
  })
})

describe('what the offer marks', () => {
  it('marks the words that differ, and reads a sentence said another way altogether as it is', () => {
    expect(reworded('The export writes a CSV with one row per order.', 'The export writes a JSON file with one row per order.')).toBe(false)
    expect(reworded('An admin can remove a member, who disappears from the list.', 'Only owners can remove an admin')).toBe(true)
  })
})
