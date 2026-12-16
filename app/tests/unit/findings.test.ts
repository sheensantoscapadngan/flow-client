// A review card's Findings (design.md section 32, shared/findings.ts): one row per problem, in the order they are read,
// each your comment or dropped, nothing by default; the person's own findings among them; the tally the page says.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChangeChoice } from '../../src/shared/behaviour'
import { byRound, clearDefects, findingSections, findingsModel, hasRounds, laterFindings, likelihoodWord, matchChoice, nextOpen, openRound, ownFindingOf, rowOrder, scenarioParts, sectionOf, suggestComment, tallyLine } from '../../src/shared/findings'
import { DemoLater, LATER_KEY } from '../../src/main/fixtures-later'
import { reviewView } from '../../src/shared/review'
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
    expect(scenarioParts({ id: 'T4', key: 'k', name: '', did: '', expected: '', actual: '', note: 'Timed out.' })).toEqual({ name: 'Test T4', expected: '', got: 'Timed out.' })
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

  it('goes on to the next one not decided once a row is decided, then the tidy-ups, then back to the top', () => {
    const m = findingsModel({ v })
    expect(nextOpen(m, keyOf('CDX-1'))?.key).toBe(keyOf('IMP-1'))
    expect(nextOpen(m, keyOf('UX-1'))?.key).toBe(keyOf('CON-1'))
    expect(nextOpen(m, keyOf('QUA-1'))?.key).toBe(keyOf('CDX-1'))
    const last = findingsModel({ v: decided({ 'CDX-1': 'comment', 'IMP-1': 'drop', 'SEC-1': 'comment', 'ROB-1': 'drop', 'UX-1': 'drop', 'CON-1': 'drop' }) })
    expect(nextOpen(last, keyOf('CON-1'))?.key).toBe(keyOf('QUA-1'))
    expect(nextOpen(last, keyOf('QUA-1'))).toBeNull()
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
    expect(nextOpen(m, 'x')?.key).toBe(LATER_KEY)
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
