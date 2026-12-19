import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  storyNow,
  anchorWords,
  approveCells,
  behaviourItems,
  rowFacets,
  withoutFirstTable,
  behaviourModel,
  changeChoices,
  riskChoiceId,
  itemKeys,
  proofLine,
  questionProof,
  QUESTIONS,
  displayMarkdown,
  rowItemKey,
  behaviourRef,
  checkRows,
  codeRef,
  comparison,
  contractParts,
  disputedClaims,
  embeddedData,
  feelOf,
  feelOutcome,
  flowsOf,
  fileDiff,
  freshness,
  groupByQuestion,
  groupDetails,
  intended,
  isBeforeAfterTable,
  lineDiff,
  parseFlows,
  parseMd,
  parseOverview,
  parseRaise,
  parseRisks,
  parseSurface,
  planFromMarkdown,
  rulesAnswer,
  splitData,
  surfaceOf,
  feelAnswer,
  rulesOf,
  screenPath,
  splitChecks,
  toQuestion,
  toWalkthrough,
  versionView,
  withoutPageTalk,
  questionCount,
  withRecord,
  type Walkthrough,
  feelWithout,
  underneathAnswer,
  underneathDoubts,
  underneathOf
} from '../../src/shared/behaviour'
import { behaviourCount, cardRecord, contextOf, ownChips, toBehaviour, toRecord } from '../../src/shared/record'
import type { TaskStatus } from '../../src/shared/types'

const fx = join(import.meta.dirname, '..', '..', 'fixtures')
const json = (p: string) => JSON.parse(readFileSync(join(fx, p), 'utf8'))
const members = toWalkthrough(json('behaviour/members-csv/walkthrough.json'))!
const onboarding = toWalkthrough(json('behaviour/review-onboarding-copy/walkthrough.json'))!
const standIn = toWalkthrough(embeddedData(readFileSync(join(fx, 'review/task/walkthrough.html'), 'utf8')))!
const sec = (w: Walkthrough, id: string) => w.sections.find((s) => s.id === id)!.md

describe('reading the walkthrough', () => {
  it('reads the data DocBuilder embedded in walkthrough.html (the stopgap until walkthrough.json)', () => {
    expect(standIn.title).toBe('Fix average')
    expect(standIn.sections.map((s) => s.id)).toEqual(['surface', 'flows', 'risk', 'raise'])
    expect(standIn.versions.map((v) => v.v)).toEqual([1, 2])
    expect(standIn.tests[0].video).toBe('test-videos/T1.webm')
  })

  it('gives null for a page with no data, an unfilled template, or something that is not a walkthrough', () => {
    expect(embeddedData('<html></html>')).toBeNull()
    expect(embeddedData('<script type="application/json" id="doc-data">__DATA__</script>')).toBeNull()
    expect(toWalkthrough({ hello: 1 })).toBeNull()
    expect(toWalkthrough(null)).toBeNull()
  })

  it('reads D2 structured blocks beside the Markdown', () => {
    expect(members.sections.find((s) => s.id === 'rules')!.json).toMatchObject({ part: 'rules' })
    expect(onboarding.sections.find((s) => s.id === 'surface')!.json).toBeNull()
  })
})

describe('versions', () => {
  it('shows the latest by default, and an older version with its own text and what the next round changed', () => {
    const latest = versionView(standIn)
    expect(latest.v).toBe(2)
    expect(latest.latest).toBe(true)
    expect(latest.changed('G1')).toEqual({ added: false, lines: ['Now covers the fix.'] })
    expect(latest.changedKeys).toEqual(['G1'])
    const v1 = versionView(standIn, 1)
    expect(v1.latest).toBe(false)
    expect(v1.text('G1', 'latest text')).toContain('Chapter G1 explains')
    expect(v1.changed('G1')).toBeNull()
    expect(versionView(standIn, 9).v).toBe(2)
    expect(versionView(members).all).toEqual([])
  })
})

describe('Markdown', () => {
  it('folds Details blocks, nested as written', () => {
    const nodes = groupDetails(parseMd('Intro.\n\n<details>\n<summary>Details: the edges</summary>\n\n- one\n- two\n\n</details>\n\nAfter.').children)
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'details', 'paragraph'])
    expect(nodes[1]).toMatchObject({ type: 'details', summary: 'Details: the edges' })
  })
})

describe('the overview', () => {
  it('reads the status strip and the lead line', () => {
    const o = parseOverview(members.overview)
    expect(o.glance.map((g) => [g.label, g.level])).toEqual([['Stakes', 'medium'], ['Client surface', null], ['Platform risk', 'low'], ['Database', null]])
    expect(o.lead).toMatch(/^owners and admins download the member list/)
    expect(o.rest).toContain('### What this change does')
    expect(o.rest).not.toContain('At a glance')
  })
})

describe('what users and clients touch', () => {
  const s = parseSurface(sec(members, 'surface'))

  it('lists public contracts first, each with its kind', () => {
    expect(s.inventory!.map((r) => [r.kind, r.public])).toEqual([['new', true], ['changed', true], ['new', false], ['new', false]])
    expect(s.inventory![0].surface).toContain('POST /api/members/export')
  })

  it('groups screens by journey, pairs before and after, and finds the path to open', () => {
    expect(s.screens!.map((x) => x.journey)).toEqual(['An admin exports the member list', 'An admin exports the member list', 'When it cannot export', 'When it cannot export'])
    expect(s.screens![0].shots.map((x) => x.phase)).toEqual(['before', 'after'])
    expect(s.screens![0].path).toBe('/members')
    expect(screenPath('Nothing here')).toBeNull()
  })

  it('reads contract cards: method and path, request, response, errors, who, and the sibling with its differences', () => {
    const [post, get] = s.contracts!
    expect(post).toMatchObject({ kind: 'new', method: 'POST', path: '/api/members/export' })
    expect(post.parts.map((p) => p.label)).toEqual([null, 'Response 202', 'Errors'])
    expect(post.who).toMatch(/^Who can call it/)
    expect(post.sibling!.items).toEqual(['New: members export', 'Sibling: invoices export'])
    expect(post.sibling!.aspects.filter((a) => a.differs).map((a) => a.name)).toEqual(['Route', 'While one runs', 'Link lifetime'])
    expect(get).toMatchObject({ kind: 'changed', method: 'GET', path: '/api/exports/{id}' })
    expect(get.before).toContain('"invoices"')
    expect(get.after).toContain('"rows": 2400')
  })

  it('reads existing users and outputs', () => {
    expect(s.existing!.length).toBe(4)
    expect(s.existing![0].situation).toBe('Scripts that list exports')
    // The page's table has no title column: the row's title is in the JSON block only.
    expect(s.existing![0].statement).toBeUndefined()
    expect(s.outputs).toEqual([expect.objectContaining({ label: 'The email an admin gets when the file is ready', lang: 'text' })])
    expect(s.other).toEqual([])
  })

  it('falls back to Markdown for a subsection that does not match its shape', () => {
    // The change is the Behaviour page's, never repeated as a part of How it's built.
    const led = parseSurface('### The change\n\n- **Was:** A shopper paged by date.\n  **Now:** They search.\n\n### Outputs\n\nNone.')
    expect(led.other.map((o) => o.title)).toEqual(['Outputs'])
    const odd = parseSurface('### Inventory\n\nNothing client-facing changes.\n\n### Screens\n\nNone.')
    expect(odd.inventory).toBeNull()
    expect(odd.other.map((o) => o.title)).toEqual(['Inventory'])
    expect(odd.screens).toEqual([{ journey: null, text: 'None.', shots: [], path: null, states: [] }])
  })

  it('splits a contract at its markers and compares a Name-first table by rows', () => {
    expect(contractParts('GET /x\n// Response\n{}', 'http').map((p) => p.label)).toEqual([null, 'Response'])
    const c = comparison({ head: ['Name', 'Shape', 'Behavior'], rows: [['new', 'a', 'same'], ['old', 'b', 'same']] })!
    expect(c.items).toEqual(['new', 'old'])
    expect(c.aspects.map((a) => a.differs)).toEqual([true, false])
  })
})

describe('flows, rules and feel', () => {
  it('lifts decisions and the rules out of the flows', () => {
    const f = parseFlows(sec(members, 'flows'))
    expect(f.decisions!.map((d) => d.choice)).toHaveLength(3)
    expect(f.status).toContain('stateDiagram-v2')
    expect(f.subs.map((s) => s.title)).toEqual(['1. An export, from the click to the file', '2. Where an export starts, before and after', 'Data'])
  })

  it('reads the D2 rules part', () => {
    const r = rulesOf(members, parseSurface(sec(members, 'surface')), parseFlows(sec(members, 'flows')))
    expect(r.permissions!.roles).toEqual(['Owner', 'Admin', 'Member', 'API token'])
    expect(r.permissions!.rows.map((x) => x.changed)).toEqual([false, true])
    expect(r.permissions!.rows[0].cells).toEqual(['yes', 'yes', 'no', 'with members:read'])
    expect(r.items.map((x) => x.type)).toEqual(['permission', 'limit', 'limit', 'limit', 'default', 'invariant', 'contract'])
    expect(r.items[3]).toMatchObject({ kind: 'changed', before: '7 days, as for invoices.', evidence: [{ unconfirmed: true }] })
    expect(r.items[0].evidence).toEqual([{ scenario: 'T4' }, { ref: 'api/members/export.ts:18' }])
    expect(r.states[0].diagram).toContain('Expired (new)')
    expect(rulesAnswer(r)).toMatch(/^2 new, 1 changed/)
  })

  it('finds an older walkthrough rules in surface and flows', () => {
    const r = rulesOf(onboarding, parseSurface(sec(onboarding, 'surface')), parseFlows(sec(onboarding, 'flows')))
    expect(r.permissions).toBeNull()
    expect(r.items.map((i) => [i.type, i.rule])).toEqual([['invariant', 'Nobody gets the same onboarding email twice.']])
    expect(r.contracts!.map((c) => c.kind)).toEqual(['new', 'changed'])
    expect(rulesAnswer(r)).toBe('1 new, 3 changed.')
  })

  it('reads how it feels: waits, states (with the ones nobody met) and words from the part, journeys from the test pass', () => {
    const f = feelOf(members)
    expect(f.journeys[0]).toMatchObject({ id: 'T1', video: 'test-videos/T1.webm', total: 5060 })
    expect(f.journeys.map((j) => j.id)).toEqual(['T1', 'T2'])
    expect(f.waits.filter((w) => w.slow).map((w) => w.step)).toEqual(['Wait for the file'])
    expect(f.states.map((s) => [s.state, s.scenario])).toEqual([['loading', 'T2'], ['empty', 'T3'], ['error', 'T2'], ['no permission', 'T4'], ['expired link', null]])
    expect(f.copy).toHaveLength(3)
    const old = feelOf(onboarding)
    expect(old.journeys.map((j) => [j.id, j.total])).toEqual([['T1', null]])
    expect(old.states).toEqual([])
    expect(feelAnswer(old)).toBe('1 journey recorded; no timings yet.')
  })

  it('marks a Feel row whose test failed, waits on the person or was staged, and leaves a passing one as it was', () => {
    const f = feelOf(members)
    // The demo's failed export was staged: its row names the condition, and the passing rows carry nothing new.
    expect(f.waits.map((w) => [w.step, w.result, w.standsIn])).toEqual([
      ['Confirm the export', undefined, undefined], ['Wait for the file', undefined, undefined],
      ['See a failed export', undefined, 'the file store being down']])
    expect(f.states.find((s) => s.state === 'error')!.standsIn).toBe('the file store being down')
    expect(Object.keys(f.waits[0])).toEqual(['id', 'step', 'ms', 'shows', 'scenario', 'slow'])
    expect(feelOutcome(f.waits[0])).toBeNull()
    expect(feelOutcome(f.waits[2])).toEqual({ label: 'Staged', tone: 'neutral', standsIn: 'the file store being down' })
    const block = { part: 'feel', waits: [
      { id: 'FW1', step: 'Re-check the order', ms: 40, shows: 'The refund was issued a second time.', scenario: 'T2', result: 'fail', stands_in: 'a server clock running behind the database' },
      { id: 'FW2', step: 'Refund over the limit', ms: null, shows: '', scenario: 'T3', result: 'needs-you' },
      { id: 'FW3', step: 'Refund the order', ms: 800, shows: 'a spinner', scenario: 'T1', result: 'pass' }] }
    const w = { ...members, sections: members.sections.map((s) => (s.id === 'feel' ? { ...s, json: block } : s)) }
    const [failed, yours, passed] = feelOf(w).waits
    expect(feelOutcome(failed)).toEqual({ label: 'Failed in testing', tone: 'failed', standsIn: 'a server clock running behind the database' })
    expect(feelOutcome(yours)).toEqual({ label: 'Waiting on your step', tone: 'needs', standsIn: null })
    expect(passed.result).toBeUndefined()
    expect(feelOutcome(passed)).toBeNull()
    expect(feelOutcome({ result: 'untestable' })!.label).toBe('Skipped in testing')
  })

  it('reads the D2 surface block, keeping the Markdown screens for their screenshots', () => {
    const s = surfaceOf(members.sections.find((x) => x.id === 'surface'))!
    expect(s.inventory!.map((r) => r.surface)).toEqual(['POST /api/members/export', 'GET /api/exports/{id}', 'Members page, Export CSV button', 'Your member export is ready'])
    expect(s.screens![0].shots).toHaveLength(2)
    expect(s.screens!.map((x) => x.states)).toEqual([['default', 'after'], ['default', 'loading', 'error'], ['empty'], ['no permission']])
    const [post, get] = s.contracts!
    expect(post).toMatchObject({ title: 'POST /api/members/export', kind: 'new', before: null })
    expect(post.errors.map((e) => e.status)).toEqual(['403', '409', '422'])
    expect(post.nearest!.differences).toHaveLength(3)
    expect(get.kind).toBe('changed')
    expect(lineDiff(get.before!, get.after!).after.filter((l) => l.added).map((l) => l.text.trim())).toEqual(['"id": "exp_8f2k",', '"kind": "members",', '"rows": 2400,', '"url": "https://files.acme.dev/exp_8f2k.csv",', '"expires_at": "2026-12-13T10:00:00Z"'])
    expect(s.outputs![0]).toMatchObject({ label: 'Your member export is ready', lang: 'text' })
  })

  it('takes the JSON block off a part and reads it as its data', () => {
    const { md, data } = splitData('Text.\n\n```json\n{"part": "rules", "rules": []}\n```\n')
    expect(md).toBe('Text.\n')
    expect(data).toEqual({ part: 'rules', rules: [] })
    expect(splitData('```json\n{"other": 1}\n```').data).toBeNull()
  })
})

describe('risks and worth raising', () => {
  it('reads the risks that need a decision, and keeps the rest', () => {
    const r = parseRisks(sec(members, 'risk'))
    expect(r.decide!.map((x) => x.tone)).toEqual(['needs', 'neutral'])
    expect(r.rest).toContain('<details>')
    expect(r.rest).toContain('### What nothing checks')
  })

  it('reads each point: the claim, what is at stake, the ask, and the code', () => {
    const p = parseRaise(sec(members, 'raise'))
    expect(p).toHaveLength(3)
    expect(p[0]).toMatchObject({ stake: 'Changes what people rely on', ask: 'should both exports agree, and which way?', ref: 'api/members/export.ts:24' })
    expect(p[0].body).not.toContain('Ask:')
    expect(p[2].claim).toBe('The link lasts 24 hours, not the 7 days invoices give')
    // A bold opening that is only what is at stake: the sentence after it is the claim, never the category alone
    // (lib/flowrecord.py raise_claim words it the same).
    expect(p[0].claim).toBe('Changes what people rely on: the invoices export queues a second export, but this one refuses it ("An export is already running")')
    expect(p[0].body).toBe('An integrator who wraps both sees two behaviours for one idea.')
    expect(p[1].claim).toBe('Reaches outside the feature: the email goes to whoever asked, even when their role changes before the file is ready')
  })

  it('finds disputed claims', () => {
    expect(disputedClaims(sec(members, 'flows'))).toEqual(['the job reads members 1,000 at a time; Codex found 500 in the job\'s settings.'])
  })
})

describe('code', () => {
  it('resolves references to the change\'s files, and GitHub\'s page when the walkthrough links there', () => {
    expect(codeRef('api/members/export.ts:24', members)).toMatchObject({ path: 'api/members/export.ts', line: 24, github: null })
    expect(codeRef('export.ts:24', members)!.path).toBe('api/members/export.ts')
    expect(codeRef('nope.ts:1', members)).toBeNull()
    expect(codeRef('calc.js:1', standIn)!.github).toBe('https://github.com/acme/app/blob/5b3eb8c5cfdbcd7837317e004f7e34bea123cdc2/calc.js#L1')
  })

  it('numbers a file\'s diff lines as in the new code', () => {
    const patch = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\ndiff --git a/b.js b/b.js\n'
    const d = fileDiff([{ path: 'a.js', patch }], 'a.js')!
    expect(d.map((l) => [l.kind, l.new])).toEqual([['hunk', null], ['ctx', 1], ['del', null], ['add', 2]])
    expect(fileDiff([], 'a.js')).toBeNull()
    // A linked repository's file is found by its repository and its own path.
    expect(fileDiff([{ path: 'cli:a.js', repo: 'cli', patch }], 'a.js')).toBeNull()
    expect(fileDiff([{ path: 'cli:a.js', repo: 'cli', patch }], 'a.js', 'cli')).toHaveLength(4)
  })

  it('marks what a contract lost and gained', () => {
    const d = lineDiff('a\nb\nc', 'a\nc\nd')
    expect(d.before.map((l) => l.gone)).toEqual([false, true, false])
    expect(d.after.map((l) => l.added)).toEqual([false, false, true])
  })
})

describe('the page against the code, and freshness', () => {
  it('lists every part with its check', () => {
    const rows = checkRows(members)
    expect(rows[0]).toMatchObject({ id: 'overview', check: { claims: 9 } })
    expect(rows.find((r) => r.id === 'G3')!.check).toBeNull()
    expect(rows.at(-1)!.id).toBe('testing')
  })

  it('takes D1\'s freshness when status has it, else compares stage times', () => {
    expect(freshness({ walkthrough: { fresh: false } }, members).stale).toBe(true)
    expect(freshness({ stages: [{ name: 'implement', status: 'done', finished: '2026-12-12T10:00:00' }] }, members).stale).toBe(false)
    expect(freshness({ stages: [{ name: 'discuss', status: 'done', finished: '2026-12-12T11:30:00' }] }, members).stale).toBe(true)
  })
})

describe('the plan, before and after the build', () => {
  const status = json('behaviour/members-csv/status.json') as TaskStatus

  it('groups the criteria by question and ticks them off from the proof', () => {
    const before = intended({ ...status, test: undefined }, null)
    expect(before.proven).toBe(false)
    expect(before.criteria.every((c) => c.status === 'planned')).toBe(true)
    const after = intended(status, null)
    expect(after.criteria.map((c) => c.status)).toEqual(['proven', 'proven', 'proven', 'proven', 'proven', 'proven', 'proven', 'untested'])
    expect(groupByQuestion(after.criteria, (c) => c.question).map((g) => [g.question, g.items.length])).toEqual([['behaves', 2], ['looks', 1], ['feels', 2], ['rules', 3]])
    expect(after.answers.rules).toMatch(/^Owners and admins only/)
    expect(after.decisions.map((d) => d.settles)).toEqual(['rules', 'rules'])
  })

  it('takes what is proven from the one count, so the rows, headings and record agree', () => {
    const rec = json('record/members-csv.json')
    const record = cardRecord({ ...status, record: rec } as TaskStatus)
    const plan = withRecord(intended(status, null), record)
    const { states, byQuestion } = behaviourCount(record)
    // A row reads proven only where the count calls its behaviour proven: every piece of evidence holds and is current.
    for (const c of plan.criteria) {
      const b = record.behaviours.find((x) => x.id === c.id)!
      expect([c.id, c.status === 'proven']).toEqual([c.id, states.get(b.id) === 'proven'])
    }
    // Each heading's count is the record's for that question, behaviours with none read under "behaves".
    const total = QUESTIONS.reduce((n, q) => n + questionCount(byQuestion, q).behaviours, 0)
    expect(total).toBe(behaviourCount(record).behaviours)
    // Before a test pass, built reads as planned; a criterion the record drops is not counted; no record changes nothing.
    const before = withRecord(intended({ ...status, test: undefined }, null), { behaviours: record.behaviours.map((b) => ({ ...b, status: b.id === 'A1' ? 'dropped' : 'built' })), evidence: [] })
    expect(before.proven).toBe(false)
    expect(before.criteria.map((c) => c.status)).toEqual(Array(7).fill('planned'))
    expect(withRecord(intended(status, null), null)).toEqual(intended(status, null))
  })

  it('nests a criterion\'s facets under it, and their chips never repeat its own (one behaviour per fact)', () => {
    const r = toRecord(json('record/proof.json'))!
    const plan = {
      answers: { behaves: null, looks: null, feels: null, rules: null },
      criteria: r.behaviours.filter((b) => b.kind === 'criterion').map((b) => ({ id: b.id, text: b.statement, question: b.question, scenarios: [], status: 'planned' as const })),
      scenarios: [], decisions: [], proven: true
    }
    const out = withRecord(plan, r)
    const a2 = out.criteria.find((c) => c.id === 'A2')!
    expect(a2.facets!.map((f) => f.ref.id)).toEqual(expect.arrayContaining(['S1', 'S2', 'FW1', 'FS1', 'FC1']))
    expect(a2.facets!.every((f) => f.ref.under === 'A2')).toBe(true)
    // A state reads as where it is and what it shows, not "error on Empty name, v1" or "the error state".
    expect(a2.facets!.find((f) => f.ref.id === 'FS1')!.ref.statement).toBe('Empty name, v1: "Organization name is required" under a red-outlined field')
    // The headings' count: the standalone behaviours, 5 of 6 (the rule it keeps and the case that stays the same are
    // around the change).
    const { byQuestion } = behaviourCount(r)
    expect(QUESTIONS.reduce((n, q) => n + questionCount(byQuestion, q).behaviours, 0)).toBe(6)
    expect(QUESTIONS.reduce((n, q) => n + questionCount(byQuestion, q).proven, 0)).toBe(5)
    // A nested facet's chips say only what is its own.
    for (const c of out.criteria) {
      const parent = r.behaviours.find((b) => b.id === c.id)!
      for (const f of c.facets ?? []) {
        const own = ownChips(r, { id: f.ref.id, under: c.id! }, c.id!)
        if (!own) continue
        expect(own.decisions.some((d) => parent.decisions.includes(d.id))).toBe(false)
      }
    }
  })

  it('marks the plan\'s decisions about the code as how it is built, as the record files them', () => {
    const r = toRecord(json('record/proof.json'))!
    const d = (id: string, question: string) => ({ id, question, answer: 'x', recommended: null, settles: null })
    const plan = { answers: { behaves: null, looks: null, feels: null, rules: null }, criteria: [], scenarios: [], proven: true,
      decisions: [d('Q1', 'Should a name of only spaces also say it is required?'), d('Q2', 'Inline schema or a shared one?'), d('', r.decisions.find((x) => x.id === 'walkthrough:DC5')!.title)] }
    // Matched by the plan's id, or else by the question's words.
    expect(withRecord(plan, r).decisions.map((x) => Boolean(x.build))).toEqual([false, true, true])
    expect(withRecord(plan, { ...r, decisions: [] }).decisions.some((x) => x.build)).toBe(false)
  })

  it('a finished card reads its decisions as outcomes in words', () => {
    const done = json('status/7-finished.json') as TaskStatus
    expect(intended(done, null).decisions.map((d) => [d.question, d.answer])).toEqual([
      ['Round?', 'round half up'],
      ['misses the empty list', 'Changed the plan'],
      ['off by one in average()', 'Dropped: the list is checked for emptiness before this is called']
    ])
  })

  it('a failed scenario fails its criteria', () => {
    const r = intended({ ...status, test: { ...status.test!, scenarios: [{ id: 'T1', result: 'fail', screenshots: [], video: null }] } }, null)
    expect(r.criteria[0].status).toBe('failed')
  })

  it('reads criteria and scenarios from plan.md until status has them (stopgap)', () => {
    const md = '# Plan\n\n## Acceptance criteria\n- Rules: only admins export (T2).\n- It works.\n\n## Test scenarios\n- **T1: Export.** How: click. Expected: a file.\n'
    const src = planFromMarkdown(md)
    expect(src.criteria).toEqual([{ text: 'only admins export (T2).', question: 'Rules' }, { text: 'It works.', question: null }])
    expect(src.scenarios).toEqual([{ id: 'T1', name: 'Export', expected: 'a file.' }])
    const r = intended({ plan: { exists: true, valid: true, scenarios: [{ id: 'T1', name: 'Export' }] } } as TaskStatus, src)
    expect(r.criteria.map((c) => [c.question, c.scenarios])).toEqual([['rules', ['T2']], [null, []]])
    expect(r.scenarios[0].expected).toBe('a file.')
  })

  it('names questions the way the engine might', () => {
    expect(['Behaviour', 'looks', 'Feel', 'rules', 'other'].map(toQuestion)).toEqual(['behaves', 'looks', 'feels', 'rules', null])
  })
})

describe('the whole view', () => {
  it('answers each question in a line', () => {
    const m = behaviourModel(members)
    expect(m.answers.behaves).toMatch(/^Owners and admins download.*ready\.$/)
    expect(m.answers.looks).toBe('4 screens, 5 screenshots · 1 output.')
    expect(m.answers.feels).toMatch(/^Quick to start/)
    expect(m.answers.rules).toMatch(/^2 new, 1 changed/)
    expect(m.counts).toMatchObject({ raise: 3, risk: 2, chapters: 3 })
    expect(m.disputed).toHaveLength(1)
  })

  it('shows an older version without its test pass or feel', () => {
    const m = behaviourModel(standIn, 1)
    expect(m.version.latest).toBe(false)
    expect(m.feel.journeys).toEqual([])
  })
})

describe('behaviour ids (design.md section 19)', () => {
  it("keeps D2's own ids for rules, contracts and screens", () => {
    const m = behaviourModel(members)
    expect(m.rules.items.map((r) => r.id)).toContain('R1')
    expect(m.surface!.contracts!.map((c) => c.id)).toEqual(['C1', 'C2'])
    expect(m.surface!.screens!.map((s) => s.id)).toContain('S1')
  })

  it('makes a stable id from the text when there is none', () => {
    const a = behaviourRef('permission', 'rules', 'Export **members**')
    expect(a).toEqual({ id: 'permission:export-members', kind: 'permission', question: 'rules', statement: 'Export members' })
    expect(behaviourRef('rule', 'rules', 'Anything', 'R7').id).toBe('R7')
    expect(behaviourRef('rule', 'rules', 'Anything', '  ').id).toBe('rule:anything')
  })
})

describe("D2's final shapes (docs/shapes-behaviour.md)", () => {
  const m = behaviourModel(members)

  it("reads flows' block: journey ids on the Markdown's journeys, and its decisions", () => {
    expect(m.flows!.subs.slice(0, 2).map((f) => f.id)).toEqual(['J1', 'J2'])
    expect(m.flows!.decisions!.map((d) => [d.id, d.instead])).toEqual([
      ['DC1', 'stream the CSV in the response'], ['DC2', 'queue them all'], ['DC3', '7 days, like invoices']])
  })

  it('shows a journey the Markdown lacks from the block alone', () => {
    const f = flowsOf({ id: 'flows', title: '', md: '', check: null, json: { part: 'flows', journeys: [{ id: 'J1', title: 'Sign up', statement: 'A person signs up.', before: null, after: 'They land on Projects.' }], decisions: [] } })
    expect(f!.subs).toEqual([{ id: 'J1', title: 'Sign up', statement: 'A person signs up.', md: 'A person signs up.\n\n**Now:** They land on Projects.' }])
  })

  it('carries every id the block gives', () => {
    expect(m.surface!.inventory!.map((r) => r.id)).toEqual(['I2', 'I3', 'I1', 'I4'])
    expect(m.surface!.existing!.map((r) => r.id)).toEqual(['U1', 'U2', 'U3', 'U4'])
    // Each case for existing users carries its title, which says what changes for them; who stays the situation.
    expect(m.surface!.existing![0]).toMatchObject({ situation: 'Scripts that list exports', statement: 'Scripts that list exports now get members exports too, and can tell them apart by their kind' })
    expect(m.surface!.outputs!.map((r) => r.id)).toEqual(['O1'])
    expect(m.rules.states.map((r) => r.id)).toEqual(['ST1'])
    expect(m.feel.waits.map((r) => r.id)).toEqual(['FW1', 'FW2', 'FW3'])
    expect(m.feel.states.map((r) => r.id)).toEqual(['FS1', 'FS2', 'FS3', 'FS4', 'FS5'])
    expect(m.feel.copy.map((r) => r.id)).toEqual(['FC1', 'FC2', 'FC3'])
  })

  it("takes the block's screens and shots when the Markdown has no screens", () => {
    const sec = members.sections.find((x) => x.id === 'surface')!
    const sur = surfaceOf({ ...sec, md: '' })!
    expect(sur.screens!.map((x) => x.id)).toEqual(['S1', 'S2', 'S3', 'S4'])
    expect(sur.screens![0].shots.map((x) => x.phase)).toEqual(['before', 'after'])
  })

  it("prefers the plan's criteria objects, ticks them by what proves them, and answers from its questions", () => {
    const status = json('behaviour/members-csv/status.json') as TaskStatus
    const i = intended(status, null, members.tests)
    expect(i.criteria.map((c) => c.id)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8'])
    expect(i.criteria.find((c) => c.id === 'A4')).toMatchObject({ scenarios: ['T1'], status: 'proven', question: 'feels' })
    expect(i.criteria.find((c) => c.id === 'A8')!.status).toBe('untested')
    expect(i.answers.looks).toBe('One new button on Members, a confirm dialog, and one email.')
    const before = intended(json('behaviour/webhook-retries/status.json') as TaskStatus, null)
    expect(before.criteria.every((c) => c.status === 'planned' && c.question)).toBe(true)
    expect(before.scenarios.find((t) => t.id === 'T2')!.question).toBe('looks')
    expect(before.answers.rules).toMatch(/^Up to 8 attempts/)
  })
})

describe('walkthrough items, as flow names them (lib/flowitems.py)', () => {
  it("keys a row by its part and D2's id, and nothing made from text", () => {
    expect(rowItemKey(behaviourRef('rule', 'rules', 'x', 'R1'))).toBe('rules:R1')
    expect(rowItemKey(behaviourRef('wait', 'feels', 'x', 'FW2'))).toBe('feel:FW2')
    expect(rowItemKey(behaviourRef('contract', 'rules', 'x', 'C1'))).toBe('surface:C1')
    expect(rowItemKey(behaviourRef('flow', 'behaves', 'x', 'J1'))).toBe('flows:J1')
    expect(rowItemKey(behaviourRef('permission', 'rules', 'Export members'))).toBeNull()
    expect(rowItemKey(behaviourRef('criterion', 'rules', 'x', 'A1'))).toBeNull()
  })

  it("takes raised points' and Disputed notes' keys from flow's items, never numbering them itself", () => {
    const keys = itemKeys(members)
    expect(parseRaise(sec(members, 'raise')).map((p) => keys.raise(p))).toEqual(['raise:1', 'raise:2', 'raise:3'])
    const notes = disputedClaims(sec(members, 'flows'))
    expect(notes.map((n) => keys.disputed(n))).toEqual(['disputed:flows:1'])
    // flow's numbering wins: an item listed under another number keeps it.
    const w = { ...members, items: [{ key: 'raise:7', kind: 'raise' as const, part: 'raise', id: '7', title: 'x', quote: parseRaise(sec(members, 'raise'))[1].md }] }
    expect(parseRaise(sec(members, 'raise')).map((p) => itemKeys(w).raise(p))).toEqual([null, 'raise:7', null])
  })

  it('has no keys for a walkthrough written before items, so the quote stands in', () => {
    const old = { ...members, items: null }
    expect(itemKeys(old).raise(parseRaise(sec(members, 'raise'))[0])).toBeNull()
    expect(itemKeys(old).disputed(disputedClaims(sec(members, 'flows'))[0])).toBeNull()
    expect(toWalkthrough({ overview: 'x' })!.items).toBeNull()
  })

  it("sums up a question's behaviours for its heading, and drops the ids text cites", () => {
    const c = (status: string, question: string | null = 'rules') => ({ id: null, text: 'x', question, scenarios: [], status }) as Parameters<typeof questionProof>[0][number]
    expect(proofLine(questionProof([c('proven'), c('proven')], 'rules'))).toBe('2 behaviours, all proven')
    expect(proofLine(questionProof([c('proven'), c('failed'), c('untested')], 'rules'))).toBe('3 behaviours, 1 proven')
    expect(proofLine(questionProof([c('planned')], 'rules'))).toBe('1 behaviour, not tested yet')
    expect(proofLine(questionProof([c('proven', null)], 'rules'))).toBeNull()
    expect(questionProof([c('proven', null)], 'behaves').items).toHaveLength(1)
    expect(displayMarkdown('- **T1:** Owners export; others get 403 (T4).\n  Ask: why?\n\n```\nT1\n```')).toBe('- Owners export; others get 403.\n  Ask: why?\n\n```\nT1\n```')
    expect(displayMarkdown('> It returns 0 now, `calc.js:2`. See `T1` (T2).')).toBe('> It returns 0 now, `calc.js:2`. See `T1`.')
  })

  it('says where a comment will sit', () => {
    expect(anchorWords({ file: 'src/x.ts', line: 42, exact: true, how: 'reference' })).toBe('Comment on src/x.ts:42')
    expect(anchorWords({ file: 'src/x.ts', line: 40, exact: false, how: 'agent' })).toBe('Comment on src/x.ts:40 (the nearest changed line)')
    expect(anchorWords({ file: null, line: null, exact: false, how: 'none' })).toBe('Comment on the PR as a whole')
  })
})

describe('what a real walkthrough says that a reviewer does not need', () => {
  it('drops the walkthrough talking about its own chapters, and nothing else', () => {
    expect(withoutPageTalk('It checks first. One chapter covers both pages, because the change is the same in each.')).toBe('It checks first.')
    expect(withoutPageTalk('- **Unchanged:** nothing.\n\nChapter 1 covers both pages.\n\n<details>x</details>')).toBe('- **Unchanged:** nothing.\n\n<details>x</details>')
    expect(withoutPageTalk('Chapters 1 and 2 explain the retry.')).toBe('')
    const kept = 'The chapter on retries is in the plan. A test covers both pages.\n\n```\nChapter 1 covers x.\n```'
    expect(withoutPageTalk(kept)).toBe(kept)
  })

  it('opens a short before-and-now table, not a diagram or a long one', () => {
    expect(isBeforeAfterTable('| Name entered | Message before | Message now |\n|---|---|---|\n| Empty | Name must be at least 1 character | Organization name is required |')).toBe(true)
    expect(isBeforeAfterTable('| Step | Who |\n|---|---|\n| a | b |')).toBe(false)
    expect(isBeforeAfterTable('```mermaid\nflowchart LR\n```\n\n| Before | Now |\n|---|---|\n| a | b |')).toBe(false)
    expect(isBeforeAfterTable(`| Before | Now |\n|---|---|\n${'| a | b |\n'.repeat(11)}`)).toBe(false)
  })

  it('reads a scenario\'s before shots on the base commit, only as paths', () => {
    const w = toWalkthrough({ ...json('behaviour/members-csv/walkthrough.json'), tests: [{ id: 'T1', screenshots: ['test-shots/T1-1-error.png'], before_screenshots: ['test-shots/T1-1-before-error.png', 3] }, { id: 'T2' }] })!
    expect(w.tests.map((t) => t.before_screenshots)).toEqual([['test-shots/T1-1-before-error.png'], []])
  })

  it('keeps the suites the test pass ran apart from its scenarios', () => {
    const t = (id: string, via: string, proves: string[] = []) => ({ id, via, proves })
    const { scenarios, checks } = splitChecks([t('T1', 'ui', ['A1']), t('X2', 'suite'), t('X3', 'suite', ['A2']), t('X4', 'api')])
    expect(scenarios.map((x) => x.id)).toEqual(['T1', 'X3', 'X4'])
    expect(checks.map((x) => x.id)).toEqual(['X2'])
  })
})

describe('what changed underneath', () => {
  const surface = surfaceOf(members.sections.find((x) => x.id === 'surface'))
  it('reads the database and the routes, each route beside its contract', () => {
    const u = underneathOf(members.sections.find((x) => x.id === 'underneath'), surface)!
    expect(u.schema.map((x) => [x.id, x.object, x.kind])).toEqual([['D1', 'table', 'new'], ['D2', 'index', 'new'], ['D3', 'constraint', 'new']])
    expect(u.migrations[0]).toMatchObject({ id: 'M1', reversible: true })
    expect(u.routes.map((r) => [r.id, r.method, r.path, r.kind, r.contract?.id])).toEqual([['P1', 'POST', '/api/members/export', 'new', 'C1'], ['P2', 'GET', '/api/exports/{id}', 'changed', 'C2']])
    expect(u.also[0]).toMatchObject({ area: 'jobs', name: 'members-export' })
    expect(underneathAnswer(u)).toBe('1 new table and 1 migration; 1 new route, 1 changed; 1 new job')
    expect(underneathDoubts(u, members.files)).toEqual([])
  })
  it('says nothing changed only when the diff agrees, and says when the part was never written', () => {
    const none = { id: 'underneath', title: '', md: '', check: null, json: { part: 'underneath', schema: [], migrations: [], routes: [], also: [] } }
    const u = underneathOf(none, surface)!
    expect(underneathAnswer(u)).toBe('Nothing underneath changes.')
    expect(underneathDoubts(u, ['web/Page.tsx'])).toEqual([])
    expect(underneathDoubts(u, members.files)).toEqual(['db/migrations/20261212_member_exports.sql', 'api/members/export.ts'])
    expect(underneathOf(undefined, surface)).toBeNull()
    expect(underneathAnswer(null)).toMatch(/^Not in this walkthrough yet/)
  })
})

describe('rows around the change, and why a behaviour is not proven', () => {
  const r = toRecord({
    behaviours: [
      { id: 'A1', statement: 'Signing up needs a name', status: 'built', origin: 'intended', kind: 'criterion', question: 'behaves', why_not: 'v2 could not be tested: the live v2 page sends you to /admin/signup', why_not_refs: ['test:T2'] },
      { id: 'FS1', statement: 'empty on Members page', status: 'built', origin: 'built', kind: 'states', question: 'feels', context: false },
      { id: 'FS6', statement: 'redirect on /login', status: 'built', origin: 'built', kind: 'states', question: 'feels', context: true }
    ],
    decisions: [],
    evidence: []
  })!
  it('leaves the rows around the change out of the count, and lists them apart', () => {
    expect(behaviourCount(r).behaviours).toBe(2)
    expect(contextOf(r).map((b) => b.id)).toEqual(['FS6'])
    const f = feelWithout(feelOf(members), new Set(['FS1']))
    expect(f.states.some((x) => x.id === 'FS1')).toBe(false)
    expect(f.waits).toEqual(feelOf(members).waits)
  })
  it('reads why_not as a line, with the evidence why_not_refs names', () => {
    expect(r.behaviours[0].whyNot).toEqual({ text: 'v2 could not be tested: the live v2 page sends you to /admin/signup', refs: ['test:T2'] })
    expect(toBehaviour({ id: 'A2', statement: 's', why_not: 'not tested yet', why_not_refs: [] })!.whyNot).toEqual({ text: 'not tested yet', refs: [] })
    expect(toBehaviour({ id: 'A3', statement: 's', why_not: null, why_not_refs: [] })!.whyNot).toBeUndefined()
  })
})

describe('the first screen (design.md section 18)', () => {
  it('says what the change is from the overview\'s In one line, else its Fix and Unchanged bullets, else the story', () => {
    const o = parseOverview('### In one line\n\n**Headline:** Both sign-up pages say the name is required.\n\n**Scope:** on v1 and v2; nothing else changes.\n\n### What this change does\n\n- **Problem:** an empty name read like a length rule.\n')
    expect([o.headline, o.scope]).toEqual(['Both sign-up pages say the name is required.', 'on v1 and v2; nothing else changes.'])
    expect(o.rest).not.toContain('In one line')
    const old = parseOverview('### What this change does\n\n- **Problem:** p.\n- **Fix:** both pages check the name first.\n- **Unchanged:** the server.\n')
    expect([old.headline, old.scope]).toEqual(['both pages check the name first.', 'Unchanged: the server.'])
    const m = behaviourModel(members)
    expect(m.headline).toBe('This change adds Export CSV to the Members page: the export runs in the background, and the admin gets an emailed link that works for 24 hours.')
     // From the story: its second sentence, with the first kept before it when it opens on a word pointing back.
    expect(storyNow('Averages of empty lists were NaN. Now they are 0.')).toBe('Averages of empty lists were NaN. Now they are 0.')
    expect(storyNow('Averages of empty lists were NaN. The function returns 0 for them.')).toBe('The function returns 0 for them.')
    expect(behaviourModel(onboarding).headline).toBe('New sign-ups were getting two long emails that asked for everything at once. This PR replaces them with three short emails, each asking for one thing, that stop once the person has done it.')
  })
  it('keeps one before/after table: the overview\'s, and a copy in How it works loses its table but keeps its words', () => {
    const proof = toWalkthrough(json('behaviour/proof/walkthrough.json'))!
    const m = behaviourModel(proof)
    expect(m.inputs).toMatch(/^\|/)
    expect(m.overview.rest).not.toContain('What each input gets')
    expect(m.flows!.subs.some((f) => isBeforeAfterTable(f.md))).toBe(false)
    expect(m.flows!.subs.some((f) => /Which message each name gets/.test(f.title))).toBe(true)
    expect(withoutFirstTable('Intro.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter.')).toBe('Intro.\n\nAfter.')
  })
  it('reads the approve strip: Database and API from What changed underneath, never the client surface', () => {
    const m = behaviourModel(members)
    const cells = approveCells({ behaviours: 10, proven: 5, failing: 0 }, m.underneath, m.overview.glance)
    expect(cells.map((c) => [c.id, c.text, c.tone])).toEqual([
      ['behaviours', '5 of 10 proven', 'needs'], ['database', '3 schema changes, 1 migration', 'needs'], ['api', '1 new route, 1 changed', 'needs'], ['risk', 'Low', 'neutral']
    ])
    const none = underneathOf({ id: 'underneath', title: '', md: '', check: null, json: { part: 'underneath', schema: [], routes: [] } }, null)
    expect(approveCells({ behaviours: 2, proven: 2, failing: 0 }, none, []).map((c) => c.text)).toEqual(['2 of 2 proven', 'None', 'None', 'Not checked'])
    // No underneath part: the glance's Database line, and the API is not guessed.
    expect(approveCells(null, null, m.overview.glance).slice(0, 3).map((c) => c.text)).toEqual(['None recorded', m.overview.glance.find((g) => g.label === 'Database')!.text.split(/[.;]/)[0].replace(/^./, (x) => x.toUpperCase()), 'Not checked'])
  })
  it('lists one row per behaviour the count counts: the plan\'s criteria, then the record\'s other standalone ones', () => {
    const r = toRecord({
      behaviours: [
        { id: 'A1', statement: 'Signing up needs a name', status: 'built', origin: 'intended', kind: 'criterion', question: 'behaves' },
        { id: 'R6', statement: 'The API still accepts no name', status: 'built', origin: 'built', kind: 'rules', question: 'rules' },
        { id: 'S1', statement: 'The sign-up page', status: 'built', origin: 'built', kind: 'screens', question: 'looks', shows: ['A1'] },
        { id: 'FS6', statement: 'redirect on /login', status: 'built', origin: 'built', kind: 'states', question: 'feels', context: true }
      ],
      decisions: [],
      evidence: []
    })!
    const plan = { answers: { behaves: null, looks: null, feels: null, rules: null }, criteria: [{ id: 'A1', text: 'Signing up needs a name', question: 'behaves' as const, scenarios: [], status: 'planned' as const }], scenarios: [], decisions: [], proven: true }
    const items = behaviourItems(withRecord(plan, r), r)
    expect(items.map((c) => [c.id, c.row ?? 'criterion'])).toEqual([['A1', 'criterion'], ['R6', 'rule']])
    expect(items.length).toBe(behaviourCount(r).behaviours)
    expect(behaviourItems(plan, null)).toEqual(plan.criteria)
  })

  it("lists a reference row's facets by its own id, never by a criterion that names it", () => {
    const r = toRecord({
      version: 1, task: 'proof', updated: null, summary: null,
      behaviours: [
        { id: 'A1', statement: 'Signing up needs a name', status: 'built', origin: 'intended', kind: 'criterion', question: 'behaves', refs: ['F1'] },
        { id: 'R6', statement: 'The API still accepts no name', status: 'built', origin: 'built', kind: 'rules', question: 'rules' },
        { id: 'U6', statement: 'Scripts calling the API', status: 'built', origin: 'built', kind: 'existing_users', question: 'behaves', shows: ['R6'] },
        { id: 'S1', statement: 'The sign-up page', status: 'built', origin: 'built', kind: 'screens', question: 'looks', shows: ['A1'] }
      ],
      decisions: [],
      evidence: []
    })!
    expect(rowFacets(r, { id: 'R6' }).map((f) => [f.ref.id, f.kind, f.ref.under])).toEqual([['U6', 'existing_users', 'R6']])
    expect(rowFacets(r, { id: 'F1' })).toEqual([])
    expect(rowFacets(r, { id: 'U6' })).toEqual([])
  })
})

// QA 2026-12-13: what needs a choice is on Decisions, worded as the choice; on a review, raising a point is a comment.
describe('the choices a walkthrough leaves', () => {
  it('words each risk to decide and each point worth raising as a choice with two answers', () => {
    const m = behaviourModel(members)
    const build = changeChoices(m, 'build')
    expect(build.length).toBe((m.risks?.decide?.length ?? 0) + m.raise.length)
    expect(build.length).toBeGreaterThan(0)
    for (const c of build) {
      expect(c.question.startsWith(c.kind === 'risk' ? 'Risk: ' : 'Raise: ')).toBe(true)
      expect(c.title).not.toMatch(/\*\*|`/)
    }
    const raise = build.find((c) => c.kind === 'raise')!
    expect(raise).toMatchObject({ id: 'raise:1', ask: 'Raise this?', options: ['Raise it', 'Drop it'] })
    const review = changeChoices(m, 'review').find((c) => c.kind === 'raise')!
    expect(review).toMatchObject({ ask: 'Comment on this?', options: ['Comment on it', 'Drop it'] })
    // The same question either way, so a choice made shows as made.
    expect(review.question).toBe(raise.question)
    // Each risk's choice is known by riskChoiceId, so Risks checked never lists again one the choices above ask.
    expect(build.filter((c) => c.kind === 'risk').map((c) => c.id)).toEqual((m.risks?.decide ?? []).map((r, i) => riskChoiceId(r, i)))
  })

  it('words a risk as accepting it, or fixing it first (commenting on it, on a review)', () => {
    const risk = { risk: '**Large orgs** time out', level: 'Medium', what: 'An export of 50,000 rows takes 40 s.', tone: 'needs' }
    const m = { risks: { decide: [risk] }, raise: [] } as unknown as Parameters<typeof changeChoices>[0]
    expect(changeChoices(m, 'build')).toEqual([expect.objectContaining({
      id: 'risk:1', ask: 'Accept this risk?', question: 'Risk: Large orgs time out', title: 'Large orgs time out',
      detail: 'An export of 50,000 rows takes 40 s.', options: ['Fix it first', 'Accept it'], stake: true
    })])
    expect(changeChoices(m, 'review')[0].options).toEqual(['Comment on it', 'Drop it'])
    expect(changeChoices({ risks: null, raise: [] } as unknown as Parameters<typeof changeChoices>[0], 'build')).toEqual([])
  })

  // Issue: an open item did not say enough to decide it without asking first.
  it('says when each choice matters and what each answer does, and keeps a point’s body apart from its question', () => {
    const w = json('behaviour/members-csv/walkthrough.json')
    const risk = w.sections.find((s: { id: string }) => s.id === 'risk')
    Object.assign(risk.data.decide[0], { when: 'The first export after release, for every **admin**.', if_fix: 'The link lasts an hour; a day more work.', if_accept: 'Anyone holding the link can download the list for a day.' })
    const raise = w.sections.find((s: { id: string }) => s.id === 'raise')
    raise.data = { part: 'raise', points: [
      { id: 'RP1', point: 'Changes what people rely on: the invoices export queues a second export, but this one refuses it', when: 'When an integrator runs both exports at once.', if_raise: 'The PR asks the author which way both should go.', if_drop: 'The two exports keep behaving differently.' },
      { id: 'RP2', point: 'Reaches outside the feature: the email goes to whoever asked' },
      { id: 'RP3', point: 'The link lasts 24 hours, not the 7 days invoices give.' }] }
    // Flow's keys for the points (walkthrough.json `items`), as bin/flow lists them from that block.
    for (const i of w.items) if (i.kind === 'raise') Object.assign(i, { key: `raise:RP${i.id}`, id: `RP${i.id}` })
    const choices = changeChoices(behaviourModel(toWalkthrough(w)!), 'build')
    expect(choices.find((c) => c.id === 'risk:RK1')).toMatchObject({
      when: 'The first export after release, for every admin.',
      outcomes: [{ option: 'Fix it first', then: 'The link lasts an hour; a day more work.' }, { option: 'Accept it', then: 'Anyone holding the link can download the list for a day.' }]
    })
    const point = choices.find((c) => c.id === 'raise:RP1')!
    expect(point).toMatchObject({
      // Titled by its claim, not its category; what happens and to whom, from the rest of the body; the question on a
      // line of its own.
      title: 'The invoices export queues a second export, but this one refuses it ("An export is already running")',
      detail: 'An integrator who wraps both sees two behaviours for one idea.', askLine: 'should both exports agree, and which way?',
      when: 'When an integrator runs both exports at once.',
      outcomes: [{ option: 'Raise it', then: 'The PR asks the author which way both should go.' }, { option: 'Drop it', then: 'The two exports keep behaving differently.' }]
    })
    // Only what the block says: a point with none of it, or a page from before, has no context.
    expect(choices.find((c) => c.id === 'raise:RP2')).toMatchObject({ when: null, outcomes: [] })
    expect(changeChoices(behaviourModel(members), 'build').find((c) => c.kind === 'risk')).toMatchObject({ when: null, outcomes: [] })
  })
})

describe('a walkthrough is modelled once', () => {
  it('gives the same walkthrough and model for the same read, and new ones for another read', () => {
    const raw = JSON.parse(readFileSync(join(__dirname, '..', '..', 'fixtures', 'behaviour', 'members-csv', 'walkthrough.json'), 'utf8'))
    const w = toWalkthrough(raw)!
    expect(toWalkthrough(raw)).toBe(w)
    expect(behaviourModel(w, null)).toBe(behaviourModel(w))
    const again = toWalkthrough(JSON.parse(JSON.stringify(raw)))!
    expect(again).not.toBe(w)
    expect(behaviourModel(again, null)).not.toBe(behaviourModel(w, null))
    expect(JSON.stringify(behaviourModel(again, null))).toBe(JSON.stringify(behaviourModel(w, null)))
  })
})
