// The demo's stand-in for bringing a change up to date with its base branch (design.md section 36, `flow
// update-base`). FLOW_APP_DEMO_BASE names the cards and how each starts, as JSON: {"report-timezones": "conflict"} is
// two commits behind main with a conflict; "behind" is three commits behind with none. Update or Resolve runs for a
// moment; a clean merge ends up to date and pushed, a conflict waits with what Flow resolved until Push or Undo.
// "removed" is a conflict where main deleted a file the change edited: Flow deletes it too, and it waits with that
// file listed first. "refused" is a resolution Flow won't take by itself: the update stops with what it resolved
// kept, to use (it then waits for Push) or discard.
import type { ActionName, TaskStatus } from '../shared/types'

type Raw = Record<string, unknown>
type Mode = 'behind' | 'conflict' | 'removed' | 'refused' | 'current'
const MODES: Mode[] = ['behind', 'conflict', 'removed', 'refused', 'current']
const conflicting = (m: Mode) => m === 'conflict' || m === 'removed' || m === 'refused'

interface DemoCard {
  mode: Mode
  busy: boolean
  /** When the update running now began. */
  began: number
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

// Main removed the old report page the change had edited: Flow's resolution deletes it, and says where its work went.
const REMOVED = {
  file: 'src/reports/LegacyReport.tsx',
  branch: 'Shows the timezone’s short name on the old report page.',
  base: 'Main removed the old report page.',
  kept: 'Deleted: nothing opens the old page any more, and the timezone’s short name is shown by src/reports/ReportRow.tsx.',
  deleted: true,
  diff: ''
}
const REMOVED_LOOK = { file: REMOVED.file, deleted: true, why: 'Deleted with the old report page main removed; the timezone’s short name it showed is in src/reports/ReportRow.tsx.' }
// A resolution Flow won't take by itself: it deleted a file both sides still have.
const REFUSED = { ...CONFLICTS[1], deleted: true, kept: 'Deleted: the row is drawn by the new report table.', diff: '' }
const REFUSED_LOOK = { file: REFUSED.file, deleted: true, why: 'Deleted: the row is drawn by the new report table.' }
const REFUSED_WHY = `Flow's resolution deleted ${REFUSED.file}, which the change and main both still have; Flow doesn't delete the change's work by itself`

/** What Resolve leaves on a card, by how it starts: the files it resolved and what the person reads first. */
function resolved(mode: Mode): { conflicts: Raw[]; look: Raw[] } {
  if (mode === 'removed') return { conflicts: [CONFLICTS[0], REMOVED], look: [REMOVED_LOOK] }
  if (mode === 'refused') return { conflicts: [CONFLICTS[0], REFUSED], look: [REFUSED_LOOK] }
  return { conflicts: CONFLICTS, look: [] }
}

/** The stop a waiting or stopped update shows, in the engine's words (bin/flow base_update_stop). */
function stopOf(update: Raw): Raw {
  const deleted = ((update.repos as Raw[])[0].look as Raw[]).length
  const first = deleted ? 'Flow deleted 1 file. Read why first, then' : 'Read what Flow kept, then'
  const kept = update.state === 'kept'
  return { code: 'base_update_waiting', blocks: false, action: 'update-base', action_label: 'Review the update',
    title: kept ? 'The update from main stopped' : `Flow resolved ${((update.repos as Raw[])[0].conflicts as Raw[]).length} conflicts with main`,
    detail: kept ? `${REFUSED_WHY}. Flow kept what it resolved. ${first} use it or discard it.` : `${first} push it or undo it.` }
}

/** The cards FLOW_APP_DEMO_BASE names, and how each starts. */
function demoBase(): Map<string, Mode> {
  try {
    const plan = JSON.parse(process.env.FLOW_APP_DEMO_BASE || '{}') as Record<string, string>
    return new Map(Object.entries(plan).filter(([, m]) => MODES.includes(m as Mode)) as [string, Mode][])
  } catch {
    return new Map()
  }
}

export class DemoBase {
  private cards = new Map<string, DemoCard>()

  constructor(private speed = 1) {
    for (const [name, mode] of demoBase()) this.cards.set(name, { mode, busy: false, began: 0, update: null })
  }

  has(name: string): boolean {
    return this.cards.has(name)
  }

  /** The card's status with its `base`, the update running (and its step) while it runs, and the stop while it
   * waits or has stopped with its work kept. */
  status(name: string, s: TaskStatus): TaskStatus {
    const c = this.cards.get(name)
    if (!c) return s
    const conflicts = conflicting(c.mode)
    const files = resolved(c.mode).conflicts.map((x) => String(x.file))
    const behind = conflicts ? 2 : c.mode === 'behind' ? 3 : 0
    const repo = { name: 'app', worktree: s.task?.worktree ?? null, base: 'main', base_ref: 'origin/main', primary: true, behind, ahead: 4,
      conflicts, files: conflicts ? files : [],
      github: s.pr?.url ? { mergeable: !conflicts, merge_state: conflicts ? 'dirty' : c.mode === 'behind' ? 'behind' : 'clean', conflicts, behind: c.mode !== 'current' } : null,
      fetched_at: Date.now() / 1000, fetch_error: null, error: null }
    // GitHub agrees: a PR whose branch conflicts with main says so, and cannot be merged until it is resolved.
    const pr = s.pr?.url ? { ...s.pr, conflicts } : s.pr
    const out = { ...s, pr, base: { repos: [repo], update: c.busy ? { state: 'running', method: 'merge', has_pr: Boolean(s.pr?.url), findings: 0, repos: [] } : c.update } } as TaskStatus
    if (c.busy) {
      // The step the engine's progress names (lib/flowprogress.py STEPS["update-base"]): resolving, where it conflicts.
      const at = new Date(c.began).toISOString().replace(/\.\d+Z$/, '+00:00')
      const working = { command: 'update-base', of: 3, steps: ['Bring in the base branch', 'Resolve the conflicts', 'Check the merge'],
        phase: conflicts ? 'resolve' : 'merge', step: conflicts ? 2 : 1, label: conflicts ? 'Resolve the conflicts' : 'Bring in the base branch',
        count: null, detail: null, started: at, command_started: at, estimate_s: conflicts ? 300 : 30, later_s: 300, last_output: at, pid: 1,
        state: 'running', output: [], at, took: conflicts ? [2] : [] }
      return { ...out, running: [{ lock: 'run', command: 'update-base', pid: 1 }], working, next: { action: 'wait', why: 'update-base is running' } } as TaskStatus
    }
    if (c.update?.state === 'waiting' || (c.update?.state === 'kept' && c.update.usable))
      out.needs_you = [...(s.needs_you ?? []), stopOf(c.update)] as TaskStatus['needs_you']
    return out
  }

  /** update-base, its Push and its Undo, and Use it of an update that stopped; true when it was one of these. */
  action(name: string, action: ActionName, s: TaskStatus): boolean {
    const c = this.cards.get(name)
    if (!c || !action.startsWith('update-base')) return false
    const waiting = c.update?.state === 'waiting'
    const kept = c.update?.state === 'kept'
    const hasPr = Boolean(s.pr?.url)
    const repoOf = (mode: Mode, over: Raw = {}): Raw => ({ name: 'app', base: 'main', commits: 2, pushed: false, push_error: null, left: [], ...resolved(mode), ...over })
    // Not scaled by the speed: the card's poll has to see the update running.
    const later = (then: () => void) => {
      c.busy = true
      c.began = Date.now()
      setTimeout(() => {
        c.busy = false
        then()
      }, Math.max(1500, 2500 / this.speed))
    }
    if (action === 'update-base') {
      if (c.busy) throw new Error('Flow is busy with this change (flow update-base). Update it once that is done.')
      if (waiting) throw new Error('The last update from the base branch is waiting for you. Push it with `flow update-base --push`, or undo it with `flow update-base --undo`.')
      later(() => {
        if (c.mode === 'refused') {
          c.update = { state: 'kept', usable: true, method: 'merge', has_pr: hasPr, findings: 0, error: REFUSED_WHY, repos: [repoOf(c.mode)] }
        } else if (conflicting(c.mode)) {
          c.update = { state: 'waiting', method: 'merge', has_pr: hasPr, findings: 0, error: null, repos: [repoOf(c.mode)] }
        } else {
          c.update = { state: 'done', method: 'merge', has_pr: hasPr, findings: 0, error: null,
            repos: [repoOf(c.mode, { commits: 3, pushed: hasPr, conflicts: [], look: [] })] }
          c.mode = 'current'
        }
      })
      return true
    }
    if (action === 'update-base-accept') {
      if (!kept) throw new Error('no update from the base branch has work kept to use')
      // What was kept goes on the branch, and waits for Push like any update.
      const repos = c.update!.repos
      later(() => (c.update = { state: 'waiting', method: 'merge', has_pr: hasPr, findings: 0, error: null, repos }))
      return true
    }
    if (kept && action === 'update-base-undo') {
      c.update = { ...c.update, state: 'undone', usable: false }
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
