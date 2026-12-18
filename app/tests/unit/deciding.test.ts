import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decideOutcome, findingsStopSays, fixesWaiting, fixNowOnList, fixHow, QUEUED_LINE, queuedRowLine, rowDraft, startFixesAfter, waitOver } from '@shared/deciding'
import { nextView } from '@shared/stages'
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
  it('reads saved for later and fixes due, and tells an older engine apart', () => {
    expect(decideOutcome({ id: 'D1', fixes_due: true })).toEqual({ queued: false, fixesDue: true, older: false })
    expect(decideOutcome({ finding: 'A', queued: true, fixes_due: false })).toEqual({ queued: true, fixesDue: false, older: false })
    expect(decideOutcome({ id: 'D1', status: 'pending' })).toEqual({ queued: false, fixesDue: false, older: true })
    expect(decideOutcome(undefined).older).toBe(true)
  })
  it('starts the fixes only when they are due, or at once on an engine whose Fix it decides nothing more', () => {
    expect(startFixesAfter({ queued: false, fixesDue: true, older: false }, 'drop')).toBe(true)
    expect(startFixesAfter({ queued: false, fixesDue: false, older: false }, 'fix')).toBe(false)
    expect(startFixesAfter({ queued: false, fixesDue: false, older: true }, 'fix')).toBe(true)
    expect(startFixesAfter({ queued: false, fixesDue: false, older: true }, 'drop')).toBe(false)
    expect(startFixesAfter({ queued: true, fixesDue: false, older: false }, 'fix')).toBe(false)
  })
  it('says a saved decision plainly, on the toast and on its row', () => {
    expect(QUEUED_LINE).toBe('Saved. Flow applies it when its current work ends.')
    expect(queuedRowLine('defer')).toBe('Saved: Later. Flow applies it when its current work ends.')
    expect(queuedRowLine('fix')).toBe('Saved: Fix it. Flow applies it when its current work ends.')
  })
})

describe('the wait for Flow to be free', () => {
  it('is over once nothing runs and nothing saved waits', () => {
    expect(waitOver({ running: [], findings: { open: [], queued: [] } })).toBe(true)
    expect(waitOver({ running: [{ lock: 'discuss', command: 'discuss', pid: 1 }], findings: { open: [] } })).toBe(false)
    expect(waitOver({ running: [], findings: { open: [], queued: ['A'] } })).toBe(false)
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
  it('counts a decision saved while Flow is busy as made', () => {
    const s = stopped()
    s.findings!.queued = [s.findings!.open[1].key]
    expect(settleStops(s).needs_you![0].keys).toEqual([s.findings!.open[0].key, s.findings!.open[2].key])
  })
})

describe('the demo decides as the engine does', () => {
  it('records Fix it only, makes the fixes due once all three are decided, and saves what is decided while busy', () => {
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
      expect(demoDecide(c, raw, d, 'defer', 'next sprint', true)).toMatchObject({ queued: true, fixes_due: false })
      s = decideStatus(c, structuredClone(raw), true)
      expect(s.findings!.open.find((f) => f.key === d)!.queued).toBe('defer')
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
