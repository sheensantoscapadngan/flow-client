// What a card's mocks received (GET /api/tasks/<id>/app/mocks, lib/flowmocks.py): the emails, AWS calls, Kubernetes
// objects, sign-in calls and HTTP requests the app sent while it ran, in plain words for the browser pane's "What the
// app sent", and the line each one records as evidence.

export interface MockItem {
  [key: string]: unknown
}

export interface MockReport {
  repo: string | null
  name: string
  recipe: string
  url: string | null
  running: boolean
  received: MockItem[]
  count: number
  /** The mail catcher's inbox page: Mailpit's, or the repository's own MailHog's. */
  inbox: string | null
  error: string | null
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

export function toMocks(raw: unknown): MockReport[] {
  const list = (raw as { mocks?: unknown })?.mocks
  if (!Array.isArray(list)) return []
  return list.flatMap((m): MockReport[] => {
    if (!m || typeof m !== 'object' || typeof (m as MockReport).name !== 'string') return []
    const r = m as Record<string, unknown>
    const received = Array.isArray(r.received) ? r.received.filter((x): x is MockItem => Boolean(x) && typeof x === 'object') : []
    return [{
      repo: str(r.repo), name: r.name as string, recipe: str(r.recipe) ?? 'service', url: str(r.url), running: r.running !== false,
      received, count: typeof r.count === 'number' ? r.count : received.length, inbox: str(r.inbox) ?? (r.recipe === 'mailpit' ? str(r.url) : null),
      error: str(r.error)
    }]
  })
}

const KIND: Record<string, string> = { mailpit: 'Email', localstack: 'AWS', k3s: 'Kubernetes', oidc: 'Sign-in' }

type Kind = Pick<MockReport, 'name' | 'recipe'> & { inbox?: string | null }

/** A mail catcher: Mailpit, or the repository's own one (its MailHog), which has an inbox. */
const isMail = (m: Pick<Kind, 'recipe' | 'inbox'>): boolean => m.recipe === 'mailpit' || Boolean(m.inbox)

/** What the mock stands in for, as a person says it: "Email", "AWS", or the mock's own name in title case
 * ("payments" is "Payments", "billing-api" is "Billing API"). */
export function mockTitle(m: Kind): string {
  return isMail(m) ? 'Email' : KIND[m.recipe] ?? m.name.split(/[-_\s]+/).filter(Boolean)
    .map((w) => (/^(api|aws|sqs|sns|s3|id|url|oidc|sso|cdn|http)$/i.test(w) ? w.toUpperCase() : capital(w))).join(' ')
}

/** How many things a mock received, in its own words: "2 emails", "1 request". */
export function countText(m: Pick<MockReport, 'recipe' | 'count'> & { inbox?: string | null }): string {
  const noun = isMail(m) ? 'email' : m.recipe === 'localstack' ? 'call' : 'request'
  return `${m.count} ${noun}${m.count === 1 ? '' : 's'}`
}

export function isInbox(m: MockReport): boolean {
  return Boolean(m.inbox)
}

/** One thing the app sent, in two short lines: what it was, and the detail under it. `code` says which line is a
 * request or a name (shown in mono), not words. A request the mock can put in words leads with what happened
 * ("Created a subscription · Payments answered OK"), the request itself under it ("POST /v1/subscriptions · 201"). */
export function itemLine(m: Pick<MockReport, 'recipe' | 'name'>, it: MockItem): { title: string; detail: string; code?: 'title' | 'detail' } {
  const to = Array.isArray(it.to) ? (it.to as unknown[]).filter((x) => typeof x === 'string').join(', ') : ''
  if (m.recipe === 'mailpit' || 'subject' in it)
    return { title: str(it.subject) ?? '(no subject)', detail: [to && `To ${to}`, str(it.snippet)].filter(Boolean).join(' · ') }
  if ('kind' in it && 'name' in it)
    return { title: `${str(it.kind) ?? ''} ${str(it.name) ?? ''}`.trim(), detail: str(it.namespace) ? `In ${it.namespace}` : '', code: 'title' }
  if ('call' in it) return { title: `${capital(str(it.call) ?? 'call')}`, detail: str(it.url) ?? '' }
  const req = request(it)
  if (!req) return { title: str(it.line) ?? JSON.stringify(it).slice(0, 120), detail: '' }
  // The same call made back to back (a queue consumer polling) comes as one item with how many times.
  const times = typeof it.times === 'number' && it.times > 1 ? ` · ${it.times} times` : ''
  const said = happened(m, it)
  if (!said) return { title: req, detail: (typeof it.status === 'number' ? `Answered ${it.status}` : '') + times, code: 'title' }
  return { title: `${said.what} · ${said.answer}`, detail: (typeof it.status === 'number' ? `${req} · ${it.status}` : req) + times, code: 'detail' }
}

/** The request as sent: "POST /v1/subscriptions", "sqs SendMessage". */
function request(it: MockItem): string | null {
  if ('operation' in it) return `${str(it.service) ?? 'aws'} ${str(it.operation) ?? ''}`.trim()
  if ('method' in it || 'path' in it) {
    const q = str(it.query)
    return `${str(it.method) ?? 'GET'} ${str(it.path) ?? '/'}${q ? `?${q}` : ''}`
  }
  return null
}

// Verbs as the app's request said them, and as what happened: [base, past].
const OPERATION: Record<string, [string, string]> = {
  Send: ['send', 'Sent'], Create: ['create', 'Created'], Put: ['put', 'Put'], Delete: ['delete', 'Deleted'], Get: ['read', 'Read'],
  List: ['list', 'Listed'], Update: ['update', 'Updated'], Receive: ['receive', 'Received'], Publish: ['publish', 'Published'],
  Invoke: ['invoke', 'Invoked'], Start: ['start', 'Started'], Describe: ['look up', 'Looked up'], Upload: ['upload', 'Uploaded']
}
const METHOD: Record<string, { one?: [string, string]; many?: [string, string] }> = {
  POST: { many: ['create', 'Created'] }, GET: { one: ['look up', 'Looked up'], many: ['list', 'Listed'] },
  PUT: { one: ['update', 'Updated'] }, PATCH: { one: ['update', 'Updated'] }, DELETE: { one: ['delete', 'Deleted'] }
}

/** What happened, in words, when the request says it plainly: a REST call on a named collection ("POST
 * /v1/subscriptions": created a subscription) or an AWS operation ("SendMessage": sent a message); null otherwise. A
 * request the mock refused (400 and up) says the app tried. */
function happened(m: Pick<MockReport, 'recipe' | 'name'>, it: MockItem): { what: string; answer: string } | null {
  const code = typeof it.status === 'number' ? it.status : null
  const who = 'operation' in it ? (str(it.service)?.toUpperCase() ?? 'AWS') : mockTitle(m)
  const answer = code === null ? `${who} got it` : code < 300 ? `${who} answered OK` : `${who} answered ${code}`
  const say = ([base, past]: [string, string], thing: string) => (code !== null && code >= 400 ? `Tried to ${base} ${thing}` : `${past} ${thing}`)
  if ('operation' in it) {
    const words = (str(it.operation) ?? '').split(/(?=[A-Z])/)
    const verb = OPERATION[words[0]]
    if (!verb || words.length < 2) return null
    const thing = words.slice(1).join(' ').toLowerCase()
    return { what: say(verb, words[0] === 'List' || /s$/.test(thing) ? thing : `${article(thing)} ${thing}`), answer }
  }
  // The path's words, without versions and ids: "/v1/subscriptions/sub_42" is subscriptions, then one of them.
  const parts = (str(it.path) ?? '').split('?')[0].split('/').filter(Boolean)
  const id = (p: string) => /\d/.test(p) || /^:|^\{/.test(p)
  const last = parts[parts.length - 1]
  const one = last !== undefined && id(last) && !/^v\d+$/.test(last)
  const named = parts.filter((p) => !id(p) && p !== 'api')
  const noun = named[named.length - 1]
  // A collection's name is a plural word, and it is the last thing in the path but the id.
  if (!noun || !/^[a-z][a-z_-]*[a-z]s$/i.test(noun) || /(ss|us|is)$/i.test(noun) || parts.lastIndexOf(noun) < parts.length - (one ? 2 : 1)) return null
  const verb = METHOD[str(it.method)?.toUpperCase() ?? 'GET']?.[one ? 'one' : 'many']
  if (!verb) return null
  const many = noun.replace(/[-_]/g, ' ').toLowerCase()
  const single = singular(many)
  return { what: say(verb, one ? `${article(single)} ${single}` : verb[0] === 'list' ? many : `${article(single)} ${single}`), answer }
}

function singular(w: string): string {
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y'
  if (/(ss|ch|sh|x)es$/.test(w)) return w.slice(0, -2)
  return w.replace(/s$/, '')
}

function article(w: string): string {
  return /^[aeio]/.test(w) || /^u(?!s)/.test(w) ? 'an' : 'a'
}

function capital(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** The sentence "Add as evidence" starts with, saying what the pane's line says; the person can change it before
 * recording. The request stays in it, so the record's search finds it. */
export function observedText(m: Pick<MockReport, 'recipe' | 'name'>, it: MockItem): string {
  const { title, detail } = itemLine(m, it)
  const to = Array.isArray(it.to) ? (it.to as unknown[]).filter((x) => typeof x === 'string').join(', ') : ''
  if (m.recipe === 'mailpit' || 'subject' in it) return `It sent an email${to ? ` to ${to}` : ''}: "${title}".`
  const said = happened(m, it)
  const req = request(it)
  if (said && req) {
    const code = typeof it.status === 'number' ? it.status : null
    return `It ${said.what.charAt(0).toLowerCase()}${said.what.slice(1)} (${req}), and ${said.answer}${code !== null && code < 300 ? ` (${code})` : ''}.`
  }
  if ('operation' in it) return `It called ${request(it)} on AWS${typeof it.status === 'number' ? `, which answered ${it.status}` : ''}.`
  if ('kind' in it && 'name' in it) return `It created ${title} in Kubernetes${detail ? ` (${detail.toLowerCase()})` : ''}.`
  if ('call' in it) return `It made a ${(str(it.call) ?? 'sign-in').toLowerCase()} call to the sign-in provider.`
  if ('method' in it || 'path' in it)
    return `It sent ${request(it)} to ${mockTitle(m)}${typeof it.status === 'number' ? `, which answered ${it.status}` : ''}.`
  return `${m.name} received: ${title}`
}

/** An email's own page (Mailpit's `view`), the screenshot its evidence keeps. */
export function itemPage(it: MockItem): string | null {
  return str(it.view)
}

/** A stable key for an item within its mock. */
export function itemKey(it: MockItem, i: number): string {
  return str(it.id) ?? `${i}`
}
