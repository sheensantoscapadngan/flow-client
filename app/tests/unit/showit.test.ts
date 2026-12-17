import { describe, expect, it } from 'vitest'
import { autoShowOf, autoShowPending, capturing, gatherLabel, gathers, NO_APP, offerLabel, offerLine, offersShow, PROOF_LABEL, proofKind, seenWords, showLine, showRun, showWhy, STOPPED_LINE } from '@shared/showit'
import type { RecEvidence } from '@shared/record'

const ev = (id: string, kind: RecEvidence['kind'], result: RecEvidence['result'] = 'holds', more: Partial<RecEvidence> = {}): RecEvidence => ({
  id, kind, title: id, proves: ['R6'], result, observed: '', media: [], at: null, fresh: true, scenario: kind === 'scenario' ? id.replace('test:', '') : null, url: null, card: null, ...more
})

describe('how a behaviour is known', () => {
  it('says a behaviour only read in the code is checked in the code, not proven', () => {
    expect(proofKind('proven', [ev('codex:rules', 'codex')])).toBe('code')
    expect(proofKind('proven', [ev('codex:surface', 'codex'), ev('contract:C1', 'contract'), ev('ci:unit', 'ci')])).toBe('code')
    expect(PROOF_LABEL.code).toBe('Found in the code')
  })

  it('says shown working only when a test ran it with something to watch, or you saw it', () => {
    const video = ev('test:H1', 'scenario', 'holds', { media: [{ kind: 'video', path: 'test-videos/H1.webm' }] })
    expect(proofKind('proven', [ev('codex:rules', 'codex'), video])).toBe('shown')
    expect(proofKind('proven', [ev('obs:1', 'observation')])).toBe('shown')
    // A test that passed with nothing to watch (a suite test) is tested, not shown.
    expect(proofKind('proven', [ev('codex:rules', 'codex'), ev('test:X2', 'scenario')])).toBe('tested')
    // An out of date video does not count.
    expect(proofKind('proven', [ev('codex:rules', 'codex'), { ...video, fresh: false }])).toBe('code')
    expect(PROOF_LABEL.shown).toBe('Shown working')
  })

  it('keeps the other states as they are', () => {
    expect(proofKind('fails', [ev('codex:rules', 'codex'), ev('test:T4', 'scenario', 'fails')])).toBe('fails')
    expect(proofKind('stale', [])).toBe('stale')
    expect(proofKind('unproven', [])).toBe('unproven')
  })

  it('offers Show it working on a review for every row not shown yet, and on a build card only where the code alone says so', () => {
    expect(['shown', 'tested', 'code', 'stale', 'fails', 'unproven'].filter((k) => offersShow('review', k as never))).toEqual(['tested', 'code', 'stale', 'fails', 'unproven'])
    expect(['shown', 'tested', 'code', 'stale', 'fails', 'unproven'].filter((k) => offersShow('build', k as never))).toEqual(['code'])
    expect(['shown', 'tested', 'code', 'stale', 'fails', 'unproven'].filter((k) => gathers('review', k as never))).toEqual(['code', 'unproven'])
    expect(['shown', 'tested', 'code', 'stale', 'fails', 'unproven'].filter((k) => gathers('build', k as never))).toEqual(['code'])
    expect(gatherLabel(12)).toBe('Gather evidence for 12 behaviours')
    expect(gatherLabel(1)).toBe('Gather evidence for 1 behaviour')
  })

  it('reads what Flow shows by itself, and says a row is being captured only once it is next or running', () => {
    expect(autoShowOf({})).toBeNull()
    expect(autoShowOf({ test: { auto_show: { state: 'nonsense' } } })).toBeNull()
    const a = autoShowOf({ test: { auto_show: { state: 'held', behaviours: ['FC1', 3, 'S2'], settle: 1800 } } })
    expect(a).toEqual({ state: 'held', behaviours: ['FC1', 'S2'], minutes: null })
    expect(capturing(a, 'FC1')).toBe(true)
    expect(capturing(a, 'J1')).toBe(false)
    // Still settling: nothing is happening yet, so the row says nothing; Gather evidence would only do the same.
    const later = autoShowOf({ test: { auto_show: { state: 'waiting', behaviours: ['FC1'] } } })
    expect(capturing(later, 'FC1')).toBe(false)
    expect(autoShowPending(later)).toBe(true)
    // Tried on this code: Gather evidence is the person's again.
    expect(autoShowPending(autoShowOf({ test: { auto_show: { state: 'tried', behaviours: ['FC1'] } } }))).toBe(false)
  })

  it('offers what is too much to start unasked, with about how long it takes, and says when the person stopped it', () => {
    const offer = autoShowOf({ test: { auto_show: { state: 'offer', behaviours: Array.from({ length: 36 }, (_, i) => `FC${i}`), minutes: 55 } } })!
    expect(offer.minutes).toBe(55)
    // Not Flow's to do: no row says it is being captured, and the person's button stays.
    expect(capturing(offer, 'FC1')).toBe(false)
    expect(autoShowPending(offer)).toBe(false)
    expect(offerLine(offer)).toBe("36 behaviours are only found in the code. Showing them working in the app takes about 55 minutes, so Flow didn't start it without you.")
    expect(offerLine({ state: 'offer', behaviours: ['FC1'], minutes: null })).toBe("1 behaviour is only found in the code. Showing it working in the app takes a while, so Flow didn't start it without you.")
    expect(offerLabel(36)).toBe('Show 36 behaviours working')
    const stopped = autoShowOf({ test: { auto_show: { state: 'stopped', behaviours: ['FC1'] } } })!
    expect(stopped.state).toBe('stopped')
    expect(autoShowPending(stopped)).toBe(false)
    expect(STOPPED_LINE).toBe("You stopped Flow showing these. It won't start again until the code changes.")
  })
})

describe('the run going on', () => {
  const scenariosOf = (id: string) => ({ R6: ['H1'], J1: ['H2'], S2: ['T1'] })[id] ?? []

  it('spins only on the row clicked, and says a gather in one line', () => {
    // Clicked, before the engine reports it.
    const mine = showRun(null, { ids: ['R6'], clicked: 'R6' }, scenariosOf)
    expect(mine).toEqual({ behaviours: ['R6'], clicked: 'R6', writing: true, done: 0 })
    expect(showLine(mine)).toBeNull()
    // Gather evidence: writing the tests, then showing them one by one.
    const writing = showRun({ only: [], progress: {}, show: ['R6', 'J1', 'S2'] }, { ids: ['R6', 'J1', 'S2'], clicked: null }, scenariosOf)
    expect(showLine(writing)).toBe('Writing a test for each of 3 behaviours…')
    const going = showRun({ only: ['H1', 'H2', 'T1'], progress: { H1: 'pass', H2: 'running' }, show: ['R6', 'J1', 'S2'] }, null, scenariosOf)
    expect(going).toMatchObject({ clicked: null, writing: false, done: 1 })
    expect(showLine(going)).toBe('Showing 2 of 3…')
    expect(showLine(showRun({ only: ['H1', 'H2', 'T1'], progress: { H1: 'pass', H2: 'fail', T1: 'pass' }, show: ['R6', 'J1', 'S2'] }, null, scenariosOf))).toBe('Showing 3 of 3…')
    // Flow's own run counts off what it has captured.
    expect(showLine(writing, true)).toBe('Flow is capturing 3 behaviours in the app…')
    expect(showLine(going, true)).toBe('Flow is capturing 3 behaviours in the app (1 of 3 done)')
    // A test pass that is not showing anything is not a show run.
    expect(showRun({ only: ['T1'], progress: {} }, null, scenariosOf)).toBeNull()
  })
})

describe('why Flow could not', () => {
  it('says it in one line, with the fix where there is one', () => {
    expect(showWhy('cannot show R6 working: neither this worktree nor a linked one has a stack to run the app in')).toEqual(NO_APP)
    expect(NO_APP.fix).toBe('setup')
    expect(showWhy('flow test (pid 12) is already running for this task').text).toBe('Something else is running on this card. Try again once it ends.')
    expect(showWhy('could not write a test that shows R6 working: R6 (the draft pass failed)').text).toBe("Flow couldn't write a test for it this time. Try again.")
    expect(showWhy('flow stack could not start a slot. If every slot is in use, free one').text).toMatch(/^Every app slot is in use/)
  })
})

describe('what a test saw', () => {
  it('keeps plain words, and puts markup, URLs and test accounts behind Details with the checks said instead', () => {
    expect(seenWords('as expected, with “Page 3 of 3” and no Older on page 3', 'holds')).toEqual({ plain: 'as expected, with “Page 3 of 3” and no Older on page 3', raw: null })
    const raw = '<h1>Results for "<img src=x onerror=alert(1)>"</h1> is sent raw'
    expect(seenWords(raw, 'fails', [{ what: 'the heading escapes the term', result: 'fail' }, { what: 'the search box escapes the term', result: 'pass' }]))
      .toEqual({ plain: 'Didn’t hold: the heading escapes the term. Held: the search box escapes the term.', raw })
    expect(seenWords(raw, 'fails')).toEqual({ plain: 'It didn’t do what was expected.', raw })
    expect(seenWords('A: A06 shared (match in the body only); B: B secret list', 'holds')).toEqual({ plain: null, raw: 'A: A06 shared (match in the body only); B: B secret list' })
    expect(seenWords('/notes/search?q=a%2Bb%20%26%20c&page=1 (Newer on page 2)', 'holds').raw).toBeTruthy()
    expect(seenWords('4 passed, 0 failed, 0 skipped', 'holds').plain).toBe('4 passed, 0 failed, 0 skipped')
    // A bare route named in a sentence still reads as words.
    expect(seenWords('the error under the field; no /api/ request', 'holds').raw).toBeNull()
    expect(seenWords('', 'holds')).toEqual({ plain: null, raw: null })
  })

  it('leads with what the test pass said in plain words, and keeps its shorthand under Details', () => {
    const terse = '2 fetches over six runner ticks, next run now+1h; all pass'
    const plain = 'The sync fetched new orders twice in six runs and set its next run for an hour later.'
    expect(seenWords(terse, 'holds', null, plain)).toEqual({ plain, raw: terse })
    expect(seenWords(plain, 'holds', null, plain)).toEqual({ plain, raw: null })
    // Without plain words of its own, its named checks say it, when they read as words.
    expect(seenWords(terse, 'holds', [{ what: 'the sync fetches new orders on each run', result: 'pass' }, { what: 'retried within min(10s, interval)', result: 'pass' }]))
      .toEqual({ plain: 'Held: the sync fetches new orders on each run.', raw: terse })
    // Shorthand with nothing plainer is still what the test saw: shown as it is.
    expect(seenWords(terse, 'holds')).toEqual({ plain: terse, raw: null })
    expect(seenWords('the list loads in 2.4 s', 'holds')).toEqual({ plain: 'the list loads in 2.4 s', raw: null })
  })
})
