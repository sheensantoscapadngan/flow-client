// The demo's stand-in for a test pass that left steps it couldn't finish (result `needs-you`, the card's
// test_needs_you stop), for what the person does to unblock them (POST /api/tasks/<id>/scenarios/<id>/unblock) and for
// settling one by hand (`flow test --mark`). FLOW_APP_DEMO_STEP names the cards (comma-separated). On "Export members
// as CSV", T1 waits on a real inbox (Give Flow a test inbox lets Flow run it again with a stand-in), and T2 on a slot
// reset, a step Flow can do itself: Let Flow do it runs it again (Flow never does that unasked). On the "Fix average"
// review, T1 waits on a staging login only the person has (Give Flow a staging login). It worked or It didn't settles
// one; a rerun settles it too.
// FLOW_APP_DEMO_TRIED names cards where a test Flow ran and couldn't (`untestable`) shows a behaviour: on "Export members
// as CSV", T2 (A2, a failed export tells the admin), with the kind of note a real pass writes - code, file paths and the
// dev server in it. As the engine lists it, it is in the card's test_needs_you stop; a card named with ":older" (e.g.
// "members-csv:older") leaves it out, as an older engine does, so the Next panel's note says it instead.
// FLOW_APP_DEMO_AUTOSETUP names cards (with FLOW_APP_DEMO_STEP) where Flow sets up a blocked test by itself after its
// pass, as the engine does (lib/flowunblock.py): on "Export members as CSV", T1 is one Flow can build (a stand-in inbox),
// so Flow plans, goes ahead by itself and sets it up, each step in the test's chat and in status's `self_setup`
// (src/main/fixtures.ts autoSetup), then stops: Test again is the person's. The person can stop it. The review's T1 (a
// staging login only the person has) is never tried.
import type { StepMark, StepUnblock } from '../shared/step'
import type { NeedsYou, Scenario, SelfSetup, StepGroupView, TaskStatus } from '../shared/types'

const STEPS: Record<string, Record<string, Partial<Scenario>>> = {
  'members-csv': {
    T1: {
      result: 'needs-you',
      actual: 'Queued in 0.3 s, and the page said the email was on its way.',
      note: 'The export email goes to Ada’s own inbox, which Flow can’t open. Export from /members as Ada, open the email “Your members export is ready”, and download the file from its link.',
      start: '/members',
      checks: [
        { what: 'The export is queued at once', result: 'pass' },
        { what: 'The email arrives with a link', result: 'needs-you' },
        { what: 'The link downloads members.csv with every member', result: 'untestable', actual: 'not reached' }
      ]
    },
    T2: {
      result: 'needs-you',
      actual: 'The export started; storage was still answering, so it did not fail.',
      note: 'The slot still had the first test’s export running, so the failure could not be forced. To rerun it for real, reset the slot (flow stack reset), make file storage refuse the write, and export from /members.',
      checks: [
        { what: 'The page says the export failed', result: 'untestable' },
        { what: 'Try again starts a new export', result: 'untestable' }
      ]
    }
  },
  'review-fix-average': {
    T1: {
      result: 'needs-you',
      actual: 'The page showed 41.7 for the stand-in data.',
      note: 'Only the staging account has March’s real numbers, and Flow can’t sign in to it. Sign in to staging, open March’s average for the shop team, and compare it with the finance spreadsheet.',
      // A long start path, so the step card shows it cut to one line (Start at, design.md section 19).
      start: '/acme/reports/average/monthly/breakdown?month=2026-03&team=shop&compare=previous-quarter',
      checks: [
        { what: 'The page shows an average, not NaN', result: 'pass' },
        { what: 'The average matches the spreadsheet', result: 'needs-you' }
      ]
    }
  }
}

// One ask per blocker (FLOW_APP_DEMO_STEP_GROUPED names the cards, with FLOW_APP_DEMO_STEP): more tests the same
// blocker holds up, and the groups the engine folds them into (status `test.steps`, lib/flowcarry.py step_groups). On
// "Export members as CSV", T3 waits on the same inbox as T1: one Give Flow a test inbox for both.
const GROUPED: Record<string, { steps: Record<string, Partial<Scenario>>; groups: StepGroupView[] }> = {
  'members-csv': {
    steps: {
      T3: {
        result: 'needs-you',
        expected: 'The page says there is nothing to export, and the email Ada gets says so too.',
        actual: 'The page said there was nothing to export, and that an email was on its way.',
        note: 'The note that there is nothing to export goes to Ada’s own inbox too, which Flow can’t open. Export from /members as Ada in an organisation with no members, and open the email “Nothing to export”.',
        start: '/members',
        checks: [
          { what: 'The page says there is nothing to export', result: 'pass' },
          { what: 'The email says there is nothing to export', result: 'needs-you' }
        ]
      }
    },
    groups: [{ key: 'inbox', kind: 'inbox', service: null, scenarios: ['T1', 'T3'] }]
  }
}

// A test Flow ran and couldn't run (FLOW_APP_DEMO_TRIED): the person's to try, or Flow's to try again.
const TRIED: Record<string, Record<string, Partial<Scenario>>> = {
  'members-csv': {
    T2: {
      result: 'untestable',
      expected: 'When file storage refuses the export, the page says it failed and nobody gets an email.',
      actual: 'The export started; storage was still answering, so it did not fail.',
      note: 'Storage failures only reach the page on the v2 export path (EXPORT_V2_ENABLED in src/exports/flags.ts), and this stack runs v1… the slot\'s Vite dev server was also cold-compiling the members page (nginx 504s), so a forced failure never got through.',
      start: '/members',
      steps: [{ name: 'Open /members as Ada', ms: null }, { name: 'Make file storage refuse the write', ms: null }, { name: 'Export the members as CSV', ms: null }],
      checks: [
        { what: 'The page says the export failed', result: 'untestable' },
        { what: 'No email is sent', result: 'untestable' }
      ]
    }
  }
}

// Let Flow set it up (shared/unblock.ts) on the demo's steps: Flow's plan for each, and what it set up on the go ahead.
// A step without its own words here gets a plan made from its note.
const SETUPS: Record<string, Record<string, { plan: string; feasible: 'yes' | 'partly' | 'no'; summary: string; did: string }>> = {
  'members-csv': {
    T1: {
      feasible: 'yes',
      summary: 'A stand-in inbox beside this change’s copy of the app',
      plan: '**What’s missing:** the export email goes to a real inbox, which Flow can’t open.\n\n' +
        '**What Flow would do, for this change only:** start a stand-in inbox (a mail catcher) beside this change’s copy of the app, ' +
        'point the app’s email at it, then export from /members as Ada and open the email there.\n\n' +
        '**What it needs from you:** nothing.\n\nIt can be done here. Talk it through, or say go ahead and Flow sets it up and runs the test again. (Demo data.)',
      did: 'Started a stand-in inbox beside the app and pointed the app’s email at it; it answers. Testing it again now. (Demo data.)'
    }
  }
}

// FLOW_APP_DEMO_STANDIN names cards where a test passed only with a stand-in for an outside service, its real check still
// open: on "Export members as CSV", T3, whose real check asks for a sign-in on this computer and what to use there. It
// is how a rerun of one test leaves it, so nothing else on the card waits. Given, T3 alone runs again and passes.
const STOOD_IN: Record<string, Record<string, Partial<Scenario>>> = {
  'members-csv': {
    T3: {
      result: 'needs-you',
      name: 'The export is copied to the team’s own storage',
      expected: 'The file is in the team’s storage a moment after the export, readable by the team only.',
      actual: 'The stand-in took the file.',
      note: 'Flow isn’t signed in to Acme Cloud, so the copy went to a stand-in. Export from /members as Ada, then open the team’s storage in Acme Cloud and check the file is there.',
      start: '/members',
      stand_in: 'Acme Cloud',
      asks: { service: 'Acme Cloud', sign_in: 'acme auth login',
        details: [{ id: 'project', label: 'Project' }, { id: 'bucket', label: 'Storage bucket to copy to' }] },
      checks: [
        { what: 'The file is sent once, whole', result: 'pass' },
        { what: 'A refused copy is tried again', result: 'pass' },
        { what: 'Acme Cloud itself takes the file' }
      ]
    }
  }
}

type Rec = { behaviours?: { id: string; evidence?: string[] }[]; evidence?: Record<string, unknown>[]; summary?: unknown }

export class DemoSteps {
  private cards = new Set((process.env.FLOW_APP_DEMO_STEP ?? '').split(',').map((s) => s.trim()).filter(Boolean))
  private grouped = new Set((process.env.FLOW_APP_DEMO_STEP_GROUPED ?? '').split(',').map((s) => s.trim()).filter(Boolean))
  /** FLOW_APP_DEMO_TRIED's cards, each with whether its stop leaves the test out (an older engine). */
  private tried = new Map((process.env.FLOW_APP_DEMO_TRIED ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => [s.replace(/:older$/, ''), s.endsWith(':older')] as const))
  private stoodIn = new Set((process.env.FLOW_APP_DEMO_STANDIN ?? '').split(',').map((s) => s.trim()).filter(Boolean))
  private marks = new Map<string, StepMark>()
  private unblocked = new Map<string, StepUnblock>()
  /** FLOW_APP_DEMO_AUTOSETUP's cards, and where Flow setting each step up by itself stands (status `self_setup`). */
  private auto = new Set((process.env.FLOW_APP_DEMO_AUTOSETUP ?? '').split(',').map((s) => s.trim()).filter(Boolean))
  private selfSetups = new Map<string, SelfSetup>()

  /** Where Flow setting a step up by itself stands now (fixtures.ts autoSetup). */
  setSelf(name: string, id: string, st: SelfSetup) {
    this.selfSetups.set(`${name}/${id}`, st)
  }

  /** The steps of an auto card Flow can build for (they have a demo setup of their own), not tried yet. */
  private autoDue(name: string, waiting: Scenario[]): string[] {
    if (!this.auto.has(name)) return []
    return waiting.filter((x) => x.result === 'needs-you' && SETUPS[name]?.[x.id] && !this.selfSetups.has(`${name}/${x.id}`)).map((x) => x.id)
  }

  /**
   * The card's status with its waiting steps laid over, and the stop they make; `ran` says a rerun settled one (or
   * runs it now). `autoStart` sets a step up by itself, as the engine does after its pass (FLOW_APP_DEMO_AUTOSETUP).
   */
  over(name: string, s: TaskStatus, ran: (id: string) => boolean, autoStart?: (id: string) => void): TaskStatus {
    const grouped = this.cards.has(name) && this.grouped.has(name) ? GROUPED[name] : undefined
    const steps = { ...(this.cards.has(name) ? STEPS[name] : {}), ...(grouped?.steps ?? {}), ...(this.tried.has(name) ? TRIED[name] : {}),
      ...(this.stoodIn.has(name) ? STOOD_IN[name] : {}) }
    if (!Object.keys(steps).length || !s.test?.scenarios?.length) return s
    const older = this.tried.get(name) === true
    const waiting: Scenario[] = []
    const scenarios = s.test.scenarios.map((sc) => {
      const step = steps[sc.id]
      if (!step) return sc
      // Run again for real: it keeps its own name, and nothing stood in.
      if (ran(sc.id)) return step.stand_in ? { ...sc, name: step.name } : sc
      const mark = this.marks.get(`${name}/${sc.id}`)
      if (!mark) {
        const self = this.selfSetups.get(`${name}/${sc.id}`)
        const own = this.auto.has(name) && SETUPS[name]?.[sc.id] ? { buildable: true } : {}
        const out = { ...sc, ...step, ...own, ...(self ? { self_setup: self } : {}) } as Scenario
        if (!(older && out.result === 'untestable')) waiting.push(out)
        return out
      }
      const saw = mark.saw?.trim()
      // As the engine's --mark skip: left untested as the person's choice, with their reason, and not asked again.
      if (mark.result === 'skip') return {
        ...sc, ...step, result: 'untestable', by: 'you', note: `You said this can't be proven right now${saw ? `: ${saw}` : '.'}`,
        checks: (step.checks ?? []).map((c) => (c.result === 'pass' || c.result === 'fail' ? c : { what: c.what, result: 'untestable' })),
        ran_at: new Date().toISOString(), fresh: true
      } as Scenario
      return {
        ...sc, ...step, result: mark.result, by: 'you', ...(saw ? { actual: saw } : {}),
        note: `You did the step and it ${mark.result === 'pass' ? 'worked' : "didn't work"}${saw ? `: ${saw}` : '.'}`,
        checks: (step.checks ?? []).map((c) => (c.result === 'pass' || c.result === 'fail' ? c : { what: c.what, result: mark.result, ...(saw ? { actual: saw } : {}) })),
        ran_at: new Date().toISOString(), fresh: true
      } as Scenario
    })
    // As the engine after its pass: Flow sets up by itself what it can build for a waiting step, once.
    const due = autoStart ? this.autoDue(name, waiting) : []
    for (const id of due) {
      this.selfSetups.set(`${name}/${id}`, { state: 'queued', summary: null, why: null, went_ahead: false, at: new Date().toISOString() })
      autoStart!(id)
    }
    const stop: NeedsYou | null = waiting.length ? {
      code: 'test_needs_you', title: 'Test scenarios need a step only you can do', action: 'test',
      detail: waiting.map((x) => x.id).join(', '), scenarios: waiting.map((x) => x.id),
      items: waiting.map((x) => ({ key: x.id, label: x.name ?? x.id }))
    } : null
    const rec0 = (s as { record?: Rec }).record
    // The record's evidence from a test Flow couldn't run is not proof, until the person says how it went.
    const tried = Object.keys(steps).filter((id) => steps[id].result === 'untestable' && !ran(id))
    const rec = rec0?.evidence && tried.length ? (() => {
      const { summary: _summary, ...base } = rec0
      return { ...base, evidence: rec0.evidence!.map((e) => {
        const id = String(e.scenario ?? '')
        if (!tried.includes(id)) return e
        const mark = this.marks.get(`${name}/${id}`)
        return mark ? { ...e, fresh: true, result: mark.result === 'pass' ? 'holds' : 'fails', observed: mark.saw?.trim() || e.observed }
          : { ...e, fresh: true, result: 'unsure', raw_result: 'untestable', observed: steps[id].actual ?? '' }
      }) }
    })() : rec0
    return {
      ...s,
      ...(rec !== rec0 ? { record: rec } : {}),
      ...(stop ? { phase: 'needs_you' as TaskStatus['phase'] } : {}),
      needs_you: [...(s.needs_you ?? []), ...(stop ? [stop] : [])],
      test: { ...s.test, scenarios, steps: stepGroupsOf(waiting, grouped?.groups ?? []) } as TaskStatus['test']
    }
  }

  /** As `flow test --mark ID pass|fail --saw TEXT`: only a scenario waiting on the person. */
  mark(name: string, s: TaskStatus, id: string, mark: StepMark) {
    this.waiting(s, id)
    if (!['pass', 'fail', 'skip'].includes(mark.result)) throw new Error("result is pass (it worked), fail (it didn't) or skip (it can't be proven right now)")
    this.marks.set(`${name}/${id}`, mark)
  }

  /** As POST .../scenarios/<id>/unblock: a stand-in allowed or a key given, then Flow runs that test again (`start`),
   * with the others the same blocker holds up (`scenarios`). */
  unblock(name: string, s: TaskStatus, id: string, u: StepUnblock, start: (only: string[]) => void) {
    const ids = [...new Set([id, ...(u.scenarios ?? [])])]
    for (const x of ids) this.waiting(s, x)
    if (!['stand-in', 'login', 'sign-in', 'details'].includes(u.kind)) throw new Error('kind is one of stand-in, login, sign-in, details')
    if (u.kind === 'login' && !u.value?.trim()) throw new Error('give the key or login Flow should use')
    for (const x of ids) this.unblocked.set(`${name}/${x}`, u)
    // While a run holds the card, the test waits its turn and runs once the card is free, as the engine saves it.
    start(ids)
  }

  /** Flow's plan for setting up a step (`go` false), or what it set up on the go ahead, with the plan's shape. */
  setup(name: string, s: TaskStatus, id: string): { plan: string; feasible: 'yes' | 'partly' | 'no'; summary: string; did: string } {
    const own = SETUPS[name]?.[id]
    if (own) return own
    const note = s.test?.scenarios?.find((x) => x.id === id)?.note ?? ''
    return {
      feasible: 'partly',
      summary: 'Seeded data and a stand-in for what the test reached outside',
      plan: `**What’s missing:** ${note || 'what the test reached outside this change.'}\n\n**What Flow would do, for this change only:** ` +
        'seed the same shape of data in this change’s copy of the app and stand in for what it can’t reach, then run the test again. ' +
        'That checks the page, not the real numbers.\n\nTalk it through, or say go ahead. (Demo data.)',
      did: 'Seeded the data and started the stand-in; it answers. Testing it again now. (Demo data.)'
    }
  }

  private waiting(s: TaskStatus, id: string): Scenario {
    const sc = s.test?.scenarios?.find((x) => x.id === id)
    // As the engine (bin/flow mark_step_now): the test by its name, never its id.
    if (!sc) throw new Error("the last test pass doesn't have this test")
    // As the engine: a test Flow couldn't run is the person's too, unless they left it untested.
    if (sc.result !== 'needs-you' && !(sc.result === 'untestable' && sc.by !== 'you'))
      throw new Error(`${sc.name ? `The test "${sc.name}"` : 'This test'} isn't waiting on a step from you: ${
        sc.result === 'pass' ? 'it passed' : sc.result === 'fail' ? 'it failed' : "it couldn't be tested"}`)
    return sc
  }
}

/** The waiting steps as the engine folds them (`test.steps`): the demo's groups where two or more of their scenarios
 * still wait, every other step a group of its own. */
function stepGroupsOf(waiting: Scenario[], groups: StepGroupView[]): StepGroupView[] {
  const ids = waiting.map((x) => x.id)
  const out: StepGroupView[] = []
  const placed = new Set<string>()
  for (const id of ids) {
    if (placed.has(id)) continue
    const g = groups.find((x) => x.scenarios.includes(id))
    const members = g ? g.scenarios.filter((x) => ids.includes(x)) : [id]
    members.forEach((x) => placed.add(x))
    out.push(g ? { ...g, scenarios: members } : { key: null, kind: 'other', service: null, scenarios: [id] })
  }
  return out
}
