// Activity's groups use the stage names the board and the page's steps use (design.md section 24).
import { describe, expect, it } from 'vitest'
import { activityStage } from '../../src/shared/logic'

/** The group labels a run of engine steps lands in, in order, each once. */
function groups(stages: string[], kind: 'build' | 'review'): string[] {
  const out: string[] = []
  let label: string | null = null
  for (const st of stages) {
    label = activityStage(st, kind, label) ?? label
    if (label && out[out.length - 1] !== label) out.push(label)
  }
  return out
}

describe('activityStage', () => {
  it('a change: Planning, Building, Discussion, In review', () => {
    expect(groups(['plan', 'plan-review', 'approve', 'implement', 'gate', 'review-bugs', 'autofix', 'test', 'discuss', 'finish', 'pr'], 'build'))
      .toEqual(['Planning', 'Building', 'Discussion', 'In review'])
  })
  it('a test pass or a merge check after the build stays in the stage it ran in', () => {
    expect(groups(['implement', 'test', 'discuss', 'test', 'review-merge@3f2a9c1d7e05'], 'build')).toEqual(['Building', 'Discussion'])
    expect(groups(['pr', 'test'], 'build')).toEqual(['In review'])
  })
  it('the plan reopened after the build goes back to Planning, then Building', () => {
    expect(groups(['implement', 'test', 'discuss', 'plan', 'approve', 'implement'], 'build')).toEqual(['Building', 'Discussion', 'Planning', 'Building'])
  })
  it('a review: Reviewing, then Your turn; never the build words', () => {
    expect(groups(['review-writing', 'gate', 'review-bugs', 'test', 'triage', 'test'], 'review')).toEqual(['Reviewing', 'Your turn'])
    expect(groups(['triage', 'review-bugs'], 'review')).toEqual(['Your turn', 'Reviewing'])
  })
  it('a step it does not know stays where it is', () => {
    expect(activityStage('something-new', 'build', 'Discussion')).toBeNull()
  })
})
