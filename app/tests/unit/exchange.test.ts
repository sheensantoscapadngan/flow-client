// An API call shown as a network panel shows it (shared/exchange.ts): one line by default, and opened, the request
// beside its response, headers apart, bodies pretty-printed and long ones cut with Show all. Nothing is rewritten.
import { describe, expect, it } from 'vitest'
import { callSummary, callTime, cutLines, prettyBody, splitHttp, statusText, statusTone } from '../../src/shared/exchange'
import { toPage } from '../../src/shared/page'

const request = 'POST /orders/42/refunds\nContent-Type: application/json\nAuthorization: Bearer <hidden>\n\n{"amount":12.5,"reason":"damaged"}'
const response = 'HTTP/1.1 201 Created\nContent-Type: application/json\nLocation: /refunds/7\n\n{"id":7,"status":"pending"}'

describe('a call as one line', () => {
  it('says the method, the path, the status in words and the time', () => {
    expect(callSummary({ request, response, ms: 84 })).toEqual({ method: 'POST', path: '/orders/42/refunds', status: 201, words: '201 Created', ms: 84 })
    expect(callTime(84)).toBe('84 ms')
    expect(callTime(1234)).toBe('1.2 s')
    expect(callTime(12_400)).toBe('12 s')
    expect(callTime(null)).toBe('')
  })

  it('takes the status the test gave, with the words of the answer’s own reason or the common ones', () => {
    expect(callSummary({ request: 'GET /orders/42', response: 'HTTP/1.1 409 Already Running\n\n{}', status: 409 }).words).toBe('409 Already Running')
    expect(callSummary({ request: 'GET /orders/42', response: '{"error":"conflict"}', status: 409 }).words).toBe('409 Conflict')
    expect(statusText(299)).toBe('299')
    expect(statusText(null)).toBe('')
  })

  it('says an answer never came in place of a status', () => {
    const s = callSummary({ request: 'GET /orders/42', response: 'No answer: the connection was refused' })
    expect(s).toMatchObject({ status: null, words: 'No answer: the connection was refused' })
  })

  it('keeps a call written down without a method as its first line', () => {
    expect(callSummary({ request: 'the orders export, by hand', response: '' })).toMatchObject({ method: null, path: 'the orders export, by hand', words: '' })
  })

  it('draws a success, a refusal and a failure apart', () => {
    expect([201, 302, 404, 503, null].map(statusTone)).toEqual(['ready', 'ready', 'needs', 'failed', 'neutral'])
  })
})

describe('a call opened', () => {
  it('splits each side into its first line, its headers and its body', () => {
    expect(splitHttp(request, 'request')).toEqual({
      head: 'POST /orders/42/refunds',
      headers: [['Content-Type', 'application/json'], ['Authorization', 'Bearer <hidden>']],
      body: '{"amount":12.5,"reason":"damaged"}'
    })
    expect(splitHttp(response.replace(/\n/g, '\r\n'), 'response')).toMatchObject({ head: 'HTTP/1.1 201 Created', body: '{"id":7,"status":"pending"}' })
  })

  it('reads a body written down alone as the body, and a request without one as no body', () => {
    expect(splitHttp('{"id":7}', 'response')).toEqual({ head: '', headers: [], body: '{"id":7}' })
    expect(splitHttp('GET /orders/42\nAccept: application/json', 'request')).toEqual({ head: 'GET /orders/42', headers: [['Accept', 'application/json']], body: '' })
  })

  it('indents a JSON body, and leaves one that does not parse as it came', () => {
    expect(prettyBody('{"id":7,"lines":[1,2]}')).toBe('{\n  "id": 7,\n  "lines": [\n    1,\n    2\n  ]\n}')
    expect(prettyBody('{"id":7,"lines":[1,2…')).toBe('{"id":7,"lines":[1,2…')
    expect(prettyBody('id,total\n7,12.50')).toBe('id,total\n7,12.50')
  })

  it('cuts a long body to its first lines with how many more, and never hides only a few', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')
    expect(cutLines(lines(19), 16)).toEqual({ shown: lines(19), more: 0 })
    expect(cutLines(lines(30), 16)).toEqual({ shown: lines(16), more: 14 })
  })
})

describe('the time a call took, from the page', () => {
  it('reads the time Flow measured for a request it made, and nothing for one written down', () => {
    const frame = (http: unknown) => ({ kind: 'exchange', exchange: { kind: 'http', request, response, status: 201, ...(http ? { http } : {}) } })
    const page = toPage({
      v: 1, headline: null, counts: {}, action: null, broken: [], unseen: { items: [] }, unchanged: { items: [] }, detail: {}, working: [],
      observations: { 'T1/c1': { scenario: 'T1', case: 'c1', result: 'works', what: 'x', frames: [frame({ src: 'test-http/T1.json', status: 201, ms: 84, cut: false }), frame(null)] } }
    })
    const frames = page?.observations['T1/c1'].frames ?? []
    expect(frames.map((f) => f.exchange?.ms)).toEqual([84, undefined])
  })
})
