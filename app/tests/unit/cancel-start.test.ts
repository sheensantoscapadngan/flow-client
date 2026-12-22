// A request waiting to start always shows a way to take it back, as a saved one does: Cancel on its starting line while
// that line shows one, else on its own row under the Next panel (shared/intent.ts workRows, shared/starting.ts
// startingCancels).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { withPending, withSaved, workRows } from '@shared/intent'
import { startingCancels } from '@shared/starting'
import type { TaskStatus } from '@shared/types'

const fixture = (name: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', `${name}.json`), 'utf8'))

const ready = (): TaskStatus => ({ ...fixture('2-plan-ready'), next: { action: 'approve', why: 'plan ready', state: 'needs_you' } })
// The place the card's owner keeps for a request while its command starts (lib/flowowner.py), as the status lists it.
const reserve = (code: string, intent = 'c-1') => ({ id: `r-${intent}`, what: { code }, intent, reserve: true, by: 'you' as const })

describe('Cancel on a request waiting to start', () => {
  const running = { id: 'w-1', what: { code: 'running.run' }, intent: 'c-0', by: 'you' as const, pid: 7 }

  it('lists it under the panel, even when the panel’s sentence names it', () => {
    const s = { ...ready(), entries: [reserve('running.comments')] }
    // The panel says what starts (`lead`); the request's row keeps its Cancel all the same.
    expect(workRows(s, true).entries.map((e) => e.id)).toEqual(['r-c-1'])
    expect(workRows(withPending(ready(), 'start.draft-comments', 'c-1'), true).entries.map((e) => e.pending)).toEqual([true])
    // A command that holds the card is the panel's own sentence, with the panel's Stop: listed once.
    expect(workRows({ ...ready(), entries: [running, reserve('running.test', 'c-5')] }, true).entries.map((e) => e.id)).toEqual(['r-c-5'])
  })

  it('leaves it to the starting line only while that line shows its Cancel', () => {
    const s = withPending(ready(), 'start.run', 'c-1')
    const line = { action: 'run', late: false, cancel: () => undefined }
    expect(startingCancels(line)).toBe(true)
    expect(workRows(s, true, 'c-1').entries).toEqual([])
    // A start with no words of its own (drafting the comments) has no starting line, and one past a minute has Try
    // again instead: the row carries the Cancel then.
    expect(startingCancels({ ...line, action: 'draft' })).toBe(false)
    expect(startingCancels({ ...line, late: true })).toBe(false)
    expect(startingCancels({ action: 'run', late: false })).toBe(false)
  })

  it('lists a saved request with its own row, as before', () => {
    const s = withSaved(ready(), 'test.again', 'c-2', { res: 'code', what: { code: 'running.run' } }, {})
    expect(workRows(s, true).saved.map((i) => i.id)).toEqual(['c-2'])
  })
})
