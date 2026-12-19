// What the AI tools used (design.md section 33, "What the work used"): the engine records every run's tokens, and the
// cost where the tool says one (lib/flowusage.py). This turns its sums into plain words: a card's What this card used
// (GET /api/tasks/<task>/usage), and each role's last 7 days on the Models page. Pure, for the tests.

/** One sum: the runs' tokens, their cost where a tool said one (null when none did), and whether some runs had none. */
export interface UsageSum {
  tokens: number
  cost: number | null
  unpriced: boolean
  runs: number
  seconds: number
}

/** What one card used: each kind of work it did (a role, in the Models page's order), and the whole. */
export interface CardUsage {
  roles: (UsageSum & { id: string; label: string })[]
  total: UsageSum
}

/** 1.2M tokens, 45K tokens, 4.5K tokens, 820 tokens. */
export function tokenWords(n: number): string {
  const v = Math.max(0, Math.round(n || 0))
  if (v < 1000) return `${v} token${v === 1 ? '' : 's'}`
  const short = v < 9950 ? `${(v / 1e3).toFixed(1)}K` : v < 999_500 ? `${Math.round(v / 1e3)}K`
    : v < 9_950_000 ? `${(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1e6)}M`
  return `${short.replace(/\.0([KM])$/, '$1')} tokens`
}

/** about $3.40; at least $3.40 when some runs gave no cost; null when none gave one. */
export function costWords(cost: number | null | undefined, unpriced = false): string | null {
  if (cost == null || !Number.isFinite(cost)) return null
  // Next to runs without a price, a fraction of a cent says nothing.
  if (cost < 0.005) return unpriced ? null : 'under $0.01'
  return `${unpriced ? 'at least' : 'about'} $${cost >= 100 ? Math.round(cost) : cost.toFixed(2)}`
}

/** 1.2M tokens, about $3.40. */
export function usageWords(s: Pick<UsageSum, 'tokens' | 'cost' | 'unpriced'>): string {
  const c = costWords(s.cost, s.unpriced)
  return c ? `${tokenWords(s.tokens)}, ${c}` : tokenWords(s.tokens)
}

/** How long the work ran, roughly: 40 seconds, 12 minutes, 1 hour 5 minutes. */
export function timeWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds || 0))
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`
  const h = Math.floor(m / 60)
  const rest = m % 60
  return `${h} hour${h === 1 ? '' : 's'}${rest ? ` ${rest} minute${rest === 1 ? '' : 's'}` : ''}`
}

export interface UsageLine {
  id: string
  /** "Testing" */
  label: string
  /** "1.2M tokens, about $3.40" */
  words: string
  /** "12 minutes of work" */
  time: string
}

/** The panel's lines: each kind of work the card did, then the whole; nothing when it used nothing recorded yet. */
export function usageLines(u: CardUsage | null | undefined): { rows: UsageLine[]; total: UsageLine | null; note: string | null } {
  const roles = (u?.roles ?? []).filter((r) => r.tokens > 0)
  if (!u || !roles.length) return { rows: [], total: null, note: null }
  const line = (id: string, label: string, s: UsageSum): UsageLine =>
    ({ id, label, words: usageWords(s), time: `${timeWords(s.seconds)} of work` })
  const priced = roles.some((r) => r.cost != null)
  return {
    rows: roles.map((r) => line(r.id, r.label, r)),
    total: roles.length > 1 ? line('total', 'In all', u.total) : null,
    // Codex and Gemini say how many tokens they used, never what it cost.
    note: roles.some((r) => r.unpriced) ? (priced ? 'Some tools don’t say what a run cost, so the cost counts only the ones that do.'
      : 'These tools say how many tokens a run used, not what it cost.') : null
  }
}

/** A role's last 7 days on the Models page: "Last 7 days: 1.2M tokens, about $3.40", or null when it ran nothing. */
export function weekWords(s: UsageSum | null | undefined): string | null {
  return s && s.tokens > 0 ? `Last 7 days: ${usageWords(s)}` : null
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

function toSum(raw: unknown): UsageSum {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return { tokens: num(o.tokens), cost: typeof o.cost === 'number' && Number.isFinite(o.cost) && o.cost >= 0 ? o.cost : null,
    unpriced: o.unpriced === true, runs: num(o.runs), seconds: num(o.seconds) }
}

/** The engine's answer, as the app reads it: anything missing or malformed counts as nothing. */
export function toCardUsage(raw: unknown): CardUsage {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const roles = Array.isArray(o.roles) ? o.roles : []
  return {
    roles: roles.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object'
      && typeof (r as Record<string, unknown>).id === 'string' && typeof (r as Record<string, unknown>).label === 'string')
      .map((r) => ({ ...toSum(r), id: r.id as string, label: r.label as string })),
    total: toSum(o.total)
  }
}
