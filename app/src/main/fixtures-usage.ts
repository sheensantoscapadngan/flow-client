// The demo's What this card used (design.md section 33): invented counts that grow with how far a card got, in the
// engine's own shape (lib/flowusage.py card_view). Code review runs partly on a tool that says no cost, as Flow's mix
// does, so its cost is marked short.
import type { CardUsage, UsageSum } from '../shared/usage'

type Row = CardUsage['roles'][number]

const sum = (tokens: number, cost: number | null, runs: number, seconds: number, unpriced = false): UsageSum =>
  ({ tokens, cost, unpriced, runs, seconds })

// Each kind of work a build card does, from the stage it first runs in (the demo's snapshots, 0-6), and its counts.
const BUILD: { at: number; row: Row }[] = [
  { at: 0, row: { id: 'build', label: 'Building', ...sum(2_350_000, 6.12, 9, 2460) } },
  { at: 0, row: { id: 'plan_review', label: 'Plan review', ...sum(410_000, 2.85, 2, 380) } },
  { at: 4, row: { id: 'code_review', label: 'Code review', ...sum(1_480_000, 1.96, 11, 1320, true) } },
  { at: 5, row: { id: 'testing', label: 'Testing', ...sum(1_210_000, 3.41, 3, 1140) } },
  { at: 6, row: { id: 'writeups', label: 'Write-ups', ...sum(640_000, 0.88, 7, 510) } },
  { at: 0, row: { id: 'default', label: 'Chats and other work', ...sum(96_000, 0.31, 4, 95) } }
]
const REVIEW: Row[] = [
  { id: 'code_review', label: 'Code review', ...sum(1_920_000, 2.74, 12, 1610, true) },
  { id: 'writeups', label: 'Write-ups', ...sum(520_000, 0.71, 6, 430) },
  { id: 'default', label: 'Chats and other work', ...sum(64_000, 0.2, 3, 70) }
]
const ORDER = ['default', 'build', 'testing', 'plan_review', 'code_review', 'writeups']

/** A demo card's usage: a build card's grows with its stage (`at`, the demo's snapshot); a review's is one review. */
export function demoUsage(kind: 'build' | 'review', at: number): CardUsage {
  const rows = (kind === 'review' ? REVIEW : BUILD.filter((b) => at >= b.at).map((b) => b.row))
    .slice().sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
  const total = rows.reduce((t, r) => ({
    tokens: t.tokens + r.tokens, cost: (t.cost ?? 0) + (r.cost ?? 0), unpriced: t.unpriced || r.unpriced,
    runs: t.runs + r.runs, seconds: t.seconds + r.seconds
  }), sum(0, 0, 0, 0))
  return { roles: rows.map((r) => ({ ...r })), total: { ...total, cost: Math.round((total.cost ?? 0) * 100) / 100 } }
}
