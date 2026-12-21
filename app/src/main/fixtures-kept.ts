// Confirmed findings are never hidden (design.md section 32), on demo data: FLOW_APP_DEMO_KEPT names review cards as
// `<card>:<state>`, laid over the review's "3-triage" snapshot. `stopped`: a review started again and stopped
// part-way, so its stages are stopped and two candidates wait for their check; `pushed`: the author pushed, so the
// reviews are of older code and two findings are about code that changed since. Either way every finding the finished
// review confirmed is listed and decided as before.
import type { TaskStatus } from '../shared/types'

type Kept = 'stopped' | 'pushed'

/** The cards FLOW_APP_DEMO_KEPT names, each with its state. */
export function keptCards(): Map<string, Kept> {
  const out = new Map<string, Kept>()
  for (const part of (process.env.FLOW_APP_DEMO_KEPT ?? '').split(',')) {
    const [name, state] = part.trim().split(':')
    if (name && (state === 'stopped' || state === 'pushed')) out.set(name, state)
  }
  return out
}

/** The findings whose own code the push changed. */
export const KEPT_CHANGED = ['SEC-1', 'ROB-1']

/** The triage snapshot as flow status gives it in that state. */
export function keptOver(state: Kept, s: TaskStatus): TaskStatus {
  const out: TaskStatus = structuredClone(s)
  out.phase = 'reviewing'
  out.stages = (out.stages ?? []).map((st) => (st.name === 'gate' || st.name.startsWith('review-') ? { ...st, status: state === 'stopped' ? 'stopped' : 'stale' } : st))
  if (out.findings) {
    out.findings = state === 'stopped' ? { ...out.findings, unchecked: 2 }
      : { ...out.findings, open: out.findings.open.map((f) => (KEPT_CHANGED.includes(f.id) ? { ...f, changed: true } : f)) }
  }
  return out
}
