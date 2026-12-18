import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourReadItem, carryMarks, contentHash, decisionReadItem, decisionReadItems, linkedMarks, markOf, meaningAsks, meaningPair, nextUnread, progressLine, readProgress, readState, slower, timing, toMarkSet, toMeaningAnswer, provenFoldLabel, unreadNote, whatChanged, type ReadItem, type ReadSeen } from '@shared/readmarks'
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

  it('says what is not read yet quietly, never as something to do before the PR', () => {
    expect(unreadNote(0)).toBeNull()
    expect(unreadNote(5)).toBe('5 not read yet')
    expect(unreadNote(1)).toBe('1 not read yet')
  })

  it("says how much of the proven fold is read, only once the marks are known", () => {
    expect(provenFoldLabel(17, true, 14)).toBe('17 more, proven · 14 unread')
    expect(provenFoldLabel(17, true, 0)).toBe('17 more, proven, all read')
    expect(provenFoldLabel(20, false, 14)).toBe('All 20 proven · 14 unread')
    expect(provenFoldLabel(20, false, 0)).toBe('All 20 proven, all read')
    expect(provenFoldLabel(20, false, null)).toBe('All 20 proven')
    expect(provenFoldLabel(3, true, null)).toBe('3 more, proven')
  })

  it("says what is left to read in a built change's Next panel as a quiet last line, with the way to the next one, and nowhere else", () => {
    const ready = nextView(status('6-ready-to-test'), { unread: 4 })
    const line = ready.notes.find((n) => n.act?.kind === 'read')
    expect(line).toEqual({ text: '4 not read yet', act: { kind: 'read', label: 'Next unread' } })
    expect(ready.notes.at(-1)).toBe(line)
    // Never a needs-you note, and never what the panel's state or its next action is.
    expect(ready.notes.some((n) => n.needs && /read/.test(n.text))).toBe(false)
    expect(ready.state).toBe(nextView(status('6-ready-to-test'), { unread: 0 }).state)
    expect(ready.primary).toMatchObject({ label: 'Open the pull request' })
    expect(nextView(status('6-ready-to-test'), { unread: 0 }).notes.some((n) => n.act?.kind === 'read')).toBe(false)
    expect(nextView(status('2-plan-ready'), { unread: 4 }).notes.some((n) => n.act?.kind === 'read')).toBe(false)
  })

  it("on a review, the findings come first; reading is a quiet line, never a step before posting", () => {
    const review = (n: string) => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${n}.json`), 'utf8')) as TaskStatus
    const at = (n: string, findings: { comments: number; dropped: number; left: number; total: number } | null) => {
      const s = review(n)
      return reviewNextView(s, reviewView(s), { read: { read: 10, total: 12 }, findings })
    }
    // Findings to go: one action, and how far the reading is as a quiet line with the way to the next unread.
    const going = at('2-ready-to-read', { comments: 0, dropped: 0, left: 6, total: 6 })
    expect(going).toMatchObject({ says: '6 findings to go through.', primary: { kind: 'tab', label: 'Go through findings', tab: 'decisions' } })
    expect(going.notes).toEqual([{ text: '10 of 12 read', act: { kind: 'read', label: 'Next unread' } }])
    expect(at('3-triage', { comments: 3, dropped: 2, left: 1, total: 6 }).says).toBe('Your review so far: 3 comments · 2 dropped · 1 to go.')
    // Every finding decided: reading is not the next action.
    expect(at('3-triage', { comments: 3, dropped: 3, left: 0, total: 6 }).primary).toBeNull()
    // Drafted, with some unread: the drafts to look at are the next action all the same.
    expect(at('5-comments', null)).toMatchObject({ says: '3 drafted comments to look at.', primary: { kind: 'tab', label: 'Read them', tab: 'comments' } })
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
      'New proof: “Empty search”, not settled'
    ])
  })

  it('says whether a decision is followed in words, never as its state name', () => {
    const d: ReadSeen = { words: 'Which theme?', answer: 'The system setting', followed: 'followed' }
    expect(whatChanged(d, { ...d, followed: 'not_followed' })).toEqual(['Now not followed in the code'])
    expect(whatChanged({ ...d, followed: 'not_followed' }, d)).toEqual(['Now followed in the code'])
    expect(whatChanged(d, { ...d, followed: 'stale' })).toEqual(['Not checked against the latest code yet'])
    expect(whatChanged(d, { ...d, followed: 'unseen' })).toEqual([])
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
      .toEqual({ marks: { 'b:A1': 'aa' }, seen: { 'b:A1': { words: 'x' } }, meaning: {} })
    expect(toMarkSet({ marks: { 'b:A1': 'aa' } })).toEqual({ marks: { 'b:A1': 'aa' }, seen: {}, meaning: {} })
  })
})

describe('changed only in meaning or result (design.md section 28)', () => {
  const was: ReadSeen = { words: 'A shopper tries to create a coupon code takes 0.3 s', status: 'Proven', before: null, after: 'The refusal comes back at once',
    proof: [{ title: 'A shopper can still list coupons but can’t edit them', result: 'passed' }] }
  const item = (seen: ReadSeen): ReadItem => ({ key: 'b:A1', tab: 'behaviour', id: 'A1', title: seen.words ?? '', hash: 'new', seen })
  const marks = { 'b:A1': 'old' }

  it('takes a time out of the words, and says it in seconds', () => {
    expect(timing('A shopper tries to create a coupon takes 0.1 s')).toEqual({ text: 'A shopper tries to create a coupon', secs: 0.1 })
    expect(timing('Open the coupon list: 1.4 s')).toEqual({ text: 'Open the coupon list', secs: 1.4 })
    expect(timing('Open the coupon list (not timed)')).toEqual({ text: 'Open the coupon list', secs: null })
    expect(timing('Save the order takes 800 ms.')).toEqual({ text: 'Save the order.', secs: 0.8 })
    // The engine writes an untimed step as 0.0 s.
    expect(timing('Open the list: 0.0 s')).toEqual({ text: 'Open the list', secs: null })
    expect(timing('Orders show newest first')).toEqual({ text: 'Orders show newest first', secs: null })
  })

  it('a time counts only when it gets meaningfully slower: past a second, or more than twice as long above half a second', () => {
    expect(slower(0.3, 0.1)).toBe(false)
    expect(slower(0.1, 0.3)).toBe(false)
    expect(slower(0.3, 0.6)).toBe(false)
    expect(slower(0.3, 0.7)).toBe(true)
    expect(slower(0.8, 1.1)).toBe(true)
    expect(slower(2, 3.5)).toBe(false)
    expect(slower(2, 4.5)).toBe(true)
    expect(slower(null, 3)).toBe(false)
    expect(slower(3, null)).toBe(false)
  })

  it('a step timed again, faster or a little slower, stays read; one that got slow says so', () => {
    const faster = { ...was, words: 'A shopper tries to create a coupon code takes 0.1 s' }
    expect(whatChanged(was, faster)).toEqual([])
    expect(readState(marks, item(faster), { 'b:A1': was })).toBe('read')
    expect(readState(marks, item({ ...was, words: 'A shopper tries to create a coupon code (not timed)' }), { 'b:A1': was })).toBe('read')
    const slow = { ...was, words: 'A shopper tries to create a coupon code takes 2.4 s' }
    expect(whatChanged(was, slow)).toEqual(['Slower: 2.4 s now, 0.3 s then'])
    expect(readState(marks, item(slow), { 'b:A1': was })).toBe('changed')
    // In what is folded into a row too, matched by its words.
    expect(whatChanged({ ...was, folded: ['Open the coupon list: 0.2 s'] }, { ...was, folded: ['Open the coupon list: 1.5 s'] }))
      .toEqual(['Slower: “Open the coupon list” 1.5 s now, 0.2 s then'])
    expect(whatChanged({ ...was, folded: ['Open the coupon list: 0.2 s'] }, { ...was, folded: ['Open the coupon list: 0.4 s'] })).toEqual([])
  })

  it('proof says only what changed in its results: a passing test swapped for another passing one says nothing', () => {
    const swapped = { ...was, proof: [{ title: 'A shopper’s coupon is refused with the no-permission message', result: 'passed' }] }
    expect(whatChanged(was, swapped)).toEqual([])
    expect(readState(marks, item(swapped), { 'b:A1': was })).toBe('read')
    expect(whatChanged(was, { ...was, proof: [{ title: 'Refused with a message', result: 'failed' }] })).toEqual(['New proof: “Refused with a message”, failed'])
    expect(whatChanged(was, { ...was, proof: [{ title: 'Refused with a message', result: 'passed', stale: true }] })).toEqual(['“Refused with a message” is out of date now'])
    expect(whatChanged(was, { ...was, proof: [{ ...was.proof![0], result: 'failed' }] })).toEqual(['“A shopper can still list coupons but can’t edit them” passed then, failed now'])
    expect(whatChanged(was, { ...was, proof: [] })).toEqual(['No proof shows it any more'])
    expect(whatChanged({ ...was, proof: [] }, was)).toEqual(['New proof: “A shopper can still list coupons but can’t edit them”, passed'])
    // A failing test gone, another passing in its place: its result changed.
    expect(whatChanged({ ...was, proof: [{ title: 'Old check', result: 'failed' }] }, was))
      .toEqual(['No longer shown by “Old check”, which failed'])
  })

  it('reworded words ask the meaning check once per wording; same meaning stays read, a change says its phrase', () => {
    const reworded = { ...was, words: 'A shopper tries to create a coupon takes 0.1 s', after: 'The request is refused straight away' }
    const pair = meaningPair(was, reworded)!
    expect(pair.key).toMatch(/^[0-9a-f]{16}$/)
    // Timings are not the check's: they are taken out of what it reads.
    expect(pair.was).toEqual({ words: 'A shopper tries to create a coupon code', after: 'The refusal comes back at once' })
    expect(pair.now).toEqual({ words: 'A shopper tries to create a coupon', after: 'The request is refused straight away' })
    expect(meaningPair(was, { ...was, words: 'A shopper tries to create a coupon code takes 0.2 s' })).toBeNull()
    // No verdict yet: today's lines, word by word.
    expect(whatChanged(was, reworded)).toEqual(['Reworded. It said “A shopper tries to create a coupon code takes 0.3 s”', 'After was “The refusal comes back at once”'])
    expect(meaningAsks([item(reworded)], marks, { 'b:A1': was }, {})).toEqual([{ ...pair, kind: 'behaviour' }])
    // The same meaning: read, and not asked again.
    const same = { [pair.key]: { same: true } }
    expect(whatChanged(was, reworded, same)).toEqual([])
    expect(readState(marks, item(reworded), { 'b:A1': was }, same)).toBe('read')
    expect(meaningAsks([item(reworded)], marks, { 'b:A1': was }, same)).toEqual([])
    // A different meaning: its one phrase, with what else changed in its result.
    const differs = { [pair.key]: { same: false, change: 'Now refuses a coupon over 50% off' } }
    expect(whatChanged(was, { ...reworded, status: 'Fails' }, differs)).toEqual(['Now refuses a coupon over 50% off', 'Proven then, fails now'])
    expect(whatChanged(was, reworded, differs)).toEqual(['Now refuses a coupon over 50% off'])
    expect(readState(marks, item(reworded), { 'b:A1': was }, differs)).toBe('changed')
    // A check that failed: word by word, as without one; and it is not asked again this round.
    const failed = { [pair.key]: { failed: true } }
    expect(whatChanged(was, reworded, failed)).toHaveLength(2)
    expect(meaningAsks([item(reworded)], marks, { 'b:A1': was }, failed)).toEqual([])
  })

  it('holds "Reworded. It said …" until the verdict comes: a row only reworded stays read meanwhile', () => {
    const reworded = { ...was, words: 'A shopper tries to create a coupon' }
    // Asked, not answered yet: nothing to say yet, and the row stays read.
    expect(whatChanged(was, reworded, {})).toEqual([])
    expect(readState(marks, item(reworded), { 'b:A1': was }, {})).toBe('read')
    // Its result still says itself at once: only words wait.
    expect(whatChanged(was, { ...reworded, status: 'Fails' }, {})).toEqual(['Proven then, fails now'])
  })

  it('reopens a row for its status only when what it rests on changed, never for coming back from out of date', () => {
    expect(whatChanged({ ...was, status: 'Proven' }, { ...was, status: 'Out of date' })).toEqual(['Proven then, out of date now'])
    expect(whatChanged({ ...was, status: 'Out of date' }, { ...was, status: 'Proven' })).toEqual([])
  })

  it('compares a diagram or a contract by its normalised text, never a bare hash with a normalised one', () => {
    expect(whatChanged({ ...was, diagram: 'aa' }, { ...was, diagram: 'n:bb' })).toEqual([])
    expect(whatChanged({ ...was, contract: 'n:aa' }, { ...was, contract: 'n:bb' })).toEqual(['Its request or response changed'])
    expect(whatChanged({ ...was, diagram: 'n:aa' }, { ...was, diagram: 'n:aa' })).toEqual([])
  })

  it('rows read as they are, marked before the words were kept, or never read, are not asked about', () => {
    const reworded = { ...was, words: 'A shopper tries to create a coupon' }
    expect(meaningAsks([{ ...item(reworded), hash: 'old' }], marks, { 'b:A1': was }, {})).toEqual([])
    expect(meaningAsks([item(reworded)], marks, {}, {})).toEqual([])
    expect(meaningAsks([item(reworded)], {}, { 'b:A1': was }, {})).toEqual([])
    // Two rows with the same words then and now are one question.
    expect(meaningAsks([item(reworded), { ...item(reworded), key: 'd:A1', tab: 'decisions' }], { ...marks, 'd:A1': 'old' }, { 'b:A1': was, 'd:A1': was }, {})).toHaveLength(1)
  })

  it('every tab’s words go to the check: a decision’s answer and why, How it’s built’s lines', () => {
    const d = { words: 'How long does a link last?', answer: '1 day', why: 'Short is safer' }
    const pair = meaningPair(d, { ...d, why: 'Shorter is safer' })!
    expect(pair.now).toEqual({ words: 'How long does a link last?', answer: '1 day', why: 'Shorter is safer' })
    expect(whatChanged(d, { ...d, why: 'Shorter is safer' }, { [pair.key]: { same: true } })).toEqual([])
    const built = { words: 'GET /api/orders/{id}', does: 'Returns the order', rules: ['Orders keep their total'] }
    const b2 = { ...built, does: 'Answers with the order', rules: ['Every order keeps its total'] }
    const bp = meaningPair(built, b2)!
    expect(whatChanged(built, b2)).toEqual(['What it does was “Returns the order”', 'Now: Every order keeps its total', 'No longer: Orders keep their total'])
    expect(whatChanged(built, b2, { [bp.key]: { same: true } })).toEqual([])
    // A diagram or a contract is not words: it says it changed whatever the check said.
    expect(whatChanged({ ...built, diagram: 'aa' }, { ...b2, diagram: 'bb' }, { [bp.key]: { same: true } })).toEqual(['The diagram changed'])
  })

  it('reads the engine’s verdicts, leaving out what is not one', () => {
    expect(toMarkSet({ marks: {}, seen: {}, meaning: { a1: { same: true, at: 1 }, b2: { same: false, change: ' Now refuses ' }, c3: { same: false }, d4: { failed: true }, e5: 'x' } }).meaning)
      .toEqual({ a1: { same: true }, b2: { same: false, change: 'Now refuses' }, d4: { failed: true } })
    expect(toMeaningAnswer({ meaning: { a1: { same: true } }, pending: ['b2', 3] })).toEqual({ meaning: { a1: { same: true } }, pending: ['b2'] })
    expect(toMeaningAnswer(null)).toEqual({ meaning: {}, pending: [] })
  })
})

// 2026-12-18: the Evidence tab joined Behaviour. A behaviour's row has one mark, covering the row and its proof; the
// mark its Evidence row had (`e:<id>`) carries over (shared/readmarks.ts markOf), so nobody's cards come back unread.
describe('one mark per row, carried over from the Evidence tab', () => {
  const r = record({
    behaviours: [{ id: 'A1', statement: 'Export writes one row per member', refs: [], evidence: ['E1'], decisions: [], scenarios: ['T1'], before: null, after: null } as never],
    evidence: [{ id: 'E1', kind: 'scenario', title: 'T1', proves: ['A1'], result: 'holds', fresh: true } as never]
  })
  // The row as Behaviour reads it now, with the mark its Evidence row had and the hash that row had when read.
  const row = (rec: CardRecord = r): ReadItem => ({ ...behaviourReadItem(criterion(), rec), was: { key: 'e:A1', hash: 'bbbb0001' } })

  it('keeps a row read on both tabs read: its own mark decides', () => {
    const it0 = row()
    const marks = { 'b:A1': it0.hash, 'e:A1': 'bbbb0001' }
    expect(readState(marks, it0)).toBe('read')
    expect(carryMarks([it0], marks)).toEqual([])
  })

  it('reads a row read only on Evidence as read, and keeps that as its own mark', () => {
    // Evidence showed the same claim and every piece of proof the row shows now: it was read.
    const it0 = row()
    const marks = { 'e:A1': 'bbbb0001' }
    expect(markOf(marks, it0)).toBe(it0.hash)
    expect(readState(marks, it0)).toBe('read')
    expect(readProgress([it0], marks).read).toBe(1)
    expect(carryMarks([it0], marks)).toEqual([{ key: 'b:A1', hash: it0.hash, seen: it0.seen }])
    // Its Evidence row changed after it was read there (unread on that tab already): it does not carry, so it is unread.
    expect(readState({ 'e:A1': 'bbbb0000' }, it0)).toBe('unread')
    expect(carryMarks([it0], { 'e:A1': 'bbbb0000' })).toEqual([])
  })

  it('keeps a row read only on Behaviour as its mark says', () => {
    const it0 = row()
    expect(readState({ 'b:A1': it0.hash }, it0)).toBe('read')
    expect(readState({ 'b:A1': 'aaaa0000' }, it0)).toBe('changed')
    expect(carryMarks([it0], { 'b:A1': it0.hash })).toEqual([])
  })

  it('un-reads a row when its proof changes after the mark carried over', () => {
    const it0 = row()
    const marks: Record<string, string> = { 'e:A1': 'bbbb0001' }
    for (const c of carryMarks([it0], marks)) marks[c.key] = c.hash!
    const seen = { 'b:A1': it0.seen! }
    expect(readState(marks, it0, seen)).toBe('read')
    // The test fails now: the row's hash changes (and so would its Evidence row's, which nothing marks any more).
    const failing = record({ ...r, evidence: [{ ...r.evidence[0], result: 'fails' }] })
    const after = { ...row(failing), was: { key: 'e:A1', hash: 'bbbb0002' } }
    expect(readState(marks, after, seen)).toBe('changed')
    // Even with the old Evidence mark still matching, the row's own mark decides once it has one.
    expect(readState(marks, { ...after, was: { key: 'e:A1', hash: 'bbbb0001' } }, seen)).toBe('changed')
  })

  it('covers the proof shown under its facets, and a row marked before that joined its hash stays read', () => {
    const facet = { id: 'E2', kind: 'scenario', title: 'T2', proves: ['F1'], result: 'holds', fresh: true } as never
    const plain = behaviourReadItem(criterion(), r)
    const withFacet = behaviourReadItem(criterion(), r, [], [], [facet])
    expect(withFacet.hash).not.toBe(plain.hash)
    expect(withFacet.legacy).toBe(plain.hash)
    expect(plain.legacy).toBeUndefined()
    expect(withFacet.seen?.proof?.map((p) => p.title)).toEqual(['T1', 'T2'])
    // Marked before (the old hash), with its Evidence row (which held the facet's proof) still as read: read.
    const it0 = { ...withFacet, was: { key: 'e:A1', hash: 'bbbb0001' } }
    expect(readState({ 'b:A1': plain.hash, 'e:A1': 'bbbb0001' }, it0)).toBe('read')
    expect(carryMarks([it0], { 'b:A1': plain.hash, 'e:A1': 'bbbb0001' })).toEqual([{ key: 'b:A1', hash: withFacet.hash, seen: withFacet.seen }])
    // The facet's proof changed since: its Evidence mark no longer matches, so the row is changed.
    expect(readState({ 'b:A1': plain.hash, 'e:A1': 'bbbb0000' }, it0)).toBe('changed')
  })

  it('takes the carried mark off with the row’s own, so a row the person unmarks stays unread', () => {
    const it0 = row()
    expect(linkedMarks(it0, true, {})).toEqual([{ key: 'b:A1', hash: it0.hash, seen: it0.seen }])
    expect(linkedMarks(it0, false, { 'b:A1': it0.hash, 'e:A1': 'bbbb0001' })).toEqual([
      { key: 'b:A1', hash: null, seen: null },
      { key: 'e:A1', hash: null, seen: null }
    ])
    expect(linkedMarks(it0, false, { 'b:A1': it0.hash })).toEqual([{ key: 'b:A1', hash: null, seen: null }])
    expect(readState({}, it0)).toBe('unread')
    // An item with nothing carried over has its own mark only.
    expect(linkedMarks({ ...it0, was: undefined }, false, { 'b:A1': it0.hash, 'e:A1': 'bbbb0001' })).toHaveLength(1)
  })
})
