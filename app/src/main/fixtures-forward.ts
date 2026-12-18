// The stage a demo card has reached, as the engine keeps it (bin/flow note_reached, status `reached`): the furthest of
// where its recording is, where its work is now, and where it was before. Nothing lowers it, the plan reopened included
// (design.md section 24). And, with FLOW_APP_DEMO_FORWARD=1, rework inside a stage as the engine reports it
// (lib/flowprogress.py set_round, reworking):
//   "Export members as CSV"           edits made while discussing it are being re-checked: the run is in its second
//                                     review-fix round, re-reviewing 3 fixes, and the card stays in Discussion;
//   "Rate limit the login endpoint"   the simplicity check sent the build back twice: attempt 3, with its reason.
import { BUILD_STAGES, buildStage, type BuildStage } from '../shared/stages'
import type { TaskStatus } from '../shared/types'

const rank = (s: string | null | undefined) => BUILD_STAGES.findIndex((x) => x.id === s)

/** The card's status with the furthest stage it reached, `at` its recording's stage; `kept` is what it reached before. */
export function withReached(s: TaskStatus, at: BuildStage, kept: string | null | undefined): { status: TaskStatus; reached: BuildStage } {
  const best = [kept, at, buildStage(s)].reduce<BuildStage>((a, b) => (rank(b) > rank(a) ? (b as BuildStage) : a), 'planning')
  return { status: { ...s, reached: { stage: best } }, reached: best }
}

const T = () => Date.now()
const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+00:00')
const RUN_STEPS = ['Build it', 'Check it is as simple as it can be', 'Review it', 'Fix what the reviews found', 'Try it end to end']
const LANES = [['review-bugs', 'Bugs'], ['review-impact', 'Impact'], ['gate', 'Simplicity'], ['review-robustness', 'Robustness']]

/** FLOW_APP_DEMO_FORWARD: a card's run redoing earlier work inside the stage it reached. */
export function forwardDemo(name: string, s: TaskStatus): TaskStatus {
  if (process.env.FLOW_APP_DEMO_FORWARD !== '1') return s
  const began = T()
  const base = { command: 'run', of: 5, steps: RUN_STEPS, count: null, command_started: stamp(began - 70 * 60_000), later_s: 900,
    last_output: stamp(began - 20_000), pid: 1, state: 'running', output: [], at: stamp(began) }
  if (name === 'members-csv') {
    return { ...s, phase: 'building', running: [{ lock: 'run', command: 'run', pid: 1 }], needs_you: [],
      next: { action: 'run', why: 'reviews to run', state: 'running' } as TaskStatus['next'], reached: { stage: 'discussion' },
      working: { ...base, phase: 'autofix', step: 4, label: 'Fix what the reviews found', started: stamp(began - 50 * 60_000), estimate_s: 900,
        took: [1260, 290, 610], rework: 'edits',
        round: { kind: 'fix', n: 2, of: 3, why: null, doing: 'reviewing', count: 3, started: stamp(began - 4 * 60_000), estimate_s: 600 },
        detail: { unit: 'reviews', items: LANES.map(([id, label], i) => ({ id, name: label, state: i < 2 ? 'done' : 'running',
          started: i < 2 ? null : stamp(began - 3 * 60_000), took: i < 2 ? 95 + i * 20 : null })) } } } as TaskStatus
  }
  if (name === 'login-rate-limit') {
    return { ...s, phase: 'building', running: [{ lock: 'run', command: 'run', pid: 1 }],
      next: { action: 'run', why: 'the simplicity gate failed', state: 'running' } as TaskStatus['next'], reached: { stage: 'building' },
      working: { ...base, phase: 'simplicity', step: 2, label: 'Check it is as simple as it can be', started: stamp(began - 40 * 60_000),
        estimate_s: 300, took: [1300], detail: null,
        round: { kind: 'build', n: 3, of: 3, why: 'simplicity', doing: 'building', count: null, started: stamp(began - 2 * 60_000), estimate_s: 600 } } } as TaskStatus
  }
  return s
}
