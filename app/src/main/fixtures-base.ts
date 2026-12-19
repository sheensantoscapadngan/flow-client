// The demo's stand-in for bringing a change up to date with its base branch (design.md section 36, `flow
// update-base`). FLOW_APP_DEMO_BASE names the cards and how each starts, as JSON: {"report-timezones": "conflict"} is
// two commits behind main with a conflict; "behind" is three commits behind with none. Update or Resolve runs for a
// moment; a clean merge ends up to date and pushed, a conflict waits with what Flow resolved until Push or Undo.
import type { ActionName, TaskStatus } from '../shared/types'

type Raw = Record<string, unknown>
type Mode = 'behind' | 'conflict' | 'current'

interface DemoCard {
  mode: Mode
  busy: boolean
  update: Raw | null
}

const CONFLICTS = [
  {
    file: 'src/reports/format.ts',
    branch: 'Formats each report time in the viewer’s timezone.',
    base: 'Main moved the date format into a shared helper and added the week number.',
    kept: 'The shared helper with the week number, called with the viewer’s timezone.',
    diff: [
      'diff --cc src/reports/format.ts',
      'index 3b18e51,9c2f4a0..5d0e7b2',
      '--- a/src/reports/format.ts',
      '+++ b/src/reports/format.ts',
      '@@@ -4,7 -4,7 +4,7 @@@',
      "  import { formatDate } from '../shared/dates'",
      '  ',
      '  export function reportTime(at: Date, viewer: Viewer): string {',
      '- return at.toLocaleString(undefined, { timeZone: viewer.timezone })',
      ' -  return formatDate(at, { week: true })',
      '++  return formatDate(at, { week: true, timeZone: viewer.timezone })',
      '  }'
    ].join('\n')
  },
  {
    file: 'src/reports/ReportRow.tsx',
    branch: 'Shows the timezone’s short name after the time.',
    base: 'Main renamed the row’s `when` prop to `at`.',
    kept: 'The new `at` prop, with the timezone’s short name after the time.',
    diff: [
      'diff --cc src/reports/ReportRow.tsx',
      'index 71c0d2e,a4e9b13..0f5c8d1',
      '--- a/src/reports/ReportRow.tsx',
      '+++ b/src/reports/ReportRow.tsx',
      '@@@ -12,5 -12,5 +12,5 @@@',
      '  <td className="time">',
      '-   {reportTime(row.when, viewer)} <abbr>{zoneName(viewer)}</abbr>',
      ' -   {reportTime(row.at, viewer)}',
      '++   {reportTime(row.at, viewer)} <abbr>{zoneName(viewer)}</abbr>',
      '  </td>'
    ].join('\n')
  }
]

/** The cards FLOW_APP_DEMO_BASE names, and how each starts. */
function demoBase(): Map<string, Mode> {
  try {
    const plan = JSON.parse(process.env.FLOW_APP_DEMO_BASE || '{}') as Record<string, string>
    return new Map(Object.entries(plan).filter(([, m]) => m === 'behind' || m === 'conflict' || m === 'current') as [string, Mode][])
  } catch {
    return new Map()
  }
}

export class DemoBase {
  private cards = new Map<string, DemoCard>()

  constructor(private speed = 1) {
    for (const [name, mode] of demoBase()) this.cards.set(name, { mode, busy: false, update: null })
  }

  has(name: string): boolean {
    return this.cards.has(name)
  }

  /** The card's status with its `base`, the update running while it runs, and the stop while it waits. */
  status(name: string, s: TaskStatus): TaskStatus {
    const c = this.cards.get(name)
    if (!c) return s
    const behind = c.mode === 'conflict' ? 2 : c.mode === 'behind' ? 3 : 0
    const repo = { name: 'app', worktree: s.task?.worktree ?? null, base: 'main', base_ref: 'origin/main', primary: true, behind, ahead: 4,
      conflicts: c.mode === 'conflict', files: c.mode === 'conflict' ? CONFLICTS.map((x) => x.file) : [],
      github: s.pr?.url ? { mergeable: c.mode !== 'conflict', merge_state: c.mode === 'conflict' ? 'dirty' : c.mode === 'behind' ? 'behind' : 'clean', conflicts: c.mode === 'conflict', behind: c.mode !== 'current' } : null,
      fetched_at: Date.now() / 1000, fetch_error: null, error: null }
    // GitHub agrees: a PR whose branch conflicts with main says so, and cannot be merged until it is resolved.
    const pr = s.pr?.url ? { ...s.pr, conflicts: c.mode === 'conflict' } : s.pr
    const out = { ...s, pr, base: { repos: [repo], update: c.busy ? { state: 'running', method: 'merge', has_pr: Boolean(s.pr?.url), findings: 0, repos: [] } : c.update } } as TaskStatus
    if (c.busy) return { ...out, running: [{ lock: 'run', command: 'update-base', pid: 1 }], next: { action: 'wait', why: 'update-base is running' } } as TaskStatus
    if (c.update?.state === 'waiting')
      out.needs_you = [...(s.needs_you ?? []), { code: 'base_update_waiting', blocks: false, action: 'update-base', action_label: 'Review the update',
        title: `Flow resolved ${CONFLICTS.length} conflicts with main`, detail: 'Read what Flow kept, then push it or undo it.' }]
    return out
  }

  /** update-base, its Push and its Undo; true when it was one of these. */
  action(name: string, action: ActionName, s: TaskStatus): boolean {
    const c = this.cards.get(name)
    if (!c || !action.startsWith('update-base')) return false
    const waiting = c.update?.state === 'waiting'
    if (action === 'update-base') {
      if (c.busy) throw new Error('Flow is busy with this change (flow update-base). Update it once that is done.')
      if (waiting) throw new Error('The last update from the base branch is waiting for you. Push it with `flow update-base --push`, or undo it with `flow update-base --undo`.')
      c.busy = true
      const hasPr = Boolean(s.pr?.url)
      // Not scaled by the speed: the card's poll has to see the update running.
      setTimeout(() => {
        c.busy = false
        if (c.mode === 'conflict') {
          c.update = { state: 'waiting', method: 'merge', has_pr: hasPr, findings: 0, error: null,
            repos: [{ name: 'app', base: 'main', commits: 2, pushed: false, push_error: null, conflicts: CONFLICTS }] }
        } else {
          c.update = { state: 'done', method: 'merge', has_pr: hasPr, findings: 0, error: null,
            repos: [{ name: 'app', base: 'main', commits: 3, pushed: hasPr, push_error: null, conflicts: [] }] }
          c.mode = 'current'
        }
      }, Math.max(1500, 2500 / this.speed))
      return true
    }
    if (!waiting) throw new Error('no update from the base branch is waiting')
    if (action === 'update-base-push') {
      c.update = { ...c.update, state: 'done', repos: (c.update!.repos as Raw[]).map((r) => ({ ...r, pushed: Boolean(c.update!.has_pr) })) }
      c.mode = 'current'
    } else {
      c.update = { ...c.update, state: 'undone' }
    }
    return true
  }
}
