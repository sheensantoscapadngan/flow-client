import { describe, expect, it } from 'vitest'
import type { ChatTurn } from '../../src/shared/chat'
import { dividerText, planTimeline, timeOf, type TimelineEntry } from '../../src/shared/timeline'

const turn = (id: string, at: number | null): ChatTurn => ({
  id, user: { text: id, attachments: [] }, steps: [], notes: [], state: 'done', startedAt: at, endedAt: at, durationMs: 0
})
// What the reader sees, in order: P1 (a planning turn) and the dividers by their words.
const shown = (t: TimelineEntry[]) => t.map((e) => (e.kind === 'divider' ? `— ${e.label}${e.at == null ? '' : ` @${e.at}`}` : e.turn.id))

// The Plan chat (design.md section 37): the plan's conversation alone, with where it was approved and reopened.
describe('the Plan chat', () => {
  it('closes with "Plan approved" once the plan is approved', () => {
    expect(shown(planTimeline([turn('P1', 10), turn('P2', 20)], { approved: true, approvedAt: 30 }))).toEqual(['P1', 'P2', '— Plan approved @30'])
    // Not while it is still being planned.
    expect(shown(planTimeline([turn('P1', 10)], { approved: false }))).toEqual(['P1'])
  })

  it('marks where the plan was reopened, before the turns said since', () => {
    expect(shown(planTimeline([turn('P1', 10), turn('P2', 60)], { approved: false, approvedAt: 30, replanOpen: true, replanAt: 55 })))
      .toEqual(['P1', '— Plan approved', '— Changing the plan @55', 'P2'])
    // A plan conversation that starts with the change (nothing said while it was first planned here) still says so.
    expect(shown(planTimeline([turn('P2', 60)], { approved: false, replanOpen: true, replanAt: 55 }))).toEqual(['— Changing the plan @55', 'P2'])
  })

  it('says "Changing the plan" as soon as it is reopened, before anything is said', () => {
    expect(shown(planTimeline([turn('P1', 10)], { approved: false, replanOpen: true, replanAt: 55 })))
      .toEqual(['P1', '— Plan approved', '— Changing the plan @55'])
  })

  it('is empty for a new change', () => {
    expect(planTimeline([], { approved: false })).toEqual([])
    expect(planTimeline([], { approved: true, approvedAt: 30 })).toEqual([])
  })

  it('says when, in words', () => {
    expect(dividerText('Plan approved', 1000, () => '18h ago')).toBe('Plan approved · 18h ago')
    expect(dividerText('Plan approved', null, () => '18h ago')).toBe('Plan approved')
    expect(timeOf('2026-12-13T07:00:00')).toBe(Date.parse('2026-12-13T07:00:00'))
    expect(timeOf('soon')).toBeNull()
  })
})
