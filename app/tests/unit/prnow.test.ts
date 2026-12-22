// Open the PR now (design.md section 24, shared/prnow.ts): its one line, the panel while it opens and after, and the
// stepper that only goes forward, on the demo card's statuses (src/main/fixtures-prnow.ts) and the captured ones.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILD_STAGES, nextView, steps } from '@shared/stages'
import { afterPrLine, passedOver, PR_NOW_LABEL, prNowLine, prNowWaiting } from '@shared/prnow'
import { apiError, actionVerb } from '@shared/errors'
import type { TaskStatus } from '@shared/types'
import { DemoPrNow, PR_NOW_CARD } from '../../src/main/fixtures-prnow'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

const LEFT = ['2 reviews still running', '1 checked finding undecided', 'tests not run']
const offered = (s: TaskStatus = status('6-ready-to-test')): TaskStatus => ({ ...s, pr_now: { left: LEFT, running: ['reviews'], waiting: null, opened: null } })
const opened = (running: string[]): TaskStatus => ({
  ...status('7-finished'),
  running: running.length ? [{ lock: 'run', command: 'run', pid: 1 }] : [],
  next: { action: 'done', why: 'PR opened', state: running.length ? 'running' : 'ready' },
  pr: { url: 'https://github.com/acme/shop/pull/42' } as TaskStatus['pr'],
  pr_now: { left: [], running, opened: '2026-12-18T10:00:00', url: 'https://github.com/acme/shop/pull/42', from: 'building' }
})

describe('Open the PR now', () => {
  it('says what is not done in one line while it is offered, and nothing on an older engine or once a PR is open', () => {
    expect(prNowLine(offered())).toBe('2 reviews still running · 1 checked finding undecided · tests not run')
    // An older engine sends no `pr_now`: nothing is offered.
    expect(prNowLine(status('6-ready-to-test'))).toBeNull()
    expect(prNowLine({ ...offered(), pr: { url: 'https://github.com/acme/shop/pull/1' } as TaskStatus['pr'] })).toBeNull()
    expect(prNowLine({ ...offered(), pr_now: { left: [], running: [] } })).toBeNull()
  })

  it('joins the Next panel as one line settled by one click, whatever the panel says', () => {
    // Ready in Discussion: the line beside the usual Open the pull request (the final checks' way).
    const ready = nextView(offered())
    const note = ready.notes.at(-1)!
    expect(note.text).toBe(LEFT.join(' · '))
    expect(note.act).toEqual({ kind: 'action', label: PR_NOW_LABEL, action: 'pr-now' })
    expect(ready.primary).toMatchObject({ action: 'finish' })
    // While the reviews still run: the sentence says so, and the line is still there to act on.
    const running = nextView(offered({ ...status('4-building'), stages: status('6-ready-to-test').stages }))
    expect(running.state).toBe('running')
    expect(running.notes.filter((n) => n.act && 'action' in n.act && n.act.action === 'pr-now')).toHaveLength(1)
    // Never twice, and never on a kept record.
    expect(nextView(offered(), {}, 'Merged').notes).toEqual([])
  })

  it('while it opens, says so', () => {
    const v = nextView({ ...offered(), running: [{ lock: 'run', command: 'run', pid: 1 }, { lock: 'pr', command: 'pr', pid: 2 }],
      pr_now: { left: [], running: ['reviews'], waiting: null } })
    expect(v.says).toBe('Opening the pull request. Nothing needed from you.')
    expect(v.notes).toEqual([])
    expect(v.primary).toBeNull()
  })

  it('from an engine that lists no entries, what it waits for is a note under what runs', () => {
    const s: TaskStatus = { ...offered(), running: [{ lock: 'run', command: 'run', pid: 1 }, { lock: 'pr', command: 'pr', pid: 2 }],
      pr_now: { left: [], running: ['fixes'], waiting: 'a round of fixes is changing the code' } }
    const v = nextView(s)
    expect(v.says).toMatch(/^Building/)
    expect(prNowWaiting(s)).toBe('A round of fixes is changing the code; the pull request opens as soon as that ends.')
    expect(v.notes.map((n) => n.text)).toEqual([prNowWaiting(s)])
  })

  it('once open, one quiet line while what was running goes on, then the usual In review panel', () => {
    const v = nextView(opened(['reviews']))
    expect(v.says).toBe('The pull request is open.')
    expect(v.notes).toEqual([{ text: 'Reviews still running; what they find shows here.' }])
    expect(v.primary).toMatchObject({ kind: 'link', url: 'https://github.com/acme/shop/pull/42' })
    expect(v.secondary).toBeNull()
    expect(afterPrLine(opened(['reviews', 'tests', 'the walkthrough']))).toBe('Reviews, tests and the walkthrough still running; what they find shows here.')
    expect(afterPrLine(opened(['the check of fixes']))).toBe('The check of fixes still running; what it finds shows here.')
    const done = nextView(opened([]))
    expect(afterPrLine(opened([]))).toBeNull()
    expect(done.notes.some((n) => /still running/.test(n.text))).toBe(false)
    expect(done.notes.some((n) => n.act && 'action' in n.act && n.act.action === 'pr-now')).toBe(false)
  })

  it('moves the stepper forward to In review, the stages it passed over skipped, never done', () => {
    const s = opened(['reviews'])
    expect(passedOver(s, BUILD_STAGES)).toEqual(['building', 'discussion'])
    expect(steps(BUILD_STAGES, 'in_review', false, false, passedOver(s, BUILD_STAGES)).map((x) => `${x.id}:${x.status}`))
      .toEqual(['planning:done', 'building:skipped', 'discussion:skipped', 'in_review:now'])
    expect(passedOver({ ...s, pr_now: { ...s.pr_now!, from: 'discussion' } }, BUILD_STAGES)).toEqual(['discussion'])
    // A PR opened the usual way passes nothing over.
    expect(passedOver(status('7-finished'), BUILD_STAGES)).toEqual([])
    expect(steps(BUILD_STAGES, 'in_review', false).map((x) => x.status)).toEqual(['done', 'done', 'done', 'now'])
  })

  it('an older engine refuses it as too old, not as a fault', () => {
    expect(apiError(404, JSON.stringify({ error: 'unknown action pr-now' }))).toBe('This copy of Flow is too old for that. Update Flow, then try again.')
    expect(actionVerb('pr-now')).toBe('open the pull request')
  })

  it('the demo card opens its PR in a moment, then the reviews’ findings arrive with nothing stopped', async () => {
    process.env.FLOW_APP_DEMO_PR_NOW = '1'
    try {
      const demo = new DemoPrNow(1000)
      const base = status('6-ready-to-test')
      const before = demo.status(PR_NOW_CARD.name, base)
      expect(prNowLine(before)).toBe(LEFT.join(' · '))
      expect(demo.action(PR_NOW_CARD.name, 'pr-now')).toBe(true)
      expect(() => demo.action(PR_NOW_CARD.name, 'pr-now')).toThrow(/already open/)
      expect(nextView(demo.status(PR_NOW_CARD.name, base)).says).toBe('Opening the pull request. Nothing needed from you.')
      await new Promise((r) => setTimeout(r, 1300))
      const after = demo.status(PR_NOW_CARD.name, base)
      expect(after.phase).toBe('finished')
      expect(nextView(after).notes).toEqual([{ text: 'Reviews still running; what they find shows here.' }])
      expect(after.needs_you).toEqual([])
      expect(demo.action('members-csv', 'pr-now')).toBe(false)
    } finally {
      delete process.env.FLOW_APP_DEMO_PR_NOW
    }
  })
})
