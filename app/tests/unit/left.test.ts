// What is left to decide on a review, said in one count wherever it is said (shared/findings.ts Left): the Findings
// tab, each Doesn't work row on Behaviour, the Next panel and the comments it holds back. A finding a seen failure shows
// is decided on its Doesn't work row, not on Findings, so Findings never says "All decided" while one is left there,
// the row says how many it waits on, and the card says why the comments are not drafted yet. The guard below holds
// each place to the shared functions, so none can count by itself and disagree.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { behaviourLeftLine, commentsWait, findingSections, findingsModel, heldComments, heldLine, leftLine, noneLeftLine, rowLeft, rowLeftLine, tallyLine } from '../../src/shared/findings'
import type { Page } from '../../src/shared/page'
import { reviewView } from '../../src/shared/review'
import { reviewNextView } from '../../src/shared/stages'
import type { TaskStatus, TriageDecision } from '../../src/shared/types'

const s: TaskStatus = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'review', 'status', '3-triage.json'), 'utf8'))
const base = reviewView(s)
const keyOf = (id: string) => [...base.findings.keys()].find((k) => k.startsWith(`${id}@`))!
const decided = (more: Record<string, TriageDecision['decision']>) => ({
  ...base, decisions: new Map([...base.decisions, ...Object.entries(more).map(([id, decision]) => [keyOf(id), { id, key: keyOf(id), decision } as TriageDecision] as const)])
})
// Two failing tests, each a Doesn't work row that shows findings: the first two, and one more.
const page = {
  broken: [
    { key: 'problem:T1/c1', title: 'Totals leave out archived orders', findings: [keyOf('BUG-1'), keyOf('CDX-1')] },
    { key: 'problem:T2/c1', title: 'The total shows no currency', findings: [keyOf('SEC-1')] }
  ] as Page['broken'],
  claimed: [keyOf('BUG-1'), keyOf('CDX-1'), keyOf('SEC-1')]
}
// Everything on Findings decided; on Behaviour, BUG-1 commented on (as the fixture has it), CDX-1 and SEC-1 not yet.
const allHere = { 'IMP-1': 'drop', 'ROB-1': 'drop', 'UX-1': 'comment', 'CON-1': 'drop', 'QUA-1': 'drop' } as const

describe('what is left to decide', () => {
  const v = decided(allHere)
  const m = findingsModel({ v, page })

  it('counts the findings a seen failure shows, by the Doesn’t work row that decides each', () => {
    expect(findingSections(m).needs).toEqual([])
    expect(m.claimed.map((r) => r.key)).toEqual([keyOf('BUG-1'), keyOf('CDX-1'), keyOf('SEC-1')])
    expect(m.left).toEqual({ total: 2, findings: 0, tidy: 0, behaviour: 2, rows: [
      { key: 'problem:T1/c1', title: 'Totals leave out archived orders', left: 1 },
      { key: 'problem:T2/c1', title: 'The total shows no currency', left: 1 }
    ] })
  })

  it('Findings never says "All decided" while one is left on Behaviour: it says how many, over the links to their rows', () => {
    expect(noneLeftLine(m.left)).toBeNull()
    expect(behaviourLeftLine(m.left, false)).toBe("2 findings still to decide on Behaviour, under Doesn't work:")
    // Under rows still to decide here, it says what is left there too.
    const { 'IMP-1': _undecided, ...butOne } = allHere
    const some = findingsModel({ v: decided(butOne), page })
    expect(findingSections(some).needs.map((r) => r.key)).toEqual([keyOf('IMP-1')])
    expect(behaviourLeftLine(some.left, true)).toBe("And 2 on Behaviour, under Doesn't work:")
    // The tally counts your whole review, wherever each finding is decided.
    expect(tallyLine(m.tally)).toBe('Your review so far: 2 comments · 4 dropped · 2 to go')
  })

  it('each Doesn’t work row says how many it waits on', () => {
    expect(page.broken.map((r) => rowLeftLine(rowLeft(m.left, r.key)))).toEqual(['1 finding to decide', '1 finding to decide'])
    expect(page.broken.reduce((n, r) => n + rowLeft(m.left, r.key), 0)).toBe(m.left.behaviour)
    expect(rowLeft(null, 'problem:T1/c1')).toBe(0)
  })

  it('the card says the comments wait for them, and leads to them', () => {
    expect(commentsWait(v, m.left)).toBe(true)
    expect(heldComments(m, v)).toBe(2)
    expect(`${heldLine(2)} ${leftLine(m.left)}`).toBe('Flow drafts your 2 comments once every finding is decided. 2 are still to decide.')
    // The Next panel counts them too, and Go through findings leads to them.
    const next = reviewNextView(s, v, { findings: m.tally })
    expect(next).toMatchObject({ state: 'needs_you', primary: { kind: 'tab', label: 'Go through findings' } })
    expect(next.says).toBe('Your review so far: 2 comments · 4 dropped · 2 to go.')
  })

  it('once they are decided on their rows, every place says nothing is left', () => {
    const done = findingsModel({ v: decided({ ...allHere, 'CDX-1': 'drop', 'SEC-1': 'comment' }), page })
    expect(done.left).toEqual({ total: 0, findings: 0, tidy: 0, behaviour: 0, rows: [] })
    expect(noneLeftLine(done.left)).toBe('All decided.')
    expect(behaviourLeftLine(done.left, false)).toBeNull()
    expect(rowLeft(done.left, 'problem:T2/c1')).toBe(0)
    expect(heldComments(done, v)).toBe(0)
    expect(tallyLine(done.tally)).toBe('Your review so far: 3 comments · 5 dropped · all decided')
  })
})

describe('guard: every place that says what is left reads the one count', () => {
  const src = join(import.meta.dirname, '..', '..', 'src')
  const read = (f: string) => readFileSync(join(src, f), 'utf8')
  const renderer = (readdirSync(join(src, 'renderer', 'src'), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))

  it('no view words "All decided" or the tidy-ups line itself: only noneLeftLine does, from what is left anywhere', () => {
    const own = renderer.filter((f) => /All decided|Only the tidy-ups/.test(read(join('renderer', 'src', f))))
    expect(own).toEqual([])
  })

  it('the Findings tab, the Doesn’t work rows, the card and the Next panel each read it', () => {
    const uses: [string, RegExp[]][] = [
      ['renderer/src/components/record/Findings.tsx', [/noneLeftLine\(model\.left\)/, /behaviourLeftLine\(left, under\)/, /commentsWait\(v, model\.left\)/]],
      ['renderer/src/components/behaviour/page/EvidencePage.tsx', [/rowLeft\(left, r\.key\)/, /rowLeftLine\(/]],
      ['renderer/src/views/ReviewCard.tsx', [/heldComments\(findings, v\)/, /leftThere = findings\?\.left\.behaviour/, /leftHere = findingsHere\(s, record, findings\)/, /findings: reviewTally\(s, record, findings\)/, /left: findings\?\.left/]],
      // The Next panel's sentence, and a notification's: what the tab has left and the Doesn’t work rows, together.
      ['shared/nextcontext.ts', [/left: findingsHere\(s, record, m\) \+ m\.left\.behaviour/]],
      ['renderer/src/components/review.tsx', [/heldLine\(held\.comments\)/, /leftLine\(held\.left\)/]]
    ]
    for (const [f, res] of uses) for (const re of res) expect(read(f), `${f} reads ${re}`).toMatch(re)
  })
})
