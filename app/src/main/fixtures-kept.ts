// Confirmed findings are never hidden (design.md section 32), on demo data: FLOW_APP_DEMO_KEPT names review cards as
// `<card>:<state>`, laid over the review's "3-triage" snapshot. `stopped`: a review started again and stopped
// part-way, so its stages are stopped and two candidates wait for their check; `pushed`: the author pushed, so the
// reviews are of older code and two findings are about code that changed since; `again`: after the push the review
// started again and was stopped once the robustness review had finished on the newer code, which no longer finds its
// finding, so that one is under No longer found and the security one is still about changed code. Either way every
// finding the finished review confirmed is listed and decided as before.
import type { TaskStatus } from '../shared/types'

type Kept = 'stopped' | 'pushed' | 'again'
const KEPT: readonly Kept[] = ['stopped', 'pushed', 'again']

/** The cards FLOW_APP_DEMO_KEPT names, each with its state. */
export function keptCards(): Map<string, Kept> {
  const out = new Map<string, Kept>()
  for (const part of (process.env.FLOW_APP_DEMO_KEPT ?? '').split(',')) {
    const [name, state] = part.trim().split(':')
    if (name && KEPT.includes(state as Kept)) out.set(name, state as Kept)
  }
  return out
}

/** The findings whose own code the push changed. */
export const KEPT_CHANGED = ['SEC-1', 'ROB-1']

/** The review that ran again on the newer code in `again`, and the finding it no longer finds. */
const AGAIN = { review: 'review-robustness', gone: 'ROB-1', why: 'The robustness review ran again on the newer code and no longer finds it.' }

/** The triage snapshot as flow status gives it in that state. */
export function keptOver(state: Kept, s: TaskStatus): TaskStatus {
  const out: TaskStatus = structuredClone(s)
  out.phase = 'reviewing'
  const review = (name: string) => name === 'gate' || name.startsWith('review-')
  out.stages = (out.stages ?? []).map((st) => (!review(st.name) || (state === 'again' && st.name === AGAIN.review) ? st
    : { ...st, status: state === 'pushed' ? 'stale' : 'stopped' }))
  if (!out.findings) return out
  if (state === 'stopped') {
    out.findings = { ...out.findings, unchecked: 2 }
    return out
  }
  const changed = out.findings.open.map((f) => (KEPT_CHANGED.includes(f.id) ? { ...f, changed: true } : f))
  if (state === 'pushed') {
    out.findings = { ...out.findings, open: changed }
    return out
  }
  // What the newer review no longer finds leaves the open list and the triage's groups, saying why.
  const gone = out.findings.open.find((f) => f.id === AGAIN.gone)
  const key = gone?.key
  out.findings = { ...out.findings, open: changed.filter((f) => f.id !== AGAIN.gone), resolved: gone ? [{ ...gone, resolved: AGAIN.why }] : [] }
  if (out.triage && key) {
    out.triage.groups = out.triage.groups.map((g) => ({ ...g, keys: g.keys.filter((k) => k !== key),
      by_likelihood: g.by_likelihood?.map((l) => ({ ...l, keys: l.keys.filter((k) => k !== key) })) }))
  }
  return out
}
