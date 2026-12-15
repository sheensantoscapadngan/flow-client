import { describe, expect, it } from 'vitest'
import type { ChatTurn } from '../../src/shared/chat'
import { chatTimeline, dividerText, timeOf, type TimelineEntry } from '../../src/shared/timeline'

const turn = (id: string, at: number | null): ChatTurn => ({
  id, user: { text: id, attachments: [] }, steps: [], notes: [], state: 'done', startedAt: at, endedAt: at, durationMs: 0
})
// What the reader sees, in order: P1 (a planning turn), D1 (a discussion turn), and the dividers by their words.
const shown = (t: TimelineEntry[]) => t.map((e) => (e.kind === 'divider' ? `— ${e.label}${e.at == null ? '' : ` @${e.at}`}` : e.turn.id))

// One chat per change (design.md section 25): the plan's conversation and the discussion as one, in order.
describe('the change chat, as one conversation', () => {
  it('shows planning turns as history above "Plan approved", then the discussion', () => {
    const t = chatTimeline([turn('P1', 10), turn('P2', 20)], [turn('D1', 40), turn('D2', 50)], { approved: true, approvedAt: 30 })
    expect(shown(t)).toEqual(['P1', 'P2', '— Plan approved @30', 'D1', 'D2'])
  })

  it('closes with "Plan approved" once the plan is approved and nothing was discussed yet', () => {
    expect(shown(chatTimeline([turn('P1', 10)], [], { approved: true, approvedAt: 30 }))).toEqual(['P1', '— Plan approved @30'])
    // Not while it is still being planned.
    expect(shown(chatTimeline([turn('P1', 10)], [], { approved: false }))).toEqual(['P1'])
  })

  it('marks where the plan was reopened, and puts the new planning turns after the discussion', () => {
    const t = chatTimeline([turn('P1', 10), turn('P2', 60)], [turn('D1', 40)], { approved: false, approvedAt: 30, replanOpen: true, replanAt: 55 })
    expect(shown(t)).toEqual(['P1', '— Plan approved @30', 'D1', '— Changing the plan @55', 'P2'])
  })

  it('says "Changing the plan" as soon as it is reopened, before anything is said', () => {
    expect(shown(chatTimeline([turn('P1', 10)], [turn('D1', 40)], { approved: false, replanOpen: true, replanAt: 55 })))
      .toEqual(['P1', '— Plan approved', 'D1', '— Changing the plan @55'])
    // Reopened straight after planning, with no discussion between.
    expect(shown(chatTimeline([turn('P1', 10)], [], { approved: false, replanOpen: true, replanAt: 55 })))
      .toEqual(['P1', '— Plan approved', '— Changing the plan @55'])
    expect(shown(chatTimeline([turn('P1', 10), turn('P2', 60)], [], { approved: false, replanOpen: true, replanAt: 55 })))
      .toEqual(['P1', '— Plan approved', '— Changing the plan @55', 'P2'])
  })

  it('keeps each conversation in its own order when a turn has no time', () => {
    const t = chatTimeline([turn('P1', null), turn('P2', null)], [turn('D1', 40)], { approved: true })
    expect(shown(t)).toEqual(['P1', 'P2', '— Plan approved', 'D1'])
  })

  it('is empty for a new change', () => {
    expect(chatTimeline([], [], { approved: false })).toEqual([])
  })

  it('says when, in words', () => {
    expect(dividerText('Plan approved', 1000, () => '18h ago')).toBe('Plan approved · 18h ago')
    expect(dividerText('Plan approved', null, () => '18h ago')).toBe('Plan approved')
    expect(timeOf('2026-12-13T07:00:00')).toBe(Date.parse('2026-12-13T07:00:00'))
    expect(timeOf('soon')).toBeNull()
  })
})
