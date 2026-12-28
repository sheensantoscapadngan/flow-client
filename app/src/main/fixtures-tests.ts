// The demo's stand-in for the cases a person adds to a card's tests and for running them (lib/flowscenarios.py,
// skills/draft-scenario, `flow test --add/--keep/--remove/--only`): Claude's draft is made from the words in a moment,
// a run shows each scenario's progress and then its result, and a case the person added that fails is a stop on the
// card (added_test_failed). A case about an emoji fails, as if names took letters only; everything else passes.
import type { FlowEvent, NeedsYou, Scenario, TaskStatus } from '../shared/types'
import type { AddedCase, AddedCases, CaseOp, CaseResult, TestedCounts } from '../shared/tests'

interface Run {
  ids: string[]
  only: string[] | null
  started: number
  step: number
  /** Told how it ended: true with its results, false when it was stopped. */
  end: (ran: boolean) => void
  over: Promise<boolean>
}

interface CardTests {
  added: AddedCases
  /** The latest result of each scenario this demo ran. */
  results: Map<string, Partial<Scenario>>
  run: Run | null
  events: FlowEvent[]
  /** When every scenario last ran here (a run of them all). */
  full?: string
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const now = () => new Date().toISOString()
/** A local time without a zone, as flow writes them (lib/flowprogress.py). */
const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 19)

export class DemoTests {
  private cards = new Map<string, CardTests>()

  constructor(private speed = 1) {}

  private of(name: string): CardTests {
    let c = this.cards.get(name)
    if (!c) this.cards.set(name, (c = { added: { scenarios: [], checks: [] }, results: new Map(), run: null, events: [] }))
    return c
  }

  /** The ids of the cases kept on the card: Run it may name them. */
  ids(name: string): string[] {
    return this.of(name).added.scenarios.filter((s) => s.status === 'kept').map((s) => s.id)
  }

  running(name: string): boolean {
    return Boolean(this.of(name).run)
  }

  /** What the run going on reruns: these scenarios, every one, or null with no run (lib/flowapi.py test_covers). */
  covers(name: string): Set<string> | 'all' | null {
    const run = this.cards.get(name)?.run
    return run ? (run.only ? new Set(run.only) : 'all') : null
  }

  /** Whether a run here gave the scenario a result, or is running it now. */
  ran(name: string, id: string): boolean {
    const c = this.cards.get(name)
    return Boolean(c && (c.results.has(id) || c.run?.ids.includes(id)))
  }

  /** As POST /api/tasks/<id>/scenarios/draft, …/<id>/keep and …/<id>/remove. */
  async cases(name: string, op: CaseOp, s: TaskStatus): Promise<CaseResult> {
    const c = this.of(name)
    const find = (id: string) => [...c.added.scenarios, ...c.added.checks].find((x) => x.id === id)
    if (op.op === 'keep' || op.op === 'remove') {
      const item = find(op.id)
      if (!item) throw new Error(`there is no added case ${op.id} on this card`)
      if (op.op === 'keep') return { kept: Object.assign(item, { status: 'kept' as const, kept: now() }) }
      c.added.scenarios = c.added.scenarios.filter((x) => x.id !== op.id)
      c.added.checks = c.added.checks.filter((x) => x.id !== op.id && x.of !== op.id)
      c.results.delete(op.id)
      return { removed: item }
    }
    const ask = op as Extract<CaseOp, { op: 'draft' }>
    const words = ask.words.replace(/\s+/g, ' ').trim()
    if (!words) throw new Error('say in a few words what to try')
    // A cheap agent pass drafts it: a moment.
    await new Promise((r) => setTimeout(r, 700 / this.speed))
    const known = (s.test?.scenarios ?? []).map((x) => x.id)
    if (ask.correct) {
      const was = find(ask.correct)
      if (!was) throw new Error(`there is no added case ${ask.correct} to correct`)
      if (was.of) Object.assign(was, { what: upper(words) })
      else Object.assign(was, { steps: [...(was.steps ?? []).slice(0, -1), upper(words)] })
      return { draft: Object.assign(was, { status: 'draft' as const, corrections: [...(was.corrections ?? []), words] }) }
    }
    if (ask.check_of) {
      if (!known.includes(ask.check_of) && !this.ids(name).includes(ask.check_of))
        throw new Error(`there is no scenario ${ask.check_of} on this card to add a check to`)
      const n = c.added.checks.filter((x) => x.of === ask.check_of).length + 1
      const item: AddedCase = { id: `${ask.check_of}+${n}`, of: ask.check_of, what: upper(words.replace(/^also (check )?(that )?/i, '')), asked: words, status: 'draft', created: now() }
      c.added.checks.push(item)
      return { draft: item }
    }
    const n = c.added.scenarios.length + 1
    const behaviours = ((s as { record?: { behaviours?: { id: string }[] } }).record?.behaviours ?? []).map((b) => b.id)
    const emoji = /emoji/i.test(words)
    const item: AddedCase = {
      id: `H${n}`, name: upper(words), via: 'ui', asked: words, status: 'draft', created: now(),
      steps: emoji ? ['Open Members as Ada (owner)', 'Invite someone named “Zoë 🎉”', 'Save the invite']
        : ['Open Members as Ada (owner)', upper(words), 'Look at what the page shows'],
      checks: emoji ? [{ what: 'The invite is saved' }, { what: 'The name shows with its emoji' }] : [{ what: upper(words) }, { what: 'No error is shown' }],
      proves: behaviours.slice(0, 1), decisions: []
    }
    c.added.scenarios.push(item)
    return { draft: item }
  }

  /** Run all (only null), run one, or run the failed ones: each scenario's progress, then its result. Answers once it
   * is over: true when it ran to its end, false when it was stopped. */
  run(name: string, only: string[] | null, all: string[]): Promise<boolean> {
    const c = this.of(name)
    // Already running: it is, and that is what was asked (the engine answers it not needed).
    if (c.run) return c.run.over
    const ids = only ?? [...new Set([...all, ...this.ids(name)])]
    // Not scaled by the speed: the card's poll has to see each scenario run.
    // FLOW_APP_DEMO_TEST_MS: how long each scenario takes (a spec that looks at a run going on wants it longer).
    let end: Run['end'] = () => {}
    const over = new Promise<boolean>((done) => (end = done))
    const run: Run = { ids, only, started: Date.now(), step: Number(process.env.FLOW_APP_DEMO_TEST_MS) || 900, end, over }
    c.run = run
    setTimeout(() => this.finish(name, run), run.step * (ids.length + 1))
    return over
  }

  /** Stop: the run ends where it is, and every scenario keeps the result it had. */
  stop(name: string) {
    const c = this.of(name)
    c.run?.end(false)
    c.run = null
  }

  private finish(name: string, run: Run) {
    const c = this.of(name)
    if (c.run !== run) return
    const counts: TestedCounts = { cases: run.ids.length, again: Boolean(run.only), pass: 0, fail: 0, untestable: 0, needs_you: 0 }
    for (const id of run.ids) {
      const r = this.result(c, id)
      c.results.set(id, r)
      if (r.result === 'fail') counts.fail++
      else counts.pass++
    }
    c.run = null
    if (!run.only) c.full = now()
    const seq = 900000 + c.events.length * 2
    c.events.push({ seq, at: now(), type: 'stage', stage: 'test', status: 'running', was: 'done' },
      { seq: seq + 1, at: now(), type: 'stage', stage: 'test', status: 'done', was: 'running', tested: counts })
    run.end(true)
  }

  /** What a run finds: an added case about an emoji fails on its first check; the rest pass. */
  private result(c: CardTests, id: string): Partial<Scenario> {
    const mine = c.added.scenarios.find((x) => x.id === id)
    const checks = c.added.checks.filter((x) => x.of === id && x.status === 'kept').map((x) => ({ what: x.what ?? '', result: 'pass' }))
    if (!mine) return { result: 'pass', ran_at: now(), fresh: true, ...(checks.length ? { added: checks } : {}) } as Partial<Scenario>
    const fails = /emoji/i.test(mine.asked ?? '')
    return {
      id, name: mine.name, via: mine.via, did: (mine.steps ?? []).join('; '), added_by: 'you', fresh: true, ran_at: now(),
      result: fails ? 'fail' : 'pass',
      note: fails ? 'The invite was refused: “Names can only contain letters, spaces and hyphens.”' : undefined,
      expected: mine.checks?.[0]?.what, actual: fails ? 'Refused with an error under the name field' : 'As described',
      steps: (mine.steps ?? []).map((s, i) => ({ name: s, ms: [380, 120, 640][i] ?? 200 })),
      checks: [...(mine.checks ?? []).map((x, i) => ({ what: x.what, result: fails && i === 0 ? 'fail' : fails ? 'untestable' : 'pass',
        ...(fails && i === 0 ? { actual: 'Names can only contain letters, spaces and hyphens.' } : {}) })), ...checks],
      mocks: fails ? [] : [{ service: 'email', method: 'POST', path: '/v1/messages', status: 202 }],
      screenshots: [], video: null, proves: mine.proves, decisions: mine.decisions
    }
  }

  /** The card's status with the demo's tests laid over it: the cases added, what ran, the run going on, the stop. */
  status(name: string, kind: 'build' | 'review', s: TaskStatus): TaskStatus {
    const c = this.cards.get(name)
    if (!c || !s.test) return s
    const scenarios: Scenario[] = s.test.scenarios.map((sc) => {
      const r = c.results.get(sc.id) as (Partial<Scenario> & { added?: { what: string; result: string }[] }) | undefined
      if (!r) return sc
      const { added, ...rest } = r
      return { ...sc, ...rest, checks: [...(sc.checks ?? []), ...(added ?? [])] }
    })
    for (const [id, r] of c.results) if (!scenarios.some((x) => x.id === id) && r.added_by) scenarios.push({ screenshots: [], video: null, ...r, id } as Scenario)
    const run = c.run
    const progress = run ? Object.fromEntries(run.ids.slice(0, Math.floor((Date.now() - run.started) / run.step))
      .map((id) => [id, this.result(c, id).result as string])) : {}
    const failed = c.added.scenarios.filter((x) => x.status === 'kept' && c.results.get(x.id)?.result === 'fail')
    const stop: NeedsYou | null = failed.length && !run ? {
      code: 'added_test_failed', blocks: false, action: kind === 'build' ? 'discuss' : 'triage',
      action_label: kind === 'build' ? 'Fix it' : 'Go through findings', title: failed.length === 1 ? 'A case you added fails' : `${failed.length} cases you added fail`,
      detail: failed.map((x) => x.id).join(', '), label: failed.map((x) => x.name).join('; '),
      items: failed.map((x) => ({ key: x.id, label: x.name ?? x.id }))
    } as NeedsYou : null
    // Its progress as the engine reports it: step 2 of 2, Try each scenario, with how many are done.
    const working = run && !s.working ? {
      command: 'test', phase: 'test', step: 2, of: 2, label: 'Try each scenario', steps: ['Start the app', 'Try each scenario'],
      count: { done: Object.keys(progress).length, of: run.ids.length, unit: 'scenarios' }, started: local(run.started),
      command_started: local(run.started), estimate_s: Math.ceil((run.step * (run.ids.length + 1)) / 1000), later_s: 0, pid: 1, state: 'running'
    } : null
    return {
      ...s,
      ...(working ? { working } : {}),
      ...(run && !(s.running ?? []).some((r) => r.command === 'test') ? { running: [...(s.running ?? []), { lock: 'run', command: 'test', pid: 1 }] } : {}),
      needs_you: [...(s.needs_you ?? []), ...(stop ? [stop] : [])],
      test: { ...s.test, scenarios, added: c.added, running: run ? { only: run.only, progress } : null, ...(c.full ? { full: { at: c.full, fresh: true } } : {}) }
    }
  }

  events(name: string): FlowEvent[] {
    return this.cards.get(name)?.events ?? []
  }
}
