// Review lanes (design.md section 34): what runs when nobody chose, as the demo serves it from the engine's own view.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DemoLanes } from '../../src/main/fixtures-lanes'

const fixtures = join(import.meta.dirname, '..', '..', 'fixtures')
const STANDARD = ['review-bugs', 'review-bugs-codex', 'gate', 'review-security', 'review-impact', 'review-robustness', 'review-cross-repo']

describe('what runs when nobody chose', () => {
  it('is Standard, for every repository and for one that follows it, as the engine says', () => {
    const v = new DemoLanes(fixtures).view(['acme/shop'])
    expect(v.default).toEqual({ on: STANDARD, preset: 'standard' })
    expect(v.repos).toEqual([{ repo: 'acme/shop', own: false, on: STANDARD, preset: 'standard' }])
  })

  it('comes back when the lanes chosen are gone', () => {
    const demo = new DemoLanes(fixtures)
    demo.set({ add: { name: 'Rate limits', look_for: 'Every new endpoint has a rate limit.' } }, [])
    demo.set({ on: ['review-lane-rate-limits'] }, [])
    expect(demo.view([]).default.preset).toBeNull()
    const v = demo.set({ remove: 'review-lane-rate-limits' }, [])
    expect(v.default).toEqual({ on: STANDARD, preset: 'standard' })
  })
})
