// What a click on the comments on the person's own PR (Reviewers said, design.md section 21) shows at once: the view
// as Flow will have it once the request lands, laid over the card's address view by renderer/src/intent.ts until it
// does (a failure takes it back off). Pure: the address view in, the address view out.
import type { AddressAction, AddressView } from './address'

// A view that already shows the click comes back as it is, so the click lets go of its overlay once Flow has it.

/** A thread decided, as the view shows it once Flow has it: its decision and reply, and in the replies to post. */
export function threadDecided(v: AddressView | null, key: string, act: AddressAction, reply: string, applied = false): AddressView | null {
  if (!v) return v
  const was = v.threads.find((t) => t.key === key)
  const d = was?.decision
  if (d && d.decision === act && !d.by && (!applied || d.status === 'applied') && (act === 'skip' || !reply || was.reply === reply)) return v
  const threads = v.threads.map((t) => (t.key === key ? {
    ...t, reply: act === 'skip' ? null : reply || t.reply,
    decision: { decision: act, note: 'decided in the app', status: applied ? 'applied' as const : 'decided' as const, by: null }
  } : t))
  const text = act !== 'skip' && (reply || v.threads.find((t) => t.key === key)?.reply)
  return { ...v, threads, waiting: text ? [...new Set([...v.waiting, key])] : v.waiting.filter((k) => k !== key) }
}

/** What Flow decided alone, taken back: the thread waits on you again, with no reply to post. */
export function threadUndone(v: AddressView | null, key: string): AddressView | null {
  if (!v || !v.threads.find((t) => t.key === key)?.decision) return v
  return { ...v, threads: v.threads.map((t) => (t.key === key ? { ...t, decision: null, reply: null } : t)), waiting: v.waiting.filter((k) => k !== key) }
}
