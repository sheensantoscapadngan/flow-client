// Review lanes (design.md section 34): what runs when nobody chose, as the demo serves it from the engine's own view,
// and how a choice is said on Settings: a preset by its name and line, lanes picked one by one as Custom, and the
// lanes chosen that need a second AI tool.
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DemoLanes } from '../../src/main/fixtures-lanes'
import { choiceFor, choiceLine, choiceSays, onSecondLook, skippedHere } from '@shared/lanes'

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

describe('how a choice is said', () => {
  it('a preset by its name and its own line, with lanes of one\'s own on top named', () => {
    const demo = new DemoLanes(fixtures)
    const v = demo.view([])
    expect(choiceLine(v, v.default)).toBe('Standard')
    expect(choiceSays(v, v.default)).toBe('What breaks, and what it can break elsewhere.')
    const own = demo.set({ add: { name: 'Rate limits', look_for: 'Every new endpoint has a rate limit.' } }, [])
    expect(own.default.preset).toBe('standard')
    expect(choiceLine(own, own.default)).toBe('Standard, plus Rate limits')
  })

  it('lanes that are no preset as Custom, with how many run, never as a preset they are not', () => {
    const demo = new DemoLanes(fixtures)
    demo.set({ preset: 'quick' }, [])
    const v = demo.set({ on: ['review-bugs', 'review-security'] }, ['acme/shop'])
    expect(v.default.preset).toBeNull()
    expect(choiceLine(v, v.default)).toBe('Custom')
    expect(choiceSays(v, v.default)).toBe('2 lanes, picked one by one.')
    // A repository that follows it says the same.
    const repo = choiceFor(v, 'acme/shop')
    expect([repo.own, choiceLine(v, repo), choiceSays(v, repo)]).toEqual([false, 'Custom', '2 lanes, picked one by one.'])
    const one = demo.set({ on: ['review-security'] }, [])
    expect(choiceSays(one, one.default)).toBe('1 lane, picked one by one.')
  })
})

describe('the lanes chosen that need a second AI tool', () => {
  it('are the ones on the Second look that the choice runs, named under the presets', () => {
    const demo = new DemoLanes(fixtures)
    const v = demo.view([])
    // Standard runs Bugs, second look: with one AI tool, a review skips it, and Settings says so by its name.
    expect(onSecondLook(v, v.default).map((l) => l.id)).toEqual(['review-bugs-codex'])
    expect(skippedHere(onSecondLook(v, v.default))).toBe('Bugs, second look needs a second AI tool: a review skips it until one is set up')
    // Quick doesn't run it: nothing to say.
    const quick = demo.set({ preset: 'quick' }, [])
    expect(onSecondLook(quick, quick.default)).toEqual([])
    // A lane of one's own set there, on as well, is counted with it.
    demo.set({ preset: 'standard' }, [])
    const own = demo.set({ add: { name: 'Feature flags', look_for: 'New behaviour sits behind a flag.', runs_on: 'second' } }, [])
    expect(onSecondLook(own, own.default).map((l) => l.id)).toEqual(['review-bugs-codex', 'review-lane-feature-flags'])
    expect(skippedHere(onSecondLook(own, own.default))).toBe('Bugs, second look and 1 more lane need a second AI tool: a review skips them until one is set up')
  })
})
