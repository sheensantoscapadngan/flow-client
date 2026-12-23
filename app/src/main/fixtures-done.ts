// A card's end for the fixture source (FLOW_APP_DEMO_DONE, design.md section 23): a JSON map of demo card to how its
// PR stands, as `flow merge --check` and `flow done` would answer:
//   ready     open, approved, checks pass: Merge merges it, then the cleanup runs
//   waiting   open, waiting for an approval (no strip; Mark done in ⋯ says it stays open, and why)
//   cannot    open on a review the person can't merge in: no Merge, the card waits for GitHub
//   merged    merged on GitHub, not cleaned up yet: Mark done right away
//   closed    closed on GitHub without merging: it stays on its board until Mark done
//   stops     open, waiting for an approval, with Flow at work on it: Mark done stops that first
//   unpushed  open, ready; its cleanup keeps the worktree (2 commits not pushed) until Delete anyway
//   done      already done: the quiet line
// Unset, a demo card's PR can merge when its details say approved, checks passing and no conflicts, and otherwise waits.
import type { StreamLine, TaskStatus } from '../shared/types'

type Plan = 'ready' | 'waiting' | 'cannot' | 'merged' | 'closed' | 'stops' | 'unpushed' | 'done'
type Raw = Record<string, unknown>

/** An unplanned card's PR: ready when its details say approved, checks passing and no conflicts. */
const fromDetails = (pr: Raw | null): Plan =>
  pr?.review_decision === 'approved' && ((pr.checks as Raw | undefined)?.state ?? 'passing') === 'passing' && !pr.conflicts ? 'ready' : 'waiting'

interface Ending {
  /** As FLOW_APP_DEMO_DONE says; null on a card it leaves out. */
  plan: Plan | null
  pr: 'open' | 'merged' | 'closed'
  done: Raw | null
  /** The browser profiles cleared, by "stack/slot". */
  cleared: Set<string>
}

const STEPS = ['Keeping the record', 'Removing the stack', 'Removing test files', 'Removing the worktree']
const STACK = { stack: 'acme-app', slot: 2 }

function plans(): Map<string, Plan> {
  try {
    const raw = JSON.parse(process.env.FLOW_APP_DEMO_DONE || '{}') as Record<string, Plan>
    return new Map(Object.entries(raw))
  } catch {
    return new Map()
  }
}

/** Local time without a zone, as flow writes it; `agoS` seconds ago. */
const stamp = (agoS = 0) => {
  const d = new Date(Date.now() - agoS * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const doneView = (why: string, kept: boolean, force = false, agoS = 0): Raw => ({
  state: 'done', why, step: null,
  line: kept ? 'Removed its stack and data, and test files · 840 MB freed'
    : `Removed the worktree, its branch and its stack and data · ${force ? '1.3 GB' : '1.2 GB'} freed`,
  kept: kept ? 'Kept the worktree: 2 commits not pushed' : null,
  can_force: kept, worktree_removed: !kept, freed: kept ? 840e6 : 1.2e9, browser: [STACK], finished: stamp(agoS), error: null
})

export class DemoDone {
  private cards = new Map<string, Ending>()

  constructor(private speed = 1) {
    for (const [name, plan] of plans())
      this.cards.set(name, { plan, pr: plan === 'merged' || plan === 'done' ? 'merged' : plan === 'closed' ? 'closed' : 'open',
        done: plan === 'done' ? doneView('merged', false, false, 2 * 3600) : null, cleared: new Set() })
  }

  private wait(ms: number) {
    return new Promise((r) => setTimeout(r, ms / this.speed))
  }

  /** A demo card's PR as the plan has it, and its cleanup; a card without a PR gets one (#50 on). */
  over(name: string, s: TaskStatus): TaskStatus {
    const c = this.cards.get(name)
    if (!c) return s
    const n = 50 + [...this.cards.keys()].indexOf(name)
    const pr = s.pr?.url ? s.pr : { url: `https://github.com/acme/app/pull/${n}`, number: n, title: s.task?.title ?? name, source: 'flow', checked: null, head_sha: null }
    const browser = ((c.done?.browser as typeof STACK[]) ?? []).filter((b) => !c.cleared.has(`${b.stack}/${b.slot}`))
    return { ...s, pr: { ...pr, state: c.pr } as TaskStatus['pr'], ...(c.done ? { done: { ...c.done, browser } } : {}) } as TaskStatus
  }

  /** GET /api/tasks/<t>/merge, as lib/flowmerge.py readiness answers. */
  check(name: string, s: TaskStatus): Raw {
    const c = this.cards.get(name)
    const pr = this.over(name, s).pr
    const row = { repo: 'acme/app', number: pr?.number ?? null, url: pr?.url ?? '', title: pr?.title ?? null }
    if (c?.pr === 'merged') return { ready: false, why: 'It is merged', can_merge: true, method: null, methods: [], prs: [] }
    // Without a plan the PR's own details say, so the strip and the PR's head line never disagree.
    const plan = c?.plan ?? fromDetails(pr as Raw | null)
    const why = plan === 'ready' || plan === 'unpushed' ? null : plan === 'cannot' ? "You can't merge in acme/app"
      : (pr as Raw | null)?.conflicts ? 'It has conflicts with its base branch'
        : (((pr as Raw | null)?.checks as Raw | undefined)?.state ?? 'passing') !== 'passing' ? 'Its checks have not passed'
          : 'It is waiting for an approval'
    return { ready: !why, why, can_merge: plan !== 'cannot', method: 'squash', methods: ['squash', 'merge', 'rebase'],
      prs: [{ ...row, ready: !why, why, method: 'squash' }] }
  }

  private card(name: string): Ending {
    let c = this.cards.get(name)
    if (!c) this.cards.set(name, (c = { plan: null, pr: 'open', done: null, cleared: new Set() }))
    return c
  }

  async merge(name: string, s: TaskStatus, method: string | null, onLine: (l: StreamLine) => void) {
    const c = this.card(name)
    const ready = this.check(name, s)
    if (!ready.ready) throw new Error(String(ready.why))
    const pr = this.over(name, s).pr!
    onLine({ type: 'flow', event: 'merging', url: pr.url, repo: 'acme/app', number: pr.number, method: method ?? 'squash' })
    await this.wait(500)
    c.pr = 'merged'
    onLine({ type: 'flow', event: 'merged', url: pr.url, repo: 'acme/app', number: pr.number })
    await this.cleanup(c, 'merged', false, onLine)
  }

  async markDone(name: string, force: boolean, onLine: (l: StreamLine) => void) {
    const c = this.card(name)
    await this.cleanup(c, c.pr === 'open' ? 'marked' : c.pr, force, onLine)
  }

  private async cleanup(c: Ending, why: string, force: boolean, onLine: (l: StreamLine) => void) {
    if (c.plan === 'stops') {
      // What ran on it is stopped before the first step (lib/flowres.py ended).
      const label = 'Stopping the review'
      c.done = { state: 'running', why, step: { n: 0, of: STEPS.length, label, name: 'stop' }, line: null, kept: null, can_force: false, worktree_removed: false, browser: [], error: null }
      onLine({ type: 'flow', event: 'stopping', label })
      await this.wait(3000)
    }
    for (const [i, label] of STEPS.entries()) {
      const step = { n: i + 1, of: STEPS.length, label }
      c.done = { state: 'running', why, step, line: null, kept: null, can_force: false, worktree_removed: false, browser: [], error: null }
      const line = { type: 'flow', event: 'progress', command: 'done', step: step.n, of: step.of, label, steps: STEPS, state: 'running' } as const
      onLine(line)
      // The stack's teardown counts what it removes inside its step.
      if (i === 1) for (const done of [2, 5]) {
        await this.wait(1000)
        onLine({ ...line, count: { done, of: 5, unit: 'containers' } })
      }
      else await this.wait(700)
    }
    c.done = doneView(why, c.plan === 'unpushed' && !force, force)
    c.cleared.clear()
    onLine({ type: 'flow', event: 'done', done: c.done })
    onLine({ type: 'flow', event: 'exit', code: 0 })
  }

  reopen(name: string) {
    const c = this.card(name)
    if (c.pr === 'merged') throw new Error('It is merged; a follow-up is a new change.')
    c.done = null
    c.plan = c.plan === 'stops' ? 'waiting' : c.plan
  }

  browserCleared(name: string, stack: string, slot: number) {
    this.cards.get(name)?.cleared.add(`${stack}/${slot}`)
  }
}
