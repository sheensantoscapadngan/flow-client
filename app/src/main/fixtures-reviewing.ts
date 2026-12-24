// "Rate limit the login endpoint" while its reviews run (FLOW_APP_DEMO_REVIEWING=1): the code is written and through the
// simplicity check, so what Flow chose while writing it shows on Decisions and How it's built, each to change, with one
// quiet line on the Next panel (design.md section 50). Set to how its first tests stand (`waiting`, `running`, `done`,
// `changed`, `none`), they show too (section 51). All of it invented demo data.
import type { TaskStatus } from '../shared/types'

const CARD = 'login-rate-limit'
const stamp = (ago: number) => new Date(Date.now() - ago * 1000).toISOString().replace(/\.\d+Z$/, '+00:00')
/** When the first tests ended: one time, as it is told of once. */
const FINISHED = stamp(2 * 60)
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

/** What the plan says the change does, and the tests that will show it. */
const PLAN = {
  criteria: [
    { id: 'A1', text: 'After 5 wrong passwords in a row, signing in waits 15 minutes', question: 'behaves' },
    { id: 'A2', text: 'Once the wait is over, the right password signs in', question: 'behaves' },
    { id: 'A3', text: 'The wait holds in another browser too', question: 'rules' },
    { id: 'A4', text: 'Signing in with the right password starts the count again', question: 'rules' }
  ],
  scenarios: [
    { id: 'T1', name: 'The sixth try is told to wait', expected: 'The sign-in page says how long to wait', proves: ['A1'] },
    { id: 'T2', name: 'Signing in works once the wait is over', expected: 'The dashboard opens', proves: ['A2'] },
    { id: 'T3', name: 'Another browser has to wait too', expected: 'The sign-in page says how long to wait there', proves: ['A3'] },
    { id: 'T4', name: 'The right password starts the count again', expected: 'Four more wrong tries still show no wait', proves: ['A4'] }
  ]
}

/** What its first tests saw, as the engine tells it (bin/flow early_view). Pictures: scripts/make-behaviour-shots.mjs. */
const FIRST = [
  { id: 'T1', name: PLAN.scenarios[0].name, result: 'pass', saw: 'After the sixth try the page says "Too many tries. Try again in 12 minutes."', shots: ['early/test-shots/T1-1-wrong.png', 'early/test-shots/T1-2-wait.png'] },
  { id: 'T2', name: PLAN.scenarios[1].name, result: 'pass', saw: 'The dashboard opened with the right password', shots: ['early/test-shots/T2-1-signed-in.png'] },
  { id: 'T3', name: PLAN.scenarios[2].name, result: 'fail', saw: 'Signing in from a second browser went straight through while the first one still had to wait', shots: ['early/test-shots/T3-1-second-browser.png'] }
]

/** The first tests as they stand in each state of the demo. While they run, the first is in, without its pictures: those
 * land with the report. */
function early(state: string) {
  const none = { result: null, trying: false, saw: null, shots: [], video: null }
  const one = (x: (typeof FIRST)[number]) => ({ ...x, trying: false, video: null })
  const tests = state === 'waiting' ? FIRST.map((x) => ({ ...none, id: x.id, name: x.name }))
    : state === 'running' ? FIRST.map((x, i) => (i === 0 ? { ...one(x), shots: [] } : { ...none, id: x.id, name: x.name, trying: i === 1 }))
    : state === 'none' ? [] : FIRST.map(one)
  const status = state === 'changed' ? 'done' : state === 'none' ? 'skipped' : state
  return { status, why: state === 'none' ? 'app' : null, started: stamp(5 * 60), finished: ['done', 'changed'].includes(state) ? FINISHED : null, changed: state === 'changed', tests }
}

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

/** What the demo is asked to show: '1', or how the first tests stand. */
const asked = () => process.env.FLOW_APP_DEMO_REVIEWING || ''
export const reviewing = (name: string): boolean => name === CARD && Boolean(asked())

export function reviewingDemo(name: string, s: TaskStatus): TaskStatus {
  if (!reviewing(name)) return s
  const at = stamp(9 * 60)
  const status = (n: string, was: string) => (n === 'implement' || n === 'gate' ? 'done' : (REVIEWS.find(([id]) => id === n)?.[2] ?? was))
  return { ...s, phase: 'building', running: [{ lock: 'run', command: 'run', pid: 1 }],
    next: { action: 'run', why: 'reviews to run', state: 'running' } as TaskStatus['next'],
    stages: (s.stages ?? []).map((x) => ({ ...x, status: status(x.name, x.status) })),
    plan: { ...s.plan!, ...PLAN } as TaskStatus['plan'], ...(asked() === '1' ? {} : { early: early(asked()) }),
    run: { ...s.run!, deviations: CHOSE.map((d) => ({ ...d, verified: 'unchecked' })) } as TaskStatus['run'],
    decisions: CHOSE.map((d, i) => ({ subject: `deviation:${i + 1}`, source: 'deviation', question: d.summary, answer: 'deviated', reason: d.reason,
      ref: { file: 'deviations.md' }, at, status: 'current', expect: d.expect })) as unknown as TaskStatus['decisions'],
    record: record(),
    working: { command: 'run', phase: 'reviews', step: 3, of: 5, label: 'Review it', steps: RUN_STEPS, count: { done: 2, of: 5, unit: 'reviews' },
      started: stamp(6 * 60), command_started: stamp(31 * 60), estimate_s: 900, later_s: 1500, took: [1320, 180], last_output: stamp(8), pid: 1, state: 'running', at: stamp(0),
      detail: { unit: 'reviews', items: REVIEWS.map(([id, label, state], i) => ({ id, name: label, state, started: state === 'running' ? stamp(6 * 60) : null, took: state === 'done' ? 200 + i * 15 : null })) } }
  } as TaskStatus
}
