// The first tests as the app reads them (shared/early.ts, design.md section 51): from the status's `early` and a tile's
// `first_tests`, quiet whatever they are, and nothing at all from a Flow that has none.
import { describe, expect, it } from 'vitest'
import { firstMark, firstSaw, firstSays, firstSeen, firstTests, toFirstSeen } from '@shared/early'
import { summarize } from '@shared/logic'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'
import { servedTaskFile } from '@shared/taskfiles'
import { boardItem } from '../../src/main/service'

const AT = '2026-01-02T10:00:00+00:00'
const T = (id: string, result: string | null, over = {}) => ({ id, name: `Test ${id}`, result, trying: false, saw: result && 'The page says so', shots: [], video: null, ...over })
const early = (over: NonNullable<TaskStatus['early']> = {}) => ({ early: { status: 'done', why: null, started: AT, finished: AT, changed: false, tests: [T('T1', 'pass'), T('T2', 'fail')], ...over } })

describe('the first tests on the card', () => {
  it('are nothing on a card without them, on an older Flow, and in a shape this app does not know', () => {
    for (const s of [undefined, null, {}, { early: null }, { early: {} }, { early: 'soon' }]) expect(firstTests(s as never)).toBeNull()
  })

  it('show each as it comes in', () => {
    const f = firstTests(early({ status: 'running', finished: null, tests: [T('T1', 'pass'), T('T2', null, { trying: true }), T('T3', null)] }))!
    expect(f.state).toBe('running')
    expect(f.tests.map((t) => firstMark(t).text)).toEqual(['Worked', 'Trying it now', 'Next'])
    expect(f.tests.map(firstSaw)).toEqual(['The page says so', null, null])
  })

  it('say what the results are worth: seen early, or seen before the code changed', () => {
    expect(firstTests(early())!.line).toBe('The main few, seen early. The full test pass comes at the end.')
    expect(firstTests(early({ changed: true }))!.line).toBe('Seen before the latest changes to the code. They run again at the end.')
  })

  it('ended part-way, keep what was seen and leave out the rest', () => {
    const f = firstTests(early({ status: 'stopped', why: 'time', tests: [T('T1', 'pass'), T('T2', null, { trying: true })] }))!
    expect([f.state, f.tests.map((t) => t.id)]).toEqual(['done', ['T1']])
  })

  it('that did not run say why in one line, never an error of their own', () => {
    const line = (status: string, why: string | null) => firstTests(early({ status, why, tests: [T('T1', null)] }))
    expect(line('skipped', 'app')).toMatchObject({ state: 'none', tests: [], line: "The first tests didn't run: the app didn't start. They run at the end, as usual." })
    for (const why of ['app', 'slot', 'tool', 'busy', 'reviews_done', 'time', 'stopped', 'error']) expect(line('failed', why)!.line).toMatch(/^The first tests didn't run: \w.*\. They run at the end, as usual\.$/)
    expect(line('failed', 'something_new')!.line).toBe("The first tests didn't run. They run at the end, as usual.")
  })

  it('that could not tell say so, and ask nothing', () => {
    const f = firstTests(early({ tests: [T('T1', 'needs-you'), T('T2', 'untestable')] }))!
    expect(f.tests.map((t) => [firstMark(t).text, firstSaw(t)])).toEqual([["Couldn't tell", null], ["Couldn't tell", null]])
    expect([firstSays(f), firstSeen(early({ tests: [T('T1', 'untestable')] }))]).toEqual([null, null])
  })

  it('read their pictures from where the files route serves them', () => {
    for (const p of ['early/test-shots/T1-1-end.png', 'early/test-videos/T1.webm']) expect(servedTaskFile(p)).toBe(true)
  })
})

describe('what they showed, in one line', () => {
  it('reads as a sentence whatever the count', () => {
    const says = (worked: number, failed: number) => firstSays({ worked, failed })
    expect([says(1, 0), says(3, 0), says(0, 1), says(0, 2), says(2, 1), says(0, 0)]).toEqual([
      'The first test is in: it worked', 'The first tests are in: they worked', "The first test is in: it didn't work yet",
      "The first tests are in: they didn't work yet", "The first tests are in: 2 worked, 1 didn't yet", null])
  })

  const s = (over: Partial<TaskStatus>) => ({ task: { name: 'cart', kind: 'build', title: 'About cart', branch: 'cart', worktree: '/w/cart' }, stages: [], phase: 'building',
    running: [{ lock: 'run', command: 'run', pid: 1 }], next: { action: 'run', why: '', state: 'running' }, ...over }) as unknown as TaskStatus

  it('is a quiet note on the Next panel while the build goes on, leading to Behavior', () => {
    const v = nextView(s(early()), {})
    expect(v.state).toBe('running')
    expect(v.notes).toEqual([{ text: "The first tests are in: 1 worked, 1 didn't yet", tab: 'behaviour' }])
    expect(nextView(s(early({ status: 'running' })), {}).notes).toEqual([])
    expect(nextView(s(early({ status: 'skipped', tests: [] })), {}).notes).toEqual([])
  })

  it('is on the tile, the same from a whole status and from the list of cards, and needs nobody', () => {
    const seen = { at: AT, worked: 1, failed: 1 }
    expect(summarize(s(early()))).toMatchObject({ firstTests: seen, needsYou: 0 })
    expect(summarize(s({}))).not.toHaveProperty('firstTests')
    const tile = { name: 'cart', kind: 'build', title: 'About cart', running: [], needs_you: [] }
    expect(boardItem({ ...tile, first_tests: seen })).toMatchObject({ firstTests: seen, needsYou: 0 })
    expect(boardItem(tile)).not.toHaveProperty('firstTests')
    expect([toFirstSeen({ at: AT }), toFirstSeen({ worked: 1 }), toFirstSeen('x')]).toEqual([null, null, null])
  })
})
