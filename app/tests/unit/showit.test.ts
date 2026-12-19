import { describe, expect, it } from 'vitest'
import { NO_APP,      showRun, showWhy } from '@shared/showit'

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

