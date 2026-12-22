// An API call a test made (an `exchange` of kind http, lib/flowhttp.py `shown`, or one the tester wrote down), read
// for showing it as a network panel does: one line by default (`POST /orders/42 → 201 Created · 84 ms`), and, opened,
// the request beside its response, each with its headers apart and its body pretty-printed (components/Exchange.tsx).
// The text is the engine's as it went and came back: this file only splits it, never rewrites what was sent or said.

/** One side of a call: its first line (the method and path, or the status line), its headers, and its body. */
export interface HttpSide {
  head: string
  headers: [string, string][]
  body: string
}

/** What a call's one line says: the method, the path, the status in words, and how long it took when known. */
export interface CallSummary {
  method: string | null
  path: string
  status: number | null
  words: string
  ms: number | null
}

const HEADER = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+):\s?(.*)$/

/**
 * A request or a response as text (its first line, then `Name: value` headers, a blank line and the body) split into
 * its parts. A first line that is no method and no status line (a body written down alone) is the body; a header block
 * that stops at a line that is not a header leaves the rest to the body.
 */
export function splitHttp(text: string, kind: 'request' | 'response'): HttpSide {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const first = lines[0] ?? ''
  const headed = kind === 'request' ? METHOD_LINE.test(first) : STATUS_LINE.test(first)
  if (!headed) return { head: '', headers: [], body: text.trim() }
  const headers: [string, string][] = []
  let i = 1
  for (; i < lines.length; i++) {
    const m = HEADER.exec(lines[i])
    if (!m) break
    headers.push([m[1], m[2]])
  }
  if (lines[i] === '') i++
  return { head: first.trim(), headers, body: lines.slice(i).join('\n').trim() }
}

const METHOD_LINE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S/
const STATUS_LINE = /^HTTP\/\S+\s+\d{3}\b/

/** The common statuses as words, for a call whose answer did not give its own reason. */
const REASONS: Record<number, string> = {
  200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 304: 'Not Modified',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict',
  410: 'Gone', 413: 'Content Too Large', 415: 'Unsupported Media Type', 422: 'Unprocessable Content', 429: 'Too Many Requests',
  500: 'Internal Server Error', 501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout'
}

/** A status as a panel says it: its number and its words ("201 Created"), the answer's own reason first. */
export function statusText(status: number | null, reason = ''): string {
  if (status === null) return ''
  const words = reason.trim() || REASONS[status] || ''
  return words ? `${status} ${words}` : String(status)
}

/** The tone a status is drawn in: a success, a refusal (4xx) or a failure (5xx). */
export const statusTone = (status: number | null): 'ready' | 'needs' | 'failed' | 'neutral' =>
  status === null ? 'neutral' : status < 400 ? 'ready' : status < 500 ? 'needs' : 'failed'

/** A call's one line: the method and path of the request, the status of its answer in words, and its time. An answer
 * that never came ("No answer: …") says so in place of a status. */
export function callSummary(x: { request: string; response: string; status?: number; ms?: number | null }): CallSummary {
  const req = splitHttp(x.request, 'request')
  const [method, ...rest] = req.head ? req.head.split(/\s+/) : [null]
  const path = req.head ? rest.join(' ') : x.request.split('\n')[0].trim()
  const line = x.response.split('\n')[0] ?? ''
  const status = x.status ?? (STATUS_LINE.test(line) ? Number(/\s(\d{3})\b/.exec(line)![1]) : null)
  const reason = STATUS_LINE.test(line) ? line.replace(/^HTTP\/\S+\s+\d{3}\s*/, '') : ''
  const words = status !== null ? statusText(status, reason) : /^No answer\b/.test(line) ? line : ''
  return { method: method ?? null, path, status, words, ms: typeof x.ms === 'number' ? x.ms : null }
}

/** How long a call took, as a panel says it: 84 ms, 1.2 s. */
export function callTime(ms: number | null): string {
  if (ms === null) return ''
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`
}

/** A body as it reads best: JSON indented (a one-line body written down included), anything else as it came. A body
 * that does not parse (one Flow cut, ending in "…") stays as it came. */
export function prettyBody(body: string): string {
  const t = body.trim()
  if (!/^[[{]/.test(t)) return body
  try {
    return JSON.stringify(JSON.parse(t), null, 2)
  } catch {
    return body
  }
}

/** The lines a long body shows before "Show all". */
export const BODY_LINES = 16

/** A body cut to its first `max` lines, and how many more it has; a body only a few lines longer shows whole, so
 * "Show all" never hides two lines. */
export function cutLines(text: string, max = BODY_LINES): { shown: string; more: number } {
  const lines = text.split('\n')
  if (lines.length <= max + 3) return { shown: text, more: 0 }
  return { shown: lines.slice(0, max).join('\n'), more: lines.length - max }
}
