import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  anchorWords,
  rowFacets,
  behaviourModel,
  changeChoices,
  riskChoiceId,
  itemKeys,
  rowItemKey,
  behaviourRef,
  checkRows,
  codeRef,
  comparison,
  contractParts,
  disputedClaims,
  flowsOf,
  fileDiff,
  freshness,
  groupByQuestion,
  groupDetails,
  intended,
  lineDiff,
  parseFlows,
  parseMd,
  parseRaise,
  parseRisks,
  parseSurface,
  planFromMarkdown,
  splitData,
  surfaceOf,
  toQuestion,
  toWalkthrough,
  withRecord,
  type Walkthrough,
  underneathAnswer,
  underneathDoubts,
  underneathOf
} from '../../src/shared/behaviour'
import { builtPartsOf } from '../../src/shared/builtread'
import { behaviourCount, cardRecord, ownChips, toBehaviour, toRecord } from '../../src/shared/record'
import type { TaskStatus } from '../../src/shared/types'

const fx = join(import.meta.dirname, '..', '..', 'fixtures')
const json = (p: string) => JSON.parse(readFileSync(join(fx, p), 'utf8'))
const members = toWalkthrough(json('behaviour/members-csv/walkthrough.json'))!
const onboarding = toWalkthrough(json('behaviour/review-onboarding-copy/walkthrough.json'))!
const standIn = toWalkthrough(json('review/task/walkthrough.json'))!
const sec = (w: Walkthrough, id: string) => w.sections.find((s) => s.id === id)!.md

describe('reading the walkthrough', () => {
  it('reads walkthrough.json', () => {
    expect(standIn.title).toBe('Fix average')
    expect(standIn.sections.map((s) => s.id)).toEqual(['surface', 'flows', 'risk', 'raise'])
    expect(standIn.tests[0].video).toBe('test-videos/T1.webm')
  })

  it('reads D2 structured blocks beside the Markdown', () => {
    expect(members.sections.find((s) => s.id === 'rules')!.json).toMatchObject({ part: 'rules' })
    expect(onboarding.sections.find((s) => s.id === 'surface')!.json).toBeNull()
  })
})

describe('Markdown', () => {
  it('folds Details blocks, nested as written', () => {
    const nodes = groupDetails(parseMd('Intro.\n\n<details>\n<summary>Details: the edges</summary>\n\n- one\n- two\n\n</details>\n\nAfter.').children)
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'details', 'paragraph'])
    expect(nodes[1]).toMatchObject({ type: 'details', summary: 'Details: the edges' })
  })
})

describe('what users and clients touch', () => {
  const s = parseSurface(sec(members, 'surface'))

  it('lists public contracts first, each with its kind', () => {
    expect(s.inventory!.map((r) => [r.kind, r.public])).toEqual([['new', true], ['changed', true], ['new', false], ['new', false]])
    expect(s.inventory![0].surface).toContain('POST /api/members/export')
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

  it("leaves the screens, the cases for existing users and the outputs to the Behaviour page, never How it's built", () => {
    expect(s.other).toEqual([])
    expect(Object.keys(s).sort()).toEqual(['contracts', 'intro', 'inventory', 'other'])
  })

  it('falls back to Markdown for a subsection that does not match its shape', () => {
    // The change is the Behaviour page's, never repeated as a part of How it's built.
    const led = parseSurface('### The change\n\n- **Was:** A shopper paged by date.\n  **Now:** They search.\n\n### Outputs\n\nNone.\n\n### Notes\n\nNone.')
    expect(led.other.map((o) => o.title)).toEqual(['Notes'])
    const odd = parseSurface('### Inventory\n\nNothing client-facing changes.\n\n### Screens\n\nNone.')
    expect(odd.inventory).toBeNull()
    expect(odd.other.map((o) => o.title)).toEqual(['Inventory'])
  })

  it('splits a contract at its markers and compares a Name-first table by rows', () => {
    expect(contractParts('GET /x\n// Response\n{}', 'http').map((p) => p.label)).toEqual([null, 'Response'])
    const c = comparison({ head: ['Name', 'Shape', 'Behavior'], rows: [['new', 'a', 'same'], ['old', 'b', 'same']] })!
    expect(c.items).toEqual(['new', 'old'])
    expect(c.aspects.map((a) => a.differs)).toEqual([true, false])
  })
})

describe('flows and the surface block', () => {
  it('lifts decisions and the rules an older walkthrough wrote there out of the flows', () => {
    const f = parseFlows(sec(members, 'flows'))
    expect(f.decisions!.map((d) => d.choice)).toHaveLength(3)
    expect(f.subs.map((s) => s.title)).toEqual(['1. An export, from the click to the file', '2. Where an export starts, before and after', 'Data'])
    expect(f.subs.some((s) => s.md.includes('stateDiagram-v2'))).toBe(false)
  })

  it('reads the D2 surface block', () => {
    const s = surfaceOf(members.sections.find((x) => x.id === 'surface'))!
    expect(s.inventory!.map((r) => r.surface)).toEqual(['POST /api/members/export', 'GET /api/exports/{id}', 'Members page, Export CSV button', 'Your member export is ready'])
    const [post, get] = s.contracts!
    expect(post).toMatchObject({ title: 'POST /api/members/export', kind: 'new', before: null })
    expect(post.errors.map((e) => e.status)).toEqual(['403', '409', '422'])
    expect(post.nearest!.differences).toHaveLength(3)
    expect(get.kind).toBe('changed')
    // Its Before keeps its request and its response apart, so the two sides show the same way and toggle in place.
    expect(get.beforeParts!.map((p) => p.label)).toEqual(get.parts.map((p) => p.label).filter((l) => l === 'Request' || l === 'Response'))
    expect(get.beforeParts!.find((p) => p.label === 'Response')!.code).toContain('"invoices"')
    expect(post.beforeParts).toBeUndefined()
    expect(lineDiff(get.before!, get.after!).after.filter((l) => l.added).map((l) => l.text.trim())).toEqual(['"id": "exp_8f2k",', '"kind": "members",', '"rows": 2400,', '"url": "https://files.acme.dev/exp_8f2k.csv",', '"expires_at": "2026-12-13T10:00:00Z"'])
  })

  it("takes the surface block's summary as its intro, with the notes its check left", () => {
    const block = { part: 'surface', summary: 'One new button on Orders.', inventory: [] }
    const at = (md: string) => surfaceOf({ id: 'surface', title: '', md, check: null, json: block })!.intro
    expect(at('')).toBe('One new button on Orders.')
    expect(at('**Disputed:** the button shows for viewers too.')).toBe('One new button on Orders.\n\n**Disputed:** the button shows for viewers too.')
    // A walkthrough from before wrote its own intro in the Markdown: that stays.
    expect(at('Orders gets a search box.\n\n### Inventory\n\n| a |\n|---|\n| b |')).toBe('Orders gets a search box.')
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
    expect(rows[0].id).toBe('surface')
    expect(rows.find((r) => r.id === 'G3')!.check).toBeNull()
    expect(rows.at(-1)!.id).toBe('G3')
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

  it('takes what is proven from the one count, so the rows and the record agree', () => {
    const rec = json('record/members-csv.json')
    const record = cardRecord({ ...status, record: rec } as TaskStatus)
    const plan = withRecord(intended(status, null), record)
    const { states } = behaviourCount(record)
    // A row reads proven only where the count calls its behaviour proven: every piece of evidence holds and is current.
    for (const c of plan.criteria) {
      const b = record.behaviours.find((x) => x.id === c.id)!
      expect([c.id, c.status === 'proven']).toEqual([c.id, states.get(b.id) === 'proven'])
    }
    // Before a test pass, built reads as planned; a criterion the record drops is not counted; no record changes nothing.
    const before = withRecord(intended({ ...status, test: undefined }, null), { behaviours: record.behaviours.map((b) => ({ ...b, status: b.id === 'A1' ? 'dropped' : 'built' })), evidence: [] })
    expect(before.proven).toBe(false)
    expect(before.criteria.map((c) => c.status)).toEqual(Array(7).fill('planned'))
    expect(withRecord(intended(status, null), null)).toEqual(intended(status, null))
  })

  it("nests a criterion's facets under it, and their chips never repeat its own (one behaviour per fact)", () => {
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

describe('a walkthrough written before 0.5.3, and one written after', () => {
  // members-csv is an older walkthrough: it still carries the overview, the story, the manual tests, its versions,
  // rules' permissions and states, and feel's waits. None of that is read any more, and none of it may break a read.
  const raw = json('behaviour/members-csv/walkthrough.json')

  it('reads an older walkthrough without tripping on what is no longer read', () => {
    expect(['overview', 'story', 'testing', 'versions'].every((k) => k in raw)).toBe(true)
    const rules = raw.sections.find((s: { id: string }) => s.id === 'rules')
    const feel = raw.sections.find((s: { id: string }) => s.id === 'feel')
    expect(Object.keys(rules.data ?? rules.json)).toEqual(expect.arrayContaining(['permissions', 'states']))
    expect(Object.keys(feel.data ?? feel.json)).toContain('waits')
    const w = toWalkthrough(raw)!
    expect(Object.keys(w)).not.toEqual(expect.arrayContaining(['overview']))
    expect(() => behaviourModel(w)).not.toThrow()
  })

  it("still gives How it's built the surface, the flows, what is underneath and the rules' inventory", () => {
    const m = behaviourModel(toWalkthrough(raw)!)
    expect(m.surface!.inventory!.map((r) => r.id)).toEqual(['I2', 'I3', 'I1', 'I4'])
    expect(m.surface!.contracts!.map((c) => c.id)).toEqual(['C1', 'C2'])
    expect(m.surface!.intro).toBeTruthy()
    expect(m.flows!.subs.slice(0, 2).map((f) => f.id)).toEqual(['J1', 'J2'])
    expect(m.flows!.subs[0].md).toContain('```mermaid')
    expect(m.underneath!.routes.map((r) => r.id)).toEqual(['P1', 'P2'])
    const built = builtPartsOf(m, null, 'review', null)
    expect(built.touched.inventory!.map((r) => r.id)).toEqual(['I2', 'I3', 'I1', 'I4'])
    expect(built.u).toBe(m.underneath)
    expect(m.raise).toHaveLength(3)
    expect(m.risks!.decide).toHaveLength(2)
  })

  it('reads a walkthrough with only blocks and the prose that stays', () => {
    const w = toWalkthrough({
      title: 'Search orders', generated: '2026-12-20 10:00',
      sections: [
        { id: 'surface', title: 'What users and clients touch', md: '', data: { part: 'surface', summary: 'A search box on Orders.', inventory: [{ id: 'I1', surface: 'Orders page, search box', what: 'new', why: 'find an order', who: 'shoppers' }], contracts: [] } },
        { id: 'flows', title: 'How the parts touch', md: '### 1. A search\n\n```mermaid\nflowchart LR\n  A --> B\n```\n', data: { part: 'flows', journeys: [{ id: 'J1', title: 'A search', statement: 'A shopper searches.' }], decisions: [] } },
        { id: 'rules', title: 'Rules', md: '', data: { part: 'rules', summary: 'One new limit', rules: [{ id: 'R1', type: 'limit', rule: 'At most 50 results' }] } },
        { id: 'underneath', title: 'Underneath', md: '', data: { part: 'underneath', summary: 'One new route', schema: [], migrations: [], routes: [{ id: 'P1', method: 'GET', path: '/api/orders', kind: 'changed' }], also: [] } },
        { id: 'feel', title: 'Feel', md: '', data: { part: 'feel', summary: 'Quick', states: [], copy: [] } },
        { id: 'risk', title: 'Risks', md: 'Nothing here can take the platform down.\n', data: null },
        { id: 'raise', title: 'Worth raising', md: '', data: null }
      ],
      chapters: [], tests: [], files: ['web/orders.ts']
    })!
    const m = behaviourModel(w)
    expect(m.surface!.intro).toBe('A search box on Orders.')
    expect(m.surface!.inventory!.map((r) => r.id)).toEqual(['I1'])
    expect(m.flows!.subs).toEqual([expect.objectContaining({ id: 'J1', title: '1. A search' })])
    expect(m.flows!.decisions).toBeNull()
    expect(m.underneath!.routes.map((r) => r.path)).toEqual(['/api/orders'])
    expect(m.raise).toEqual([])
    expect(checkRows(w).map((r) => r.id)).toEqual(['flows', 'risk'])
  })
})

describe('behaviour ids (design.md section 19)', () => {
  it("keeps D2's own ids for rules, contracts and screens", () => {
    const m = behaviourModel(members)
    expect(m.surface!.contracts!.map((c) => c.id)).toEqual(['C1', 'C2'])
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
    expect(m.surface!.contracts!.map((r) => r.id)).toEqual(['C1', 'C2'])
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
    expect(toWalkthrough({ sections: [] })!.items).toBeNull()
    // An overview alone was never a walkthrough the app reads now.
    expect(toWalkthrough({ overview: 'x' })).toBeNull()
  })

  it('says where a comment will sit', () => {
    expect(anchorWords({ file: 'src/x.ts', line: 42, exact: true, how: 'reference' })).toBe('Comment on src/x.ts:42')
    expect(anchorWords({ file: 'src/x.ts', line: 40, exact: false, how: 'agent' })).toBe('Comment on src/x.ts:40 (the nearest changed line)')
    expect(anchorWords({ file: null, line: null, exact: false, how: 'none' })).toBe('Comment on the PR as a whole')
  })
})

describe('what a real walkthrough says that a reviewer does not need', () => {
  it('reads a scenario\'s before shots on the base commit, only as paths', () => {
    const w = toWalkthrough({ ...json('behaviour/members-csv/walkthrough.json'), tests: [{ id: 'T1', screenshots: ['test-shots/T1-1-error.png'], before_screenshots: ['test-shots/T1-1-before-error.png', 3] }, { id: 'T2' }] })!
    expect(w.tests.map((t) => t.before_screenshots)).toEqual([['test-shots/T1-1-before-error.png'], []])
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
  it('reads why_not as a line, with the evidence why_not_refs names', () => {
    expect(r.behaviours[0].whyNot).toEqual({ text: 'v2 could not be tested: the live v2 page sends you to /admin/signup', refs: ['test:T2'] })
    expect(toBehaviour({ id: 'A2', statement: 's', why_not: 'not tested yet', why_not_refs: [] })!.whyNot).toEqual({ text: 'not tested yet', refs: [] })
    expect(toBehaviour({ id: 'A3', statement: 's', why_not: null, why_not_refs: [] })!.whyNot).toBeUndefined()
  })
})

describe('the first screen (design.md section 18)', () => {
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
    expect(behaviourModel(w)).toBe(behaviourModel(w))
    const again = toWalkthrough(JSON.parse(JSON.stringify(raw)))!
    expect(again).not.toBe(w)
    expect(behaviourModel(again)).not.toBe(behaviourModel(w))
    expect(JSON.stringify(behaviourModel(again))).toBe(JSON.stringify(behaviourModel(w)))
  })
})
