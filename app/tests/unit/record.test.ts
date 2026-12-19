import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { proofKind } from '../../src/shared/showit'
import {
  REPLAY_BROKE_CHIP,
  ASK_SUGGESTIONS,
  askKey,
  askQuote,
  askSession,
  askTask,
  passageKey,
  passageOf,
  passagePreface,
  repliesLine,
  acceptChange,
  answerLine,
  behaviourFor,
  behaviourName,
  behaviourTitle,
  longTime,
  saysNothing,
  shownBeforeNow,
  cardRecord,
  chipNames,
  chipsFor,
  conflictLine,
  contextOf,
  citedAnswer,
  contentWords,
  conversationName,
  decidedBefore,
  decisionSentence,
  decisionMessage,
  decisionRequest,
  decidedTitle,
  decisionsModel,
  deriveRecord,
  facetsLabel,
  underneathLine,
  isBuild,
  evidenceModel,
  evidenceLine,
  evidenceRequest,
  earlierThinking,
  evidenceState,
  behaviourCount,
  countLine,
  type BehaviourCount,
  type CardLink,
  feedGroups,
  feedRuns,
  rowChips,
  alsoLine,
  standaloneIds,
  decisionsFor,
  provePlan,
  feedShared,
  recentFeed,
  recentOf,
  toRecent,
  fromLabel,
  historyOf,
  intoRepo,
  looseEvidence,
  facetEvidence,
  mergeRecords,
  mediaSource,
  provenBy,
  recordFeed,
  proveError,
  replacedLine,
  historyAnswers,
  scenariosFor,
  searchRecord,
  summarize,
  shortName,
  summaryParts,
  timeline,
  toHistory,
  toRecord,
  toDecision,
  toBehaviour,
  existingTitle,
  behaviourParts,
  toRepoRecord,
  wasLine,
  followedCounts,
  followedOf,
  quoteAdds,
  isProcess,
  ownQuote,
  planOptions,
  answerChoices,
  unobservable,
  type RecDecision,
  type RecEvidence
} from '../../src/shared/record'
import type { TaskStatus } from '../../src/shared/types'

const fx = join(import.meta.dirname, '..', '..', 'fixtures')
const read = (p: string) => JSON.parse(readFileSync(join(fx, p), 'utf8'))
const members = read('record/members-csv.json')
const repo = read('record/repo.json')
const ev = (over: Partial<RecEvidence>): RecEvidence => ({ id: 'e', kind: 'scenario', title: '', proves: [], result: 'holds', observed: '', media: [], at: null, fresh: true, scenario: null, url: null, card: null, ...over })

describe('reading the engine record', () => {
  const r = toRecord(members)!

  it('reads section 19 shapes', () => {
    expect(r.derived).toBe(false)
    // The record's rows: ten behaviours, three facets (S1 shows A3, FW1 shows A4, U4 shows the rule R5, which stands
    // alone), and the six rows of What changed underneath (D1, D2, M1, P1, P2, X1), each a facet of the criteria it
    // delivers. The count is the ten.
    expect(r.behaviours).toHaveLength(19)
    expect(r.behaviours.find((b) => b.id === 'U4')?.shows).toEqual(['R5'])
    expect(r.behaviours.find((b) => b.id === 'P1')?.shows).toEqual(['A1', 'A6', 'A7'])
    expect(behaviourCount(r).behaviours).toBe(10)
    const d2 = r.decisions.find((d) => d.id === 'plan:Q2#2')!
    expect(d2).toMatchObject({ title: 'How long should a download link last?', question: 'rules', chosen: '24 hours', who: 'user', supersedes: 'plan:Q2', about: ['A8'] })
    expect(d2.from).toEqual({ conversation: 'plan-5f1c', turn: 6, quote: expect.stringContaining('personal data') })
    // A conflict given as the other decision keeps its id and the decision itself.
    expect(d2.conflicts).toEqual(['org-invites/discuss:D1'])
    expect(d2.conflictsWith[0]).toMatchObject({ chosen: '7 days, for every emailed link', card: { task: 'org-invites', title: 'Org invites' } })
    const t1 = r.evidence.find((e) => e.id === 'test:T1')!
    expect(t1).toMatchObject({ kind: 'scenario', scenario: 'T1', result: 'holds', fresh: true })
    expect(t1.media.map((m) => m.kind)).toEqual(['video', 'image', 'image'])
  })

  it('returns null when there is no record, and tolerates odd values', () => {
    expect(toRecord(undefined)).toBeNull()
    expect(toRecord({ summary: {} })).toBeNull()
    const odd = toRecord({ behaviours: [{ id: 'x' }, { id: 'B', statement: 's', status: 'nonsense' }], decisions: [{ subject: 'q', question: 'Pick one?', answer: 'a' }], evidence: [{ id: 'e', kind: 'test', result: 'pass', media: ['a.png', 'b.webm'] }] })!
    expect(odd.behaviours).toEqual([expect.objectContaining({ id: 'B', status: 'intended' })])
    expect(odd.decisions[0]).toMatchObject({ id: 'q', title: 'Pick one?', chosen: 'a', question: null })
    expect(odd.evidence[0]).toMatchObject({ kind: 'scenario', result: 'holds', media: [{ kind: 'image', path: 'a.png' }, { kind: 'video', path: 'b.webm' }] })
  })

  it('summarises: decisions, open, and behaviours proven by evidence that all still holds', () => {
    // The behaviour counts are the one count, whatever the engine's summary says. Only what was seen running proves:
    // R2 rests on a code check alone, so it is not proven; A6 and R5 have a current test, so the code check the code
    // outran changes nothing.
    expect(r.summary).toEqual({ decisions: 5, open: 1, behaviours: 10, proven: 7, stale: 1, threatened: 0, conflicts: 1, followed: { followed: 3, not_followed: 0, stale: 1, unseen: 1, first: null } })
    expect(summaryParts(r.summary).map((p) => p.text)).toEqual(['5 decisions', '1 open', '1 conflict', '7 of 10 behaviours proven'])
    expect(summaryParts(r.summary).map((p) => p.view)).toEqual(['decisions', 'decisions', 'decisions', 'behaviour'])
    expect(summaryParts({ decisions: 1, open: 0, behaviours: 1, proven: 1, stale: 0, threatened: 0, conflicts: 0 }).map((p) => p.text)).toEqual(['1 decision', '1 of 1 behaviour proven'])
  })
})

describe('the Decisions view', () => {
  const r = toRecord(members)!
  const m = decisionsModel(r)

  it('puts open decisions on top with their options and recommendation', () => {
    expect(m.open.map((e) => e.d.id)).toEqual(['plan:Q5'])
    expect(m.open[0].d).toMatchObject({ options: ['Only a link', 'Attach the file under 5 MB', expect.stringMatching(/^Attach the file when it is under 5 MB, and for anything larger/)], recommended: 'Only a link' })
  })

  it('lists current decisions, conflicts first, then newest; superseded ones fold under their replacement', () => {
    expect(m.current.map((e) => e.d.id)).toEqual(['plan:Q2#2', 'walkthrough:DC1', 'discuss:D1', 'plan:Q4', 'plan:Q1'])
    const d2 = m.current[0]
    expect(d2.was.map((d) => d.id)).toEqual(['plan:Q2'])
    expect(wasLine(d2.was[0], d2.d)).toBe('Was 7 days, as for invoices, changed because member lists hold personal data')
    expect(conflictLine(d2.conflicts[0])).toBe('Conflicts with ‘7 days, for every emailed link’ (decided 3 Dec on ‘Org invites’)')
    expect(conflictLine('x/1')).toBe('Conflicts with another decision')
  })

  it('names the conversation a decision came from, in plain words', () => {
    expect(fromLabel({ conversation: 'plan', turn: 6, quote: null })).toBe('While planning')
    expect(fromLabel({ conversation: 'thread:BUG-1@69097f', turn: null, quote: null })).toBe('In a finding’s thread')
    expect(fromLabel({ conversation: 'discuss-2', turn: 1, quote: null })).toBe('In discussion')
    expect(fromLabel(null)).toBeNull()
    // A name, not a cut sentence: past a long subject, up to where a phrase ends.
    expect(shortName('An owner or admin can export every member as a CSV.')).toBe('Export every member')
    expect(shortName('The page never waits for the export to finish.')).toBe('The page never waits')
    expect(shortName('A download link stops working after 24 hours.')).toBe('A download link stops working')
    expect(shortName('Deactivated members are left out unless the admin asks.')).toBe('Deactivated members are left out')
    expect(shortName('One export at a time; a second is refused.')).toBe('One export at a time')
    expect(shortName('Admins export members.')).toBe('Admins export members')
    expect(shortName('Everything about every single member gets written down somewhere')).toBe('Everything about every single member…')
  })
})

describe('the one behaviour count', () => {
  const r = toRecord(members)!

  it('counts the same behaviours the header and Evidence show, overall and per question', () => {
    const c = behaviourCount(r)
    expect([c.behaviours, c.proven, c.outOfDate, c.notProven]).toEqual([r.summary.behaviours, r.summary.proven, r.summary.stale, 2])
    expect(c.behaviours).toBe(evidenceModel(r).flatMap((q) => q.groups).length)
    const sum = (k: keyof BehaviourCount) => Object.values(c.byQuestion).reduce((n, q) => n + q[k], 0)
    expect([sum('behaviours'), sum('proven'), sum('outOfDate'), sum('notProven')]).toEqual([c.behaviours, c.proven, c.outOfDate, c.notProven])
    expect(c.byQuestion.rules).toEqual({ behaviours: 5, proven: 2, outOfDate: 1, notProven: 2, failing: 0 })
    expect(countLine(c.byQuestion.rules)).toBe('2 of 5 behaviours proven · 1 out of date · 2 not proven')
  })

  it('says what Prove it reruns, and once, plainly, what went out of date', () => {
    const of = (id: string) => provePlan(r, r.behaviours.find((b) => b.id === id)!)
    // A7: its test can run again; the rules' code check cannot. One line, no walkthrough part named.
    expect(of('A7')).toMatchObject({ tests: ['T5'], line: 'The code changed after it was checked.' })
    // R2 rests only on the code check: nothing to test, and the row says what is out of date.
    expect(of('R2')).toMatchObject({ tests: [], line: 'The code changed after it was checked.' })
    // A6's test holds now: testing again would change nothing, so it offers none.
    expect(of('A6')).toMatchObject({ tests: [], line: 'The code changed after it was checked.' })
    expect(of('A1').line).toBeNull()
  })

  it('does not care how the record splits behaviours', () => {
    const one = { behaviours: [{ ...r.behaviours[0], id: 'X', question: 'looks' as const, evidence: ['e'] }], evidence: [{ ...r.evidence[0], id: 'e', fresh: true, result: 'holds' as const }] }
    expect(behaviourCount(one)).toMatchObject({ behaviours: 1, proven: 1, byQuestion: { looks: { behaviours: 1, proven: 1 } } })
    expect(behaviourCount({ behaviours: [], evidence: [] }).behaviours).toBe(0)
  })
})

describe('one behaviour per fact (the proof card, as lib/flowrecord.py builds it)', () => {
  const proof = toRecord(read('record/proof.json'))!

  it('counts standalone behaviours only, as the engine does: 5 of 6, the rows around the change apart', () => {
    const c = behaviourCount(proof)
    // A valid name in v2 could not be submitted (X1, untestable), so that behaviour is not proven.
    expect([c.behaviours, c.proven, c.states.get('A1')]).toEqual([6, 5, 'unproven'])
    expect(proof.summary).toMatchObject({ behaviours: 6 })
    expect(summaryParts(proof.summary).find((p) => p.view === 'behaviour')!.text).toBe('5 of 6 behaviours proven')
    // The Evidence list is those six, each facet under the criterion it shows; a state is never its own (P1-3).
    const groups = evidenceModel(proof).flatMap((q) => q.groups)
    expect(groups.map((g) => g.b.id).sort()).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6'])
    // The states around the change (an inherited redirect, a loading state) are no criterion's and count nowhere; nor
    // are a rule it keeps (R6) and a case for existing users that stays the same (U6), standing alone.
    expect(contextOf(proof).map((b) => b.id).sort()).toEqual(['FS12', 'FS6', 'FS7', 'R6', 'U6'])
    expect(groups.flatMap((g) => g.facets.map((f) => f.id))).not.toContain('FS7')
    expect(groups.find((g) => g.b.id === 'A3')!.facets.map((f) => f.id)).toEqual(expect.arrayContaining(['U2', 'J2', 'R1', 'FS2', 'S1']))
    expect(facetsLabel(groups.find((g) => g.b.id === 'A3')!.facets)).toBe('2 screens · 1 state · 1 wait · 1 rule · 1 flow · 1 existing user')
    expect(countLine(c)).toBe('5 of 6 behaviours proven · 1 not proven')
    // With no way to run the app, what has no proof was not tested, not unproven.
    expect(countLine({ behaviours: 8, proven: 6, outOfDate: 0, notProven: 2, failing: 0 }, 'behaviours', true)).toBe('6 of 8 behaviours proven · 2 not tested by Flow')
    const none = { behaviours: 8, proven: 0, outOfDate: 0, notProven: 8, failing: 0 }
    expect(countLine(none, 'behaviours', true)).toBe('8 behaviours · not tested by Flow (no way to run it)')
    expect(countLine(none, '', true)).toBe('8 not tested by Flow (no way to run it)')
  })

  it('titles a case for existing users by what changes for that person, not only who it is about', () => {
    // A row the engine titled from the walkthrough's own `statement`: the title as written, who apart for Affects.
    const titled = toBehaviour({
      id: 'U9', kind: 'existing_users', origin: 'built', status: 'built',
      statement: 'If you set a long sync interval like 6 hours, the app now also syncs when an order is due, not hours later',
      situation: 'Someone who picks their own sync interval, such as 6 hours',
      before: 'learned of a due order up to 6 hours late', after: 'learns of it when it is due'
    })!
    expect(behaviourTitle(titled)).toBe('If you set a long sync interval like 6 hours, the app now also syncs when an order is due, not hours later')
    expect(titled.situation).toBe('Someone who picks their own sync interval, such as 6 hours')
    // A row recorded before such rows had a title (no `situation`): its statement was only who. The title says what
    // they get now too; who stays apart.
    const old = toBehaviour({
      id: 'U2', kind: 'existing_users', origin: 'built', status: 'built', statement: 'Someone who leaves the sync interval out',
      before: 'synced every 10 seconds', after: 'syncs once an hour, so a cancelled order shows up to an hour later'
    })!
    expect(behaviourTitle(old)).toBe('Someone who leaves the sync interval out: syncs once an hour, so a cancelled order shows up to an hour later')
    expect(old.situation).toBe('Someone who leaves the sync interval out')
    // A short who reads as the row's tag, the change as its sentence.
    expect(behaviourParts(toBehaviour({ id: 'U3', kind: 'existing_users', statement: 'Someone on the old app', after: 'a warning above the form' })!))
      .toEqual({ tag: 'Someone on the old app', text: 'A warning above the form' })
    // An engine row with an empty who is not mistaken for an old one; other kinds are left alone.
    expect(toBehaviour({ id: 'U4', kind: 'existing_users', statement: 'Orders now sync hourly', situation: '', after: 'hourly' })!.statement).toBe('Orders now sync hourly')
    expect(toBehaviour({ id: 'R1', kind: 'rules', statement: 'Someone who picks a sync interval', after: 'gets it' })!.statement).toBe('Someone who picks a sync interval')
    expect(existingTitle('A member.', '')).toBe('A member')
    expect(existingTitle('', 'sees it')).toBe('sees it')
  })

  it('says what a behaviour changes underneath in a sentence, not a count by kind (QA fresh P7)', () => {
    expect(underneathLine([{ kind: 'routes' }, { kind: 'schema' }, { kind: 'migrations' }, { kind: 'also' }])).toBe('Changes the API and the database underneath')
    expect(underneathLine([{ kind: 'migrations' }])).toBe('Changes the database underneath')
    expect(underneathLine([{ kind: 'contracts' }])).toBe('Changes the API underneath')
    expect(underneathLine([{ kind: 'also' }])).toBe('Changes something underneath')
    expect(underneathLine([{ kind: 'screens' }])).toBeNull()
    expect(behaviourTitle({ kind: 'routes', statement: 'New route POST /api/members/export' })).toBe('New API endpoint POST /api/members/export')
    expect(behaviourTitle({ kind: 'routes', statement: 'Changed route GET /api/exports/{id}' })).toBe('Changed API endpoint GET /api/exports/{id}')
  })

  it('lists a folded decision once, saying where else it was made, and finds it by either id', () => {
    const m = decisionsModel(proof)
    expect(m.current.map((e) => e.d.id).sort()).toEqual(['plan:Q1', 'plan:Q2', 'rec:1', 'walkthrough:DC3', 'walkthrough:DC4', 'walkthrough:DC5'])
    const q2 = proof.decisions.find((d) => d.id === 'plan:Q2')!
    expect(q2.sources).toEqual(['plan', 'walkthrough'])
    expect(alsoLine(q2)).toBe('Also in the walkthrough')
    expect(alsoLine(proof.decisions.find((d) => d.id === 'walkthrough:DC5')!)).toBeNull()
    // A row that names the walkthrough's id finds the plan decision it was folded into.
    expect(decisionsFor(proof, { id: 'X', decisions: ['walkthrough:DC2'], refs: [] }).map((d) => d.id)).toEqual(['plan:Q2'])
    // A decision is about the behaviours it decides.
    expect(proof.decisions.find((d) => d.id === 'walkthrough:DC4')!.about).toEqual(['A4', 'A5'])
  })

  it('files the decisions about code under how it\'s built, with no chips on behaviour rows', () => {
    expect(proof.decisions.filter(isBuild).map((d) => d.id).sort()).toEqual(['plan:Q2', 'walkthrough:DC3', 'walkthrough:DC4', 'walkthrough:DC5'])
    expect(proof.decisions.filter((d) => !isBuild(d)).map((d) => [d.id, d.question])).toEqual([['plan:Q1', 'feels'], ['rec:1', null]])
    for (const b of proof.behaviours) expect((rowChips(proof, { id: b.id }) ?? { decisions: [] }).decisions.filter(isBuild)).toEqual([])
    expect(rowChips(proof, { id: 'A3' })!.decisions.map((d) => d.id)).toEqual(['plan:Q1'])
  })

  it('names each behaviour distinctly, and tells apart two that would read the same', () => {
    const named = proof.behaviours.filter((b) => b.kind === 'criterion').map(behaviourName)
    expect(named).toEqual(['Valid name', 'Empty name', 'Blank name', 'Too-long name', 'Disallowed character', 'Other forms keep the shared messages'])
    const [a1, a2] = proof.behaviours.filter((b) => b.id === 'A1' || b.id === 'A2').map(({ short: _, ...b }) => b)
    const two = chipNames([a1, a2])
    expect(two[0]).not.toBe(two[1])
    expect(two).toEqual(['…with a valid name…', '…with the name empty…'])
  })

  it('chips each fact once: a facet on its own row gets none, under its criterion only what is its own', () => {
    expect(rowChips(proof, { id: 'A3', kind: 'criterion' })!.b!.id).toBe('A3')
    // S1 delivers A3 too (refs), but its own row is S1: listed on its own, its criterion carries its chips.
    expect(rowChips(proof, { id: 'S1', kind: 'screen' })).toBeNull()
    const nested = rowChips(proof, { id: 'S1', under: 'A3' })
    const parent = rowChips(proof, { id: 'A3' })!
    if (nested) {
      expect(nested.decisions.some((d) => parent.decisions.some((p) => p.id === d.id))).toBe(false)
      if (nested.evidence.length) expect(nested.label).not.toBe(parent.label)
    }
  })

  it('reads the same count in the header, Evidence and each question heading', () => {
    const c = behaviourCount(proof)
    const heads = Object.values(c.byQuestion).reduce((n, q) => [n[0] + q.behaviours, n[1] + q.proven], [0, 0])
    expect(heads).toEqual([proof.summary.behaviours, proof.summary.proven])
    expect(evidenceModel(proof).flatMap((q) => q.groups).filter((g) => g.state === 'proven')).toHaveLength(proof.summary.proven)
  })

  it('names each test by what its report calls it, and no two rows on the card read the same', () => {
    const t2 = proof.evidence.find((e) => e.id === 'test:T2')!
    expect([t2.title, t2.observed]).toEqual(['Empty name, v1', '"Organization name is required" under the red-outlined field; no request after the click'])
    expect(t2.media).toEqual([{ kind: 'image', path: 'test-shots/T2-1-empty-error.png' }])
    for (const r of [proof, toRecord(read('record/members-csv.json'))!]) {
      const rows = evidenceModel(r).flatMap((q) => q.groups).flatMap((g) => g.items.map((e) => `${g.b.id}: ${e.title} ${e.observed}`))
      expect(rows.filter((x, i) => rows.indexOf(x) !== i)).toEqual([])
    }
    // A test with only an id is named by the whole statement of what it proves, never its first words.
    const bare = toRecord({ ...read('record/proof.json'), evidence: [{ id: 'test:T9', kind: 'test', scenario: 'T9', name: 'T9', proves: ['A3'], result: 'holds', observed: '' }] })!
    expect(bare.evidence[0].title).toBe('Test of ‘A name of only spaces is treated as empty and shows "Organization name is required".’')
  })

  it('speaks of a facet through its criterion: search, and what evidence settles', () => {
    const repoRec = intoRepo(toRepoRecord({}), proof, { task: 'proof', title: 'Organization name required', pr: null, finished: false })
    expect(standaloneIds(repoRec, ['proof/FS2', 'proof/U2', 'proof/A3'])).toEqual(['proof/A3'])
    const hits = searchRecord(repoRec, 'spaces only')
    expect(hits.some((h) => h.kind === 'behaviour' && h.id === 'proof/FS2')).toBe(false)
    expect(hits.filter((h) => h.kind === 'behaviour').map((h) => h.id)).toContain('proof/A3')
  })
})

describe('the Evidence view', () => {
  const r = toRecord(members)!

  it('groups behaviours by question, gaps and stale proof first', () => {
    const m = evidenceModel(r)
    expect(m.map((g) => g.question)).toEqual(['behaves', 'looks', 'feels', 'rules'])
    const rules = m.find((g) => g.question === 'rules')!.groups
    expect(rules.map((g) => [g.b.id, g.state])).toEqual([['A8', 'unproven'], ['R2', 'unproven'], ['A7', 'stale'], ['A6', 'proven'], ['R5', 'proven']])
    // Fresh evidence before stale.
    expect(rules.find((g) => g.b.id === 'A6')!.items.map((e) => e.id)).toEqual(['test:T4', 'codex:rules'])
    // A CI check proves no behaviour in particular: it shows on its own.
    expect(looseEvidence(r).map((e) => e.id)).toEqual(['ci:build/unit'])
  })

  it('shows proof of a facet only under the behaviour it belongs to, or on its own; never drops it', () => {
    // obs:2 proves only the route P1, which A1, A6 and A7 show: no behaviour lists it, and it is not loose.
    const placed = new Set([...evidenceModel(r).flatMap((q) => q.groups.flatMap((g) => g.items)), ...looseEvidence(r)].map((e) => e.id))
    expect(placed.has('obs:2')).toBe(false)
    expect(facetEvidence(r).map((f) => [f.owner, f.facet.id, f.items.map((e) => e.id)])).toEqual([['A1', 'P1', ['obs:2']]])
    // A row no counted behaviour owns (its criterion was dropped) is a group of its own.
    const dropped = { ...r, behaviours: r.behaviours.map((b) => (b.id === 'A1' || b.id === 'A6' || b.id === 'A7' ? { ...b, status: 'dropped' } : b)) } as typeof r
    expect(facetEvidence(dropped).find((f) => f.facet.id === 'P1')).toMatchObject({ owner: null, items: [{ id: 'obs:2' }] })
    // Every piece of evidence shows somewhere.
    const all = new Set([...placed, ...facetEvidence(r).flatMap((f) => f.items.map((e) => e.id))])
    expect(r.evidence.filter((e) => !all.has(e.id)).map((e) => e.id)).toEqual([])
  })

  it('a test whose replay broke: out of date until the person acts; a failure still wins (design.md section 41)', () => {
    const broke = { step: 2, of: 5, name: 'Click Export CSV', reason: 'no Export CSV button on the page', at: '2026-12-18T11:02:00' }
    // Broke beats fresh, sits with stale, and a current failure beats it; a failing test's call-out never hides the failure.
    expect(evidenceState([ev({ replayBroke: broke })])).toBe('stale')
    expect(evidenceState([ev({ replayBroke: broke }), ev({})])).toBe('stale')
    expect(evidenceState([ev({ replayBroke: broke }), ev({ fresh: false })])).toBe('stale')
    expect(evidenceState([ev({ replayBroke: broke }), ev({ result: 'fails' })])).toBe('fails')
    expect(evidenceState([ev({ replayBroke: broke, result: 'fails' })])).toBe('fails')
    expect(evidenceState([ev({ replayBroke: broke }), ev({ result: 'unsure' })])).toBe('unproven')
    // As the engine sends it: on the test's evidence. The rows it proves say "Replay broke"; one it doesn't stays proven.
    const raw = JSON.parse(JSON.stringify(members))
    raw.evidence.find((e: { id: string }) => e.id === 'test:T1').replay_broke = broke
    const r = toRecord(raw)!
    expect(r.evidence.find((e) => e.id === 'test:T1')!.replayBroke).toEqual(broke)
    expect(rowChips(r, { id: 'A1' })).toMatchObject({ state: 'stale', label: REPLAY_BROKE_CHIP })
    expect(rowChips(r, { id: 'A3' })).toMatchObject({ state: 'stale', label: REPLAY_BROKE_CHIP })
    expect(rowChips(r, { id: 'A2' })).toMatchObject({ state: 'proven', label: 'Proven' })
    // Only out of date by itself says so as before.
    expect(rowChips(toRecord(members)!, { id: 'A1' })!.label).toBe('Proven')
    // Prove it reruns the test: it is not current while its replay broke.
    expect(provePlan(r, r.behaviours.find((b) => b.id === 'A1')!).tests).toEqual(['T1'])
  })

  it('proves only what was seen running: a code check, a contract, a reading or CI never does (lib/flowrecord.py evidence_state)', () => {
    const codex = ev({ kind: 'codex' })
    // Read in the code alone, however many readings agree: not proven.
    expect(evidenceState([codex])).toBe('unproven')
    expect(evidenceState([codex, ev({ kind: 'contract' }), ev({ kind: 'ci' })])).toBe('unproven')
    expect(evidenceState([{ ...codex, fresh: false }])).toBe('unproven')
    // A test or what the person saw, current and holding, proves it; a code check beside it changes nothing...
    expect(evidenceState([codex, ev({})])).toBe('proven')
    expect(evidenceState([codex, ev({ kind: 'observation' })])).toBe('proven')
    expect(evidenceState([{ ...codex, fresh: false }, ev({})])).toBe('proven')
    // ...unless it raises a doubt: a current one that fails, or could not confirm it.
    expect(evidenceState([{ ...codex, result: 'fails' }, ev({})])).toBe('fails')
    expect(evidenceState([{ ...codex, result: 'unsure' }, ev({})])).toBe('unproven')
    // Seen, but on older code: out of date.
    expect(evidenceState([codex, ev({ fresh: false })])).toBe('stale')
    // Code-only reads as "Found in the code", which offers Show it working; seen reads as tested or shown.
    expect(proofKind(evidenceState([codex]), [codex])).toBe('code')
    expect(proofKind(evidenceState([codex, ev({})]), [codex, ev({})])).toBe('tested')
  })

  it('says how a behaviour is proven', () => {
    expect(evidenceState([])).toBe('unproven')
    expect(evidenceState([ev({ fresh: false })])).toBe('stale')
    expect(evidenceState([ev({}), ev({ result: 'fails' })])).toBe('fails')
    expect(evidenceState([ev({ result: 'unsure' })])).toBe('unproven')
    // Proven means every piece holds and is current: one out of date makes it out of date, one not confirmed not proven.
    expect(evidenceState([ev({}), ev({ fresh: false })])).toBe('stale')
    expect(evidenceState([ev({}), ev({ result: 'unsure' })])).toBe('unproven')
    expect(evidenceState([ev({ fresh: false, result: 'unsure' })])).toBe('unproven')
    expect(provenBy([ev({ media: [{ kind: 'video', path: 'v.webm' }] }), ev({ kind: 'codex' }), ev({ kind: 'observation' }), ev({ kind: 'ci', fresh: false })])).toBe('video, code check, you')
  })
})

describe('chips in Behaviour rows', () => {
  const r = toRecord(members)!

  it('finds a row by its id, an alias, a prefixed id or its words', () => {
    expect(behaviourFor(r, { id: 'A1' })?.id).toBe('A1')
    expect(behaviourFor(r, { id: 'R1', kind: 'rule' })?.id).toBe('A6')
    expect(behaviourFor(r, { id: 'plan:A3' })?.id).toBe('A3')
    expect(behaviourFor(r, { id: 'rule:an-export-holds', kind: 'rule', statement: 'An export holds at most **50,000** members.' })?.id).toBe('R2')
    expect(behaviourFor(r, { id: 'flow:nothing', statement: 'Nothing like it' })).toBeNull()
  })

  it('gives the decision that shaped it and what proves it', () => {
    const a8 = chipsFor(r, { id: 'R4', kind: 'rule' })!
    expect(a8.decisions.map((d) => d.id)).toEqual(['plan:Q2#2'])
    expect(a8).toMatchObject({ state: 'unproven', label: 'Not proven' })
    expect(chipsFor(r, { id: 'A1' })!.label).toBe('Proven')
    // Only a code check, and the code has since outrun it: not proven (only what was seen running proves).
    expect(chipsFor(r, { id: 'R2' })!.label).toBe('Not proven')
  })

  it('treats a test scenario row as its own evidence', () => {
    const t5 = chipsFor(r, { id: 'T5', kind: 'scenario' })!
    expect(t5.evidence.map((e) => e.id)).toEqual(['test:T5'])
    expect(t5.decisions.map((d) => d.id)).toEqual(['discuss:D1'])
    // Its scenario ran before the last commit (test.scenarios[].fresh is false).
    expect(t5.label).toBe('Out of date')
  })
})

describe('deriving a record from the status', () => {
  const status = (p: string, over: Record<string, unknown> = {}) => ({ ...read(p), ...over }) as TaskStatus
  const overlay = read('behaviour/members-csv/status.json')

  it('makes behaviours of the plan criteria, evidence of the test pass, and decisions of the answers', () => {
    const s = status('status/6-ready-to-test.json', { ...overlay, plan: { ...read('status/6-ready-to-test.json').plan, ...overlay.plan } })
    const r = deriveRecord(s)
    expect(r.derived).toBe(true)
    expect(r.behaviours.map((b) => b.id)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'])
    expect(r.behaviours[0]).toMatchObject({ question: 'behaves', status: 'proven', statement: 'An owner or admin can export every member as a CSV and gets an emailed link.', evidence: ['test:T1'] })
    // A8 names no scenario: built, nothing proves it.
    expect(r.behaviours.find((b) => b.id === 'A8')).toMatchObject({ status: 'built', evidence: [] })
    expect(r.evidence.find((e) => e.id === 'test:T1')).toMatchObject({ proves: ['A1', 'A3', 'A4'], scenario: 'T1', result: 'holds' })
    expect(r.decisions.map((d) => [d.id, d.chosen])).toEqual([['plan:Q1', 'Only when the admin asks'], ['plan:Q2', '24 hours']])
    expect(r.summary).toMatchObject({ decisions: 2, open: 0, behaviours: 8, proven: 7 })
    // The engine's record, when there is one, wins.
    expect(cardRecord({ ...s, record: members } as TaskStatus).derived).toBe(false)
  })

  it('reads D2 plans: criteria with ids, and scenarios that name what they prove', () => {
    const s = status('status/6-ready-to-test.json', {
      plan: { exists: true, valid: true, acceptance_criteria: ['Admins export.', 'Links expire.'],
        criteria: [{ id: 'A1', text: 'Admins export.', question: 'behaves' }, { id: 'A2', text: 'Links expire.', question: 'rules' }],
        scenarios: [{ id: 'T1', name: 'An admin exports', proves: ['A1'] }] },
      test: { status: 'done', skipped: null, failed: [], report: null, scenarios: [{ id: 'T1', name: 'An admin exports', result: 'pass', screenshots: [], video: null, proves: ['A1'] }] }
    })
    const r = deriveRecord(s)
    expect(r.behaviours.map((b) => [b.id, b.question, b.status])).toEqual([['A1', 'behaves', 'proven'], ['A2', 'rules', 'built']])
    expect(r.evidence[0].proves).toEqual(['A1'])
  })

  it('keeps each scenario as fresh as the code it ran on (test --only)', () => {
    const base = read('status/6-ready-to-test.json')
    const scenarios = (base.test.scenarios as { id: string }[]).map((t) => ({ ...t, fresh: t.id !== 'T2' }))
    // The test stage is stale (the code moved on), but T1 was rerun on this code: only T2 is out of date.
    const stages = [{ name: 'test', status: 'stale', finished: '2026-12-10T10:00:00' }]
    const r = deriveRecord(status('status/6-ready-to-test.json', { stages, test: { ...base.test, scenarios } }))
    expect(r.evidence.filter((e) => e.kind === 'scenario').map((e) => [e.scenario, e.fresh])).toEqual([['T1', true], ['T2', false]])
    // Without per-scenario freshness, the stage says for all of them.
    const old = deriveRecord(status('status/6-ready-to-test.json', { stages }))
    expect(old.evidence.filter((e) => e.kind === 'scenario').every((e) => !e.fresh)).toBe(true)
  })

  it('keeps an open plan question open, with the recommendation', () => {
    const r = deriveRecord(status('status/1-planning-open-decision.json'))
    const open = r.decisions.filter((d) => d.chosen === null)
    expect(open.length).toBeGreaterThan(0)
    expect(open[0].id).toMatch(/^plan:/)
    expect(r.summary.open).toBe(open.length)
  })

  it('chains replaced answers under the current one', () => {
    const s = status('status/6-ready-to-test.json', {
      decisions: [
        { subject: 'plan:Q1', source: 'plan', question: 'Rounding?', answer: 'half up', reason: '', ref: null, at: '2026-12-01', status: 'superseded' },
        { subject: 'plan:Q1', source: 'discuss', question: 'Rounding?', answer: 'half even', reason: 'banks expect it', ref: null, at: '2026-12-02', status: 'current' }
      ]
    })
    const m = decisionsModel(deriveRecord(s))
    expect(m.current.map((e) => [e.d.id, e.d.chosen])).toEqual([['plan:Q1', 'half even']])
    expect(m.current[0].was.map((d) => d.chosen)).toEqual(['half up'])
  })

  it('makes a review’s findings threatened behaviours and its untriaged ones open decisions', () => {
    const r = deriveRecord(status('review/status/3-triage.json'))
    const keys = (read('review/status/3-triage.json') as TaskStatus).findings!.open.map((f) => f.key)
    const found = r.behaviours.filter((b) => keys.includes(b.id))
    expect(found.map((b) => b.id)).toEqual(keys)
    expect(found.every((b) => b.status === 'threatened' || b.status === 'dropped')).toBe(true)
    const triaged = r.decisions.find((d) => d.id === 'BUG-1@69097f')!
    // The person's own answer on a finding: theirs (lib/flowrecord.py WHO), not a reviewer's.
    expect(triaged).toMatchObject({ title: 'average() returns NaN for an empty list', chosen: 'Comment', who: 'user', about: ['BUG-1@69097f'], why: 'Every new account hits it.' })
    expect(r.decisions.filter((d) => d.chosen === null).every((d) => d.source === 'triage')).toBe(true)
  })
})

describe('the Record page', () => {
  const store = toRepoRecord(repo)
  const all = intoRepo(store, toRecord(members)!, { task: 'members-csv', title: 'Export members as CSV', pr: null, finished: false })

  it('reads the repo store, cards included', () => {
    expect(store.cards.map((c) => c.task)).toEqual(['org-invites', 'invoice-export', 'empty-states', 'invoice-totals'])
    // A card across repositories names them; one in a single repository does not.
    expect(store.cards.find((c) => c.task === 'invoice-export')!.repos!.map((r) => [r.name, r.github])).toEqual([['app', 'acme/app'], ['billing', 'acme/billing']])
    expect(store.cards.find((c) => c.task === 'org-invites')!.repos).toBeUndefined()
    expect(store.decisions.find((d) => d.id === 'org-invites/discuss:D1')!.card).toMatchObject({ title: 'Org invites', pr: { number: 3 }, finished: true })
  })

  it('makes a card’s ids its own when laid into the repo', () => {
    expect(all.behaviours.find((b) => b.id === 'members-csv/A8')).toMatchObject({ decisions: ['members-csv/plan:Q2#2'], refs: ['members-csv/R4'] })
    expect(all.decisions.find((d) => d.id === 'members-csv/plan:Q2#2')).toMatchObject({ supersedes: 'members-csv/plan:Q2', conflicts: ['org-invites/discuss:D1'] })
  })

  it('lists a question once: an answer replaced by a new one to the same question is found as the new one', () => {
    const titled = searchRecord(all, 'download link last', { kind: 'decision' }).filter((h) => h.title === 'How long should a download link last?')
    expect(titled.map((h) => h.id)).toEqual(['members-csv/plan:Q2#2'])
    expect(searchRecord(all, 'as for invoices', { kind: 'decision' }).map((h) => h.id)).toContain('members-csv/plan:Q2#2')
  })

  it('answers "why do invites expire after 7 days?" with the decision first', () => {
    const hits = searchRecord(all, 'why do invites expire after 7 days?')
    expect(hits[0]).toMatchObject({ kind: 'decision', id: 'org-invites/discuss:D1', card: { title: 'Org invites', pr: { number: 3 }, finished: true } })
    expect(hits.map((h) => h.id)).toEqual(expect.arrayContaining(['org-invites/R1', 'org-invites/test:T2']))
    expect(searchRecord(all, 'invites expire')[0]).toMatchObject({ kind: 'behaviour', id: 'org-invites/R1' })
    const decided = searchRecord(all, 'invites expire', { kind: 'decision' })
    expect(decided.map((h) => h.id)).toContain('org-invites/plan:Q1')
  })

  it('puts the question as the title and the answer under it, and one sub-line format', () => {
    const d = searchRecord(all, 'why do invites expire after 7 days?')[0]
    expect(d.title).toBe('How long do links in our emails last?')
    expect(d.line).toBe('7 days, for every emailed link, because people open emails late; one rule for every link is easier to explain.')
    expect(answerLine({ chosen: 'Never', why: 'Because fewer tickets' })).toBe('Never, because fewer tickets')
    expect(answerLine({ chosen: 'Never', why: '' })).toBe('Never')
    expect(searchRecord(all, 'your invite to acme', { kind: 'behaviour' })[0].title).toBe('Email: Your invite to Acme')
    expect(behaviourTitle({ statement: 'email Your invite', kind: 'rules' })).toBe('email Your invite')
    // The record's built names read as sentences on real cards (the two-repository live run).
    expect(behaviourTitle({ statement: 'calc average', kind: 'contracts' })).toBe('What calc average accepts and answers')
    expect(behaviourTitle({ statement: 'POST /api/v1/invites', kind: 'contracts' })).toBe('What POST /api/v1/invites accepts and answers')
    expect(behaviourTitle({ statement: 'show the average: 2.4 s', kind: 'waits' })).toBe('Show the average takes 2.4 s')
    expect(behaviourTitle({ statement: 'save: not timed', kind: 'waits' })).toBe('Save (not timed)')
    expect(behaviourTitle({ statement: 'Submit an empty name (v1): 0.0 s', kind: 'waits' })).toBe('Submit an empty name (v1) (not timed)')
    // A newcomer reads each row alone (issue 46): a long time in words, never "takes 3600.0 s", and how a test that
    // did not pass went stays at its end.
    expect(behaviourTitle({ statement: 'Between sync runs: 3600.0 s', kind: 'waits' })).toBe('Between sync runs lasts about 1 hour')
    expect(behaviourTitle({ statement: 'export the orders: 720.0 s', kind: 'waits' })).toBe('Export the orders lasts about 12 minutes')
    expect(behaviourTitle({ statement: 'Re-check the order: 0.4 s (failed in testing)', kind: 'waits' })).toBe('Re-check the order takes 0.4 s (failed in testing)')
    expect(behaviourTitle({ statement: 'Refund over the limit: not timed (waiting on your step)', kind: 'waits' })).toBe('Refund over the limit (not timed) (waiting on your step)')
    // "No output" is never a sentence: the place shows nothing, and when.
    expect(behaviourTitle({ statement: 'other on Between sync runs', kind: 'states', after: 'No output' })).toBe('Between sync runs shows nothing')
    expect(behaviourTitle({ statement: 'empty on Orders page', kind: 'states', after: 'Nothing' })).toBe('Orders page shows nothing when it is empty')
    expect(longTime(5400)).toBe('1.5 hours')
    expect(longTime(172800)).toBe('2 days')
    // A side that says only "Nothing" is no side: no "Before: Nothing" beside a change.
    expect(shownBeforeNow('Members can export the list', 'Nothing', 'Admins and members can export', 'rules')).toEqual({ before: null, after: 'Admins and members can export', label: 'Now' })
    expect(shownBeforeNow('An empty list averages to 0', 'NaN', '0', 'journeys')).toEqual({ before: 'NaN', after: '0', label: 'Now' })
    expect(shownBeforeNow('Between sync runs lasts about 1 hour', null, 'nothing between runs', 'waits')).toEqual({ before: null, after: null, label: 'Meanwhile it shows' })
    expect(shownBeforeNow('Send the invite takes 2.4 s', null, 'a spinner on Send', 'waits')).toEqual({ before: null, after: 'a spinner on Send', label: 'Meanwhile it shows' })
    expect(shownBeforeNow('Orders page: No orders yet', null, 'No orders yet', 'states').after).toBeNull()
    expect(shownBeforeNow('Nothing limits invites before', 'Nothing limits how many invites an admin sends', 'At most 50 a day', 'rules').before).toBe('Nothing limits how many invites an admin sends')
    expect(['No output', 'none', '—', ''].every(saysNothing)).toBe(true)
    expect(saysNothing('No orders yet')).toBe(false)
    // A state by where it is and what it shows, never "the other state": the kind of state is the engine's word
    // (2026-12-14).
    expect(behaviourTitle({ statement: 'empty on v1, before submit', kind: 'states' })).toBe('v1, before submit, empty')
    expect(behaviourTitle({ statement: 'empty on Average page', kind: 'states', after: 'No members yet' })).toBe('Average page: No members yet')
    expect(behaviourTitle({ statement: 'other on After a full last page', kind: 'states' })).toBe('After a full last page')
    expect(behaviourTitle({ statement: 'partial on Results page 1, 18 matches', kind: 'states', after: 'Eight notes and a Newer link' })).toBe('Results page 1, 18 matches: Eight notes and a Newer link')
    for (const t of ['other', 'partial', 'empty'].map((k) => behaviourTitle({ statement: `${k} on Results page`, kind: 'states' }))) expect(t).not.toMatch(/the \w+ state/)
    expect(behaviourTitle({ statement: 'The states invite moves through', kind: 'states' })).toBe('The states invite moves through')
    expect(behaviourTitle({ statement: 'average', kind: 'scenario', after: 'it shows 3' })).toBe('It shows 3')
    expect(behaviourTitle({ statement: 'average', kind: 'scenario', after: null })).toBe('average')
    // A title holds no code, so a code span keeps its words without its backticks.
    expect(behaviourTitle({ statement: '`GenericResourceNameSchema` is unchanged', kind: 'rules' })).toBe('GenericResourceNameSchema is unchanged')
    expect(evidenceLine({ kind: 'scenario', result: 'holds', fresh: true })).toBe('Test · holds')
    expect(evidenceLine({ kind: 'observation', result: 'holds', fresh: false })).toBe('You · out of date')
    for (const h of searchRecord(all, '')) expect(h.line, h.id).not.toMatch(/stale|Codex/i)
  })

  it('shows a finished card’s media from the record’s store, a live card’s from its folder', () => {
    const invites = store.cards.find((c) => c.task === 'org-invites')!
    expect(mediaSource(invites, 'test-shots/T2-1-expired.png')).toEqual({ store: { repo: 'app', card: 'org-invites' } })
    // Not in the store: a finished card's folder may be gone.
    expect(mediaSource(invites, 'test-shots/other.png')).toBeNull()
    expect(mediaSource({ task: 'members-csv', title: '', pr: null, finished: false }, 'v.webm')).toEqual({ task: 'members-csv' })
    expect(searchRecord(all, '', { kind: 'evidence' }).find((h) => h.id === 'org-invites/test:T2')!.media.map((m) => m.path)).toEqual(['test-shots/T2-1-expired.png'])
  })

  it('filters by question and kind', () => {
    expect(searchRecord(all, '', { question: 'looks' }).every((h) => h.question === 'looks')).toBe(true)
    expect(searchRecord(all, '', { kind: 'evidence' }).every((h) => h.kind === 'evidence')).toBe(true)
    expect(searchRecord(all, 'download link', { kind: 'behaviour' }).map((h) => h.id)).toEqual(['members-csv/A8'])
    expect(searchRecord(all, 'nothing matches this')).toEqual([])
  })

  it('tells a behaviour’s story in order', () => {
    const t = timeline(all, 'org-invites/R1')
    expect(t.map((i) => i.kind)).toEqual(['stated', 'replaced', 'decided', 'proved'])
    // The question, then its answer under it.
    expect(t[2].text).toBe('How long do links in our emails last?')
    expect(t[2].sub).toBe('7 days, for every emailed link, because people open emails late; one rule for every link is easier to explain.')
  })
})

describe('recording', () => {
  it('builds a decision with its quote, and refuses an empty one', () => {
    const d = decisionRequest({ task: 't', question: ' Link lifetime ', chosen: '24 hours', why: 'personal data', conversation: 'discuss', turn: 3, quote: 'A day is plenty.', about: ['A8', 'A8'] })
    expect(d).toEqual({ task: 't', question: 'Link lifetime', chosen: '24 hours', why: 'personal data', options: ['24 hours'], settles: null, who: 'user', from: { conversation: 'discuss', turn: 3, quote: 'A day is plenty.' }, about: ['A8'] })
    expect(decisionRequest({ task: 't', question: '', chosen: 'x', why: '', conversation: 'plan' })).toEqual({ error: 'Say what was decided about.' })
    expect(decisionRequest({ task: 't', question: 'x', chosen: ' ', why: '', conversation: 'plan' })).toEqual({ error: 'Say what was chosen.' })
    if ('error' in d) throw new Error()
    expect(decisionMessage(d)).toBe('Record this decision.\nDecided: Link lifetime\nChosen: 24 hours\nWhy: personal data\n\n> A day is plenty.')
  })

  it('records raising a point as about the work, and shows a decided point without its "Raise:"', () => {
    const d = decisionRequest({ task: 't', question: 'Raise: The old wording survives next to the new one', chosen: 'Raise it', why: '', options: ['Raise it', 'Drop it'], conversation: 'discuss', kind: 'process' })
    expect(d).toMatchObject({ kind: 'process', options: ['Raise it', 'Drop it'] })
    expect(decisionRequest({ task: 't', question: 'q', chosen: 'c', why: '', conversation: 'plan' })).not.toHaveProperty('kind')
    expect(decidedTitle({ title: 'Raise: The old wording survives next to the new one', options: ['Raise it', 'Drop it'] })).toBe('The old wording survives next to the new one')
    expect(decidedTitle({ title: 'Raise: A missing check', options: ['Drop it', 'Comment on it'] })).toBe('A missing check')
    // Only the app's own choice: a question that happens to start with "Raise:" keeps its words, as does a risk.
    expect(decidedTitle({ title: 'Raise: the limit to 100?', options: ['Yes', 'No'] })).toBe('Raise: the limit to 100?')
    expect(decidedTitle({ title: 'Risk: A slow export', options: ['Fix it first', 'Accept it'] })).toBe('Risk: A slow export')
  })

  it('names conversations the way the engine keeps them', () => {
    expect(conversationName('plan')).toBe('plan')
    expect(conversationName('thread:BUG-1@69097f')).toBe('thread-BUG-1-69097f')
    const d = decisionRequest({ task: 't', question: 'q', chosen: 'c', why: '', conversation: 'thread:BUG-1@6', turn: 0 })
    expect(d).toMatchObject({ from: { conversation: 'thread-BUG-1-6', turn: null, quote: null } })
  })

  it('builds an observation', () => {
    expect(evidenceRequest({ task: 't', proves: ['A3'], result: 'holds', observed: ' Saw it ', screenshot: 'attachments/a.png' }))
      .toEqual({ task: 't', proves: ['A3'], result: 'holds', observed: 'Saw it', screenshot: 'attachments/a.png' })
    expect(evidenceRequest({ task: 't', proves: [], result: 'holds', observed: 'x' })).toEqual({ error: 'Pick the behaviour it shows.' })
    expect(evidenceRequest({ task: 't', proves: ['A'], result: 'holds', observed: '' })).toEqual({ error: 'Say what you saw.' })
  })
})

describe('lib/flowrecord.py shapes', () => {
  // As build() writes them: decisions with the words in question and the tag in settles, status, conflict_details;
  // evidence of kind test with media {video, screenshots}; behaviours with origin, kind and criteria.
  const engine = {
    behaviours: [
      { id: 'A6', question: 'rules', statement: 'Only owners and admins export.', origin: 'intended', kind: 'criterion', status: 'proven', decisions: [], evidence: ['test:T4'], criteria: [], delivered_by: ['R1'] },
      { id: 'T4', question: 'rules', statement: 'A member cannot export', origin: 'intended', kind: 'scenario', status: 'proven', decisions: [], evidence: ['test:T4'], criteria: ['A6'] },
      { id: 'R1', question: 'rules', statement: 'Only owners and admins can export members.', origin: 'built', kind: 'rules', status: 'proven', decisions: ['rec:1'], evidence: ['test:T4'], criteria: ['A6'] },
      { id: 'BUG-1@1', question: 'behaves', statement: 'NaN on the dashboard', origin: 'threatened', kind: 'finding', status: 'threatened', decisions: [], evidence: [] }
    ],
    decisions: [
      { id: 'plan:Q3', question: 'Email the file?', settles: 'behaves', options: ['Only a link'], chosen: null, recommended: 'Only a link', status: 'open', who: null, source: 'plan', about: [] },
      { id: 'rec:1', question: 'How long do links last?', settles: 'rules', chosen: '24 hours', why: 'personal data', who: 'user', status: 'current', source: 'recorded', about: ['R1'],
        from: { conversation: 'discuss-abc', kind: 'discuss', turn: 2, quote: 'A day is plenty.' }, conflicts: ['org-invites/D1'],
        conflict_details: [{ id: 'org-invites/D1', card: 'org-invites', card_title: 'Org invites', question: 'Link lifetime', chosen: '7 days', at: '2026-12-03T15:12:00', why: 'one rule' }] },
      { id: 'walkthrough:D1', question: 'Instead of a sync export?', chosen: 'A background job', who: 'claude', status: 'superseded', source: 'walkthrough', about: [] }
    ],
    evidence: [
      { id: 'test:T4', kind: 'test', scenario: 'T4', name: 'A member cannot export', proves: ['A6', 'T4', 'R1'], result: 'holds', observed: '403', media: { video: 'v/T4.webm', screenshots: ['s/T4.png'] }, fresh: true },
      { id: 'ci:build/unit', kind: 'ci', name: 'unit', proves: [], result: 'holds', observed: 'unit: success', url: 'https://github.com/acme/app/actions/runs/1', media: null, fresh: false }
    ],
    summary: { decisions: 1, open: 1, behaviours: 3, proven: 3, threatened: 1, conflicts: 1 }
  }
  const r = toRecord(engine)!

  it('reads decisions: words, tag, open, superseded, and the other side of a conflict', () => {
    const [open, rec, old] = r.decisions
    expect(open).toMatchObject({ title: 'Email the file?', question: 'behaves', chosen: null, recommended: 'Only a link' })
    expect(rec).toMatchObject({ title: 'How long do links last?', question: 'rules', who: 'user', conflicts: ['org-invites/D1'] })
    expect(fromLabel(rec.from)).toBe('In discussion')
    expect(conflictLine(decisionsModel(r).current[0].conflicts[0])).toBe('Conflicts with ‘7 days’ (decided 3 Dec on ‘Org invites’)')
    expect(old).toMatchObject({ who: 'claude', superseded_by: 'superseded' })
    expect(decisionsModel(r).current.map((e) => e.d.id)).toEqual(['rec:1'])
  })

  it('reads evidence and behaviours, and keeps the engine’s counts', () => {
    expect(r.evidence[0]).toMatchObject({ kind: 'scenario', title: 'A member cannot export', media: [{ kind: 'video', path: 'v/T4.webm' }, { kind: 'image', path: 's/T4.png' }] })
    expect(r.evidence[1]).toMatchObject({ kind: 'ci', url: 'https://github.com/acme/app/actions/runs/1', fresh: false })
    expect(toRecord({ decisions: [{ id: 'rec:2', question: 'q', chosen: 'c', status: 'current', pending: true, check: { at: 'x', verdict: 'conflict' } }] })!.decisions[0])
      .toMatchObject({ pending: true, check: { verdict: 'conflict', error: null } })
    expect(r.behaviours[0]).toMatchObject({ origin: 'intended', kind: 'criterion', refs: ['R1'] })
    expect(r.behaviours[3]).toMatchObject({ origin: 'threatened' })
    expect(r.summary).toMatchObject({ decisions: 1, open: 1, behaviours: 3, proven: 3, threatened: 1, conflicts: 1 })
    // The plan's criterion is shown by the scenario that names it.
    expect(scenariosFor(r, r.behaviours[0])).toEqual(['T4'])
    expect(chipsFor(r, { id: 'R1', kind: 'rule' })!.decisions.map((d) => d.id)).toEqual(['rec:1'])
  })

  it('reads search() hits as each card’s entities', () => {
    const repo = toRepoRecord({ hits: [
      { kind: 'decision', id: 'D1', card: 'org-invites', title: 'Org invites', pr: { number: 3, url: 'https://github.com/acme/app/pull/3' }, entity: { id: 'D1', question: 'Link lifetime', chosen: '7 days', about: ['B1'] } },
      { kind: 'behaviour', id: 'B1', card: 'org-invites', title: 'Org invites', pr: 'https://github.com/acme/app/pull/3', entity: { id: 'B1', statement: 'An invite works for 7 days', question: 'rules' } },
      { kind: 'behaviour', id: 'A1', card: 'members-csv', title: 'Export members', pr: null, entity: { id: 'A1', statement: 'Admins export members' } }
    ] })
    expect(repo.decisions[0]).toMatchObject({ id: 'org-invites/D1', about: ['org-invites/B1'], card: { task: 'org-invites', pr: { number: 3 } } })
    expect(repo.behaviours.map((b) => b.id)).toEqual(['org-invites/B1', 'members-csv/A1'])
    expect(timeline(repo, 'org-invites/B1').map((t) => t.kind)).toEqual(['stated', 'decided'])
  })
})

describe('Prove it', () => {
  it('says plainly why a rerun could not start', () => {
    expect(proveError('cannot rerun T3: flow stack could not start a slot. If every slot is in use, free one')).toBe("Couldn't test it again: every app slot is in use. Stop another change's app, then try again.")
    expect(proveError('--only takes the ids of scenarios the plan or the last test pass has (T1, T2); not T9')).toBe("Couldn't test it again: the plan no longer has that test. Ask Flow to add one.")
    expect(proveError('No test scenario T9 in this card.')).toBe("Couldn't test it again: the plan no longer has that test. Ask Flow to add one.")
    expect(proveError('cannot rerun T3: the app did not start.')).toBe("Couldn't test it again: the app did not start.")
  })
})

describe('behaviours across cards', () => {
  const store = toRepoRecord(repo)
  const members_ = toRecord(members)!
  const card = { task: 'members-csv', title: 'Export members as CSV', pr: null, finished: false }
  const all = intoRepo(store, members_, card)

  it('reads a behaviour’s lineage', () => {
    expect(members_.behaviours.find((b) => b.id === 'A8')!.lineage).toEqual([{ uid: 'org-invites/R1', relation: 'changes', why: expect.stringContaining('personal data'), at: '2026-12-10T09:00:00' }])
    expect(all.behaviours.find((b) => b.id === 'members-csv/A8')!.lineage![0].uid).toBe('org-invites/R1')
  })

  it('tells its history oldest first, each step with how it came from the one before', () => {
    const steps = toHistory(historyOf(all, 'org-invites/R1'))
    expect(steps.map((s) => [s.uid, s.relation])).toEqual([['org-invites/R1', null], ['members-csv/A8', 'changes']])
    expect(steps[0]).toMatchObject({ card: { title: 'Org invites', pr: { number: 3 }, finished: true }, before: 'Invite links never expired.', after: 'They expire after 7 days.' })
    expect(steps[1].why).toContain('24 hours instead of the 7 days')
    expect(steps[0].decisions.map((d) => [d.question, d.chosen])).toEqual([['Should invites expire?', 'Invites never expire'], ['How long do links in our emails last?', '7 days, for every emailed link']])
    expect(steps[0].evidence.map((e) => e.uid)).toEqual(['org-invites/test:T2'])
    // Replaced on its own card: changed, with no card named.
    expect(replacedLine(steps[0].decisions[0])).toBe('Before: invites never expire. Changed because people open emails late; one rule for every link is easier to explain.')
    // One question line each, with what it says now and what it said before.
    expect(historyAnswers(steps[0].decisions).map((q) => [q.question, q.lines.map((l) => `${l.label}: ${l.text}`)])).toEqual([
      ['Should invites expire?', ['Before: invites never expire. Changed because people open emails late; one rule for every link is easier to explain.']],
      ['How long do links in our emails last?', ['Now: 7 days, for every emailed link, because people open emails late; one rule for every link is easier to explain.']]
    ])
    const later = toHistory(historyOf(all, 'members-csv/A8'))[1]
    expect(historyAnswers(later.decisions).map((q) => [q.question, q.lines.map((l) => `${l.label}: ${l.text}`)])).toEqual([
      ['How long should a download link last?', ['Now: 24 hours, because member lists hold personal data', 'Was: 7 days, as for invoices']]
    ])
    // The same line from the later end.
    expect(toHistory(historyOf(all, 'members-csv/A8')).map((s) => s.uid)).toEqual(['org-invites/R1', 'members-csv/A8'])
    expect(historyOf(all, 'nope/A1')).toBeNull()
  })

  it('says a decision a later card replaced: was X, replaced on card Y because Z', () => {
    const d8 = members_.decisions.find((d) => d.id === 'plan:Q2#2')!
    const req = acceptChange('members-csv', d8, d8.conflictsWith[0], 'discuss')!
    expect(req).toMatchObject({ supersedes: 'org-invites/discuss:D1', chosen: '24 hours', about: ['A8'] })
    // Not for a decision on the same card.
    expect(acceptChange('org-invites', d8, d8.conflictsWith[0], 'discuss')).toBeNull()
    const accepted = intoRepo(all, { behaviours: [], evidence: [], decisions: [{ ...d8, id: 'rec:1', supersedes: req.supersedes!, conflicts: [], conflictsWith: [], why: 'Member lists are personal data' }] }, card)
    const d1 = toHistory(historyOf(accepted, 'org-invites/R1'))[0].decisions.find((d) => d.uid === 'org-invites/discuss:D1')!
    expect(replacedLine(d1)).toBe('Before: 7 days, for every emailed link. Changed on ‘Export members as CSV’ because member lists are personal data.')
    // Accepting the change settles the conflict.
    const now = { ...members_, decisions: [...members_.decisions, { ...d8, id: 'rec:1', supersedes: req.supersedes!, conflicts: [], conflictsWith: [] }] }
    expect(summarize(now).conflicts).toBe(0)
    expect(decisionsModel(now).current.every((e) => e.conflicts.length === 0)).toBe(true)
  })
})

describe('what changed lately (the Record page, nothing searched)', () => {
  const all = intoRepo(toRepoRecord(repo), toRecord(members)!, { task: 'members-csv', title: 'Export members as CSV', pr: null, finished: false, repo: 'app' })
  const feed = recordFeed(all)

  it('says each decision as a sentence', () => {
    expect(decisionSentence({ chosen: 'Email a link', options: ['Attach the file', 'Email a link'], why: 'Because attachments bounce.', source: 'plan' }))
      .toBe('Chose ‘Email a link’ over ‘Attach the file’ because attachments bounce')
    expect(decisionSentence({ chosen: 'A', options: ['A', 'B', 'C'], why: '', source: null })).toBe('Chose ‘A’ over ‘B’ and ‘C’')
    expect(decisionSentence({ chosen: '24 hours', options: [], why: 'member lists hold personal data', source: null }, { chosen: '7 days, as for invoices' }))
      .toBe('Changed ‘7 days, as for invoices’ to ‘24 hours’ because member lists hold personal data')
    // Triage's options read as what was done with the finding.
    expect(decisionSentence({ chosen: 'comment', options: ['comment', 'drop', 'ask'], why: '', source: 'triage' })).toBe('Chose ‘Comment’ over ‘Drop’ and ‘Ask the author’')
    expect(decisionSentence({ chosen: 'changed', options: [], why: 'round 1', source: 'review_fix_loop' })).toBe('Fixed it')
    expect(decisionSentence({ chosen: 'deferred', options: [], why: 'out of scope', source: 'review_fix_loop' })).toBe('Left it for later because out of scope')
  })

  it('leads with conflicts, each once, then the newest', () => {
    expect(feed[0]).toMatchObject({ kind: 'conflict', id: 'members-csv/plan:Q2#2', text: '‘24 hours’ conflicts with ‘7 days, for every emailed link’ from ‘Org invites’',
      sub: 'How long should a download link last?', card: { task: 'members-csv' }, other: { task: 'org-invites' } })
    expect(feed.filter((x) => x.kind === 'conflict')).toHaveLength(1)
    const ats = feed.slice(1).map((x) => x.at ?? '')
    expect(ats).toEqual([...ats].sort().reverse())
  })

  it('names what a decision settles, and leaves out the replaced and the open', () => {
    const q1 = feed.find((x) => x.id === 'members-csv/plan:Q1')!
    expect(q1).toMatchObject({ kind: 'decision', who: 'user', question: 'rules' })
    expect(q1.text).toMatch(/^Chose ‘Only when the admin asks’ over ‘Always’ and ‘Never’ because most admins/)
    expect(q1.settles[0]).toMatchObject({ id: 'members-csv/R5', name: 'Deactivated members are left out' })
    expect(feed.some((x) => x.id === 'members-csv/plan:Q2' || x.id === 'members-csv/plan:Q5' || x.id === 'org-invites/plan:Q1')).toBe(false)
    // org-invites' Q1 was replaced by its D1: D1 says what changed.
    expect(feed.find((x) => x.id === 'org-invites/discuss:D1')!.text).toMatch(/^Changed ‘Invites never expire’ to ‘7 days, for every emailed link’/)
  })

  it('tells a behaviour a later card changed, and evidence gone out of date', () => {
    const a8 = feed.find((x) => x.kind === 'change')!
    expect(a8).toMatchObject({ id: 'members-csv/A8', at: '2026-12-10T09:00:00', sub: 'Was on ‘Org invites’' })
    expect(a8.text).toMatch(/^Changed ‘An invite link works for 7 days.*’ to ‘A download link stops working after 24 hours’ because member lists are personal data/)
    // Carrying a behaviour on is not a change.
    expect(feed.some((x) => x.kind === 'change' && x.id === 'members-csv/A1')).toBe(false)
    const stale = feed.filter((x) => x.kind === 'stale').map((x) => x.id)
    expect(stale).toEqual(expect.arrayContaining(['members-csv/test:T5', 'members-csv/codex:rules']))
    expect(feed.find((x) => x.id === 'members-csv/test:T5')!.text).toBe('Test ‘A second export while one runs is refused’ went out of date: the code changed after it ran')
    expect(feed.find((x) => x.id === 'members-csv/codex:rules')!.text).toBe('The check against the code went out of date: the code changed after it')
  })

  it('filters by question and by repository', () => {
    expect(recordFeed(all, { question: 'looks' }).every((x) => x.question === 'looks')).toBe(true)
    expect(recordFeed(all, { question: 'looks' }).map((x) => x.id)).toContain('org-invites/thread-INV-2')
    const billing = recordFeed(all, { repo: 'billing' })
    expect(billing.map((x) => x.card?.task)).toEqual(['invoice-export'])
    expect(recordFeed(all, { repo: 'app' }).length).toBe(feed.length)
  })

  it('groups by day for a week, then by week, conflicts first', () => {
    const groups = feedGroups(feed, new Date('2026-12-12T15:00:00'))
    expect(groups.map((g) => g.label)).toEqual(['To settle', 'Today', 'Thursday', 'Week of 30 Nov', 'Week of 23 Nov', 'Week of 16 Nov'])
    expect(groups[1].items.map((x) => x.kind)).toContain('stale')
    expect(feedGroups([...feed, { ...feed[1], id: 'x', at: null }], new Date('2026-12-12T15:00:00')).flatMap((g) => g.items).map((x) => x.id)).not.toContain('x')
    expect(feedGroups(feed, new Date('2026-12-11T09:00:00')).map((g) => g.label)).toEqual(['To settle', 'Today', 'Yesterday', 'Week of 30 Nov', 'Week of 23 Nov', 'Week of 16 Nov'])
  })

  it('reads GET /api/record/recent: its order, said as the record says it', () => {
    // The demo's own answer, shaped as the engine shapes it, says the same feed.
    const recent = toRecent(recentOf(all))!
    expect(recentFeed(all, recent).map((x) => [x.kind, x.id, x.text])).toEqual(feed.map((x) => [x.kind, x.id, x.text]))
    // Not the route's answer: the page reads the record instead.
    expect(toRecent({ error: 'nope' })).toBeNull()
  })

  it('takes the engine\'s order and dates, and names from the record where the route gives ids', () => {
    const raw = {
      repo: 'app',
      cards: [{ card: 'members-csv', title: 'Export members as CSV', live: true }, { card: 'org-invites', title: 'Org invites', live: false, pr: { number: 3, url: 'https://github.com/acme/app/pull/3' } }],
      items: [
        { kind: 'conflict', uid: 'members-csv/plan:Q2#2', card: 'members-csv', at: '2026-12-12T09:00:00', question: 'rules', settles: ['members-csv/A8'],
          entity: { id: 'plan:Q2#2', question: 'How long should a download link last?', chosen: '24 hours', why: 'Member lists are personal data', status: 'current', at: '2026-12-12T09:00:00', about: ['A8'] },
          other: { uid: 'org-invites/discuss:D1', card: 'org-invites', card_title: 'Org invites', question: 'How long do links in our emails last?', chosen: '7 days, for every emailed link', why: '', who: 'user', at: '2026-12-03T10:00:00', status: 'current' } },
        { kind: 'stale', uid: 'members-csv/test:T5', card: 'members-csv', at: '2026-12-12T11:00:00', stale_at: '2026-12-12T11:00:00', question: 'rules', settles: ['members-csv/A7'],
          entity: { id: 'test:T5', kind: 'test', name: 'A second export while one runs is refused', proves: ['A7'], result: 'holds', fresh: false, at: '2026-12-10T10:00:00', stale_at: '2026-12-12T11:00:00' } },
        { kind: 'decision', uid: 'members-csv/plan:Q1', card: 'members-csv', at: '2026-12-10T10:00:00', question: 'rules', settles: [],
          entity: { id: 'plan:Q1', question: 'Include deactivated members?', options: ['Always', 'Only when the admin asks'], chosen: 'Only when the admin asks', why: 'most admins want active members', status: 'current' },
          other: { uid: 'members-csv/plan:Q1#0', card: 'members-csv', question: 'Include deactivated members?', chosen: 'Always', status: 'superseded' } },
        { kind: 'change', uid: 'members-csv/A8', card: 'members-csv', at: '2026-12-10T09:00:00', question: 'rules', settles: ['members-csv/A8', 'org-invites/R1'],
          entity: { uid: 'members-csv/A8', card: 'members-csv', question: 'rules', statement: 'A download link stops working after 24 hours.' },
          other: { uid: 'org-invites/R1', card: 'org-invites', card_title: 'Org invites', statement: 'An invite link works for 7 days.', relation: 'changes', why: 'member lists are personal data' } }
      ],
      more: false
    }
    const recent = toRecent(raw)!
    const out = recentFeed(null, recent)
    expect(out.map((x) => [x.kind, x.id])).toEqual([['conflict', 'members-csv/plan:Q2#2'], ['stale', 'members-csv/test:T5'], ['decision', 'members-csv/plan:Q1'], ['change', 'members-csv/A8']])
    expect(out[0].text).toBe('‘24 hours’ conflicts with ‘7 days, for every emailed link’ from ‘Org invites’')
    // Out-of-date evidence is dated when it went out of date.
    expect(out[1].at).toBe('2026-12-12T11:00:00')
    expect(out[2].text).toMatch(/^Changed ‘Always’ to ‘Only when the admin asks’ because most admins/)
    expect(out[3]).toMatchObject({ text: 'Changed ‘An invite link works for 7 days’ to ‘A download link stops working after 24 hours’ because member lists are personal data', sub: 'Was on ‘Org invites’' })
    // With the record, what a stale test proves is named.
    expect(recentFeed(all, recent).find((x) => x.kind === 'stale')!.settles[0]).toMatchObject({ id: 'members-csv/A7' })
  })

  it('says once what every row shares, and gathers a card’s rows under it', () => {
    const reposOf = (c: CardLink | null) => (c?.task === 'invoice-export' ? ['app', 'billing'] : ['app'])
    // Every row is in app: no row says so; billing stays on the one row it is true of.
    expect(feedShared(feed, reposOf)).toEqual({ card: null, repos: new Set(['app']) })
    const mine = feed.filter((x) => x.card?.task === 'members-csv')
    expect(feedShared(mine, reposOf).card).toBe('members-csv')
    // A single row has nothing to repeat.
    expect(feedShared(mine.slice(0, 1), reposOf)).toEqual({ card: null, repos: new Set() })
    const other = feed.find((x) => x.card?.task === 'org-invites')!
    const runs = feedRuns([mine[0], other, mine[1]])
    expect(runs.map((r) => [r.card?.task ?? null, r.items.map((x) => x.id)])).toEqual([['members-csv', [mine[0].id, mine[1].id]], [null, [other.id]]])
  })
})

it('searches a path by its parts', () => {
  const all = intoRepo(toRepoRecord(repo), { behaviours: [], decisions: [], evidence: [ev({ id: 'obs:9', kind: 'observation', observed: 'The app sent POST /v1/subscriptions to payments, which answered 201.' })] },
    { task: 'members-csv', title: 'Export members as CSV', pr: null, finished: false })
  expect(searchRecord(all, 'POST /v1/subscriptions')[0]).toMatchObject({ kind: 'evidence', id: 'members-csv/obs:9' })
})

it('a triage decision made in its finding’s thread keeps the thread and the person’s words', () => {
  const s = { decisions: [{ subject: 'triage:BUG-1', source: 'triage', question: 'Ask whether it is on purpose', answer: 'ask', reason: 'Ask whether it is on purpose', ref: null,
    status: 'current', at: '2026-12-12T10:00:00', from: { conversation: 'thread-BUG-1-69097f', turn: 2, quote: 'Is this real?' } }] } as unknown as TaskStatus
  const d = deriveRecord(s).decisions.find((x) => x.id === 'triage:BUG-1')!
  expect(d).toMatchObject({ chosen: 'Ask the author', from: { conversation: 'thread-BUG-1-69097f', turn: 2, quote: 'Is this real?' } })
  expect(fromLabel(d.from)).toBe('In a finding’s thread')
  const hit = searchRecord(intoRepo(toRepoRecord({}), { behaviours: [], decisions: [d], evidence: [] }, { task: 'r', title: 'Fix average', pr: null, finished: false }), 'on purpose')[0]
  expect(hit.from).toEqual({ label: 'In a finding’s thread', quote: 'Is this real?' })
})

describe('earlier thinking where new thinking happens', () => {
  const all = intoRepo(toRepoRecord(repo), toRecord(members)!, { task: 'members-csv', title: 'Export members as CSV', pr: null, finished: false, repo: 'app' })

  it('reads what a title is about, without the words every title has', () => {
    expect(contentWords('Show an empty state on the invoices page')).toEqual(['empty', 'state', 'invoic', 'page'])
    expect(contentWords('Add retries to webhook delivery')).toEqual(['retr', 'webhook', 'delivery'])
  })

  it('finds the earlier decision and behaviour most about a new card, each a sentence with its card', () => {
    const found = earlierThinking(all, 'Show an empty state on the invoices page')
    expect(found.map((x) => [x.kind, x.id])).toEqual([['decision', 'empty-states/plan:Q1'], ['behaviour', 'empty-states/E1']])
    expect(found[0]).toMatchObject({ text: 'Chose ‘A line and the first action’ over ‘Nothing’ because an empty table reads as broken; people need the next step',
      card: { title: 'Empty states for lists' }, at: '2026-12-01T10:20:00', uid: 'empty-states/E1' })
  })

  it('stays silent when nothing scores well, and leaves out the card itself', () => {
    // One shared word ("invoices") is not enough.
    expect(earlierThinking(all, 'Paginate the invoices table')).toEqual([])
    expect(earlierThinking(all, 'Rate limit the login endpoint')).toEqual([])
    expect(earlierThinking(all, 'Fix')).toEqual([])
    expect(earlierThinking(all, 'Empty states for list pages', { task: 'empty-states' })).toEqual([])
    expect(earlierThinking(all, 'How long should a download link last').map((x) => x.id)).not.toContain('members-csv/plan:Q2')
    expect(earlierThinking(all, 'download link expiry hours', { limit: 3 }).length).toBeLessThanOrEqual(3)
    // What has no date is left out, and the same sentence shows once.
    const twice = intoRepo(intoRepo(all, { behaviours: [], evidence: [], decisions: [
      { ...all.decisions.find((d) => d.id === 'empty-states/plan:Q1')!, id: 'x1', about: ['empty-states/E1'], card: null }] }, { task: 'a', title: 'A', pr: null, finished: true }),
    { behaviours: [], evidence: [], decisions: [{ ...all.decisions.find((d) => d.id === 'empty-states/plan:Q1')!, id: 'x2', at: null, about: ['empty-states/E1'], card: null }] },
    { task: 'b', title: 'B', pr: null, finished: true })
    const found = earlierThinking(twice, 'Show an empty state on the invoices page')
    expect(found.filter((x) => x.text.startsWith('Chose ‘A line'))).toHaveLength(1)
    expect(found.map((x) => x.id)).not.toContain('b/x2')
  })

  it('merges several repositories\u2019 records once each', () => {
    const m = mergeRecords([all, all])
    expect(m.decisions).toHaveLength(all.decisions.length)
    expect(m.cards).toHaveLength(all.cards.length)
  })

  it('answers a plan question an earlier decision already settled, citing it', () => {
    const q = { question: 'Should the email carry the file, or only a link?', options: ['Only a link', 'Attach the file under 5 MB'] }
    const found = decidedBefore(all, q, 'members-csv')!
    expect(found.d.id).toBe('invoice-export/plan:Q1')
    expect(found.answer).toBe('Only a link')
    expect(found.line).toBe('Decided before on ‘Export invoices as CSV’: Email a link because invoices can be large; links keep mailboxes small')
    expect(citedAnswer(found)).toBe('Only a link, as decided before on ‘Export invoices as CSV’ because invoices can be large; links keep mailboxes small')
    // A question that only shares a word is not the same question; the card's own decisions do not count.
    expect(decidedBefore(all, { question: 'Who can see the file?' })).toBeNull()
    expect(decidedBefore(all, { question: 'Where does the button go?' }, 'members-csv')).toBeNull()
    expect(decidedBefore(all, { question: 'Where does the export button go?' })?.d.id).toBe('members-csv/plan:Q4')
    // Only from a card about the same thing: the same question on an unrelated card is filler.
    expect(decidedBefore(all, q, 'members-csv', 'Export members as CSV')?.d.id).toBe('invoice-export/plan:Q1')
    expect(decidedBefore(all, q, 'members-csv', 'Rate limit the login endpoint')).toBeNull()
    const round = { question: 'Round?', options: ['round half up', 'round down'] }
    expect(decidedBefore(all, round, 'invoices-empty-state', 'Show an empty state on the invoices page')?.d.id).toBe('invoice-totals/plan:Q1')
    expect(decidedBefore(all, round, 'login-rate-limit', 'Rate limit the login endpoint')).toBeNull()
    // One word in common (empty) is not enough.
    expect(decidedBefore(all, round, 'x', 'Make average handle empty lists')).toBeNull()
  })
})

describe('ask about this', () => {
  it('gives each decision and piece of evidence its own thread, by its uid', () => {
    expect(askKey('t1', 'D2')).toBe('t1/D2')
    expect(askKey('t1', 't1/D2')).toBe('t1/D2')
    expect(askKey('t1', 'other/E1')).toBe('other/E1')
    expect(askSession('t1/D2')).toBe('thread:t1/D2')
    expect(askTask('t1/D2')).toBe('t1')
  })
  it('suggests questions that suit the kind', () => {
    expect(ASK_SUGGESTIONS.decision).toEqual(['Why this over the alternatives?', 'What would change if we chose differently?', 'Where does the code do this?', 'Can you explain it simply?'])
    expect(ASK_SUGGESTIONS.evidence).toEqual(['What exactly does this show?', 'What doesn’t it cover?', 'Is it still current?'])
  })
  it('quotes a decision by its choice, and evidence by what it saw', () => {
    const d = askQuote('decision', { id: 'D1', title: 'Format', chosen: 'CSV', why: 'spreadsheets open it' } as never)
    expect(d.text).toContain('Format')
    expect(d.text).toContain('CSV')
    expect(d.where).toMatch(/decision/i)
    const e = askQuote('evidence', { id: 'E1', kind: 'scenario', title: 'Empty name', observed: 'Saved with a blank name' } as never)
    expect(e.text).toContain('Empty name')
    expect(e.where).toMatch(/^Evidence/)
  })
  it('counts replies in words', () => {
    expect(repliesLine(1)).toBe('1 reply')
    expect(repliesLine(3)).toBe('3 replies')
  })
})

describe('a highlighted passage', () => {
  it('has one thread per place and words, however the page wraps them', () => {
    const k = passageKey('Evidence', 'Empty name, v1 · Test · holds')
    expect(k).toMatch(/^ask:[0-9a-z]{6,24}$/)
    expect(passageKey('Evidence', 'Empty  name,\n v1 · Test · holds')).toBe(k)
    expect(passageKey('Decisions', 'Empty name, v1 · Test · holds')).not.toBe(k)
    expect(passageKey('Evidence', 'Empty name')).not.toBe(k)
  })
  it('quotes the passage in the first message and reads it back', () => {
    const first = passagePreface('Evidence', 'Empty name\nv1 · holds') + 'Is this still true?'
    expect(first).toBe('About this passage (Evidence):\n\n> Empty name\n> v1 · holds\n\nIs this still true?')
    expect(passageOf(first)).toEqual({ where: 'Evidence', text: 'Empty name\nv1 · holds' })
    expect(passageOf('Is this still true?')).toBeNull()
  })
})

describe('whether a decision is followed', () => {
  const r = toRecord(members)!
  const byId = (id: string) => r.decisions.find((d) => d.id === id)!
  const dec = (over: Partial<RecDecision>): RecDecision => ({ ...byId('plan:Q4'), ...over })

  it('reads expectations and the status as lib/flowrecord.py writes them', () => {
    const d = byId('plan:Q4')
    expect(d.expect).toEqual([{ id: 'E1', what: 'Export CSV sits beside Invite member', via: 'screen', state: 'seen', refs: ['test:T1', 'obs:1'] }])
    expect(d.followed).toMatchObject({ state: 'followed', refs: ['obs:1', 'test:T1'], instead: null })
    expect(byId('plan:Q2#2').followed?.state).toBe('unseen')
    expect(byId('plan:Q5').followed).toBeNull()
  })

  it('says followed only from evidence seen running, with what shows each expectation', () => {
    const f = followedOf(r, byId('plan:Q4'))!
    expect(f.state).toBe('followed')
    expect(f.why).toBe('The export test and your own look both show it there.')
    expect(f.expect[0].seen).toBe('seen')
    expect(f.expect[0].shownBy.map((e) => e.id)).toEqual(['test:T1', 'obs:1'])
    expect(f.tests).toEqual(['T1'])
    expect(followedOf(r, byId('discuss:D1'))!.state).toBe('stale')
    expect(followedOf(r, byId('plan:Q2#2'))!.state).toBe('unseen')
  })

  it('never says followed for a decision only a code check supports', () => {
    const codeOnly = dec({ expect: [{ id: 'E1', what: 'Deactivated members are left out', via: 'test', state: 'seen', refs: ['codex:rules'] }],
      followed: { state: 'followed', why: 'The code leaves them out.', refs: ['codex:rules'], checkedAt: null, instead: null } })
    const f = followedOf(r, codeOnly)!
    expect(f.state).toBe('unseen')
    expect(f.codeOnly).toBe(true)
    expect(f.why).toBe('Only checked in the code, not seen running.')
    expect(f.expect[0].codeOnly).toBe(true)
    // With no expectations, the status's own refs decide it.
    expect(followedOf(r, dec({ expect: undefined, followed: { state: 'followed', why: '', refs: ['codex:rules'], checkedAt: null, instead: null } }))!.state).toBe('unseen')
  })

  it('reads not followed with what the test saw instead, and out of date once the code moved on', () => {
    const not = dec({ expect: [{ id: 'E1', what: 'A second export is refused', via: 'test', state: 'not_seen', refs: ['test:T5'] }],
      followed: { state: 'not_followed', why: 'The test started a second export.', refs: ['test:T5'], checkedAt: null, instead: 'Two exports ran; two emails arrived.' } })
    const f = followedOf(r, not)!
    expect(f.state).toBe('not_followed')
    expect(f.failed?.what).toBe('A second export is refused')
    expect(f.instead).toBe('Two exports ran; two emails arrived.')
    // Seen, but only by evidence taken before the code changed (test:T5 is out of date).
    const old = dec({ expect: [{ id: 'E1', what: 'Refused', via: 'test', state: 'seen', refs: ['test:T5'] }],
      followed: { state: 'followed', why: 'Seen.', refs: ['test:T5'], checkedAt: null, instead: null } })
    expect(followedOf(r, old)!.state).toBe('stale')
    // Show it ran the test again on this code, and it held: seen again.
    const rerun = { evidence: r.evidence.map((e) => (e.id === 'test:T5' ? { ...e, fresh: true } : e)) }
    expect(followedOf(rerun, byId('discuss:D1'))!.state).toBe('followed')
  })

  it('gives no status to an open, replaced or process decision, or one nothing would show', () => {
    expect(followedOf(r, byId('plan:Q5'))).toBeNull()
    expect(followedOf(r, byId('plan:Q2'))).toBeNull()
    const work = toRecord({ ...members, decisions: [{ id: 'rec:1', question: 'Which change should the proof run build?', chosen: 'The empty-name message', kind: 'process', status: 'current', followed: null, expect: [] }] })!.decisions[0]
    expect(isProcess(work)).toBe(true)
    expect(followedOf(r, work)).toBeNull()
    const hidden = dec({ expect: [], followed: { state: null, why: 'Nothing you could see shows where the schema lives.', refs: [], checkedAt: null, instead: null } })
    expect(unobservable(hidden)).toBe(true)
    expect(followedOf(r, hidden)).toBeNull()
  })

  it('counts them: 3 followed, 1 out of date, 1 not seen yet; only not followed is said on the page', () => {
    const c = followedCounts(r)!
    expect(c).toEqual({ followed: 3, not_followed: 0, stale: 1, unseen: 1, first: null })
    expect(r.summary.followed).toEqual(c)
    expect(summaryParts(r.summary).map((p) => p.testid)).not.toContain('summary-not-followed')
    const not = { ...r, decisions: r.decisions.map((d) => (d.id === 'discuss:D1' ? { ...d, expect: [{ ...d.expect![0], state: 'not_seen' as const }], followed: { ...d.followed!, state: 'not_followed' as const } } : d)) }
    const n = followedCounts(not)!
    expect(n).toMatchObject({ not_followed: 1, first: 'discuss:D1' })
    expect(summaryParts({ ...r.summary, followed: n }).find((p) => p.testid === 'summary-not-followed')).toMatchObject({ text: '1 not followed', tone: 'needs', focus: 'discuss:D1' })
  })

  it('takes the engine\'s counts for a record whose decisions carry no status', () => {
    const bare = toRecord({ ...members, decisions: [], summary: { ...members.summary, decisions_followed: { followed: 5, not_followed: 0, unchecked: 1, stale: 0 } } })!
    expect(bare.summary.followed).toEqual({ followed: 5, not_followed: 0, stale: 0, unseen: 1, first: null })
  })

  it('shows a decision on the Record page with its status on its card', () => {
    const feed = recordFeed(toRepoRecord({ ...members, cards: [{ task: 'members-csv', title: 'Export members as CSV' }] }))
    expect(feed.find((x) => x.id === 'plan:Q4')?.followed).toBe('followed')
  })

  it('quotes only the answer to its own question from a message that answered several', () => {
    const quote = 'Q1: yes, a name of only spaces says "Organization name is required". Q2: inline in each of the two pages, as you recommend.'
    const from = { conversation: 'plan-1', turn: 2, quote }
    expect(ownQuote({ id: 'plan:Q1', from })).toBe('yes, a name of only spaces says "Organization name is required".')
    expect(ownQuote({ id: 'plan:Q2', from })).toBe('inline in each of the two pages, as you recommend.')
    expect(ownQuote({ id: 'discuss:D1', from })).toBe(quote)
    expect(ownQuote({ id: 'plan:Q1', from: { ...from, quote: 'Q1: yes' } })).toBe('Q1: yes')
  })

  it('leaves out a quote that only says the answer again, and keeps one that adds to it', () => {
    // The suggested answer picked: the same words, give or take case, punctuation and quote marks.
    expect(quoteAdds('“Yes, a name of only spaces is rejected.”', 'yes - a name of only spaces is rejected')).toBe(false)
    // A part of the answer adds nothing either.
    expect(quoteAdds('inline', 'Inline in each of the two pages')).toBe(false)
    // The person's own reason, or other words: shown.
    expect(quoteAdds('inline, since the modal hides the form behind it', 'Inline in each of the two pages')).toBe(true)
    expect(quoteAdds('go with a shared schema', 'Inline')).toBe(true)
    // An open question has no answer yet: the quote is all there is.
    expect(quoteAdds('should it be inline?', null)).toBe(true)
    expect(quoteAdds('“”', 'Inline')).toBe(false)
  })
})

describe("an open decision's answers", () => {
  it('offers the plan question its options, the recommendation always among them, each once', () => {
    expect(planOptions(['Only a link', 'Attach files under 5 MB', ' Only a link ', ''], 'Only a link')).toEqual(['Only a link', 'Attach files under 5 MB'])
    // A recommendation the options leave out comes first.
    expect(planOptions(['Attach files under 5 MB'], 'Only a link')).toEqual(['Only a link', 'Attach files under 5 MB'])
    // A plan written before options: only its recommendation; nothing without one.
    expect(planOptions([], 'Only a link')).toEqual(['Only a link'])
    expect(planOptions([], null)).toEqual([])
  })

  it('says Use Flow’s recommendation rather than its words again when that is the only answer', () => {
    const long = 'Send a link that expires after a day, and attach the file as well when it is small enough to fit'
    expect(answerChoices({ options: [long], recommended: long })).toEqual([{ answer: long, recommended: true, short: true }])
    expect(answerChoices({ options: [], recommended: long })).toEqual([{ answer: long, recommended: true, short: true }])
    expect(answerChoices({ options: [], recommended: null })).toEqual([])
  })

  it('lists real alternatives each in full, the recommended one marked', () => {
    expect(answerChoices({ options: ['Only a link', 'Attach files under 5 MB'], recommended: 'Only a link' })).toEqual([
      { answer: 'Only a link', recommended: true, short: false },
      { answer: 'Attach files under 5 MB', recommended: false, short: false }
    ])
    // A triage question has no recommendation: nothing is marked.
    expect(answerChoices({ options: ['Comment', 'Drop'], recommended: null }).map((c) => c.recommended)).toEqual([false, false])
    // One option that is not the recommendation is still an answer in its own words.
    expect(answerChoices({ options: ['Drop'], recommended: null })).toEqual([{ answer: 'Drop', recommended: false, short: false }])
  })

  it('carries a plan question’s options from the status into the derived record', () => {
    const s = read('status/1-planning-open-decision.json') as TaskStatus
    const q = s.plan!.open_decisions![0]
    const withOptions = { ...s, plan: { ...s.plan!, open_decisions: [{ ...q, options: ['truncate', 'round half up'] }] } } as TaskStatus
    expect(deriveRecord(withOptions).decisions.find((d) => d.id === 'plan:Q1')?.options).toEqual(['truncate', 'round half up'])
    // Without options, the recommendation alone: one short Use Flow's recommendation.
    const open = deriveRecord(s).decisions.find((d) => d.id === 'plan:Q1')!
    expect(open.options).toEqual(['round half up'])
    expect(answerChoices(open)).toEqual([{ answer: 'round half up', recommended: true, short: true }])
  })

  // Issue: an open decision did not say enough to answer it without asking first.
  it('carries when a question matters and what each answer means, from the engine and from the status', () => {
    const context = { when: ' The first average of an empty list. ', outcomes: [{ option: 'truncate', then: 'An average of 2.5 shows as 2.' }, { option: 'round half up', then: '' }, { then: 'no option' }] }
    expect(toDecision({ id: 'plan:Q1', question: 'Round?', chosen: null, status: 'open', options: ['truncate', 'round half up'], ...context })).toMatchObject({
      when: 'The first average of an empty list.', outcomes: [{ option: 'truncate', then: 'An average of 2.5 shows as 2.' }]
    })
    // A decision from before them has neither.
    const before = toDecision({ id: 'plan:Q1', question: 'Round?', chosen: null, status: 'open' })!
    expect('when' in before || 'outcomes' in before).toBe(false)
    const s = read('status/1-planning-open-decision.json') as TaskStatus
    const q = s.plan!.open_decisions![0]
    const derived = deriveRecord({ ...s, plan: { ...s.plan!, open_decisions: [{ ...q, ...context }] } } as TaskStatus).decisions.find((d) => d.id === 'plan:Q1')
    expect(derived).toMatchObject({ when: 'The first average of an empty list.', outcomes: [{ option: 'truncate', then: 'An average of 2.5 shows as 2.' }] })
  })
})
