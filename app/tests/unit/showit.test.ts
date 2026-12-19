import { describe, expect, it } from 'vitest'
import { NO_APP, showRun, showSlot, showWhy, type ShowRun } from '@shared/showit'

describe('the run going on', () => {
  const scenariosOf = (id: string) => ({ R6: ['H1'], J1: ['H2'], S2: ['T1'] })[id] ?? []

  it('spins only on the row clicked, and says a gather in one line', () => {
    // Clicked, before the engine reports it.
    const mine = showRun(null, { ids: ['R6'], clicked: 'R6' }, scenariosOf)
    expect(mine).toEqual({ behaviours: ['R6'], clicked: 'R6', writing: true, done: 0 })
    const going = showRun({ only: ['H1', 'H2', 'T1'], progress: { H1: 'pass', H2: 'running' }, show: ['R6', 'J1', 'S2'] }, null, scenariosOf)
    expect(going).toMatchObject({ clicked: null, writing: false, done: 1 })
    // A test pass that is not showing anything is not a show run.
    expect(showRun({ only: ['T1'], progress: {} }, null, scenariosOf)).toBeNull()
  })
})

describe('why Flow could not', () => {
  it('says it in one line, with the fix where there is one', () => {
    expect(showWhy('cannot show R6 working: neither this worktree nor a linked one has a stack to run the app in')).toEqual(NO_APP)
    expect(NO_APP.fix).toBe('setup')
    expect(showWhy('could not write a test that shows R6 working: R6 (the draft pass failed)').text).toBe("Flow couldn't write a test for it this time. Try again.")
    expect(showWhy('flow stack could not start a slot. If every slot is in use, free one').text).toMatch(/^Every app slot is in use/)
  })
})


describe("a row's Show it working slot", () => {
  const idle = { run: null as ShowRun | null, queued: [] as string[], blocked: null, failed: null }

  it('answers a click on the row: its own run, the run it is part of, or its turn waiting', () => {
    expect(showSlot({ ...idle, run: { behaviours: ['U1'], clicked: 'U1', writing: true, done: 0 } }, 'U1')).toEqual({ kind: 'testing' })
    expect(showSlot({ ...idle, run: { behaviours: ['U1', 'R2'], clicked: null, writing: true, done: 0 } }, 'R2')).toEqual({ kind: 'also' })
    expect(showSlot({ ...idle, queued: ['U1'] }, 'U1')).toEqual({ kind: 'queued' })
    expect(showSlot(idle, 'U1')).toEqual({ kind: 'offer', why: null })
  })

  // The guard for a click answered by nothing: a try that did not work says why on the row it was clicked on, wherever
  // the slot is placed (it was lost when the evidence page replaced the old Behaviour view).
  it('says why the last try on this row did not work, under the button', () => {
    const why = showWhy("--show takes the ids of the card's behaviours; not U1")
    expect(showSlot({ ...idle, failed: { row: 'U1', why } }, 'U1')).toEqual({ kind: 'offer', why })
    expect(showSlot({ ...idle, failed: { row: 'R2', why } }, 'U1')).toEqual({ kind: 'offer', why: null })
    expect(showSlot({ ...idle, failed: { row: null, why } }, 'U1')).toEqual({ kind: 'offer', why })
  })

  it('never shows the engine its own words: no ids, flags or commands', () => {
    for (const e of ["--show takes the ids of the card's behaviours; not U1, C2", 'flow test --show U1: exit 3 in /tmp/acme/.flow/x']) {
      const t = showWhy(e).text
      expect(t).not.toMatch(/--show|\bU1\b|C2|flow test|\/tmp/)
    }
  })
})
