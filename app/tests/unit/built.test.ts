// How it's built (src/shared/built.ts): the choices made while building, each once, in words that say what each part is.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { flowsOf, pathsIn, repoRef, toWalkthrough } from '../../src/shared/behaviour'
import { aboutCode, buildBegun, buildChoices, deviationsOf, docWriting, howItWorksPending, precedentOf, rather } from '../../src/shared/built'
import type { TaskStatus } from '../../src/shared/types'
import { toRecord } from '../../src/shared/record'

const fx = join(import.meta.dirname, '..', '..', 'fixtures')
const json = (p: string) => JSON.parse(readFileSync(join(fx, p), 'utf8'))
const rowsOf = (p: string) => flowsOf(toWalkthrough(json(p))!.sections.find((x) => x.id === 'flows'))!.decisions

describe('the choices made while building', () => {
  it('lists the proof card\'s choices about code once, in the walkthrough\'s words, and leaves the one about behaviour to Decisions', () => {
    const record = toRecord(json('record/proof.json'))!
    const choices = buildChoices(rowsOf('behaviour/proof/walkthrough.json'), record)
    // DC1 is folded into plan:Q1, which the person answered about what users see: Decisions keeps it.
    expect(choices.map((c) => [c.id, c.ref])).toEqual([
      ['plan:Q2', 'DC2'], ['walkthrough:DC3', 'DC3'], ['walkthrough:DC4', 'DC4'], ['walkthrough:DC5', 'DC5']
    ])
    // As many as the record files as about code, so the Decisions tab's line and this tab agree.
    expect(choices.length).toBe(record.decisions.filter((d) => !d.superseded_by && aboutCode(d)).length)
    expect(choices[0]).toMatchObject({ choice: 'Define the schema inline in each page', instead: 'a new shared organization-name schema',
      precedent: { kind: 'same', text: 'Same as: The account step also defines its own required messages' } })
    expect(choices[3].precedent).toEqual({ kind: 'same', text: 'Follows: Repo rule for frontend changes' })
    expect(choices.every((c) => c.decision)).toBe(true)
    // The first test reads the proof card's walkthrough and record: slow on a busy machine.
  }, 30000)

  it('without a record, every walkthrough choice; with the record holding one about behaviour, the rest', () => {
    const rows = rowsOf('behaviour/members-csv/walkthrough.json')
    expect(buildChoices(rows, null).map((c) => c.id)).toEqual(['DC1', 'DC2', 'DC3'])
    // The members export's record holds DC1 as a decision about behaviour.
    const choices = buildChoices(rows, toRecord(json('record/members-csv.json')))
    expect(choices.map((c) => c.id)).toEqual(['DC2', 'DC3'])
    expect(choices.map((c) => c.precedent?.text)).toEqual(['Unlike existing code: invoices queue a second one', 'New: nothing in the code does this yet'])
    expect(choices.every((c) => c.decision === null)).toBe(true)
  })

  it('takes a record decision about code the walkthrough did not write, with the option not taken', () => {
    const record = toRecord({ decisions: [
      { id: 'plan:Q7', question: 'Where should the retry count live?', options: ['in the job settings', 'a constant in the worker'], chosen: 'in the job settings', why: 'Operators tune it', kind: 'build', source: 'plan' },
      { id: 'plan:Q8', question: 'Same words?', options: ['inline in each page; it is two lines', 'inline in each of the two pages.'], chosen: 'inline in each of the two pages.', why: '', kind: 'build', source: 'plan' },
      { id: 'plan:Q9', question: 'How long?', options: ['24 hours'], chosen: '24 hours', why: '', source: 'plan' }
    ], behaviours: [], evidence: [] })!
    const choices = buildChoices(null, record)
    expect(choices.map((c) => c.id).sort()).toEqual(['plan:Q7', 'plan:Q8'])
    const q7 = choices.find((c) => c.id === 'plan:Q7')!
    expect(q7).toMatchObject({ choice: 'In the job settings', instead: 'a constant in the worker', why: 'Operators tune it', precedent: null })
    // The other option is the same choice in other words: nothing to say it was weighed against.
    expect(choices.find((c) => c.id === 'plan:Q8')!.instead).toBeNull()
  })
})

describe('where the build left the plan', () => {
  it('is its own row, never a choice listed a second time', () => {
    const record = toRecord({ behaviours: [], evidence: [], decisions: [
      { id: 'deviation:1', question: 'The count is kept in the sessions table', options: [], chosen: 'deviated', why: 'It is already read.', kind: 'build', source: 'deviation' }] })
    expect(buildChoices(null, record)).toEqual([])
  })
})

describe('each part in words that say what it is', () => {
  it('reads what was weighed after "Rather than", lowercased unless it is a name', () => {
    expect(rather('Chaining a not-empty check onto the shared rules')).toBe('chaining a not-empty check onto the shared rules')
    expect(rather('A new shared organization-name schema')).toBe('a new shared organization-name schema')
    expect(rather('v1 only')).toBe('v1 only')
    expect(rather('Audit Log hook names')).toBe('Audit Log hook names')
    expect(rather('API keys only')).toBe('API keys only')
    expect(rather('  ')).toBeNull()
  })

  it('says the existing code a choice copies, or that it is new', () => {
    expect(precedentOf('the invoices export')).toEqual({ kind: 'same', text: 'Same as: the invoices export' })
    expect(precedentOf('**new pattern**')).toEqual({ kind: 'new', text: 'New: nothing in the code does this yet' })
    expect(precedentOf('**exception to the pattern**: invoices queue a second one')).toEqual({ kind: 'unlike', text: 'Unlike existing code: invoices queue a second one' })
    expect(precedentOf('New for organization names')).toEqual({ kind: 'new', text: 'New for organization names' })
    expect(precedentOf('Audit Log hook names use the same shape. **New for organization names**')!.text)
      .toBe('Same as: Audit Log hook names use the same shape. New for organization names')
    expect(precedentOf('')).toBeNull()
    expect(precedentOf('none')).toBeNull()
  })
})

describe('each choice in the code', () => {
  const proof = toWalkthrough(json('behaviour/proof/walkthrough.json'))!
  const v1 = 'web/src/pages/admin/SignUpPage/SignUpPage.tsx'

  it('carries where it is in the change and the existing code it copies, and a record-only choice carries none', () => {
    const choices = buildChoices(rowsOf('behaviour/proof/walkthrough.json'), toRecord(json('record/proof.json')))
    expect(choices[0]).toMatchObject({
      ref: 'DC2',
      code: [`${v1}:37-45`, 'web/src/pages/v2/auth/AdminSignUpPage/AdminSignUpPage.tsx:55-63'],
      precedentCode: ['web/src/pages/admin/SignUpPage/adminSignUpSchema.ts:6-15']
    })
    // A rule the repository keeps has nowhere to point.
    expect(choices[3]).toMatchObject({ ref: 'DC5', code: [], precedentCode: [] })
    const own = buildChoices(null, toRecord({ decisions: [{ id: 'plan:Q7', question: 'Where?', options: ['in the job settings'], chosen: 'in the job settings', why: '', kind: 'build', source: 'plan' }], behaviours: [], evidence: [] }))
    expect(own[0]).toMatchObject({ code: [], precedentCode: [] })
  })

  it('reads an older walkthrough\'s precedent for the code it names, and an empty precedent_code as nothing to point at', () => {
    const rows = (d: Record<string, unknown>) => flowsOf({ id: 'flows', title: 'How it works', md: '', json: { decisions: [{ choice: 'Re-queue with a delay', ...d }] } } as never)!.decisions!
    expect(rows({ precedent: 'as `src/jobs/renew.ts:41-52` does' })[0]).toMatchObject({ code: [], precedentCode: ['src/jobs/renew.ts:41-52'] })
    expect(rows({ precedent: 'as `src/jobs/renew.ts:41` does', precedent_code: [] })[0].precedentCode).toEqual([])
    expect(rows({ code: ['src/jobs/issue.ts:88-104', ''], precedent_code: ['src/jobs/renew.ts:41'] })[0]).toMatchObject({ code: ['src/jobs/issue.ts:88-104'], precedentCode: ['src/jobs/renew.ts:41'] })
  })

  it('finds the paths a line names in backticks, not routes, URLs or words', () => {
    expect(pathsIn('as `src/jobs/renew.ts:41` and `lib/a.py:3-9` do, and `.github/workflows/ci.yml`')).toEqual(['src/jobs/renew.ts:41', 'lib/a.py:3-9', '.github/workflows/ci.yml'])
    expect(pathsIn('`/api/v1/signup`, `https://github.com/acme/app`, `nameSchema`, `renew.ts:41`, src/plain.ts:1')).toEqual([])
  })

  it('opens a file of the change as the change has it, and any other path in the repository as written', () => {
    expect(repoRef('SignUpPage.tsx:37-45', proof)).toMatchObject({ repo: '', path: v1, line: 37, end: 45 })
    expect(repoRef('web/src/lib/schemas/index.ts:5-13', proof)).toMatchObject({ repo: '', path: 'web/src/lib/schemas/index.ts', line: 5, end: 13, github: null })
    expect(repoRef('web/src/lib/schemas/index.ts', proof)).toMatchObject({ line: null, end: null })
    // A file name alone that the change does not have, a route, or words: nowhere to open.
    expect(repoRef('index.ts:5', proof)).toBeNull()
    expect(repoRef('/api/v1/signup', proof)).toBeNull()
    expect(repoRef('the shared rules', proof)).toBeNull()
    // On GitHub too, when the walkthrough links there.
    expect(repoRef('src/jobs/renew.ts:41-52', { files: [], linkBase: 'https://github.com/acme/app/blob/abc/', linkBases: {} })!.github)
      .toBe('https://github.com/acme/app/blob/abc/src/jobs/renew.ts#L41-L52')
  })
})

// Issue #13: a build card has How it's built (how it works as built) like a review card, from the start of the build,
// saying when it will be written until it is, with what the build did differently from the plan beside it.
describe('how it works on a build card', () => {
  const snap = (n: string) => json(`status/${n}.json`) as TaskStatus

  it('shows the tab from the approved plan on, and not while planning', () => {
    expect(buildBegun(snap('1-planning-open-decision'))).toBe(false)
    expect(buildBegun(snap('2-plan-ready'))).toBe(false)
    for (const n of ['3-approved', '4-building', '5-needs-you', '6-ready-to-test', '7-finished']) expect(buildBegun(snap(n)), n).toBe(true)
  })

  it('says it comes once the code settles while building, that it is being written, or that Flow did not write it', () => {
    // Building: the run holds the card and the code is not written yet.
    expect(howItWorksPending(snap('4-building'))).toBe('building')
    // Approved, nothing running yet: still to be built.
    expect(howItWorksPending(snap('3-approved'))).toBe('building')
    // The code is built but the run goes on (the reviews, their fixes, the test pass): it comes with the run.
    expect(howItWorksPending({ ...snap('6-ready-to-test'), running: [{ lock: 'run', command: 'run', pid: 1 }] })).toBe('building')
    expect(howItWorksPending({ ...snap('6-ready-to-test'), running: [{ lock: 'run', command: 'approve', pid: 1 }] })).toBe('building')
    // Being written: the run's walkthrough holds the doc lock, or `flow doc` runs.
    expect(howItWorksPending({ ...snap('6-ready-to-test'), running: [{ lock: 'run', command: 'run', pid: 1 }, { lock: 'doc', command: 'run', pid: 1 }] })).toBe('writing')
    expect(howItWorksPending({ ...snap('7-finished'), running: [{ lock: 'run', command: 'flow doc', pid: 2 }] })).toBe('writing')
    expect(howItWorksPending({ ...snap('7-finished'), stages: [...snap('7-finished').stages!, { name: 'doc', status: 'running' }] })).toBe('writing')
    // Built, and nothing is writing it: Flow did not write it (a run from a terminal, or one that stopped first).
    expect(howItWorksPending(snap('6-ready-to-test'))).toBe('unwritten')
    expect(howItWorksPending(snap('7-finished'))).toBe('unwritten')
    // A retest is not the run: it never writes how it works.
    expect(howItWorksPending({ ...snap('6-ready-to-test'), running: [{ lock: 'run', command: 'test', pid: 1 }] })).toBe('unwritten')
    expect(docWriting(snap('6-ready-to-test'))).toBe(false)
  })

  it('reads the build\'s changes from the plan, each with why, and skips empty ones', () => {
    expect(deviationsOf(snap('6-ready-to-test'))).toEqual([])
    expect(deviationsOf({})).toEqual([])
    const run = (deviations: { summary?: string; reason?: string }[]) => ({ run: { ...snap('6-ready-to-test').run!, deviations } })
    expect(deviationsOf(run([{ summary: ' Pages the job ', reason: 'memory' }, { summary: 'Signed links' }, { summary: '  ', reason: 'nothing' }])))
      .toEqual([{ summary: 'Pages the job', reason: 'memory' }, { summary: 'Signed links', reason: null }])
    // The demo's members-csv carries two (fixtures/behaviour/members-csv/status.json).
    expect(deviationsOf(json('behaviour/members-csv/status.json'))).toHaveLength(2)
  })
})
