// The card's open list on the demo data (design.md "One list of what needs you"): for the cards FLOW_APP_DEMO_OPEN
// names, the status carries `open` as the engine's open_items builds it, from the demo's own findings, fixes, plan
// questions, plan review answers, steps and conflicts, so the app's tab counts, Reviews label and Next panel read it
// as they do from the engine. This stands in for the engine here; the app itself counts nothing. Invented demo data.
import type { OpenItem, OpenView } from '../shared/open'
import type { TaskStatus } from '../shared/types'

export const demoOpenCards = (): Set<string> =>
  new Set((process.env.FLOW_APP_DEMO_OPEN ?? '').split(',').map((s) => s.trim()).filter(Boolean))

const SHIP: OpenItem['blocks'] = ['finish', 'pr']

/** The open list a demo status implies, by the engine's rules (bin/flow open_items). */
export function demoOpen(s: TaskStatus): OpenView {
  const items: OpenItem[] = []
  const f = s.findings
  const blocking = new Set(f?.blocking ?? [])
  const queued = new Set(f?.queued ?? [])
  const skip = Boolean((s as { pr_now?: { opened?: string | null } | null }).pr_now?.opened)
  const early: string[] = []
  for (const x of f?.open ?? []) {
    if (x.confirmation_verdict === 'unconfirmed' || x.queued || queued.has(x.key)) continue
    if (x.pending_fix) {
      items.push({ kind: 'fix', key: x.key, title: x.title, tab: 'decisions', source: 'discuss', needs: false, blocks: skip ? [] : SHIP })
      continue
    }
    if (f?.early) {
      early.push(x.key)
      continue
    }
    const needs = blocking.has(x.key) && !skip
    items.push({ kind: 'finding', key: x.key, title: x.title, tab: 'decisions', source: (x as { found_in?: string }).found_in ?? 'current',
      needs, blocks: needs ? SHIP : [], severity: x.severity })
  }
  const plan = s.plan
  for (const q of plan?.valid ? plan.open_decisions ?? [] : [])
    if (!q.answer) items.push({ kind: 'question', key: `plan:${q.id}`, id: q.id, title: q.question, tab: 'decisions', source: 'plan', needs: true, blocks: plan?.approved ? [] : ['approve'] })
  const review = plan?.review
  if (plan?.valid && review?.verdict === 'revise' && !review.answered)
    for (const id of review.needed ?? []) {
      const x = review.findings.find((r) => r.id === id)
      items.push({ kind: 'plan_finding', key: `plan-review:${id}`, id, title: x?.title ?? id, tab: 'decisions', source: 'plan-review', needs: true, blocks: plan.approved ? [] : ['approve'] })
    }
  for (const n of s.needs_you ?? []) {
    if (n.code === 'test_needs_you' && !skip)
      for (const id of n.scenarios ?? []) items.push({ kind: 'step', key: id, id, title: s.test?.scenarios?.find((x) => x.id === id)?.name ?? id, tab: 'evidence', source: 'test', needs: true, blocks: [] })
    // A test whose replay broke: on Behaviour, holding nothing (bin/flow open_items "replay").
    if (n.code === 'replay_broke')
      for (const id of n.scenarios ?? []) {
        const t = s.test?.scenarios?.find((x) => x.id === id)
        const c = t?.replay_broke as { step?: number; of?: number; reason?: string } | undefined
        items.push({ kind: 'replay', key: `replay:${id}`, id, title: t?.name ?? id, tab: 'evidence', source: 'replay', needs: true, blocks: [],
          ...(c?.step ? { step: c.step, of: c.of, reason: c.reason } : {}) })
      }
    if (n.code === 'decision_conflict')
      for (const it of n.items ?? []) items.push({ kind: 'conflict', key: it.key, title: it.label, tab: 'decisions', source: 'record', needs: true, blocks: [] })
  }
  return { items, counts: counts(items), early, skipped: skip, choices_listed: false }
}

function counts(items: OpenItem[]): OpenView['counts'] {
  const kinds: OpenView['counts']['kinds'] = {}
  for (const i of items) {
    const k = (kinds[i.kind] ??= { needs: 0, look: 0 })
    if (i.needs) k.needs++
    else k.look++
  }
  return {
    tabs: { decisions: items.filter((i) => i.needs && i.tab === 'decisions').length, evidence: items.filter((i) => i.needs && i.tab === 'evidence').length },
    needs: items.filter((i) => i.needs).length,
    look: items.filter((i) => !i.needs && i.kind === 'finding').length,
    kinds,
    blocks: { approve: items.filter((i) => i.blocks.includes('approve')).length, finish: items.filter((i) => i.blocks.includes('finish')).length, pr: items.filter((i) => i.blocks.includes('pr')).length }
  }
}

/** The status with its open list, for a card FLOW_APP_DEMO_OPEN names. */
export const withDemoOpen = (name: string, s: TaskStatus): TaskStatus => (demoOpenCards().has(name) ? { ...s, open: demoOpen(s) } : s)
