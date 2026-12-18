// Change what it does on the demo data (design.md section 25): after a change is built, nobody changes its plan. A
// change in what it does, recorded with `after_build` (POST /api/decisions), is a decision whose fix is a pending
// `change` point in the card's notes (`change_of`), as bin/flow sync_change_fixes writes it: the card says it isn't made
// yet, its fixes are due when nothing serious waits, and Make the fixes makes it (fixtures.ts fix). A change whose words
// name invoices change what the change is for in the demo: held, with Start a new card or Make it here anyway
// (bin/flow change_of_direction_stop). FLOW_APP_DEMO_CHANGE=1 adds the built card "Export orders as CSV", for the shop
// acme. All of it invented demo data.
import type { DecisionRequest } from '../shared/record'
import type { DiscussPoint, NeedsYou, TaskStatus } from '../shared/types'

/** The demo card FLOW_APP_DEMO_CHANGE=1 adds: built and tested, waiting for the person to try it. */
export const CHANGE_CARD = { name: 'orders-csv', title: 'Export orders as CSV' }
export const changeCardOn = (): boolean => process.env.FLOW_APP_DEMO_CHANGE === '1'

interface Change {
  id: string
  point: string
  text: string
  made: boolean
  held: boolean
  /** Left for a new change (Start a new card). */
  moved: boolean
}

const DIRECTION = 'This change exports orders as a file; this makes it a different change.'

export class DemoChange {
  private changes = new Map<string, Change[]>()

  private of(name: string): Change[] {
    if (!this.changes.has(name)) this.changes.set(name, [])
    return this.changes.get(name)!
  }

  /** A decision recorded with `after_build`: kept with its fix, which waits when it changes what the change is for.
   * Answers the decision as the engine returns it, with `fix`. */
  record(name: string, d: DecisionRequest, decision: Record<string, unknown>, points: number): Record<string, unknown> {
    const list = this.of(name)
    const held = /\binvoices\b/i.test(d.chosen)
    list.push({ id: String(decision.id), point: `D${points + list.length + 1}`, text: d.chosen, made: false, held, moved: false })
    return { ...decision, after_build: d.after_build, check: { ...(decision.check as object), ...(held ? { direction: DIRECTION } : {}) }, fix: held ? 'held' : 'pending' }
  }

  /** Whether a fix made now makes a change in what it does (the demo takes a moment longer for it). */
  pending(name: string): boolean {
    return this.of(name).some((c) => !c.made && !c.held && !c.moved)
  }

  /** Make the fixes: the changes waiting are made. */
  make(name: string) {
    for (const c of this.of(name)) if (!c.held && !c.moved) c.made = true
  }

  /** Make it here anyway, and Start a new card's `flow change --new-card`; true when it was one of these. `decision`:
   * only that one (`--decision`), the others held stay held. */
  action(name: string, action: string, decision?: string): boolean {
    const these = this.of(name).filter((c) => !decision || c.id === decision)
    if (action === 'change-here') {
      for (const c of these) c.held = false
      return true
    }
    if (action === 'change-new-card') {
      for (const c of these) if (c.held) c.moved = true
      return true
    }
    // A hand edit of the plan does not happen in the demo: nothing to match or undo.
    return action === 'change-match' || action === 'change-undo'
  }

  /** The card's status with its changes after the build: their fixes in the notes, the stop while one waits, and a
   * change of direction as a note. */
  over(name: string, s: TaskStatus): TaskStatus {
    const list = this.of(name).filter((c) => !c.moved)
    if (!list.length) return s
    const points: DiscussPoint[] = list.filter((c) => !c.held).map((c) => ({ id: c.point, decision: 'change', status: c.made ? 'applied' : 'pending',
      change_of: c.id, summary: c.made ? `${c.text}: made in the export, and the plan says so (decision ${c.id})` : c.text,
      note: `make the code do what the person decided after the build (decision ${c.id}): ${c.text}` }))
    const waiting = points.filter((p) => p.status === 'pending')
    const held = list.filter((c) => c.held)
    const stops: NeedsYou[] = [...(s.needs_you ?? [])]
    if (waiting.length) stops.push({ code: 'fixes_pending', title: 'Fixes you decided are not made yet', action: 'discuss',
      detail: waiting.map((p) => p.id).join(', '), points: waiting.map((p) => p.id ?? '') } as NeedsYou)
    if (held.length) {
      const last = held[held.length - 1]
      stops.push({ code: 'change_of_direction', blocks: false, action: 'change-here', action_label: 'Make it here anyway',
        title: 'This changes what the change is for', decision: last.id, chosen: last.text, detail: DIRECTION, decisions: held.map((c) => c.id) })
    }
    const serious = (s.findings?.blocking ?? []).length > 0
    return { ...s, needs_you: stops, discuss: { ...(s.discuss ?? {}), points: [...(s.discuss?.points ?? []), ...points] },
      findings: s.findings ? { ...s.findings, fixes_due: waiting.length > 0 && !serious } : s.findings }
  }
}
