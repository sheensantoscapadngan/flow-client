// A Next panel with much to say, on demo data, for the rule that a conversation keeps its room (shared/room.ts).
// FLOW_APP_DEMO_LONG_PANEL names build cards, comma-separated, each as `name` or `name:how`:
//   stop   (the default) the card's build stopped on an error whose first line runs to several lines of the panel;
//   notes  nothing holds the card, and the panel has lines beyond what it already says: the last build failed (its
//          log one click away, fixtures/task/logs/), and what starting it again keeps.
// The status carries the stop and the last attempt as bin/flow writes them (next.stopped, next.last).
import type { TaskStatus } from '../shared/types'

const LOG = 'logs/app-run-20261218-091500.log'
// One line, as a tool prints a failed command: the panel's sentence is this line.
const ERROR = 'the build could not start the app for its tests: `docker compose -f deploy/compose.yml -f deploy/compose.test.yml up --wait web worker mailer search` ended with exit code 1 after 4 min 12 s, ' +
  'because the container shop-search-1 never became healthy (its health check `curl -fsS http://localhost:9200/_cluster/health?wait_for_status=yellow&timeout=5s` failed 30 times in a row), ' +
  'and the web container then stopped with "search is not reachable at http://search:9200, giving up after 30 attempts"'

type How = 'stop' | 'notes'

function cards(): Map<string, How> {
  return new Map((process.env.FLOW_APP_DEMO_LONG_PANEL ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => s.split(':') as [string, string?]).map(([name, how]) => [name, how === 'notes' ? 'notes' : 'stop']))
}

/** A build card's status as `flow status --json` gives it with that much to say; any other card's as it is. */
export function longPanelDemo(name: string, s: TaskStatus): TaskStatus {
  const how = cards().get(name)
  if (!how) return s
  const next = s.next ?? { action: 'run', why: '' }
  if (how === 'stop')
    return { ...s, phase: 'needs_you', running: [], working: null,
      next: { ...next, action: 'run', state: 'stopped', stopped: { command: 'run', why: 'failed', error: ERROR, action: 'run' }, last: null } } as TaskStatus
  return { ...s,
    next: { ...next, last: { command: 'run', why: 'failed', error: ERROR.split(',')[0], at: new Date().toISOString(), ran_s: 252, log: LOG, resume: { mode: 'again' }, start_over: null } } } as TaskStatus
}
