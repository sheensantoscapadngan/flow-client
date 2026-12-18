import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { blockerOf, flowCanDo, pathEnds, plainTodo, startPath, stepGroups, stepMessage, triedBlocker, triedForYou, yourSteps } from '@shared/step'
import { testRows } from '@shared/tests'
import type { AutoProve } from '@shared/autoprove'
import { nextView, reviewNextView } from '@shared/stages'
import { summarize } from '@shared/logic'
import { reviewView } from '@shared/review'
import type { Scenario, TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

// The scenario the user met (2026-12-14): an older test pass asked them to reset the slot and sign up again.
const T1: Scenario = {
  id: 'T1', name: 'Valid name creates the instance owner and organization.', via: 'ui',
  did: 'v1 /admin/signup: account step, Continue, org name "  Acme ", Create organization',
  expected: 'admin and Acme org created, admin lands signed in',
  actual: 'name accepted with no error; the app sent POST /api/v1/admin/signup with organizationName "Acme" (trimmed)',
  result: 'needs-you',
  note: 'The slot was already initialized by pass 1. To rerun it for real, reset the slot (flow stack reset) and sign up at /admin/signup with "  Acme "; check that the admin lands on /admin/setup and an org named Acme exists.',
  screenshots: ['test-shots/T1-1-v1-valid-name.png'], video: null,
  checks: [
    { what: '"  Acme " shows no validation error', result: 'pass' },
    { what: 'the request sends organizationName "Acme"', result: 'pass', actual: 'body organizationName "Acme"' },
    { what: 'admin and org are created and the admin lands signed in', result: 'untestable', actual: 'slot already initialized' }
  ]
}
const T2: Scenario = { id: 'T2', name: 'empty', result: 'pass', screenshots: [], video: null }
const test = (scenarios: Scenario[]) => ({ status: 'done', skipped: null, failed: [], report: null, scenarios })

describe('your step', () => {
  it('tells a waiting scenario in plain words: why, what Flow did in a line, what to do, what to check, where to start', () => {
    const [st, ...rest] = yourSteps(test([T1, T2]), ['T1'])
    expect(rest).toEqual([])
    expect(st).toMatchObject({
      id: 'T1', name: T1.name, did: T1.did, saw: T1.actual, note: T1.note, start: '/admin/signup', inApp: true,
      blocker: { kind: 'flow', why: 'Flow can do this step itself.' }, unblock: { kind: 'flow', label: 'Let Flow do it' },
      summary: 'Flow checked "  Acme " shows no validation error and the request sends organizationName "Acme"; it couldn’t finish the rest.',
      todo: 'Sign up at /admin/signup with "  Acme "; check that the admin lands on /admin/setup and an org named Acme exists.',
      done: [{ what: '"  Acme " shows no validation error', result: 'pass' }, { what: 'the request sends organizationName "Acme"', result: 'pass' }],
      open: ['admin and org are created and the admin lands signed in'], shots: ['test-shots/T1-1-v1-valid-name.png']
    })
  })

  // The real card's step (2026-12-14): "Flow can do this itself" with no trigger, and the person asked anyway.
  const REAL_NOTE = 'The slot was already initialized by pass 1, which showed the real creation on the same code (200, org Acme, admin, landed on /admin/setup), and this pass may not reset it. To rerun for real: run flow stack reset on slot 1, then sign up at /admin/signup with organization name "  Acme "; check the admin lands on /admin/setup and an org named Acme exists.'
  const auto = (doing: string[]): AutoProve => ({ state: doing.length ? 'testing' : 'tried', settle: 1800, changed: null, due: null, behaviours: ['A1'], scenarios: ['T1'], doing })

  it('never asks the person for a step Flow is doing itself; one Flow tried and could not finish says so', () => {
    const real = { ...T1, note: REAL_NOTE }
    expect(yourSteps(test([real]), ['T1'], auto(['T1']))).toEqual([])
    const [tried] = yourSteps(test([real]), ['T1'], auto([]))
    expect(tried.blocker).toEqual({ kind: 'flow', why: 'Flow tried this step itself and couldn’t finish it.' })
    expect(tried.unblock).toEqual({ kind: 'flow', label: 'Let Flow do it' })
    // Never the machinery: no slot, pass, command, request, flag or scenario id in what the person reads.
    expect(tried.todo).toBe('Sign up at /admin/signup with organization name "  Acme "; check the admin lands on /admin/setup and an org named Acme exists.')
    for (const words of [tried.blocker.why, tried.todo!, tried.summary, stepMessage(tried)])
      expect(words).not.toMatch(/\bslot\b|\bpass \d|flow stack|POST|abort|captur|flag|\bClaude\b/i)
  })

  it('says why Flow couldn’t, in one line, and what lets Flow take over', () => {
    const step = (note: string) => yourSteps(test([{ ...T1, note, checks: [] }]))[0]
    const inbox = step('The export email goes to Ada’s own inbox, which Flow can’t open. Export from /members as Ada, open the email “Your members export is ready”, and download the file from its link.')
    expect(inbox).toMatchObject({ blocker: { kind: 'inbox', why: 'Flow can’t reach a real inbox to read the email.' }, unblock: { kind: 'stand-in', label: 'Give Flow a test inbox' },
      todo: 'Export from /members as Ada, open the email “Your members export is ready”, and download the file from its link.', summary: 'Flow got partway and couldn’t finish the rest.' })
    const staging = step('Only the staging account has March’s real numbers, and Flow can’t sign in to it. Sign in to staging, open /reports/average?month=2026-03, and compare the average with the finance spreadsheet.')
    expect(staging).toMatchObject({ blocker: { kind: 'login', why: 'Flow has no login for staging.' }, unblock: { kind: 'login', label: 'Give Flow a staging login' } })
    expect(step('Flow has no login for Stripe’s test mode. Pay at /checkout with a test card.').unblock).toMatchObject({ kind: 'login', label: 'Give Flow a Stripe’s test mode login' })
    expect(step('Enter the code sent to your phone.')).toMatchObject({ blocker: { kind: 'code', why: 'This needs a code from your phone.' }, unblock: null })
    expect(step('Approve it with your security key.')).toMatchObject({ blocker: { kind: 'device' }, unblock: null })
    expect(step('Decide whether the chart looks right to you.')).toMatchObject({ blocker: { kind: 'judge', why: 'Only you can judge this.' }, unblock: null })
    expect(blockerOf(null)).toEqual({ kind: 'other', why: 'Flow couldn’t finish this step by itself.' })
    expect(plainTodo('Captured and aborted the POST in pass 2.')).toBeNull()
  })

  it('asks once per blocker: the steps the engine folds by what blocks them are one group, in the order of their first', () => {
    const login = (id: string, name: string): Scenario => ({ ...T1, id, name, note: 'Flow has no login for the Acme sandbox, which only you have. Sign in at /billing and check the invoice total.', checks: [] })
    const steps = yourSteps(test([login('T1', 'Invoice total'), { ...T1, id: 'T2', name: 'Reset', checks: [] }, login('T3', 'Refund total')]), null)
    const groups = stepGroups(steps, [{ key: 'login:acme', kind: 'login', service: 'Acme', scenarios: ['T1', 'T3'] }, { key: null, kind: 'other', service: null, scenarios: ['T2'] }])
    expect(groups.map((g) => g.map((x) => x.id))).toEqual([['T1', 'T3'], ['T2']])
    // An engine that sends no groups, or a step none names: each a group of its own.
    expect(stepGroups(steps, undefined).map((g) => g.map((x) => x.id))).toEqual([['T1'], ['T2'], ['T3']])
    expect(stepGroups(steps, [{ key: 'login:acme', kind: 'login', service: 'Acme', scenarios: ['T3', 'T9'] }]).map((g) => g.map((x) => x.id))).toEqual([['T1'], ['T2'], ['T3']])
  })

  it('lists only the stop\'s scenarios, or every one waiting when the stop names none', () => {
    const T3 = { ...T1, id: 'T3' }
    expect(yourSteps(test([T1, T3]), ['T3']).map((x) => x.id)).toEqual(['T3'])
    expect(yourSteps(test([T1, T3, T2]), null).map((x) => x.id)).toEqual(['T1', 'T3'])
    expect(yourSteps(null)).toEqual([])
  })

  it('starts at the page the pass gives, else the first page its words name, never an API route', () => {
    expect(startPath('/settings/security')).toBe('/settings/security')
    expect(startPath('open http://slot1.localhost:8201/members?tab=all, then export.')).toBe('/members?tab=all')
    expect(startPath('POST /api/v1/admin/signup, then sign in at /login.')).toBe('/login')
    expect(startPath('see test-shots/T1-1.png')).toBeNull()
    expect(startPath(null)).toBeNull()
    const given = yourSteps(test([{ ...T1, start: '/admin/signup?step=org' }]))[0]
    expect(given.start).toBe('/admin/signup?step=org')
    const api = yourSteps(test([{ ...T1, via: 'api', note: 'Approve it on your phone.', did: 'POST /api/v1/x', start: null }]))[0]
    expect(api).toMatchObject({ start: null, inApp: false })
  })

  // The real card's note (2026-12-14) named where the earlier pass ended before where the step starts: the first path
  // in it was /admin/setup, and Start at opened the wrong page.
  const REAL = 'The slot was already initialized by pass 1, which showed the real creation on the same code (200, org Acme, admin, landed on /admin/setup). To rerun it for real, reset the slot (flow stack reset) and sign up at /admin/signup with "  Acme "; check that the admin lands on /admin/setup and an org named Acme exists.'

  it('starts where the words send the person, never where something landed', () => {
    expect(startPath(REAL)).toBe('/admin/signup')
    expect(yourSteps(test([{ ...T1, note: REAL, start: null, did: 'reset, then /admin/setup' }]))[0].start).toBe('/admin/signup')
    // The scenario's own start wins over anything the words say.
    expect(yourSteps(test([{ ...T1, note: REAL, start: '/admin/signup?step=account' }]))[0].start).toBe('/admin/signup?step=account')
    for (const [words, page] of [
      ['It redirects to /home. Open /settings/security and turn it on.', '/settings/security'],
      ['After the import it lands on /done; go to /imports to check the row.', '/imports'],
      ['Start at /members, then export.', '/members'],
      ['Visit http://slot1.localhost:8201/billing after the run ended on /checkout.', '/billing'],
      ['Export from /members as Ada.', '/members'],
      // No word sends them anywhere: the first page that is not only where something ended.
      ['Ended up on /oops. The /reports page shows the average.', '/reports']
    ] as const) expect(startPath(words), words).toBe(page)
    // Only named as where something ended: no page to start at, rather than the wrong one.
    expect(startPath('It landed on /admin/setup, as expected.')).toBeNull()
  })

  it('splits a start path for one line, keeping its last part and query whole when short, and both ends when long', () => {
    expect(pathEnds('/members')).toEqual({ head: '', tail: '/members' })
    expect(pathEnds('/reports/average?month=2026-03')).toEqual({ head: '/reports', tail: '/average?month=2026-03' })
    expect(pathEnds('/acme/settings/workspaces/42/members/invitations?tab=pending&sort=newest'))
      .toEqual({ head: '/acme/settings/workspaces/42/members', tail: '/invitations?tab=pending&sort=newest' })
    // A last part longer than `keep` is cut to its end.
    expect(pathEnds('/shop/orders?status=open&sort=newest&page=2&per=50').tail).toBe('?status=open&sort=newest&page=2&per=50'.slice(-36))
    // A slash in the query is not the last part's start.
    expect(pathEnds('/orders/42?next=/home')).toEqual({ head: '/orders', tail: '/42?next=/home' })
    expect(pathEnds('/a/bc', 2)).toEqual({ head: '/a/', tail: 'bc' })
    for (const p of ['/', '', '/orders/42#notes', '/x'.repeat(40)]) {
      const { head, tail } = pathEnds(p)
      expect(head + tail).toBe(p)
      expect(tail.length).toBeLessThanOrEqual(36)
    }
  })

  it('offers Let Flow do it only for what Flow can do with its own stack, never for a person-only step', () => {
    expect(flowCanDo(T1.note)).toBe(true)
    expect(flowCanDo('Reset the database and seed the data, then export again.')).toBe(true)
    expect(flowCanDo('Create an account named Ada and sign in.')).toBe(true)
    expect(flowCanDo('Enter the code sent to your phone.')).toBe(false)
    expect(flowCanDo('Reset the slot, then sign in with your own Google account.')).toBe(false)
    expect(flowCanDo('Approve the payment on a hardware key.')).toBe(false)
    expect(flowCanDo(null)).toBe(false)
  })

  it('Walk me through it puts the step in the chat in plain words, never naming the AI', () => {
    const msg = stepMessage(yourSteps(test([T1]))[0])
    expect(msg).toContain(`Walk me through the test “${T1.name}”.`)
    expect(msg).toContain('What\'s left: Sign up at /admin/signup')
    expect(msg).not.toContain('slot')
    expect(msg).toContain('Then I check: admin and org are created and the admin lands signed in.')
  })

  it('See what it needs opens Your step on a change and on a review, never only the pane', () => {
    const stop = { code: 'test_needs_you', title: 'Test scenarios need a step only you can do', action: 'test', scenarios: ['T1'] }
    const s = { ...status('6-ready-to-test'), phase: 'needs_you', needs_you: [stop] } as TaskStatus
    expect(nextView(s, {})).toMatchObject({ state: 'needs_you', says: 'Flow needs you to finish a test.', primary: { kind: 'step', label: 'See what it needs' } })
    const r = JSON.parse(readFileSync(join(FIX, 'review', 'status', '5-comments.json'), 'utf8')) as TaskStatus
    const withStop = { ...r, needs_you: [stop] }
    expect(reviewNextView(withStop, reviewView(withStop))).toMatchObject({ says: 'Flow needs you to finish a test.', primary: { kind: 'step', label: 'See what it needs' } })
  })

  // The card the user met (2026-12-14): Evidence said "Flow couldn't test this: signed-out v2 routes are v1-only …
  // (LEGACY_ONLY_ROUTES in web/src/routes/legacy.ts) … Vite dev server was cold-compiling the v2 graph (nginx
  // 504s)", and nothing to do about it. "You can either work through the problem or you can just mark it as something
  // that actually needs my own testing."
  const NOTE = 'Signed-out v2 routes are v1-only for everyone (LEGACY_ONLY_ROUTES in web/src/routes/legacy.ts), and preview mode returns before the API call… the slot\'s Vite dev server was cold-compiling the v2 graph (nginx 504s).'
  const T4: Scenario = {
    id: 'T4', name: 'A valid name on the v2 signup creates the organization', via: 'ui', result: 'untestable', note: NOTE, proves: ['A4'],
    did: 'Opened /admin/signup?v=4 signed out, entered "Acme", and pressed Create organization.',
    steps: [{ name: 'Open /admin/signup?v=4 signed out', ms: null }, { name: 'Enter "Acme" as the organization name', ms: null }, { name: 'Press Create organization', ms: null }],
    checks: [{ what: 'The organization Acme is created', result: 'untestable' }, { what: 'The admin lands on /admin/setup', result: 'untestable' }],
    screenshots: [], video: null
  }

  it("a test Flow couldn't run is the person's to try: why in plain words, what the test does and where, and the note behind Details", () => {
    const [st] = yourSteps(test([T4, T2]), ['T4'])
    expect(st).toMatchObject({
      id: 'T4', tried: true, proves: ['A4'], unblock: null, note: NOTE, start: '/admin/signup?v=4', inApp: true,
      blocker: { kind: 'other', why: 'Signed-out v2 routes are v1-only for everyone, and preview mode returns before the API call.' },
      todo: 'Open /admin/signup?v=4 signed out, then enter "Acme" as the organization name, then press Create organization.',
      summary: 'Flow couldn’t run this test here.',
      open: ['The organization Acme is created', 'The admin lands on /admin/setup']
    })
    for (const words of [st.blocker.why, st.todo!, st.summary, stepMessage(st)])
      expect(words).not.toMatch(/LEGACY_ONLY|\.ts\b|Vite|nginx|504|compil|\bslot\b|Claude|Codex|couldn't test this/i)
    expect(stepMessage(st)).toContain('The test: Open /admin/signup?v=4 signed out')
    // A reason only the person can remove is said as for any step, and an inbox or a login can be handed over as for
    // any step (Try again stays Flow's own other go).
    expect(triedBlocker('The export email goes to Ada’s own inbox.')).toEqual({ kind: 'inbox', why: 'Flow can’t reach a real inbox to read the email.' })
    expect(yourSteps(test([{ ...T4, note: 'Only the staging account has the real numbers, and Flow can’t sign in to it.' }]))[0]).toMatchObject({ blocker: { kind: 'login' }, unblock: { kind: 'login', label: 'Give Flow a staging login' } })
    expect(triedBlocker('nginx 504 from the Vite dev server')).toEqual({ kind: 'other', why: 'Flow had no way to run it here.' })
  })

  it("asks the person to try a test Flow couldn't run unless they left it untested, it is out of date, shows nothing, or Flow tries it again", () => {
    // An older engine's stop leaves it out: it is still the person's.
    expect(yourSteps(test([T1, T4]), ['T1']).map((x) => x.id)).toEqual(['T1', 'T4'])
    expect(yourSteps(test([T4]), null).map((x) => x.id)).toEqual(['T4'])
    // The person chose to leave it untested (`by: "you"`): never asked again, even listed.
    expect(yourSteps(test([{ ...T4, by: 'you' }]), ['T4'])).toEqual([])
    expect(yourSteps(test([{ ...T4, fresh: false }]))).toEqual([])
    expect(yourSteps(test([{ ...T4, proves: [] }]))).toEqual([])
    // Listed by the stop, it is the person's whatever else.
    expect(yourSteps(test([{ ...T4, proves: [] }]), ['T4']).map((x) => x.id)).toEqual(['T4'])
    const auto = (state: AutoProve['state']): AutoProve => ({ state, settle: 1800, changed: null, due: null, behaviours: ['A4'], scenarios: null, doing: [] })
    const [row] = testRows(test([T4]))
    expect(triedForYou(row, auto('waiting'))).toBe(false)
    expect(triedForYou(row, auto('tried'))).toBe(true)
    expect(triedForYou(row, null)).toBe(true)
  })

  it('says the step stop as something to try when every test it lists is one Flow couldn\'t run', () => {
    const stop = { code: 'test_needs_you', title: 'Test scenarios need a step only you can do', action: 'test', scenarios: ['T4'] }
    const s = { ...status('6-ready-to-test'), phase: 'needs_you', needs_you: [stop], test: test([T4]) } as TaskStatus
    expect(nextView(s, {})).toMatchObject({ says: 'Flow needs you to try a test yourself.', primary: { kind: 'step', label: 'See what it needs' } })
    const both = { ...s, needs_you: [{ ...stop, scenarios: ['T1', 'T4'] }], test: test([T1, T4]) } as TaskStatus
    expect(nextView(both, {}).says).toBe('Flow needs you to finish 2 tests.')
  })

  it('says Flow is setting a test up by itself while it does, counting only the ones it is on, and needs you again once it ended', () => {
    const self = (state: NonNullable<Scenario['self_setup']>['state']) => ({ state, summary: 'A stand-in mail server', why: null, went_ahead: true, at: '2026-12-17T10:00:00Z' })
    const stop = { code: 'test_needs_you', title: 'Test scenarios need a step only you can do', action: 'test', scenarios: ['T1', 'T4'] }
    const on = (a: Scenario['self_setup'], b: Scenario['self_setup']) =>
      ({ ...status('6-ready-to-test'), phase: 'needs_you', needs_you: [stop], test: test([{ ...T1, self_setup: a }, { ...T4, self_setup: b }]) }) as TaskStatus
    // Every listed test: Flow is working, nothing is asked of the person yet.
    expect(nextView(on(self('setting-up'), self('queued')), {})).toMatchObject({ state: 'running', says: "Flow is setting up 2 tests it couldn't finish by itself.", primary: { kind: 'step', label: 'See how it goes' } })
    const one = { ...on(self('planning'), undefined), needs_you: [{ ...stop, scenarios: ['T1'] }] } as TaskStatus
    expect(nextView(one, {})).toMatchObject({ state: 'running', says: "Flow is setting up a test it couldn't finish by itself." })
    // Only some: the rest are the person's, counted on their own (T4 is one Flow ran and couldn't).
    expect(nextView(on(undefined, self('testing')), {})).toMatchObject({ state: 'needs_you', says: 'Flow needs you to finish a test, and is setting up another by itself.', primary: { label: 'See what it needs' } })
    expect(nextView(on(self('testing'), undefined), {}).says).toBe('Flow needs you to try a test yourself, and is setting up another by itself.')
    // The attempt ended (done, waiting on a go ahead, failed, stopped): the test waits on the person again.
    for (const ended of ['done', 'waiting', 'failed', 'stopped'] as const)
      expect(nextView(on(self(ended), self(ended)), {})).toMatchObject({ state: 'needs_you', says: 'Flow needs you to finish 2 tests.' })
    // Another stop holding the card as well: still needs you.
    const more = { ...on(self('setting-up'), self('setting-up')), needs_you: [stop, { code: 'fixes_pending', title: 'Fixes pending', action: 'run' }] } as TaskStatus
    expect(nextView(more, {}).state).toBe('needs_you')
    // On a review too.
    const r = JSON.parse(readFileSync(join(FIX, 'review', 'status', '5-comments.json'), 'utf8')) as TaskStatus
    const rs = { ...r, needs_you: [stop], test: test([{ ...T1, self_setup: self('setting-up') }, { ...T4, self_setup: self('planning') }]) } as TaskStatus
    expect(reviewNextView(rs, reviewView(rs))).toMatchObject({ state: 'running', says: "Flow is setting up 2 tests it couldn't finish by itself." })
    // The board and the sidebar count it the same way: Flow working, not the person's, until the attempt ends.
    const tile = (x: TaskStatus) => { const t = summarize({ ...x, record: undefined } as TaskStatus)!; return { needsYou: t.needsYou, settingUp: t.settingUp } }
    expect(tile(on(self('setting-up'), self('queued')))).toEqual({ needsYou: 0, settingUp: 2 })
    expect(tile(on(undefined, self('testing')))).toEqual({ needsYou: 1, settingUp: 1 })
    expect(tile(on(self('done'), self('stopped')))).toEqual({ needsYou: 1, settingUp: 0 })
    expect(tile(more)).toEqual({ needsYou: 1, settingUp: 2 })
  })

  it("on a review, a case you added that fails is a note that opens its finding, and what doesn't hold in the running app is a note, never the sentence", () => {
    const r = JSON.parse(readFileSync(join(FIX, 'review', 'status', '5-comments.json'), 'utf8')) as TaskStatus
    const added = { code: 'added_test_failed', blocks: false, action: 'triage', title: 'A case you added fails', scenarios: ['H1'], items: [{ key: 'H1', label: 'x' }] }
    const followed = { code: 'decision_not_followed', title: '2 decisions aren\'t followed in the running app', action: 'decisions',
      detail: 'Search gets its own page is not followed; Results are newest first is not followed', items: [{ key: 'D1', label: 'a' }, { key: 'D2', label: 'b' }] }
    const s = { ...r, needs_you: [added, followed] } as TaskStatus
    const v = reviewNextView(s, reviewView(s))
    expect(v.says).not.toContain('is not followed')
    expect(v.notes).toEqual(expect.arrayContaining([
      { text: 'A case you added fails', tab: 'decisions', needs: true, focus: 'scenario:H1' },
      { text: "2 things the change sets out to do don't hold in the running app", tab: 'read', needs: true }
    ]))
  })
})
