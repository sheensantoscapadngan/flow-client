import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decidedHere, decideOutcome, findingsStopSays, fixesWaiting, fixNowOnList, fixHow, planAnswered, rowDraft, startFixesAfter, threadDecision, triageDecided } from '@shared/deciding'
import { nextView } from '@shared/stages'
import { buildLeft } from '@shared/findings'
import { pageOf } from '@shared/page'
import { settleStops } from '@shared/logic'
import type { Finding, TaskStatus } from '@shared/types'
import { allSettled, decideStatus, demoDecide, MORE_FINDINGS } from '../../src/main/fixtures-decide'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

/** The needs-you demo with its one serious finding and two more, each as `flow status` would show it. */
function stopped(): TaskStatus {
  const s = status('5-needs-you')
  s.findings!.open = [...s.findings!.open, ...MORE_FINDINGS]
  s.findings!.blocking = s.findings!.open.map((f) => f.key)
  s.needs_you = [{ code: 'high_findings', title: 'High', detail: '', keys: s.findings!.blocking, action: 'discuss' }]
  return s
}

describe('what a decision answered', () => {
  it('reads fixes due, and tells an older engine apart', () => {
    expect(decideOutcome({ id: 'D1', fixes_due: true })).toEqual({ fixesDue: true, older: false })
    expect(decideOutcome({ finding: 'A', fixes_due: false })).toEqual({ fixesDue: false, older: false })
    expect(decideOutcome({ id: 'D1', status: 'pending' })).toEqual({ fixesDue: false, older: true })
    expect(decideOutcome(undefined).older).toBe(true)
  })
  it('starts the fixes only when they are due, or at once on an engine whose Fix it decides nothing more', () => {
    expect(startFixesAfter({ fixesDue: true, older: false }, 'drop')).toBe(true)
    expect(startFixesAfter({ fixesDue: false, older: false }, 'fix')).toBe(false)
    expect(startFixesAfter({ fixesDue: false, older: true }, 'fix')).toBe(true)
    expect(startFixesAfter({ fixesDue: false, older: true }, 'drop')).toBe(false)
  })
})

describe('a decision shown at the click', () => {
  it('on a build card: a fix waits with its line, anything else is decided apart with what was chosen, and the stop counts it', () => {
    const s = stopped()
    const [a, b] = s.findings!.open.map((f) => f.key)
    const fixed = decidedHere(s, a, 'fix', 'round half up')
    expect(fixed.findings!.open.find((f) => f.key === a)).toMatchObject({ pending_fix: true, fix_note: 'round half up' })
    expect(fixed.findings!.blocking).not.toContain(a)
    const dropped = decidedHere(s, b, 'drop', 'not this change')
    expect(dropped.findings!.open.map((f) => f.key)).not.toContain(b)
    expect(dropped.findings!.decided).toEqual([expect.objectContaining({ key: b, decided: { choice: 'drop', reason: 'not this change' } })])
    expect(dropped.findings!.blocking).not.toContain(b)
    // Decided again: the newest choice, in the one place for it.
    const later = decidedHere(dropped, b, 'defer', 'after the release')
    expect(later.findings!.decided!.map((f) => [f.key, f.decided])).toEqual([[b, { choice: 'defer', reason: 'after the release' }]])
    const fixAfter = decidedHere(later, b, 'fix', '')
    expect(fixAfter.findings!.decided).toEqual([])
    expect(fixAfter.findings!.open.find((f) => f.key === b)).toMatchObject({ pending_fix: true })
    expect(fixAfter.findings!.open.find((f) => f.key === b)!.decided).toBeUndefined()
    // The card as it was is left alone: the overlay is a new value.
    expect(s.findings!.open.find((f) => f.key === a)!.pending_fix).toBeFalsy()
  })
  it('on a build card: a status that already shows the decision comes back as it is, so the click lets go of it', () => {
    const s = stopped()
    const [a, b] = s.findings!.open.map((f) => f.key)
    const shown = decidedHere(decidedHere(s, a, 'fix', ''), b, 'note', 'worth a look')
    expect(decidedHere(shown, a, 'fix', '')).toBe(shown)
    expect(decidedHere(shown, b, 'note', 'worth a look')).toBe(shown)
    expect(decidedHere(shown, b, 'note', 'another reason')).not.toBe(shown)
  })
  it('on a review card: decided, its note kept, and undecided again puts it back', () => {
    const s = { triage: { groups: [], decisions: [{ id: 'D1', key: 'BUG-1@a', decision: 'drop' }], started: true, complete: false, undecided: ['BUG-2@b'] },
      followup: { rounds: [], points: [], findings: [{ key: 'BUG-9@z', round: 2, decision: null }] } } as unknown as TaskStatus
    const v = triageDecided(s, [{ key: 'BUG-2@b', decision: 'comment', said: 'say it plainly' }, { key: 'BUG-9@z', decision: 'drop' }])
    expect(v.triage!.decisions).toContainEqual(expect.objectContaining({ key: 'BUG-2@b', decision: 'comment', said: 'say it plainly' }))
    expect(v.triage!.undecided).toEqual([])
    expect(v.followup!.findings![0].decision).toBe('drop')
    const back = triageDecided(v, [{ key: 'BUG-1@a', decision: 'undecided' }])
    expect(back.triage!.decisions.map((d) => d.key)).not.toContain('BUG-1@a')
    expect(back.triage!.undecided).toContain('BUG-1@a')
  })
  it('on a review card: a status that already shows the decisions comes back as it is, so the click lets go of it', () => {
    // As Flow keeps them: its own fields on each decision, and its own order of what is left to decide.
    const s = { triage: { groups: [], decisions: [{ id: 'BUG-1', key: 'BUG-1@a', decision: 'drop', note: 'n', reason: 'n', said: 'not ours' }],
      started: true, complete: false, undecided: ['BUG-3@c', 'BUG-2@b'] },
      followup: { rounds: [], points: [], findings: [{ key: 'BUG-9@z', round: 2, decision: 'comment' }] } } as unknown as TaskStatus
    const same = (items: Parameters<typeof triageDecided>[1]) => expect(triageDecided(s, items)).toBe(s)
    same([{ key: 'BUG-1@a', decision: 'drop' }])
    same([{ key: 'BUG-1@a', decision: 'drop', said: 'not ours' }])
    same([{ key: 'BUG-2@b', decision: 'undecided' }, { key: 'BUG-9@z', decision: 'comment' }])
    // What it does not show yet is laid.
    expect(triageDecided(s, [{ key: 'BUG-1@a', decision: 'drop', said: 'later' }]).triage!.decisions[0].said).toBe('later')
    expect(triageDecided(s, [{ key: 'BUG-1@a', decision: 'undecided' }]).triage!.undecided).toContain('BUG-1@a')
  })
})

describe('a finding decided in its own conversation', () => {
  // What bin/flow finding_decided says under the reply, once the thread agent's call recorded it.
  const said = (finding: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    ({ type: 'flow', event: 'recorded', chosen: 'Drop', entity: finding.key, review: false, fixes_due: false, finding: { decided_in: 'thread', ...finding }, ...more })

  it("is the request its row's button sends, laid on the row the same way, saying where it was decided", () => {
    const s = stopped()
    const [a, b] = s.findings!.open.map((f) => f.key)
    const d = threadDecision(said({ key: b, decision: 'drop', note: 'not this change' }))!
    // The row's Drop sends {key, decision, note} (views/Card.tsx decide): the same request.
    expect({ key: d.key, decision: d.decision, note: d.note }).toEqual({ key: b, decision: 'drop', note: 'not this change' })
    const click = decidedHere(s, b, 'drop', 'not this change')
    const here = decidedHere(s, d.key, d.decision, d.note, 'thread')
    expect(here.findings!.decided).toEqual([{ ...click.findings!.decided![0], decided_in: 'thread' }])
    expect(here.findings!.blocking).toEqual(click.findings!.blocking)
    expect(here.findings!.open).toEqual(click.findings!.open)
    // Decided again with the row's buttons: no longer said to be from the conversation.
    expect(decidedHere(here, b, 'note', 'worth a look').findings!.decided![0].decided_in).toBeUndefined()
    expect(decidedHere(here, b, 'fix', '').findings!.open.find((f) => f.key === b)!.decided_in).toBeUndefined()
    // A fix decided there waits as a click's does, and the fixes start when the engine says they are due.
    const fix = threadDecision(said({ key: a, decision: 'fix', note: '' }, { chosen: 'Fix it', fixes_due: true }))!
    expect(decidedHere(s, a, fix.decision, fix.note, 'thread').findings!.open.find((f) => f.key === a)).toMatchObject({ pending_fix: true, decided_in: 'thread' })
    expect(startFixesAfter(decideOutcome({ fixes_due: fix.fixesDue }), fix.decision)).toBe(true)
    expect(startFixesAfter(decideOutcome({ fixes_due: d.fixesDue }), d.decision)).toBe(false)
  })

  it("on a review card: Comment on it with the person's note, as the row's, for the review's own findings and a round's", () => {
    const s = { triage: { groups: [], decisions: [], started: true, complete: false, undecided: ['BUG-2@b'] },
      followup: { rounds: [], points: [], findings: [{ key: 'BUG-9@z', round: 2, decision: null }] } } as unknown as TaskStatus
    const d = threadDecision(said({ key: 'BUG-2@b', decision: 'comment', note: '', said: 'ask why the limit is 50' }, { review: true, chosen: 'Comment on it' }))!
    expect(d).toMatchObject({ review: true, decision: 'comment', said: 'ask why the limit is 50' })
    const v = triageDecided(s, [{ key: d.key, decision: 'comment', said: d.said, decided_in: 'thread' }])
    expect(v.triage!.decisions).toEqual([expect.objectContaining({ key: 'BUG-2@b', decision: 'comment', said: 'ask why the limit is 50', decided_in: 'thread' })])
    expect(v.triage!.undecided).toEqual([])
    const r = triageDecided(s, [{ key: 'BUG-9@z', decision: 'drop', decided_in: 'thread' }])
    expect(r.followup!.findings![0]).toMatchObject({ decision: 'drop', decided_in: 'thread' })
    // Decided again on the row: no longer from the conversation.
    expect(triageDecided(v, [{ key: 'BUG-2@b', decision: 'drop' }]).triage!.decisions[0].decided_in).toBeUndefined()
    expect(triageDecided(r, [{ key: 'BUG-9@z', decision: 'comment' }]).followup!.findings![0].decided_in).toBeUndefined()
  })

  it("reads only a finding's decision: never a plan answer's line, another kind's choice or another event", () => {
    expect(threadDecision({ type: 'flow', event: 'recorded', chosen: 'A download link', entity: 'plan:Q1', to_plan: true })).toBeNull()
    expect(threadDecision(said({ key: 'BUG-1@a', decision: 'fix', note: '' }, { review: true }))).toBeNull()
    expect(threadDecision(said({ key: 'BUG-1@a', decision: 'comment', note: '' }))).toBeNull()
    expect(threadDecision({ ...said({ key: 'BUG-1@a', decision: 'drop', note: '' }), event: 'result' })).toBeNull()
  })
})

describe('a plan review answer, shown at once', () => {
  const s = { plan: { review: { answers: { F1: { answer: 'keep', text: 'it is fine', at: '2026-12-01' } } } } } as unknown as TaskStatus
  it('lays the answer, or takes it back', () => {
    expect(planAnswered(s, 'F2', 'change', 'use a set').plan!.review!.answers!.F2).toEqual({ answer: 'change', text: 'use a set' })
    expect(planAnswered(s, 'F1', 'undo', '').plan!.review!.answers!.F1).toBeUndefined()
  })
  it('a status that already shows it comes back as it is, so the click lets go of it', () => {
    expect(planAnswered(s, 'F1', 'keep', 'it is fine')).toBe(s)
    expect(planAnswered(s, 'F2', 'undo', '')).toBe(s)
    expect(planAnswered(s, 'F1', 'keep', 'other words')).not.toBe(s)
  })
})

describe('how a fix will be made', () => {
  const f = (x: Partial<Finding>) => x as Finding
  it("shows the engine's choice, else the person's line on a waiting fix, else what the thread settled", () => {
    expect(fixHow(f({ fix_how: { text: 'guard it', from: 'thread' } }))).toEqual({ text: 'guard it', from: 'thread' })
    expect(fixHow(f({ pending_fix: true, fix_note: 'keep the flag' }))).toEqual({ text: 'keep the flag', from: 'you' })
    expect(fixHow(f({ agreed_fix: 'round half up' }))).toEqual({ text: 'round half up', from: 'thread' })
    expect(fixHow(f({ thread: true }))).toBeNull()
  })
})

describe('the serious findings stop', () => {
  it('counts what is left to decide, and once fixes wait says they start after and offers them now', () => {
    expect(findingsStopSays(3, 0)).toBe('3 serious findings need your decision.')
    expect(findingsStopSays(1, 2)).toBe('A serious finding needs your decision. Flow makes the 2 fixes you chose once it is decided.')
    const s = stopped()
    s.findings!.open[0] = { ...s.findings!.open[0], pending_fix: true }
    s.needs_you!.push({ code: 'fixes_pending', title: 'Fixes', detail: s.findings!.open[0].key, action: 'discuss' })
    // The fixes that wait are this stop's second button, not one more thing needing the person.
    expect(settleStops(s).needs_you!.map((n) => n.code)).toEqual(['high_findings'])
    const v = nextView(settleStops(s))
    expect(v.says).toBe('2 serious findings need your decision. Flow makes the fix you chose once they are decided.')
    // Decide opens Decisions at the first finding still to decide, past the one whose fix waits.
    expect(v.primary).toEqual({ kind: 'tab', label: 'Decide', tab: 'decisions', focus: s.findings!.open[1].key })
    expect(v.secondary).toEqual({ kind: 'fix', label: 'Make the fixes now' })
    expect(fixesWaiting(s)).toBe(1)
  })
  it('offers Make the fixes now in one place: on the notice when it offers it, else over the list', () => {
    const s = stopped()
    s.findings!.open[0] = { ...s.findings!.open[0], pending_fix: true }
    // The notice offers it: the list does not.
    expect(fixNowOnList(nextView(settleStops(s)))).toBe(false)
    // The notice says something else first: the list offers it.
    const other = structuredClone(s)
    other.needs_you!.unshift({ code: 'decision_conflict', title: 'Conflict', detail: '', action: 'discuss' })
    const v = nextView(settleStops(other))
    expect([v.primary?.kind, v.secondary?.kind]).not.toContain('fix')
    expect(fixNowOnList(v)).toBe(true)
    // Only fixes left: the notice's Make the fixes is the one button.
    const left = structuredClone(s)
    left.needs_you = [{ code: 'fixes_pending', title: 'Fixes', detail: s.findings!.open[0].key, action: 'discuss' }]
    left.findings!.blocking = []
    expect(fixNowOnList(nextView(settleStops(left)))).toBe(false)
    // No notice at all (an ended card): the list.
    expect(fixNowOnList(null)).toBe(true)
  })
})

describe('the demo decides as the engine does', () => {
  it('records Fix it only, makes the fixes due once all three are decided, and records at once while busy', () => {
    const raw = status('5-needs-you')
    const c = { decided: [] as { subject: string; choice: 'fix' | 'drop' | 'note' | 'defer'; reason: string }[] }
    const [a, b, d] = [raw.findings!.open[0].key, MORE_FINDINGS[0].key, MORE_FINDINGS[1].key]
    expect(demoDecide(c, raw, a, 'fix', '', true).fixes_due).toBe(false)
    let s = decideStatus(c, structuredClone(raw), true)
    expect(s.findings!.open.find((f) => f.key === a)!.pending_fix).toBe(true)
    expect(s.findings!.open.find((f) => f.key === b)!.fix_how).toEqual({ text: 'Keep two decimals and round half up', from: 'thread' })
    expect(demoDecide(c, raw, b, 'drop', 'not this change', true).fixes_due).toBe(false)
    const g = globalThis as { __flowDemoBusy?: boolean }
    g.__flowDemoBusy = true
    try {
      // Busy: recorded all the same, never saved for later.
      expect(demoDecide(c, raw, d, 'defer', 'next sprint', true)).not.toHaveProperty('queued')
      s = decideStatus(c, structuredClone(raw), true)
      expect(s.findings!.open.map((f) => f.key)).not.toContain(d)
      expect(s.running?.some((r) => r.lock === 'discuss')).toBe(true)
    } finally {
      g.__flowDemoBusy = false
    }
    s = decideStatus(c, structuredClone(raw), true)
    expect(s.findings!.fixes_due).toBe(true)
    expect(allSettled(c, raw, true)).toBe(false)
  })
})

describe('what a row keeps typed', () => {
  it('keeps it until saved, by task and finding', () => {
    rowDraft.set('acme\0A', { choice: 'drop', reason: 'covered by the import' })
    expect(rowDraft.get('acme\0A')).toEqual({ choice: 'drop', reason: 'covered by the import' })
    expect(rowDraft.get('acme\0B')).toBeNull()
    rowDraft.set('acme\0A', null)
    expect(rowDraft.get('acme\0A')).toBeNull()
  })
})

describe('a serious finding a failing test shows, on a build', () => {
  // The needs-you demo with its serious finding and two more; a failing test's Doesn't work row shows the first.
  function claimed(): TaskStatus {
    const s = stopped()
    const [first] = s.findings!.open.map((f) => f.key)
    const rec = ((s as { record?: unknown }).record ?? {}) as Record<string, unknown>
    ;(s as { record?: unknown }).record = { ...rec, page: { v: 1, broken: [{ key: 'problem:T1/c1', group: 'broken', title: 'An empty list shows NaN', seen: 'NaN', expected: '0',
      obs: ['T1/c1'], frames: [], items: [], findings: [first], decisions: [], fresh: true, parts: [], against: [], cause: [], shifts: [] }],
    observations: { 'T1/c1': { scenario: 'T1', case: 'c1', result: 'broken', what: 'An empty list averages to 0' } },
    claimed_findings: [first], counts: { working: 0, broken: 1, unseen: 0, unchanged: 0 } } }
    return s
  }

  it('is counted where it is decided: on its Doesn’t work row, with the rest on Decisions (buildLeft)', () => {
    const s = claimed()
    const [first, , third] = s.findings!.open.map((f) => f.key)
    expect(buildLeft(s, pageOf(s))).toEqual({ total: 3, findings: 2, tidy: 0, behaviour: 1, rows: [{ key: 'problem:T1/c1', title: 'An empty list shows NaN', left: 1 }] })
    // The engine's own list, when it sends one, is what counts: here only the claimed one and one more need you.
    const listed = { ...s, open: { items: [
      { kind: 'finding', key: first, title: 'x', tab: 'evidence', source: 'current', needs: true, blocks: ['finish'] },
      { kind: 'finding', key: third, title: 'y', tab: 'decisions', source: 'current', needs: true, blocks: ['finish'] }
    ], counts: { tabs: {}, needs: 2, look: 0, kinds: {}, blocks: {} } } } as TaskStatus
    expect(buildLeft(listed, pageOf(listed))).toMatchObject({ total: 2, findings: 1, behaviour: 1 })
    // Decided, it no longer waits there.
    const fixed = claimed()
    fixed.findings!.open[0].pending_fix = true
    expect(buildLeft(fixed, pageOf(fixed))).toMatchObject({ behaviour: 0, rows: [] })
  })

  it('Decide goes to Decisions while one is left there, then to the Doesn’t work row that decides the rest', () => {
    const s = claimed()
    const keys = s.findings!.open.map((f) => f.key)
    expect(nextView(settleStops(s)).primary).toEqual({ kind: 'tab', label: 'Decide', tab: 'decisions', focus: keys[1] })
    const only = claimed()
    only.findings!.open = only.findings!.open.slice(0, 1)
    only.findings!.blocking = [keys[0]]
    only.needs_you = [{ code: 'high_findings', title: 'High', detail: '', keys: [keys[0]], action: 'discuss' }]
    expect(nextView(settleStops(only)).primary).toEqual({ kind: 'tab', label: 'Decide', tab: 'behaviour', focus: 'page:problem:T1/c1' })
  })
})
