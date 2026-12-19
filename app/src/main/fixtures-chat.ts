// The demo's stand-in for the change chat's engine side (design.md sections 25 and 26), as fixtures.ts lays it over a
// card: the approved plan reopened to change it (`flow plan --reopen`), kept as it was (`--keep`) or approved anew;
// what the person adds for the pull request (`flow pr --add`), which waits for Flow to open the PR; and Try it's
// terminal, which answers a few commands the way the demo CLI would.
import type { ActionName, PrAddition, StreamLine, TaskStatus } from '../shared/types'
import type { TryAsk } from '../shared/tryit'
import { REPLAN_OPENING } from '../shared/replan'

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms))

/** The demo's own CLI, for Try it on a card whose software is a command-line program (FLOW_APP_DEMO_KIND). */
const CLI: { match: RegExp; out: string[] }[] = [
  { match: /--help\b|^\S+\s*$/, out: ['Usage: acme <command> [options]', '', 'Commands:', '  list      the members, newest first', '  export    the members as CSV', '  average   the average of the numbers given', '', 'Options:', '  --help    this text'] },
  { match: /\baverage\b/, out: ['0'] },
  { match: /\blist\b/, out: ['ana@example.com   joined 2026-11-02', 'ben@example.com   joined 2026-10-19'] },
  { match: /\bexport\b/, out: ['email,joined_at', 'ana@example.com,2026-11-02', 'ben@example.com,2026-10-19'] }
]

export class ChatDemo {
  private replans = new Map<string, { at: string; why: string | null; changed: boolean }>()
  private additions = new Map<string, PrAddition[]>()
  private tries = new Map<string, { stopped: boolean }>()
  private logs = new Map<string, { stopped: boolean }>()
  private n = 0

  constructor(private speed = 1) {}

  /** reopen-plan and keep-plan, and approve while the plan is open; true when it was one of these. */
  action(name: string, action: ActionName, s: TaskStatus, anyway = false): boolean {
    const open = this.replans.get(name)
    if (action === 'reopen-plan') {
      if (open) throw new Error('the plan is already open to change; approve the new plan, or keep the old one')
      if (s.phase === 'planning' || s.plan?.approved === false) throw new Error('the plan is not approved yet, so it is still open to change')
      if (s.phase === 'finished') throw new Error('the change is finished')
      this.replans.set(name, { at: new Date().toISOString(), why: null, changed: false })
      return true
    }
    if (action === 'keep-plan') {
      if (!open) throw new Error('the plan is not open to change')
      this.replans.delete(name)
      return true
    }
    if (action === 'approve' && open) {
      if (!open.changed) throw new Error('the plan has not changed; keep the old plan instead')
      this.replans.delete(name)
      return true
    }
    if (open && action === 'run')
      throw new Error('the plan is open to change, so this waits: approve the new plan, or keep the old one')
    // Finishing and opening the PR ask once while the plan has changes not approved (bin/flow ask_while_replanning).
    if (open?.changed && ['finish', 'pr', 'pr-now'].includes(action) && !anyway)
      throw new Error("The plan has changes you haven't approved. To go on with what's built, run `flow pr --anyway`; to approve the plan first, run `flow approve`.")
    return false
  }

  /** A turn in the plan's conversation while it is open changes the plan, so it can be approved; Change the plan's own
   * opening only asks what the plan does now. */
  turned(name: string, session: string, message = '') {
    const open = this.replans.get(name)
    if (open && session === 'plan' && message !== REPLAN_OPENING) open.changed = true
  }

  /** Claude's answer to Change the plan's opening, as the replan prompt asks for it: what the plan does now, in a few
   * lines from the plan alone, and what should change. Null for any other message. */
  opening(name: string, session: string, message: string, s: TaskStatus): StreamLine[] | null {
    if (session !== 'plan' || message !== REPLAN_OPENING || !this.replans.has(name)) return null
    const id = `msg_replan_${++this.n}`
    const scenarios = (s.plan?.scenarios ?? []).slice(0, 2).map((x) => x.name).filter(Boolean)
    const now = [`Right now the plan is to ${(s.task?.title ?? 'make the change as approved').replace(/^./, (c) => c.toLowerCase())}.`,
      ...(scenarios.length ? [`Flow checks it with ${scenarios.map((x) => `“${x}”`).join(' and ')}.`] : [])]
    const text = `${now.join(' ')}\n\nWhat should change?`
    return [
      { type: 'stream_event', event: { type: 'message_start', message: { id } } },
      { type: 'assistant', message: { id, content: [{ type: 'text', text }] } },
      { type: 'result', subtype: 'success', duration_ms: 1800 }
    ]
  }

  /** A turn in the plan's conversation of an approved plan is refused, as `flow plan --turn` refuses it. */
  refuses(name: string, session: string, s: TaskStatus): string | null {
    if (session !== 'plan' || this.replans.has(name)) return null
    return s.phase !== 'planning' && s.plan?.approved !== false
      ? 'the plan is approved; `flow plan --reopen` opens it to change, or discuss the change in `flow discuss`' : null
  }

  /** The card as `flow status` gives it while the plan is open, with what waits for the pull request. */
  status(name: string, s: TaskStatus): TaskStatus {
    const open = this.replans.get(name)
    const adds = this.additions.get(name) ?? []
    let out: TaskStatus = adds.length ? { ...s, pr_additions: adds } : s
    if (open) {
      out = {
        // The old build's stops stay in the status, as the engine keeps them; the page sets them aside meanwhile.
        ...out, phase: 'planning', replan: { open: true, at: open.at, why: open.why, changed: open.changed },
        plan: out.plan ? { ...out.plan, approved: false, review: out.plan.review ? { ...out.plan.review, verdict: open.changed ? 'approve' : out.plan.review.verdict } : out.plan.review } : out.plan,
        next: open.changed ? { action: 'approve', why: 'approve the new plan with `flow approve`' }
          : { action: 'plan', why: 'the plan is open to change: say what to change in `flow plan`, or keep the old plan with `flow plan --keep`' }
      }
    }
    return out
  }

  prAdd(name: string, a: { where: 'comment' | 'description'; body: string }): PrAddition {
    const body = a.body.trim()
    if (!body || body.length > 4000) throw new Error('an addition is 1 to 4000 characters')
    const item: PrAddition = { id: `N${++this.n}`, where: a.where, body, at: new Date().toISOString() }
    this.additions.set(name, [...(this.additions.get(name) ?? []), item])
    return item
  }

  prDrop(name: string, id: string) {
    const list = this.additions.get(name) ?? []
    if (!list.some((x) => x.id === id)) throw new Error(`no addition ${id} waiting`)
    this.additions.set(name, list.filter((x) => x.id !== id))
  }

  /** One command in the demo's worktree: the demo CLI's answer, or a long-running one (`serve`, `watch`) until Stop. */
  async tryRun(name: string, ask: TryAsk, onLine: (l: StreamLine) => void) {
    if ('log' in ask) return this.followLog(name, onLine)
    const cmd = ask.command.trim()
    if (!cmd || cmd.includes('\n')) throw new Error('command is one line of text')
    // One command at a time in the terminal: a new one ends the one still running, as Ctrl+C would.
    const was = this.tries.get(name)
    if (was) was.stopped = true
    const run = { stopped: false }
    this.tries.set(name, run)
    try {
      onLine({ type: 'flow', event: 'started', command: cmd, cwd: `~/work/${name}`, url: null })
      const out = (line: string) => onLine({ type: 'flow', event: 'output', text: line })
      if (/\b(serve|watch|tail -f|run)\b/.test(cmd)) {
        out('acme: listening for jobs (Ctrl+C or Stop to end)')
        for (let i = 1; !run.stopped && i < 600; i++) {
          await sleep(500 / this.speed)
          if (i % 4 === 0) out(`acme: job ${i / 4} done in ${(40 + i) % 90} ms`)
        }
        onLine({ type: 'flow', event: 'exit', code: run.stopped ? 130 : 0, stopped: run.stopped })
        return
      }
      await sleep(250 / this.speed)
      const known = /^(\.\/)?(bin\/)?acme\b|^npx acme\b/.test(cmd) ? CLI.find((c) => c.match.test(cmd.replace(/^\S+\s*/, '') || cmd)) : null
      if (known) for (const l of known.out) out(l)
      else out(`sh: ${cmd.split(/\s+/)[0]}: command not found`)
      onLine({ type: 'flow', event: 'exit', code: known ? 0 : 127, stopped: false })
    } finally {
      if (this.tries.get(name) === run) this.tries.delete(name)
    }
  }

  /** The demo service's run log, followed until Stop. */
  private async followLog(name: string, onLine: (l: StreamLine) => void) {
    if (this.logs.has(name)) throw new Error('the log is already followed here')
    const run = { stopped: false }
    this.logs.set(name, run)
    try {
      onLine({ type: 'flow', event: 'started', command: 'flow stack logs --follow', cwd: `~/work/${name}`, url: null })
      const out = (text: string) => onLine({ type: 'flow', event: 'output', text })
      out('worker-1  | acme worker started, waiting for jobs')
      out('worker-1  | connected to postgres (slot 1)')
      for (let i = 1; !run.stopped && i < 1200; i++) {
        await sleep(500 / this.speed)
        if (i % 3 === 0) out(`worker-1  | job ${i / 3}: sent 1 email in ${(30 + i) % 80} ms`)
      }
      onLine({ type: 'flow', event: 'exit', code: 0, stopped: run.stopped })
    } finally {
      this.logs.delete(name)
    }
  }

  tryStop(name: string, log = false) {
    const run = (log ? this.logs : this.tries).get(name)
    if (!run) return { result: 'not running' }
    run.stopped = true
    return { result: 'stopped' }
  }
}

/** What the demo's software is, per card (FLOW_APP_DEMO_KIND, JSON: card name → web | cli | service | agent | job), with
 * the commands its profile suggests trying. Web, as every profile before `kind`, when it is not named. */
export function demoKind(task: string): { kind?: string; try_commands?: string[] } {
  let kinds: Record<string, string> = {}
  try {
    kinds = JSON.parse(process.env.FLOW_APP_DEMO_KIND || '{}')
  } catch {
    kinds = {}
  }
  const kind = kinds[task]
  if (!kind) return {}
  return { kind, try_commands: kind === 'cli' ? ['./bin/acme --help', './bin/acme list'] : kind === 'web' ? [] : ['./bin/acme run'] }
}

/** The demo's drafts for a change's chats: a message that changes the approved plan (from any chat, as lib/flowdraft.py
 * build_kinds offers it, 0.4.3), and something worth putting on the pull request, from the person's newest words
 * (fixtures-draft.ts asks first). */
export function chatDraft(kind: string, session: string, said: string, turn: number | null): Record<string, unknown> | null {
  if (kind !== 'build') return null
  if ((session === 'discuss' || session.startsWith('chat:')) && /\b(drop|instead of|rather than|scrap|no longer|change the plan|leave out)\b/i.test(said))
    return { id: 'p1', kind: 'plan_change', summary: said.replace(/^(let'?s|actually,?|maybe)\s+/i, '').replace(/^./, (c) => c.toUpperCase()).replace(/[.!]*$/, '.'),
      quote: said, turn, from: { conversation: null, turn, quote: said } }
  // Bringing in the base branch, asked in the person's words: "update this against main", "fix the conflicts with
  // main", "rebase on main" (design.md section 36).
  if (/\b(update|rebase|merge|bring)\b.*\b(main|master|the base)\b|\bconflicts? with (main|master)\b/i.test(said))
    return { id: 'p1', kind: 'update_base', quote: said, turn, from: { conversation: null, turn, quote: said } }
  if (/\b(pull request|the PR|reviewers?)\b/i.test(said)) {
    const where = /\bdescription\b/i.test(said) ? 'description' : 'comment'
    const body = said.replace(/^(please\s+)?(tell|let)\s+(the\s+)?reviewers?\s+(know\s+)?(that\s+)?/i, '')
      .replace(/\s*(in|on|to)\s+the\s+(pull request|PR)( description)?\.?$/i, '').replace(/^./, (c) => c.toUpperCase()).replace(/[.!]*$/, '.')
    return { id: 'p1', kind: 'pull_request', where, body, why: 'You asked for it to go on the pull request.' }
  }
  return null
}

/** As flow keeps a conversation's proposals until they are answered (lib/flowdraft.py keep_pending): the demo's. */
export class DemoPending {
  private kept = new Map<string, { list: (Record<string, unknown> & { id: string; from_turn: number })[]; answered: Set<string>; conversation: unknown }>()

  private of(task: string, session: string) {
    const k = `${task}\u0000${session}`
    let v = this.kept.get(k)
    if (!v) this.kept.set(k, (v = { list: [], answered: new Set(), conversation: null }))
    return v
  }

  /** {pending} or {answered}: what waits, after recording the answer; null for any other ask. */
  answer(task: string, ask: { session: string; pending?: boolean; answered?: string }): Record<string, unknown> | null {
    if (!ask.pending && !ask.answered) return null
    const v = this.of(task, ask.session)
    if (ask.answered) {
      v.answered.add(ask.answered)
      v.list = v.list.filter((p) => p.id !== ask.answered)
    }
    return { proposals: v.list.map(({ from_turn: _t, ...p }) => p), from_turn: Math.max(0, ...v.list.map((p) => p.from_turn)), conversation: v.conversation, pending: true }
  }

  /** A draft's proposals, kept under ids unique to the conversation; answered ones left out. */
  keep(task: string, session: string, draft: Record<string, unknown>, replaces?: string): Record<string, unknown> {
    const v = this.of(task, session)
    const turn = Number(draft.from_turn ?? 0)
    const shown: Record<string, unknown>[] = []
    ;((draft.proposals as Record<string, unknown>[]) ?? []).forEach((p, i) => {
      const id = replaces && i === 0 ? replaces : `${turn}-${String(p.id ?? `p${i + 1}`)}`
      if (v.answered.has(id)) return
      const same = (x: Record<string, unknown>) => JSON.stringify({ ...x, id: 0, from_turn: 0 }) === JSON.stringify({ ...p, id: 0, from_turn: 0 })
      let kept = v.list.find((x) => x.id === id || same(x))
      if (kept && replaces && kept.id === id) Object.assign(kept, p, { id })
      if (!kept) v.list.push((kept = { ...p, id, from_turn: turn }))
      const { from_turn: _t, ...out } = kept
      shown.push(out)
    })
    if (draft.conversation) v.conversation = draft.conversation
    return { ...draft, proposals: shown }
  }
}
