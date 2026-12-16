import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourReadItem, contentHash, decisionReadItem, decisionReadItems, linkedMarks, nextUnread, progressLine, readProgress, readState, toMarkSet, unreadAsk, unreadNote, whatChanged, type ReadItem } from '@shared/readmarks'
import { cardRecord, type CardRecord, type RecDecision } from '@shared/record'
import { nextView, reviewNextView } from '@shared/stages'
import { reviewView } from '@shared/review'
import type { Criterion } from '@shared/behaviour'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

const criterion = (over: Partial<Criterion> = {}): Criterion => ({ id: 'A1', text: 'Export writes one row per member', question: 'behaves', scenarios: ['T1'], status: 'proven', ...over })
const record = (over: Partial<CardRecord> = {}): CardRecord => ({ ...cardRecord({} as TaskStatus), ...over }) as CardRecord
const decision = (over: Partial<RecDecision> = {}): RecDecision => ({
  id: 'D1', title: 'How long does a link last?', question: 'rules', options: ['1 day', '7 days'], chosen: '1 day', recommended: null, why: 'Short is safer',
  who: 'user', at: '2026-12-10T10:00:00Z', from: null, about: [], supersedes: null, superseded_by: null, conflicts: [], conflictsWith: [], source: 'discuss', card: null,
  ...over
}) as RecDecision

describe('read marks', () => {
  it('hashes content to 8 hex digits, telling apart parts that join to the same text', () => {
    expect(contentHash(['a', 'b'])).toMatch(/^[0-9a-f]{8}$/)
    expect(contentHash(['a', 'b'])).toBe(contentHash(['a', 'b']))
    expect(contentHash(['ab', 'c'])).not.toBe(contentHash(['a', 'bc']))
    expect(contentHash([null])).toBe(contentHash([undefined]))
  })

  it('keys a behaviour by its id, and its mark stops holding when its words, status or proof change', () => {
    const r = record({
      behaviours: [{ id: 'A1', statement: 'Export writes one row per member', refs: [], evidence: ['E1'], decisions: [], scenarios: ['T1'], before: null, after: null } as never],
      evidence: [{ id: 'E1', kind: 'scenario', title: 'T1', proves: ['A1'], result: 'holds', fresh: true } as never]
    })
    const item = behaviourReadItem(criterion(), r)
    expect(item).toMatchObject({ key: 'b:A1', tab: 'behaviour', id: 'A1' })
    const marks = { [item.key]: item.hash }
    expect(readState(marks, item)).toBe('read')
    expect(readState(marks, behaviourReadItem(criterion({ text: 'Export writes one row per active member' }), r))).toBe('changed')
    expect(readState(marks, behaviourReadItem(criterion({ status: 'failed' }), r))).toBe('changed')
    const stale = record({ ...r, evidence: [{ ...r.evidence[0], fresh: false }] })
    expect(readState(marks, behaviourReadItem(criterion(), stale))).toBe('changed')
    // The same content read again from a new record object still holds.
    expect(readState(marks, behaviourReadItem(criterion(), record({ ...r })))).toBe('read')
    expect(readState({}, item)).toBe('unread')
  })

  it('keys a behaviour with no id by its words', () => {
    const a = behaviourReadItem(criterion({ id: null }), null)
    expect(a.key).toMatch(/^b:text-[0-9a-f]{8}$/)
    expect(behaviourReadItem(criterion({ id: null }), null).key).toBe(a.key)
  })

  it('clears a decision read when its answer or why changes, and lists only the decided ones the page shows', () => {
    const d = decision()
    const r = record({ decisions: [d, decision({ id: 'D2', chosen: null }), decision({ id: 'D3', source: 'triage' })] })
    const item = decisionReadItem(d, r)
    const marks = { [item.key]: item.hash }
    expect(item.key).toBe('d:D1')
    expect(readState(marks, decisionReadItem({ ...d, chosen: '7 days' }, r))).toBe('changed')
    expect(readState(marks, decisionReadItem({ ...d, why: 'Users asked' }, r))).toBe('changed')
    expect(readState(marks, decisionReadItem({ ...d, at: '2026-12-11T00:00:00Z' }, r))).toBe('read')
    // Open ones are answered, not read; a review leaves its triage findings to triage.
    expect(decisionReadItems(r).map((i) => i.id).sort()).toEqual(['D1', 'D3'])
    expect(decisionReadItems(r, (x) => x.source === 'triage').map((i) => i.id)).toEqual(['D1'])
  })

  it('counts progress and goes to the next unread in page order, wrapping round', () => {
    const items: ReadItem[] = ['a', 'b', 'c', 'd'].map((k) => ({ key: `b:${k}`, tab: 'behaviour', id: k, title: k, hash: '1' }))
    const marks = { 'b:a': '1', 'b:c': '2' }
    const p = readProgress(items, marks)
    expect(p).toMatchObject({ total: 4, read: 1, changed: 1 })
    expect(p.unread.map((i) => i.id)).toEqual(['b', 'c', 'd'])
    expect(progressLine(p)).toBe('1 of 4 read')
    expect(progressLine(readProgress(items, { 'b:a': '1', 'b:b': '1', 'b:c': '1', 'b:d': '1' }))).toBe('All 4 read')
    expect(nextUnread(p, items)?.id).toBe('b')
    expect(nextUnread(p, items, 'b:b')?.id).toBe('c')
    expect(nextUnread(p, items, 'b:d')?.id).toBe('b')
    expect(nextUnread(p, items, 'b:gone')?.id).toBe('b')
    expect(nextUnread(readProgress(items, { 'b:a': '1', 'b:b': '1', 'b:c': '1', 'b:d': '1' }), items)).toBeNull()
  })

  it('says what is left in plain words, and asks once before the PR or the review', () => {
    expect(unreadNote(0, 'pr')).toBeNull()
    expect(unreadNote(5, 'pr')).toBe('Read through 5 more before opening the pull request')
    expect(unreadNote(1, 'post')).toBe('Read through 1 more before posting your review')
    expect(unreadAsk(0, 'pr')).toBeNull()
    expect(unreadAsk(3, 'pr')).toEqual({ title: '3 items not read yet', action: 'Open it anyway' })
    expect(unreadAsk(1, 'post')).toEqual({ title: '1 item not read yet', action: 'Post anyway' })
  })

  it("puts what is left to read first in a built change's Next panel, with the way to the next one, and nowhere else", () => {
    const ready = nextView(status('6-ready-to-test'), { unread: 4 })
    expect(ready.notes[0]).toEqual({ text: 'Read through 4 more before opening the pull request', needs: true, act: { kind: 'read', label: 'Go to the next unread' } })
    expect(ready.primary).toMatchObject({ label: 'Open the pull request' })
    expect(nextView(status('6-ready-to-test'), { unread: 0 }).notes.some((n) => n.act?.kind === 'read')).toBe(false)
    expect(nextView(status('2-plan-ready'), { unread: 4 }).notes.some((n) => n.act?.kind === 'read')).toBe(false)
  })

  it("on a review, the findings come first; reading the rest is the step before posting, never a second way to go", () => {
    const review = (n: string) => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${n}.json`), 'utf8')) as TaskStatus
    const at = (n: string, findings: { comments: number; dropped: number; left: number; total: number } | null) => {
      const s = review(n)
      return reviewNextView(s, reviewView(s), { unread: 2, read: { read: 10, total: 12 }, findings })
    }
    // Findings to go: one action, and how far the reading is as a quiet line with no way to go from it.
    const going = at('2-ready-to-read', { comments: 0, dropped: 0, left: 6, total: 6 })
    expect(going).toMatchObject({ says: '6 findings to go through.', primary: { kind: 'tab', label: 'Go through findings', tab: 'decisions' } })
    expect(going.notes).toEqual([{ text: '10 of 12 read' }])
    expect(at('3-triage', { comments: 3, dropped: 2, left: 1, total: 6 }).says).toBe('Your review so far: 3 comments · 2 dropped · 1 to go.')
    // Every finding decided: what is left to read is the next action.
    expect(at('3-triage', { comments: 3, dropped: 3, left: 0, total: 6 }).primary).toEqual({ kind: 'read', label: 'Read the rest' })
    // Drafted: Read the rest until it is read, then Post review.
    expect(at('5-comments', null)).toMatchObject({ says: '3 comments drafted. Read the rest before you post: 2 left.', primary: { kind: 'read', label: 'Read the rest' },
      secondary: { kind: 'action', label: 'Post review (3)' } })
    const s = review('5-comments')
    expect(reviewNextView(s, reviewView(s), { unread: 0 }).primary?.label).toBe('Post review (3)')
    expect(at('1-reviewing', null).notes.some((x) => x.text.endsWith('read'))).toBe(false)
  })
})

describe('what changed since it was read', () => {
  const was = { words: 'Search finds notes', status: 'Proven', before: null, after: 'Matches show newest first',
    proof: [{ title: 'Search by title', result: 'passed' }, { title: 'Search by text', result: 'passed' }] }

  it('says each change in words: wording, status, before and after, and each piece of proof', () => {
    const now = { words: 'Search finds notes by title or text', status: 'Not proven', before: 'No search', after: 'Matches show newest first',
      proof: [{ title: 'Search by title', result: 'failed' }, { title: 'Empty search', result: 'not settled' }] }
    expect(whatChanged(was, now)).toEqual([
      'Reworded. It said “Search finds notes”',
      'Proven then, not proven now',
      'Says what it did before now',
      '“Search by title” passed then, failed now',
      'New proof: “Empty search”, not settled',
      'No longer shown by “Search by text”'
    ])
  })

  it('says nothing when what was seen was not kept, or nothing in words changed', () => {
    expect(whatChanged(undefined, was)).toEqual([])
    expect(whatChanged(was, { ...was })).toEqual([])
    expect(whatChanged(was, { ...was, proof: [was.proof[0], { ...was.proof[1], stale: true }] })).toEqual(['“Search by text” is out of date now'])
  })

  it('a later round that rewrites what is under a row says what it says now, and what it no longer says', () => {
    const rules = ['The results heading shows the typed words', 'Page 1 starts at offset 10']
    const then = { ...was, rules }
    expect(whatChanged(then, { ...was, rules: [rules[0], 'Page 1 starts at the newest match'] })).toEqual([
      'Now: Page 1 starts at the newest match',
      'No longer: Page 1 starts at offset 10'
    ])
    expect(whatChanged(then, { ...was, rules: [...rules] })).toEqual([])
    // A mark kept before Flow kept these words has nothing to compare: it says nothing rather than everything.
    expect(whatChanged(was, { ...was, rules })).toEqual([])
    const many = Array.from({ length: 6 }, (_, i) => `Rule ${i}`)
    expect(whatChanged({ ...was, rules: [] }, { ...was, rules: many })).toEqual([...many.slice(0, 4).map((r) => `Now: ${r}`), 'And 2 more under it'])
  })

  it('a row keeps the words of what is folded into it with its mark, and its read state follows them', () => {
    const c = { id: 'A1', text: 'Search finds notes', status: 'proven', scenarios: [] } as unknown as Parameters<typeof behaviourReadItem>[0]
    const a = behaviourReadItem(c, null, ['r1|rule|Page 1 starts at offset 10'], ['Page 1 starts at offset 10'])
    const b = behaviourReadItem(c, null, ['r1|rule|Page 1 starts at the newest match'], ['Page 1 starts at the newest match'])
    expect(a.seen?.rules).toEqual(['Page 1 starts at offset 10'])
    expect(a.hash).not.toBe(b.hash)
    expect(readState({ [a.key]: a.hash }, b, { [a.key]: a.seen! })).toBe('changed')
    expect(behaviourReadItem(c, null).seen).not.toHaveProperty('rules')
  })

  it('a row is changed only where there is something to say: marked before the words were kept, it is unread again', () => {
    const item: ReadItem = { key: 'b:A1', tab: 'behaviour', id: 'A1', title: 'Search', hash: 'new', seen: { ...was, words: 'Search finds notes by title' } }
    const marks = { 'b:A1': 'old' }
    expect(readState(marks, item, { 'b:A1': was })).toBe('changed')
    expect(readState(marks, item, {})).toBe('unread')
    // Different underneath only (a test's id, a scenario list): nothing the person would see, so still read.
    expect(readState(marks, { ...item, seen: was }, { 'b:A1': was })).toBe('read')
    // Without the words at all (an engine from before them, a code check), the hash decides.
    expect(readState(marks, item)).toBe('changed')
    expect(readState(marks, { key: 'b:A1', hash: 'new' }, {})).toBe('changed')
    const p = readProgress([item, { ...item, key: 'b:A2' }], { ...marks, 'b:A2': 'old' }, { 'b:A1': was })
    expect([p.read, p.changed, p.unread.length]).toEqual([0, 1, 2])
  })

  it('a decision says its new answer', () => {
    expect(whatChanged({ words: 'Page size?', answer: '10' }, { words: 'Page size?', answer: '20' })).toEqual(['The answer was “10”'])
  })

  it('a behaviour and a decision keep what they say with their mark', () => {
    const c = { id: 'A1', text: 'Search finds notes', status: 'proven', scenarios: [] } as unknown as Criterion
    expect(behaviourReadItem(c, null).seen).toMatchObject({ words: 'Search finds notes', status: 'Proven', proof: [] })
  })

  it('reads the engine’s answer, and one from before `seen` was kept', () => {
    expect(toMarkSet({ marks: { 'b:A1': 'aa', bad: 3 }, seen: { 'b:A1': { words: 'x' }, odd: 'no' } }))
      .toEqual({ marks: { 'b:A1': 'aa' }, seen: { 'b:A1': { words: 'x' } } })
    expect(toMarkSet({ marks: { 'b:A1': 'aa' } })).toEqual({ marks: { 'b:A1': 'aa' }, seen: {} })
  })
})

// Issue 29: a Behaviour row's proof is read with it (shared/evidence.ts withEvidenceReads).
describe('what is read with an item', () => {
  const proofRow = { key: 'e:A1', hash: 'bbbb0001', seen: { words: 'A member creates an order', proof: [{ title: 'Create an order', result: 'passed' }] } }
  const row: ReadItem = { key: 'b:A1', tab: 'behaviour', id: 'A1', title: 'A member creates an order', hash: 'aaaa0001', seen: { words: 'A member creates an order' }, also: [proofRow] }

  it('marks it read with the item, saying by what', () => {
    expect(linkedMarks(row, true, {}, {})).toEqual([
      { key: 'b:A1', hash: 'aaaa0001', seen: { words: 'A member creates an order' } },
      { key: 'e:A1', hash: 'bbbb0001', seen: { ...proofRow.seen, by: 'b:A1' } }
    ])
  })

  it('leaves proof the person already read as they left it', () => {
    expect(linkedMarks(row, true, { 'e:A1': 'bbbb0001' }, { 'e:A1': proofRow.seen }).map((c) => c.key)).toEqual(['b:A1'])
    // Changed since it was read: read again with the row.
    expect(linkedMarks(row, true, { 'e:A1': 'bbbb0000' }, null).map((c) => c.key)).toEqual(['b:A1', 'e:A1'])
  })

  it('takes off, with the item’s mark, only the marks it put there', () => {
    const by = { 'e:A1': { ...proofRow.seen, by: 'b:A1' } }
    expect(linkedMarks(row, false, { 'b:A1': 'aaaa0001', 'e:A1': 'bbbb0001' }, by)).toEqual([
      { key: 'b:A1', hash: null, seen: null },
      { key: 'e:A1', hash: null, seen: null }
    ])
    // Marked read on the Evidence tab by the person: it stays read.
    expect(linkedMarks(row, false, { 'b:A1': 'aaaa0001', 'e:A1': 'bbbb0001' }, { 'e:A1': proofRow.seen }).map((c) => c.key)).toEqual(['b:A1'])
    // With nothing read with it, an item's mark is its own.
    expect(linkedMarks({ ...row, also: undefined }, true, {}, {})).toHaveLength(1)
  })

  it('is still read when its mark was put there with another item', () => {
    const marks = { 'e:A1': 'bbbb0001' }
    expect(readState(marks, proofRow, { 'e:A1': { ...proofRow.seen, by: 'b:A1' } })).toBe('read')
  })
})
