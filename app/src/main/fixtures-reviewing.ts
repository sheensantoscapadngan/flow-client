// "Rate limit the login endpoint" while its reviews run (FLOW_APP_DEMO_REVIEWING=1): the code is written and through the
// simplicity check, so what Flow chose while writing it shows on Decisions and How it's built, each to change, with one
// quiet line on the Next panel (design.md section 50). All of it invented demo data.
import type { TaskStatus } from '../shared/types'

const CARD = 'login-rate-limit'
const RUN_STEPS = ['Build it', 'Check it is as simple as it can be', 'Review it', 'Fix what the reviews found', 'Try it end to end']
const REVIEWS: [string, string, 'done' | 'running'][] = [['review-bugs', 'Bugs', 'running'], ['review-security', 'Security', 'running'],
  ['review-impact', 'Impact', 'done'], ['review-robustness', 'Robustness', 'running'], ['review-conventions', 'Conventions', 'done']]

/** What Flow chose while building it, as the build reports it; `expect`: what someone using it would see. */
export const CHOSE = [
  { summary: 'The wait counts for the account, on every device', reason: 'The plan says how many tries, not whether the wait is per device. Counting per device lets someone go on from another one.',
    expect: [{ what: 'After 5 wrong passwords, signing in from another device says to wait too', via: 'screen' }] },
  { summary: 'The page says how many minutes are left', reason: 'The plan asks for a message, not what it says.',
    expect: [{ what: 'The sign-in page says "Try again in 12 minutes"', via: 'screen' }] },
  { summary: 'The count is kept in the sessions table', reason: 'It is already read on every sign-in, so nothing new is looked up.', expect: [] }
]

/** The card's record as the engine builds it while the reviews run: the choices nobody would see are on the record, the
 * others worth a second look. */
function record() {
  const at = stamp(9 * 60)
  const id = (i: number) => `deviation:${i + 1}`
  const of = (seen: boolean) => CHOSE.map((d, i) => [d, i] as const).filter(([d]) => Boolean(d.expect.length) === seen).map(([, i]) => id(i))
  return {
    behaviours: [], evidence: [],
    decisions: CHOSE.map((d, i) => ({ id: id(i), subject: id(i), question: d.summary, options: [], chosen: 'deviated', recommended: null, why: d.reason, who: 'claude', at,
      source: 'deviation', ref: { file: 'deviations.md' }, from: null, about: [], pending: false, conflicts: [], sources: ['deviation'], also: [], supersedes: null, superseded_by: null,
      kind: d.expect.length ? 'behaviour' : 'build', role: 'choice', code: [], status: 'current', settles: null,
      expect: d.expect.map((x, n) => ({ id: `E${n + 1}`, ...x, state: 'unchecked', refs: [] })), followed: { state: 'unchecked', refs: [], checked_at: null, basis: null, why: null } })),
    attention: { v: 1, needs: [], look: of(true).map((x) => ({ id: x, why: 'unasked', judged: true, where: { rows: [], code: [] } })), rest: { count: 1, ids: of(false), unseen: 0 }, notes: [], faults: [], off_page: [] }
  }
}

export const reviewing = (name: string): boolean => name === CARD && process.env.FLOW_APP_DEMO_REVIEWING === '1'

const stamp = (ago: number) => new Date(Date.now() - ago * 1000).toISOString().replace(/\.\d+Z$/, '+00:00')

export function reviewingDemo(name: string, s: TaskStatus): TaskStatus {
  if (!reviewing(name)) return s
  const at = stamp(9 * 60)
  const status = (n: string, was: string) => (n === 'implement' || n === 'gate' ? 'done' : (REVIEWS.find(([id]) => id === n)?.[2] ?? was))
  return { ...s, phase: 'building', running: [{ lock: 'run', command: 'run', pid: 1 }],
    next: { action: 'run', why: 'reviews to run', state: 'running' } as TaskStatus['next'],
    stages: (s.stages ?? []).map((x) => ({ ...x, status: status(x.name, x.status) })),
    run: { ...s.run!, deviations: CHOSE.map((d) => ({ ...d, verified: 'unchecked' })) } as TaskStatus['run'],
    decisions: CHOSE.map((d, i) => ({ subject: `deviation:${i + 1}`, source: 'deviation', question: d.summary, answer: 'deviated', reason: d.reason,
      ref: { file: 'deviations.md' }, at, status: 'current', expect: d.expect })) as unknown as TaskStatus['decisions'],
    record: record(),
    working: { command: 'run', phase: 'reviews', step: 3, of: 5, label: 'Review it', steps: RUN_STEPS, count: { done: 2, of: 5, unit: 'reviews' },
      started: stamp(6 * 60), command_started: stamp(31 * 60), estimate_s: 900, later_s: 1500, took: [1320, 180], last_output: stamp(8), pid: 1, state: 'running', at: stamp(0),
      detail: { unit: 'reviews', items: REVIEWS.map(([id, label, state], i) => ({ id, name: label, state, started: state === 'running' ? stamp(6 * 60) : null, took: state === 'done' ? 200 + i * 15 : null })) } }
  } as TaskStatus
}
