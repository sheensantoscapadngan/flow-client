// The automatic walkthrough update for the fixture source (lib/flowautodoc.py's `walkthrough.auto`, shared/autodoc.ts).
// Off unless FLOW_APP_DEMO_STALE names demo cards (comma-separated): each one's walkthrough is out of date from the
// app's start, its code quiet since then, and once FLOW_DOC_SETTLE_SECONDS (default 1800) have passed the stand-in
// writes it again by itself, once, as `flow home` would.

const started = Date.now()
const tried = new Set<string>()

const local = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function settle(): number {
  const n = Number(process.env.FLOW_DOC_SETTLE_SECONDS)
  return process.env.FLOW_DOC_SETTLE_SECONDS && Number.isFinite(n) && n >= 0 ? n : 1800
}

/**
 * A demo card's status with its walkthrough out of date and what Flow does about it by itself; once the window has
 * passed, `write` starts the stand-in rewrite (src/main/behaviour.ts standIn.doc). `writing`: the rewrite runs now;
 * `written`: it has finished (the walkthrough is fresh again, and this lays nothing over it).
 */
export function staleDemo<S extends object>(name: string, s: S, rewrite: { writing: boolean; written: boolean }, write: (name: string) => void): S {
  if (!(process.env.FLOW_APP_DEMO_STALE ?? '').split(',').map((x) => x.trim()).includes(name) || rewrite.written) return s
  const window = settle()
  const due = started + window * 1000
  let state = rewrite.writing ? 'writing' : Date.now() >= due ? 'due' : 'waiting'
  if (state === 'due' && !tried.has(name)) {
    tried.add(name)
    write(name)
    state = 'writing'
  }
  const was = ((s as { walkthrough?: Record<string, unknown> | null }).walkthrough ?? {}) as Record<string, unknown>
  return { ...s, walkthrough: { ...was, fresh: false, auto: { state, settle: window, changed: local(started), due: local(due) } } }
}
