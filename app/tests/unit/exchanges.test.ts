// What an API or command-line test sent and what came back (a scenario's `exchanges`, lib/flowscenarios.py), read
// tolerantly from the record's evidence, the test pass and the walkthrough.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveRecord, toEvidence, toExchanges, toRecord } from '../../src/shared/record'
import { toWalkthrough } from '../../src/shared/behaviour'
import type { TaskStatus } from '../../src/shared/types'

const fixture = (p: string) => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', p), 'utf8'))

describe('exchanges', () => {
  it('keeps the kind, request, response and a numeric status, and drops what has no request', () => {
    const out = toExchanges([
      { kind: 'http', request: 'GET /api/exports/exp_1', status: 200, response: 'HTTP/1.1 200 OK\n\n{}' },
      { kind: 'cli', request: 'npm run jobs:run', response: 'done', status: 0 },
      { kind: 'smtp', request: 'POST /x', status: '500', response: 42 },
      { request: '   ' }, { response: 'no request' }, 'text', null
    ])
    expect(out).toEqual([
      { kind: 'http', request: 'GET /api/exports/exp_1', status: 200, response: 'HTTP/1.1 200 OK\n\n{}' },
      { kind: 'cli', request: 'npm run jobs:run', response: 'done', status: 0 },
      // An unknown kind reads as HTTP; a status that is not a number, and a response that is not text, are left out.
      { kind: 'http', request: 'POST /x', response: '' }
    ])
  })

  it('keeps at most four, and none from what is not a list', () => {
    expect(toExchanges(Array.from({ length: 6 }, (_, i) => ({ request: `GET /${i}` })))).toHaveLength(4)
    expect(toExchanges(undefined)).toEqual([])
    expect(toExchanges({ request: 'GET /' })).toEqual([])
  })

  it('rides on a test\'s evidence, and is absent when there are none', () => {
    const e = toEvidence({ id: 'test:T5', kind: 'test', exchanges: [{ request: 'POST /api/members/export', status: 409, response: '{"error":"export_running"}' }] })
    expect(e?.exchanges).toEqual([{ kind: 'http', request: 'POST /api/members/export', status: 409, response: '{"error":"export_running"}' }])
    expect(toEvidence({ id: 'test:T1', kind: 'test', exchanges: 'nope' })).not.toHaveProperty('exchanges')
  })

  it('reads the demo build card\'s API test from its record and its walkthrough', () => {
    const rec = toRecord(fixture('record/members-csv.json'))!
    const t5 = rec.evidence.find((e) => e.id === 'test:T5')!
    expect(t5.exchanges?.map((x) => x.status)).toEqual([202, 409, 200])
    const w = toWalkthrough(fixture('behaviour/members-csv/walkthrough.json'))!
    expect(w.tests.find((t) => t.id === 'T5')?.exchanges?.[1].response).toContain('export_running')
    // A UI test has none.
    expect(w.tests.find((t) => t.id === 'T1')?.exchanges).toEqual([])
  })

  it('carries a test pass\'s exchanges into the record the app derives (a review with no record file)', () => {
    const status = fixture('behaviour/review-onboarding-copy/status.json') as TaskStatus
    const rec = deriveRecord({ ...status, test: { ...status.test!, status: 'done' } } as TaskStatus)
    const t2 = rec.evidence.find((e) => e.scenario === 'T2')!
    expect(t2.exchanges?.map((x) => x.kind)).toEqual(['http', 'cli', 'http', 'http'])
  })
})
