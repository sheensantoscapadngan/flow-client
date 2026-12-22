// A review card's Findings (design.md section 32, shared/findings.ts): one row per problem, in the order they are read,
// each your comment or dropped, nothing by default; the person's own findings among them; the tally the page says.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChangeChoice } from '../../src/shared/behaviour'
import { byRound, carriedLine, changedLine, clearDefects, findingSections, findingsModel, hasRounds, laterFindings, likelihoodWord, matchChoice, openRound, ownFindingOf, picturesRemovable, rowOrder, scenarioParts, sectionOf, stepsToReach, suggestComment, tallyLine, withoutPicture } from '../../src/shared/findings'
import { DemoLater, LATER_KEY } from '../../src/main/fixtures-later'
import { READER_WORDS, withReaderWords } from '../../src/main/fixtures-words'
import { reviewView } from '../../src/shared/review'
import { runGate, unconfirmed } from '../../src/shared/rungate'
import type { DiscussPoint, Finding, RoundFinding, TaskStatus, TriageDecision } from '../../src/shared/types'

const snap = (n: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'review', 'status', `${n}.json`), 'utf8'))

const choice = (id: string, title: string, more: Partial<ChangeChoice> = {}): ChangeChoice => ({
  id, kind: id.startsWith('raise') ? 'raise' : 'risk', ask: '', question: '', title, detail: null, options: ['Comment on it', 'Drop it'], md: title, stake: false, ...more
})

describe('the Findings list', () => {
  const v = reviewView(snap('3-triage'))
  const ids = (rows: { key: string }[]) => rows.map((r) => r.key.split('@')[0])

  it('has one row per finding, by severity then likelihood, with the tidy-ups folded at the end', () => {
    const m = findingsModel({ v })
    expect(ids(m.rows)).toEqual(['BUG-1', 'CDX-1', 'IMP-1', 'SEC-1', 'ROB-1', 'UX-1'])
    expect(ids(m.tidy)).toEqual(['CON-1', 'QUA-1'])
    expect(m.rows.map((r) => likelihoodWord(r.likelihood))).toEqual(['Likely', 'Likely', 'Likely', 'Uncommon', 'Unlikely', null])
  })

  it('decides nothing by default: only what the person decided shows as decided', () => {
    const m = findingsModel({ v })
    const bug = m.rows.find((r) => r.key.startsWith('BUG-1'))!
    expect(bug).toMatchObject({ state: 'comment', comment: { text: 'Raise it: the dashboard is the first page new accounts see.', drafted: false, posted: false } })
    expect(m.rows.filter((r) => r.state === 'open')).toHaveLength(5)
    expect(m.tally).toEqual({ comments: 1, dropped: 0, left: 7, total: 8 })
  })

  it('puts the failing test under the finding it shows, in plain words', () => {
    const sec = findingsModel({ v }).rows.find((r) => r.key.startsWith('SEC-1'))!
    expect(sec.scenarios).toHaveLength(1)
    expect(scenarioParts(sec.scenarios[0])).toEqual({ name: 'A name with markup shows as text in the report title',
      expected: 'The title reads <b>Ann</b>\'s report.', got: 'The title shows Ann\'s report in bold.' })
    expect(scenarioParts({ id: 'T4', key: 'k', name: '', did: '', expected: '', actual: '', note: 'Timed out.' })).toEqual({ name: 'A test', expected: '', got: 'Timed out.' })
  })

  it('the walkthrough\'s risks and points go under the finding they restate, else stand as rows of their own', () => {
    const m = findingsModel({ v, choices: [
      choice('raise:1', 'An empty list shows NaN', { ref: 'calc.js:3', detail: 'Ask for a guard before dividing.' }),
      choice('risk:1', 'Rounding changed from half up to half even for averages on reports'),
      choice('raise:2', 'The changelog does not mention it')
    ] })
    expect([...m.folded]).toEqual(['raise:1', 'risk:1'])
    expect(m.rows.find((r) => r.key.startsWith('BUG-1'))!.points.map((p) => p.id)).toEqual(['raise:1'])
    expect(m.rows.find((r) => r.key.startsWith('CDX-1'))!.points.map((p) => p.id)).toEqual(['risk:1'])
    const alone = m.rows.find((r) => r.key === 'raise:2')!
    expect(alone).toMatchObject({ source: 'point', state: 'open', severity: null })
    expect(m.tally.total).toBe(9)
  })

  it('matches a point by the code it names, else only by enough words that no other finding shares as well', () => {
    const f = (id: string, title: string, file: string | null = null, line: number | null = null) => ({ id, key: `${id}@x`, title, file, line }) as Finding
    const found = [f('A', 'Session token is logged on sign in', 'auth/session.ts', 40), f('B', 'Export drops rows with a null owner', 'export.ts', 12)]
    expect(matchChoice({ title: 'x', detail: null, ref: 'src/auth/session.ts:42' }, [{ ...found[0], file: 'src/auth/session.ts' }, found[1]])?.id).toBe('A')
    expect(matchChoice({ title: 'x', detail: null, ref: 'export.ts:30' }, found)).toBeNull()
    expect(matchChoice({ title: 'Rows with a null owner are dropped from the export', detail: null }, found)?.id).toBe('B')
    expect(matchChoice({ title: 'The export is slow', detail: null }, found)).toBeNull()
  })

  it('a finding of your own joins the list as Yours, newest first, already your comment', () => {
    const own = (id: string, note: string): DiscussPoint => ({ id, decision: 'comment', status: 'recorded', note, summary: note.split('. ')[0], source: 'own' } as DiscussPoint)
    const m = findingsModel({ v, points: [own('D1', 'The page title is cut off. It ends in an ellipsis.'), own('D2', 'The total has no currency')] })
    expect(m.rows.slice(0, 2).map((r) => [r.key, r.source, r.state, r.title])).toEqual([
      ['own:D2', 'own', 'comment', 'The total has no currency'],
      ['own:D1', 'own', 'comment', 'The page title is cut off']
    ])
    expect(m.rows[1].comment?.text).toBe('The page title is cut off. It ends in an ellipsis.')
    // Counted as decided, never as left to go.
    expect(m.tally).toEqual({ comments: 3, dropped: 0, left: 7, total: 10 })
  })

  it('suggests a comment in the reviewer\'s voice: what goes wrong, then what to ask', () => {
    const bug = v.findings.get(v.groups.judgment[0])!
    expect(suggestComment(bug)).toBe('average divides the sum by xs.length, which is 0 for an empty list, so the dashboard shows NaN. Suggested fix: return 0 (or null, and show a dash) before dividing when the list is empty.')
    expect(suggestComment(bug, [{ kind: 'raise', detail: 'could it show a dash instead?' }])).toMatch(/NaN\. Could it show a dash instead\?$/)
  })

  it('offers the clear defects not decided yet for Comment on all', () => {
    expect(ids(clearDefects(findingsModel({ v })))).toEqual(['IMP-1', 'SEC-1', 'ROB-1'])
  })

  it('orders by severity, then likelihood, then impact', () => {
    const r = (severity: string | null, likelihood: string | null, impact?: string) => ({ severity, likelihood, finding: impact ? { impact } as Finding : null })
    const rows = [r('low', 'everyday'), r('high', 'contrived'), r('high', 'everyday', 'minor'), r('high', 'everyday', 'serious'), r(null, null)]
    expect(rows.sort(rowOrder)).toEqual([r('high', 'everyday', 'serious'), r('high', 'everyday', 'minor'), r('high', 'contrived'), r('low', 'everyday'), r(null, null)])
  })
})

describe('the Findings sections', () => {
  const v = reviewView(snap('3-triage'))
  const ids = (rows: { key: string }[]) => rows.map((r) => r.key.split('@')[0])
  const keyOf = (id: string) => [...v.findings.keys()].find((k) => k.startsWith(`${id}@`))!
  const decided = (more: Record<string, TriageDecision['decision']>) => ({
    ...v, decisions: new Map([...v.decisions, ...Object.entries(more).map(([id, decision]) => [keyOf(id), { id, key: keyOf(id), decision } as TriageDecision] as const)])
  })
  const own = (id: string, note: string): DiscussPoint => ({ id, decision: 'comment', status: 'recorded', note, summary: note, source: 'own' } as DiscussPoint)

  it('puts what still needs you first, in the order it is read, apart from what you commented on and what you dropped', () => {
    const m = findingsModel({ v: decided({ 'IMP-1': 'drop', 'ROB-1': 'drop' }), points: [own('D1', 'The total has no currency')] })
    const s = findingSections(m)
    expect(ids(s.needs)).toEqual(['CDX-1', 'SEC-1', 'UX-1'])
    expect(ids(s.comments)).toEqual(['own:D1', 'BUG-1'])
    expect(ids(s.dropped)).toEqual(['IMP-1', 'ROB-1'])
    // Every row is in one part; the tidy-ups are their own.
    expect(s.needs.length + s.comments.length + s.dropped.length).toBe(m.rows.length)
    expect(ids(m.tidy)).toEqual(['CON-1', 'QUA-1'])
  })

  it('a decision moves its row out of Needs you, and Undo moves it back', () => {
    expect(ids(findingSections(findingsModel({ v: decided({ 'CDX-1': 'comment' }) })).needs)).not.toContain('CDX-1')
    expect(ids(findingSections(findingsModel({ v: decided({ 'CDX-1': 'comment' }) })).comments)).toEqual(['BUG-1', 'CDX-1'])
    expect(ids(findingSections(findingsModel({ v })).needs)).toContain('CDX-1')
  })

  it('says which part a row is in, for a link that opens the row', () => {
    const m = findingsModel({ v: decided({ 'IMP-1': 'drop' }) })
    expect(sectionOf(m, keyOf('BUG-1'))).toBe('comments')
    expect(sectionOf(m, keyOf('IMP-1'))).toBe('dropped')
    expect(sectionOf(m, keyOf('CDX-1'))).toBe('needs')
    expect(sectionOf(m, keyOf('CON-1'))).toBe('tidy')
    expect(sectionOf(m, 'nothing@x')).toBeNull()
    expect(sectionOf(m, null)).toBeNull()
  })
})

describe('the tally', () => {
  it('says what your review holds so far, and nothing before anything is decided', () => {
    expect(tallyLine({ comments: 3, dropped: 2, left: 6, total: 11 })).toBe('Your review so far: 3 comments · 2 dropped · 6 to go')
    expect(tallyLine({ comments: 1, dropped: 0, left: 0, total: 1 })).toBe('Your review so far: 1 comment · all decided')
    expect(tallyLine({ comments: 0, dropped: 0, left: 6, total: 6 })).toBeNull()
  })
})

describe('Add a finding', () => {
  it('keeps the words, and takes the file and line when they are in it', () => {
    expect(ownFindingOf('  The total has no currency ')).toEqual({ text: 'The total has no currency' })
    expect(ownFindingOf('Off by one in src/calc.js:14 on the last page')).toEqual({ text: 'Off by one in src/calc.js:14 on the last page', file: 'src/calc.js', line: 14 })
    expect(ownFindingOf('Ratio 3:2 looks wrong')).toEqual({ text: 'Ratio 3:2 looks wrong' })
  })
})

describe('pictures on a finding of your own', () => {
  const point = { id: 'D2', decision: 'comment', source: 'own', note: 'The total stays grey.', pictures: [{ id: 'a', name: 'a.png' }, { id: 'b', name: 'b.png' }] }
  const status = {
    discuss: { points: [{ id: 'D1', decision: 'comment', note: 'Another.' }, point] },
    comments: { drafts: [{ n: 1, ids: ['D2'], file: null, line: null, body: 'The total stays grey.', posted: false, pictures: point.pictures }], posted: [] }
  } as unknown as Pick<TaskStatus, 'discuss' | 'comments'>

  it('go with the words when it is added', () => {
    expect(ownFindingOf('The total stays grey', ['a', 'b'])).toEqual({ text: 'The total stays grey', pictures: ['a', 'b'] })
    expect(ownFindingOf('The total stays grey', [])).toEqual({ text: 'The total stays grey' })
  })

  it('show on its row, from its point', () => {
    const m = findingsModel({ v: reviewView(snap('3-triage')), points: status.discuss!.points })
    expect(m.rows.find((r) => r.key === 'own:D2')?.point?.pictures?.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('can be removed until its comment is posted, and only from a finding of your own', () => {
    const row = (posted: boolean, source: 'own' | 'found' = 'own') => ({ source, point, comment: { text: '', drafted: true, posted } })
    expect(picturesRemovable(row(false))).toBe(true)
    expect(picturesRemovable(row(true))).toBe(false)
    expect(picturesRemovable(row(false, 'found'))).toBe(false)
  })

  it('one removed is off the finding and off its drafted comment at once, and removing it again changes nothing', () => {
    const once = withoutPicture(status, 'D2', 'a')
    expect(once.discuss!.points[1].pictures).toEqual([{ id: 'b', name: 'b.png' }])
    expect(once.comments!.drafts![0].pictures).toEqual([{ id: 'b', name: 'b.png' }])
    expect(once.discuss!.points[0]).toEqual(status.discuss!.points[0])
    expect(withoutPicture(once, 'D2', 'a')).toEqual(once)
    const none = withoutPicture(once, 'D2', 'b')
    expect('pictures' in none.discuss!.points[1]).toBe(false)
    expect('pictures' in none.comments!.drafts![0]).toBe(false)
  })
})

describe('findings across rounds (design.md section 31)', () => {
  // The first review is up (6-waiting); a case the person added afterwards fails (fixtures-later.ts).
  const later = () => new DemoLater()
  const status = (d = later()) => d.over('review-csv-import', snap('6-waiting'))

  it('a finding after your review is up is round 2’s, open at once, and the list says each round', () => {
    const v = reviewView(status())
    const m = findingsModel({ v })
    expect(v.stage).toBe('triage')
    expect(m.rows[0]).toMatchObject({ key: LATER_KEY, round: 2, state: 'open', source: 'found' })
    expect(m.rows[0].scenarios[0].name).toBe('A name with an emoji is imported')
    expect(m.tally.left).toBe(1)
    expect(hasRounds(m)).toBe(true)
    const needs = findingSections(m).needs
    expect(byRound(needs, true).map((g) => g.label)).toEqual(['Round 2 · 1 new'])
    expect(byRound(findingSections(m).comments, true).map((g) => g.label)).toEqual(['Round 1 · 3'])
    // One round only: no headings, the list as it always was.
    expect(byRound(needs, false)).toEqual([{ round: 1, label: null, rows: needs }])
  })

  it('decided as a comment, it waits for its draft, then is one more comment to post', () => {
    const d = later()
    d.decide('review-csv-import', LATER_KEY, 'comment', 'Please read the file as UTF-8.')
    let v = reviewView(status(d))
    expect(v.stage).toBe('comments')
    expect(v.toDraft).toEqual(['TEST-3'])
    d.draft('review-csv-import')
    v = reviewView(status(d))
    const row = findingsModel({ v }).rows.find((r) => r.key === LATER_KEY)!
    expect(row).toMatchObject({ state: 'comment', round: 2, draftId: 'TEST-3', comment: { drafted: true, posted: false } })
    expect(openRound(v)).toBe(2)
    d.post('review-csv-import')
    v = reviewView(status(d))
    expect(v.stage).toBe('waiting_on_author')
    expect(findingsModel({ v }).rows.find((r) => r.key === LATER_KEY)).toMatchObject({ round: 2, comment: { posted: true } })
  })

  it('leaves out what restates an earlier finding, and an earlier round’s finding no one decided', () => {
    const v = reviewView(status())
    v.findings.set(LATER_KEY, { ...v.findings.get(LATER_KEY)!, same_as: 'BUG-1@69097f' })
    expect(findingsModel({ v }).rows.some((r) => r.key === LATER_KEY)).toBe(false)
    const rf = (round: number, id: string, more: Partial<RoundFinding> = {}): RoundFinding =>
      ({ id, key: `round${round}:${id}@0`, title: id, file: null, line: null, round, raised: false, decision: null, ...more })
    expect(laterFindings([rf(1, 'A'), rf(1, 'B', { decision: 'drop' }), rf(2, 'C'), rf(2, 'D', { same_as: 'round1:B@0' })]).map((f) => f.id)).toEqual(['B', 'C'])
  })
})

describe('a finding decided in its own conversation', () => {
  it('says so on its decided row, for the review’s own findings and a round’s, and not once decided on the row', () => {
    const s = snap('3-triage')
    const bug = s.triage!.decisions.find((d) => d.key.startsWith('BUG-1'))!
    expect(findingsModel({ v: reviewView(s) }).rows.find((r) => r.key === bug.key)!.inConversation).toBeUndefined()
    bug.decided_in = 'thread'
    const m = findingsModel({ v: reviewView(s) })
    expect(m.rows.find((r) => r.key === bug.key)).toMatchObject({ state: 'comment', inConversation: true })
    expect(m.rows.filter((r) => r.key !== bug.key).some((r) => r.inConversation)).toBe(false)
  })
})

describe('your note on Comment on it or Drop it', () => {
  it('shows on the decided row, from the decision or a round’s finding, and only where the engine keeps notes', () => {
    const s = snap('3-triage')
    const bug = s.triage!.decisions.find((d) => d.key.startsWith('BUG-1'))!
    bug.said = '  Keep it as a question. '
    expect(reviewView(s).triage.notes).toBe(false)
    s.triage!.notes = true
    const v = reviewView(s)
    expect(v.triage.notes).toBe(true)
    const m = findingsModel({ v })
    expect(m.rows.find((r) => r.key === bug.key)).toMatchObject({ state: 'comment', said: 'Keep it as a question.', carried: null })
    expect(m.rows.filter((r) => r.key !== bug.key).every((r) => r.said === null)).toBe(true)
    const d = new DemoLater()
    d.decide('review-csv-import', LATER_KEY, 'drop', 'dropped in the app')
    d.decide('review-csv-import', LATER_KEY, 'drop', undefined, 'The import page already warns about this.')
    const row = findingsModel({ v: reviewView(d.over('review-csv-import', snap('6-waiting'))) }).rows.find((r) => r.key === LATER_KEY)!
    expect(row).toMatchObject({ state: 'drop', said: 'The import page already warns about this.' })
    d.decide('review-csv-import', LATER_KEY, 'drop', undefined, '')
    expect(findingsModel({ v: reviewView(d.over('review-csv-import', snap('6-waiting'))) }).rows.find((r) => r.key === LATER_KEY)!.said).toBeNull()
  })

  it('a finding restating one dropped earlier shows in Dropped with the drop’s note, unless the earlier one is still a row', () => {
    const s = snap('3-triage')
    const v = reviewView(s)
    const [first, second] = [...v.findings.values()]
    v.findings.set(second.key, { ...second, same_as: 'BUG-0@gone', carried: { decision: 'drop', source: 'review', said: 'the author already said it’s intended' } })
    let m = findingsModel({ v })
    const row = m.rows.find((r) => r.key === second.key)!
    expect(row).toMatchObject({ state: 'drop', carried: { said: 'the author already said it’s intended' } })
    expect(findingSections(m).dropped.map((r) => r.key)).toContain(second.key)
    expect(m.tally.left).toBe(findingsModel({ v: reviewView(s) }).tally.left - 1)
    // Still listed in its own words: the restated one is not shown twice.
    v.findings.set(second.key, { ...second, same_as: first.key, carried: { decision: 'drop', source: 'review' } })
    m = findingsModel({ v })
    expect(m.rows.some((r) => r.key === second.key)).toBe(false)
    // A comment that stands is never asked again, and never vanishes either: it shows under Comments, raised before.
    v.findings.set(second.key, { ...second, same_as: 'BUG-0@gone', carried: { decision: 'posted', source: 'review' } })
    m = findingsModel({ v })
    const raised = m.rows.find((r) => r.key === second.key)!
    expect(raised).toMatchObject({ state: 'comment', carried: { decision: 'posted' }, comment: { posted: true } })
    expect(findingSections(m).dropped.map((r) => r.key)).not.toContain(second.key)
    expect(m.tally.left).toBe(findingsModel({ v: reviewView(s) }).tally.left - 1)
    expect(carriedLine(raised.carried!)).toBe('Raised in round 1')
    // Still listed in its own words: shown once.
    v.findings.set(second.key, { ...second, same_as: first.key, carried: { decision: 'comment', source: 'review' } })
    expect(findingsModel({ v }).rows.some((r) => r.key === second.key)).toBe(false)
  })

  it('places a walkthrough choice where the engine placed it, under a finding or with a risk', () => {
    const v = reviewView(snap('3-triage'))
    const [first] = [...v.findings.values()]
    const choice = (id: string, kind: 'risk' | 'raise', title: string) => ({ id, kind, title, ask: '', question: `${kind}: ${title}`,
      detail: null, options: ['Comment on it', 'Drop it'] as [string, string], md: title, stake: true })
    const choices = [choice('risk:RK1', 'risk', 'Coupons stack at checkout'), choice('raise:RP1', 'raise', 'Coupons stack'),
      choice('raise:RP2', 'raise', 'Nothing like any finding')]
    const under = new Map([['risk:RK1', { finding: first.key }], ['raise:RP1', { choice: 'risk:RK1' }]])
    const m = findingsModel({ v, choices, under })
    expect(m.rows.find((r) => r.key === first.key)!.points.map((c) => c.id)).toEqual(['risk:RK1'])
    expect([...m.folded].sort()).toEqual(['raise:RP1', 'risk:RK1'])
    expect(m.rows.filter((r) => r.source === 'point').map((r) => r.key)).toEqual(['raise:RP2'])
  })

  it('a row says the faults that are the same problem, on a finding and on a choice of its own', () => {
    const v = reviewView(snap('3-triage'))
    const [first, second] = [...v.findings.values()]
    const fault = (id: string) => ({ id, kind: 'fault' as const, title: `Coupons stack, said again (${id})` })
    v.findings.set(first.key, { ...first, choices: [{ id: 'risk:RK1', kind: 'risk', title: 'Coupons stack at checkout' }, fault('fault:R1')] })
    const point = { id: 'raise:RP2', kind: 'raise' as const, title: 'Nothing like any finding', ask: '', question: 'Raise: Nothing like any finding',
      detail: null, options: ['Comment on it', 'Drop it'] as [string, string], md: 'x', stake: true }
    const m = findingsModel({ v, choices: [point], under: new Map(), covers: new Map([['raise:RP2', [fault('fault:R2')]]]) })
    const covers = (key: string) => m.rows.find((r) => r.key === key)!.covers?.map((c) => c.id)
    // A finding's risks and points are its `points`, already said in full on its row.
    expect(covers(first.key)).toEqual(['fault:R1'])
    expect(covers('raise:RP2')).toEqual(['fault:R2'])
    expect(covers(second.key)).toBeUndefined()
  })

  it('says where the drop was made, with the note or else the reason', () => {
    expect(carriedLine({ decision: 'drop', source: 'review', said: 'the author already said it’s intended' })).toBe('Dropped in round 1: The author already said it’s intended.')
    expect(carriedLine({ decision: 'drop', source: 'round1', reason: 'cleanup, not picked from the list' })).toBe('Dropped in round 2: Cleanup, not picked from the list.')
    expect(carriedLine({ decision: 'drop', said: 'Icons only.', reason: 'not picked' })).toBe('Dropped in round 1: Icons only.')
    expect(carriedLine({ decision: 'drop', source: 'round2' })).toBe('Dropped in round 3')
    expect(carriedLine({ decision: 'comment', source: 'round1', said: 'ask for a test' })).toBe('Raised in round 2: Ask for a test.')
    expect(carriedLine({ decision: 'ask', source: 'review' })).toBe('Asked in round 1')
  })
})

describe('a finding that reads on its own (confirm-findings, "Words a person reads")', () => {
  const base = reviewView(snap('3-triage'))
  const bug = base.findings.get('BUG-1@69097f')!
  const withWords = (f: Partial<Finding>) => findingsModel({ v: { ...base, findings: new Map([...base.findings, [bug.key, { ...bug, ...f }]]) } })
    .rows.find((r) => r.key === bug.key)!

  it('says who it hits and how often in plain words, and keeps the steps to reach it for Details', () => {
    const row = withWords({ who: 'Every new account, until its first order', trigger: 'Sign up, skip the sample orders, open the dashboard' })
    expect(row.who).toBe('Every new account, until its first order')
    expect(stepsToReach(row.finding)).toBe('Sign up, skip the sample orders, open the dashboard')
  })

  it('an older finding, with no plain who, shows its trigger or likelihood as before, and nothing more in Details', () => {
    const row = withWords({ trigger: 'Any account without orders' })
    expect(row.who).toBe('Any account without orders')
    expect(stepsToReach(row.finding)).toBeNull()
    expect(stepsToReach({ who: 'Every new account', trigger: 'Every new account' })).toBeNull()
    expect(withWords({}).who).toBe('any account without orders opens the dashboard')
  })

  it('the demo writes its findings that way: context and who in plain words, the fix plain before any code', () => {
    for (const [key, w] of Object.entries(READER_WORDS)) {
      expect(w.context, key).toMatch(/^[A-Z][^`]*\.$/)
      expect(w.who, key).not.toMatch(/`|^(?:Create|Open|Click|Run|Call|Set|Import|Turn)\b/)
      expect(w.failure_scenario ?? '', key).not.toMatch(/`/)
      expect(w.fix?.split(/(?<=\.)\s/)[0], key).not.toMatch(/`/)
    }
    const s = withReaderWords(snap('3-triage'))
    expect(s.findings!.open.find((f) => f.key === 'BUG-1@69097f')).toMatchObject(READER_WORDS['BUG-1@69097f'])
  })
})

// Confirmed findings are never hidden (design.md section 32): whatever starts or stops after the review that confirmed
// them, they stay listed and decidable; out of date is per finding, and said once.
describe('confirmed findings through a rerun, a stop and a push', () => {
  const base = snap('3-triage')
  const ids = (rows: { key: string }[]) => rows.map((r) => r.key.split('@')[0])
  const pushed = (changed: string[]): TaskStatus => ({ ...base, phase: 'reviewing',
    stages: (base.stages ?? []).map((st) => (st.name.startsWith('review-') ? { ...st, status: 'stale' } : st)),
    findings: { ...base.findings!, open: base.findings!.open.map((f) => (changed.includes(f.id) ? { ...f, changed: true } : f)) } })

  it('lists every confirmed finding while the reviews are of older code, in the same rows, still to decide', () => {
    const was = findingsModel({ v: reviewView(base) })
    const m = findingsModel({ v: reviewView(pushed([])) })
    expect(reviewView(pushed([])).stage).toBe('reviewing')
    expect(ids(m.rows)).toEqual(ids(was.rows))
    expect(ids(m.tidy)).toEqual(ids(was.tidy))
    expect(m.tally).toEqual(was.tally)
    expect(m.changed).toBe(0)
    expect(changedLine(m.changed)).toBeNull()
  })

  it('says once how many are about code that changed since, and reads those last among the rows to decide', () => {
    const m = findingsModel({ v: reviewView(pushed(['CDX-1', 'SEC-1', 'CON-1'])) })
    expect(m.changed).toBe(3)
    expect(changedLine(m.changed)).toBe('3 findings are about code that changed since Flow checked them. They are last in the list.')
    expect(changedLine(1)).toBe('1 finding is about code that changed since Flow checked it. It is last in the list.')
    expect(ids(m.rows)).toEqual(['BUG-1', 'IMP-1', 'ROB-1', 'UX-1', 'CDX-1', 'SEC-1'])
    expect(ids(m.tidy)).toEqual(['QUA-1', 'CON-1'])
    // No row says it for itself: the row is as any other, and can be decided.
    expect(m.rows.find((r) => r.key.startsWith('SEC-1'))).toMatchObject({ state: 'open', clear: true, finding: { changed: true } })
  })

  it('a decided finding about changed code is not counted: the note is about what is still to decide', () => {
    const m = findingsModel({ v: reviewView(pushed(['BUG-1'])) })
    expect(m.rows.find((r) => r.key.startsWith('BUG-1'))!.state).toBe('comment')
    expect(m.changed).toBe(0)
    expect(ids(m.rows)[0]).toBe('BUG-1')
  })

  it('a review running again keeps the listed findings under one slim line; with none confirmed the tab waits', () => {
    const running = { running: [{ lock: 'run', command: 'review', pid: 7 }], stages: [{ name: 'review-bugs', status: 'running' }] }
    expect(runGate({ ...base, ...running } as TaskStatus, 'review', 'decisions')).toMatchObject({ state: 'updating', again: 'review' })
    const raw = { ...base, ...running, findings: { open: [], unchecked: 3 } } as TaskStatus
    expect(runGate(raw, 'review', 'decisions').state).toBe('waiting')
    // The parts written at the run's end still wait for it.
    expect(runGate({ ...base, ...running } as TaskStatus, 'review', 'built').state).toBe('waiting')
  })

  it('candidates waiting for their check are a count, never rows; what a newer review no longer finds is listed apart', () => {
    const gone = { ...base.findings!.open.find((f) => f.id === 'UX-1')!, resolved: 'The usability review ran again on the newer code and no longer finds it.' }
    const s: TaskStatus = { ...base, findings: { ...base.findings!, open: base.findings!.open.filter((f) => f.id !== 'UX-1'), unchecked: 2, resolved: [gone] },
      triage: { ...base.triage!, groups: base.triage!.groups.map((g) => ({ ...g, keys: g.keys.filter((k) => !k.startsWith('UX-1')) })) } }
    const v = reviewView(s)
    const m = findingsModel({ v })
    expect(ids(m.rows)).not.toContain('UX-1')
    expect(m.rows).toHaveLength(5)
    expect(v.resolved.map((f) => [f.id, f.resolved])).toEqual([['UX-1', 'The usability review ran again on the newer code and no longer finds it.']])
    expect(unconfirmed(s)).toBe(true)
    expect(unconfirmed(base)).toBe(false)
  })
})
