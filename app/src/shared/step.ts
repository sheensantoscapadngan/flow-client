// "Your step" (design.md section 19): a test scenario the test pass could not finish by itself (result `needs-you`),
// or one it could not run at all (`untestable`) that shows a behaviour: a test Flow couldn't run is never a dead end
// (2026-12-14: Flow either works through the problem or marks it as one that needs the person's own testing), so
// it is the person's to try, with Try again for Flow to have another go. Only one the person chose
// to leave untested (`by: "you"`) is not asked again.
// Users shouldn't have to do anything, so a step is never just handed over. Each one is told as
//   blocker  why Flow couldn't finish it, in one plain line ("Flow can't reach a real inbox to read the email.");
//   unblock  the one thing that removes that blocker so Flow takes over and runs the test again: Give Flow access to
//            Acme Cloud (what the pass said the real check needs, StepAsks: a sign-in the person does on this computer,
//            the names only they know, a secret); Let Flow do it (a step
//            Flow can do with its own copy of the app), Give Flow a test inbox (a stand-in), Give Flow a login (a key
//            the person pastes once); null when only the person can (a code from their phone, a security key, a
//            judgement);
//   manual   the last resort: what to do in plain words, the page to start at, what to check, and It worked / It
//            didn't (`flow test --mark`), with Walk me through it for help in the card's chat.
// A step Flow can do itself (a slot reset) is the person's to hand over (Let Flow do it): Flow never reruns a test by
// itself (design.md section 18).
import { plainReason } from './display'
import { cardSteps, openOf } from './open'
import { thisMachine } from './platform'
import { testRows, type TestRow } from './tests'
import type { Scenario, SelfSetup, StepAsks, StepGroupView, TaskStatus } from './types'

/** Why Flow couldn't finish the step. */
export type BlockerKind = 'signin' | 'details' | 'flow' | 'inbox' | 'login' | 'code' | 'device' | 'judge' | 'other'

export interface Blocker {
  kind: BlockerKind
  /** One plain line. */
  why: string
}

/** What removes the blocker so Flow does the step and runs the test again. */
export type Unblock =
  /** Flow can do it with its own copy of the app: it just runs it again (test --only). */
  | { kind: 'flow'; label: string }
  /** Flow may use a stand-in for what the step needed (an inbox, a third-party service). */
  | { kind: 'stand-in'; label: string }
  /** The person gives a key or login once, kept privately for this change. */
  | { kind: 'login'; label: string; placeholder: string }
  /** The real check needs what the pass named (StepAsks): a sign-in on this computer, a project, a secret. */
  | { kind: 'access'; label: string; asks: StepAsks }

export interface YourStep {
  id: string
  /** The behaviour the test shows (the scenario's name). */
  name: string
  /** What Flow wants to know, in a line: what the test expects to happen; null when the pass gave none. */
  want: string | null
  /** Flow ran the test and couldn't (`untestable`): the person tries it, gives Flow what it lacked, or Flow tries again. */
  tried: boolean
  /** The behaviours it shows. */
  proves: string[]
  blocker: Blocker
  unblock: Unblock | null
  /** What Flow did, in one line ("Flow checked the export is queued at once; it couldn't finish the rest."). */
  summary: string
  /** What to do, in plain words; null when the words were all machinery. */
  todo: string | null
  /** The page to start at, as a path in the app ("/admin/signup"); null when none is named. */
  start: string | null
  /** Whether the step is done in the app (in the browser pane beside the card). */
  inApp: boolean
  /** The checks still open: what the person checks. */
  open: string[]
  /** Behind Details: what Flow did and saw as the pass wrote it, the checks it settled, its media. */
  did: string | null
  saw: string | null
  done: { what: string; result: 'pass' | 'fail' }[]
  shots: string[]
  video: string | null
  /** When its result was seen (its `ran_at`), for its media's addresses (api.ts fileUrl). */
  seen: string | null
  /** Flow's own words for the step, unedited (for the chat, which can explain them). */
  note: string | null
  /** What stood in for the real thing where the test passed with it; null when nothing did. */
  standIn: string | null
  /** Flow setting it up by itself after its pass, while it does and after; null when it hasn't (shared/unblock.ts). */
  selfSetup: SelfSetup | null
}

type TestView = NonNullable<TaskStatus['test']>

/**
 * Whether a test Flow ran and couldn't (`untestable`) is the person's to try: it shows a behaviour, it ran on this
 * code, and the person did not choose to leave it untested (`by: "you"`).
 */
export function triedForYou(r: TestRow): boolean {
  return r.result === 'untestable' && r.by !== 'you' && r.fresh && r.proves.length > 0
}

/**
 * The scenarios waiting on the person, as steps: the stop's ones (`scenarios`), else every `needs-you` row; and every
 * test Flow couldn't run that is the person's to try (triedForYou), whether or not an older engine's stop lists it.
 */
export function yourSteps(test: TestView | null | undefined, waiting?: string[] | null): YourStep[] {
  const raw = new Map((test?.scenarios ?? []).map((s) => [s.id, s]))
  const listed = (id: string) => !waiting?.length || waiting.includes(id)
  return testRows(test)
    .filter((r) => (r.result === 'needs-you' ? listed(r.id) : r.result === 'untestable' && r.by !== 'you' && (Boolean(waiting?.includes(r.id)) || triedForYou(r))))
    .map((r) => toStep(r, raw.get(r.id)))
}

/**
 * The steps folded by what blocks them, one ask per blocker (design.md section 19, Your step): the engine's groups
 * (status `test.steps`, lib/flowcarry.py step_groups: the same login, the same inbox), each in the order of its first
 * step. A step no group names, or every step on an engine that sends none, is a group of its own.
 */
export function stepGroups(steps: YourStep[], groups: StepGroupView[] | null | undefined): YourStep[][] {
  const groupOf = new Map<string, number>()
  ;(groups ?? []).forEach((g, i) => g.scenarios.forEach((id) => groupOf.set(id, i)))
  const out: YourStep[][] = []
  const at = new Map<number, YourStep[]>()
  for (const st of steps) {
    const g = groupOf.get(st.id)
    const have = g === undefined ? undefined : at.get(g)
    if (have) have.push(st)
    else {
      const fresh = [st]
      out.push(fresh)
      if (g !== undefined) at.set(g, fresh)
    }
  }
  return out
}

function toStep(r: TestRow, sc: Scenario | undefined): YourStep {
  const note = r.why
  const tried = r.result === 'untestable'
  // A test Flow couldn't run says why it couldn't; what to do is what the test does, and where it starts.
  const how = r.steps.length ? r.steps.map((x, i) => (i ? lowerFirst(x.text) : x.text)).join('; ') : r.did
  const start = startPath(sc?.start) ?? (tried ? startPath(how) ?? startPath(note) : startPath(note) ?? startPath(r.did))
  const done = r.checks.filter((c) => c.result === 'pass' || c.result === 'fail').map((c) => ({ what: c.what, result: c.result as 'pass' | 'fail' }))
  const asks = asksOf(sc?.asks)
  const standIn = sc?.stand_in?.trim() || null
  const blocker = asks ? asksBlocker(asks) : tried ? triedBlocker(note, sc?.buildable) : blockerOf(note, sc?.buildable)
  return {
    id: r.id,
    name: r.name,
    want: sc?.expected?.trim() || null,
    tried,
    proves: r.proves,
    blocker,
    // A test Flow couldn't run is unblocked like any step when what stopped it was an inbox or a login (its blocker is
    // never Flow's own: Try again is Flow's other go).
    unblock: asks ? { kind: 'access', label: asks.service ? `Give Flow access to ${asks.service}` : 'Give Flow what it needs', asks } : unblockOf(blocker, note),
    summary: tried && !done.length ? 'Flow couldn’t run this test here.' : standIn ? standInSummary(standIn, done) : summaryOf(done),
    todo: tried ? plainTodo(how) : plainTodo(note),
    start,
    inApp: Boolean(start) || /\bui\b|browser/i.test(r.via ?? ''),
    open: r.checks.filter((c) => c.result !== 'pass' && c.result !== 'fail').map((c) => c.what),
    did: r.did,
    saw: sc?.actual || null,
    done,
    shots: r.shots,
    video: r.video,
    seen: r.ranAt,
    note,
    standIn,
    selfSetup: sc?.self_setup ?? null
  }
}

// ------------------------------------------------------------------------------------------------ the blocker

/** What the pass said the real check needs, read strictly; null when it named nothing the person can give. */
function asksOf(v: unknown): StepAsks | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  // One line each: the command is typed into a terminal, where a line break would run it.
  const word = (x: unknown) => (typeof x === 'string' && x.trim() ? x.replace(/\s+/g, ' ').trim() : undefined)
  const details = (Array.isArray(o.details) ? o.details : []).flatMap((d: Record<string, unknown> | null) => {
    const id = word(d?.id)
    const label = word(d?.label)
    return id && label ? [{ id, label, ...(word(d?.value) ? { value: word(d?.value) } : {}) }] : []
  })
  const [service, sign_in, secret] = [word(o.service), word(o.sign_in), word(o.secret)]
  return sign_in || secret || details.length ? { ...(service ? { service } : {}), ...(sign_in ? { sign_in } : {}), ...(secret ? { secret } : {}), details } : null
}

/** Why the real check waits, from what it needs (kept in step with lib/flowcarry.py step_blocker). */
function asksBlocker(a: StepAsks): Blocker {
  const where = a.service ?? 'the service it needs'
  if (a.sign_in) return { kind: 'signin', why: `Flow isn’t signed in to ${where}.` }
  if (a.secret) return { kind: 'login', why: `Flow needs a key or login for ${where}.` }
  return { kind: 'details', why: `Flow needs you to say what to use${a.service ? ` in ${a.service}` : ''}.` }
}

// What only a person can do: a real third-party sign-in, a code on their own phone, a physical device, a judgement.
const PERSON = /\b(phone|sms|text message|authenticator|2fa|two-factor|hardware|security key|yubikey|passkey|device|your own|their own|own (inbox|account|phone|email|login)|real (account|provider|inbox|email)|judge|decide|looks right to you)\b/i
// What Flow can do with its own stack: reset its slot, seed data, make accounts. Kept in step with
// lib/flowscenarios.py (SELF_STEP, PERSON_STEP), which decides that a step is one Flow can do.
const FLOW_CAN = /\bflow stack (reset|restart|up)\b|\breset (the|its|this|your) (slot|stack|data(base)?|instance)\b|\b(without|no|needs?|may not|not allowed to|can't|cannot) (a )?(slot )?reset\b|\bseed(ed)? (the )?(data|database)\b|\bcreate (an? |the |another )?(account|user|organi[sz]ation|org|admin)\b/i

/** Whether the step is one Flow can do itself: it names something Flow's own stack does, and nothing only a person can. */
export function flowCanDo(note: string | null | undefined): boolean {
  return Boolean(note && FLOW_CAN.test(note) && !PERSON.test(note))
}

const CODE = /\b(phone|sms|text message|authenticator|2fa|two-factor|one-time (code|password)|otp|verification code)\b/i
const DEVICE = /\b(hardware|security key|yubikey|passkey|device)\b/i
const INBOX = /\b(inbox|e-?mail(s|ed)?|mailbox)\b/i
const LOGIN = /\b(sign(ed)?[ -]?in|log(ged)?[ -]?in|login|account|credentials?|api key|secret key|test key|token|password)\b/i
const JUDGE = /\b(judge|decide|looks? right|by eye|visual(ly)?|how it (looks|feels))\b/i

/** Why Flow couldn't finish the step, in one plain line. `buildable`: the pass said what was missing is something Flow can build
 * (a client, a stand-in, a script), so the note's own reason is the line, never a phone code, a device or a judgement
 * only the person has (2026-12-17: a client Flow lacked read as "a device only you have"). */
export function blockerOf(note: string | null | undefined, buildable?: boolean): Blocker {
  const text = note ?? ''
  if (flowCanDo(text)) return { kind: 'flow', why: 'Flow can do this step itself.' }
  if (!buildable && CODE.test(text)) return { kind: 'code', why: 'This needs a code from your phone.' }
  if (!buildable && DEVICE.test(text)) return { kind: 'device', why: 'This needs a security key or device only you have.' }
  if (INBOX.test(text)) return { kind: 'inbox', why: 'Flow can’t reach a real inbox to read the email.' }
  if (LOGIN.test(text)) {
    const where = serviceOf(text)
    return { kind: 'login', why: where ? `Flow has no login for ${where}.` : 'Flow has no login for this.' }
  }
  if (!buildable && JUDGE.test(text)) return { kind: 'judge', why: 'Only you can judge this.' }
  const first = sentences(text).find((x) => !MACHINERY.test(x))
  return { kind: 'other', why: plainReason(first) ?? 'Flow couldn’t finish this step by itself.' }
}

/** Why Flow couldn't run a test (`untestable`), in one plain line: what only the person has (a code, a device, an
 * inbox, a login, a judgement), else the note's own reason without its code and machinery (display.ts plainReason). */
export function triedBlocker(note: string | null | undefined, buildable?: boolean): Blocker {
  const b = blockerOf(note, buildable)
  if (b.kind !== 'flow' && b.kind !== 'other') return b
  return { kind: 'other', why: plainReason(note) ?? 'Flow had no way to run it here.' }
}

// Words that are never a service's name.
const NOT_A_NAME = /^(a|an|the|no|your|their|own|real|test|admin|user|this|that|its|his|her|my|new|another|any|one|only|which|it)$/i

/** The service a login is for: "Stripe's test mode" (login for X), "staging" (the staging account). */
function serviceOf(text: string): string | null {
  const forX = text.match(/\b(?:login|account|key|credentials|sign[- ]in|access)\s+(?:for|to|on)\s+(?:the\s+)?([A-Z][\w.-]*(?:['’]s)?(?:\s+(?:test mode|sandbox|staging))?)/)
  if (forX && !NOT_A_NAME.test(forX[1])) return forX[1]
  for (const m of text.matchAll(/\b(?:the\s+)?([A-Za-z][\w.-]*)\s+(?:account|login|sandbox|dashboard)\b/gi))
    if (!NOT_A_NAME.test(m[1])) return m[1]
  return null
}

/** What removes the blocker so Flow takes over. */
export function unblockOf(b: Blocker, note: string | null | undefined): Unblock | null {
  switch (b.kind) {
    case 'flow':
      return { kind: 'flow', label: 'Let Flow do it' }
    case 'inbox':
      return { kind: 'stand-in', label: 'Give Flow a test inbox' }
    case 'login': {
      const where = serviceOf(note ?? '')
      return { kind: 'login', label: where ? `Give Flow a ${where} login` : 'Give Flow a login', placeholder: where ? `A test key or login for ${where}` : 'A test key or login' }
    }
    default:
      return null
  }
}

// ------------------------------------------------------------------------------------------------ plain words

// The test pass's machinery, never shown to the person: its slot and passes, the commands it ran, requests it caught,
// flags it overrode, scenario ids.
const MACHINERY = /\b(slots?|pass(es)? \d|this pass|earlier pass|(first|second|last|previous) pass|flow (stack|test)|stack reset|POST|GET|PUT|PATCH|DELETE|abort(ed)?|captur(e|ed)|intercept(ed)?|overrid(e|den)|flag|playwright|headless|localStorage|route[sd]?|[THX]\d+)\b/i
// Sentences that only say why Flow couldn't (the blocker line says that).
const WHY = /\b(flow|it) (can['’]?t|cannot|couldn['’]?t|has no|had no|isn['’]?t able)\b|\bonly (you|the person|a person)\b|\bwhich flow\b/i

function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z“"(])/).map((x) => x.trim()).filter(Boolean)
}

const cap = (s: string) => s.replace(/^[a-z]/, (c) => c.toUpperCase())

/**
 * What to do, in plain words, from Flow's note: the sentences that say what to do, without the ones that only say why
 * Flow couldn't and without its machinery ("run flow stack reset on slot 1, then sign up at /admin/signup ..." becomes
 * "Sign up at /admin/signup ..."). Null when nothing plain is left.
 */
export function plainTodo(note: string | null | undefined): string | null {
  if (!note) return null
  const kept: string[] = []
  for (const s of sentences(note)) {
    if (WHY.test(s) && !/\b(then|and then)\b/i.test(s)) continue
    const body = s.replace(/^to (re)?run (it |this )?(for real|again)\s*[:,]\s*/i, '')
    // Clauses: "a, then b; check c" - each kept unless it is machinery.
    const parts = body.split(/(?:;\s*|,\s*(?:and\s+)?then\s+|\s+and then\s+)/i).map((p) => p.trim()).filter(Boolean)
    // A clause with machinery in it keeps what it joins with "and" that has none ("reset the slot (flow stack reset)
    // and sign up at /admin/signup" keeps "sign up at /admin/signup").
    const plain = parts.flatMap((p) => (MACHINERY.test(p) ? p.split(/,?\s+and\s+(?:then\s+)?/i).filter((x) => !MACHINERY.test(x)) : [p]))
    if (!plain.length) continue
    const joined = plain.map((p, i) => (i === 0 ? cap(p) : /^check\b/i.test(p) ? p : `then ${p}`)).join('; ')
      .replace(/;\s+then\s+/g, ', then ')
    kept.push(/[.!?]$/.test(joined) ? joined : `${joined}.`)
  }
  return kept.length ? kept.join(' ') : null
}

const lowerFirst = (s: string) => s.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())
const clause = (s: string) => lowerFirst(s.trim().replace(/[.\s]+$/, ''))

/** What Flow did on a test that passed only with a stand-in: what held, and against what. */
function standInSummary(name: string, done: { what: string; result: 'pass' | 'fail' }[]): string {
  const ok = done.filter((c) => c.result === 'pass').length
  return `${ok ? `${ok === 1 ? '1 check' : `${ok} checks`} passed` : 'It passed'} with a stand-in for ${name}; the real ${name} has not been tried.`
}

/** What Flow did, in one line: what it checked, and that it couldn't finish the rest. */
export function summaryOf(done: { what: string; result: 'pass' | 'fail' }[]): string {
  const ok = done.filter((c) => c.result === 'pass').map((c) => clause(c.what))
  const bad = done.filter((c) => c.result === 'fail').map((c) => clause(c.what))
  const list = (xs: string[]) => (xs.length <= 2 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)
  if (!ok.length && !bad.length) return 'Flow got partway and couldn’t finish the rest.'
  const parts = [ok.length ? `Flow checked ${list(ok)}` : null, bad.length ? `${ok.length ? 'found' : 'Flow found'} ${list(bad)} failing` : null].filter(Boolean)
  return `${parts.join(' and ')}; it couldn’t finish the rest.`
}

// ------------------------------------------------------------------------------------------------ where to start

// A path in the app: "/admin/signup", "/settings/members?tab=roles", never "/api/..." (a request, not a page) and
// never part of a file path or a URL already matched.
const PATH = /(?:^|[\s"'“(`])(\/(?!api\/)[A-Za-z0-9][\w\-./]*(?:\?[\w\-=&%.]*)?(?:#[\w\-]*)?)/g
const URL_RE = /\bhttps?:\/\/[^\s"'”)`]+/g
// Words that send the person to a page: "sign up at /admin/signup", "open /members", "go to", "start at", "visit".
const GO = /\b(?:sign(?:s|ed)?[ -]?(?:up|in)|log(?:s|ged)?[ -]?in|open(?:s|ed)?|go(?:es)?|head|navigate|browse|start(?:s|ed)?|begin|visit(?:s|ed)?|from)(?:\s+(?:to|at|on|in|from))?(?:\s+(?:the\s+)?page)?\s*$/i
// Words that say where something ended, not where to start: "landed on /admin/setup", "redirects to /home".
const ENDED = /\b(?:land(?:s|ed|ing)?|redirect(?:s|ed|ing)?|end(?:s|ed)?(?:\s+up)?|arriv(?:es|ed|ing)|took (?:it|them|you)|sent (?:it|them|you)|was taken)(?:\s+(?:to|on|at|in))?(?:\s+(?:the\s+)?page)?\s*$/i

/**
 * The page a step starts at, as a path in the app: a given `start`; else the page the words send the person to ("sign
 * up at /admin/signup"); else the first page they name, never one only named as where something ended ("landed on
 * /admin/setup", which an earlier pass in the same note can mention before the step does).
 */
export function startPath(text: string | null | undefined): string | null {
  if (!text) return null
  const found: { at: number; path: string }[] = []
  for (const url of text.matchAll(URL_RE)) {
    try {
      const u = new URL(url[0].replace(/[.,;:]+$/, ''))
      if (!u.pathname.startsWith('/api/')) found.push({ at: url.index, path: `${u.pathname}${u.search}${u.hash}` })
    } catch {
      // Not a URL after all.
    }
  }
  // Paths outside the URLs already found.
  const inUrl = (i: number) => [...text.matchAll(URL_RE)].some((u) => i >= u.index && i < u.index + u[0].length)
  for (const m of text.matchAll(PATH)) {
    const at = m.index + m[0].indexOf(m[1])
    if (!inUrl(at)) found.push({ at, path: m[1].replace(/[.,;:]+$/, '') })
  }
  found.sort((a, b) => a.at - b.at)
  const before = (at: number) => text.slice(Math.max(0, at - 40), at)
  const starts = found.filter((f) => !ENDED.test(before(f.at)))
  return (starts.find((f) => GO.test(before(f.at))) ?? starts[0])?.path ?? null
}

/**
 * A start path split for one line that keeps both ends: `tail` is its last part with the query ("/invitations?tab=
 * pending"), at most `keep` characters, and `head` the rest, which the line cuts in the middle with an ellipsis when
 * the whole path does not fit ("/acme/settings/wo…/invitations?tab=pending"). A short path is all tail. The line cuts
 * with CSS, so it fits any width without measuring (the pane's address bar measures, and uses browser.ts fitPath,
 * which drops the query first: a step's query often names what to check, so here it stays).
 */
export function pathEnds(path: string, keep = 36): { head: string; tail: string } {
  const q = path.search(/[?#]/)
  const slash = path.lastIndexOf('/', (q < 0 ? path.length : q) - 1)
  const cut = Math.max(slash, 0, path.length - keep)
  return { head: path.slice(0, cut), tail: path.slice(cut) }
}

// ------------------------------------------------------------------------------------------------ what the person sends

/** It worked or It didn't, on a step: what the person saw is optional (POST /api/tasks/<id>/scenarios/<id>/mark). */
export interface StepMark {
  /** It worked, it didn't, or it can't be proven right now (left untested as the person's choice). */
  result: 'pass' | 'fail' | 'skip'
  saw?: string
}

/** What removes a step's blocker (POST /api/tasks/<id>/scenarios/<id>/unblock): Flow then runs the test again. */
export interface StepUnblock {
  kind: 'stand-in' | 'login' | 'sign-in' | 'details'
  /** The key or login, for `login`, or one given with a sign-in: kept privately for this change, never shown again. */
  value?: string
  /** What it asked the person to name, by id (StepAsks `details`; `use` where it named nothing): never a secret. */
  details?: Record<string, string>
  /** The other scenarios the same blocker holds up (one ask per blocker): unblocked alike, run again in the same pass. */
  scenarios?: string[]
}

/**
 * What giving Flow access sends: the person's sign-in on the card's computer when the check uses one, else the secret, else
 * the names alone; each with what goes beside it. Null while something it asks for is still empty.
 */
export function accessOf(a: StepAsks, values: Record<string, string>, secret: string): Pick<StepUnblock, 'kind' | 'value' | 'details'> | null {
  const details = Object.fromEntries(a.details.map((d) => [d.id, (values[d.id] ?? '').trim()]))
  const value = a.secret ? secret.trim() : ''
  if (Object.values(details).some((v) => !v) || (a.secret && !value)) return null
  return { kind: a.sign_in ? 'sign-in' : a.secret ? 'login' : 'details', ...(value ? { value } : {}), ...(a.details.length ? { details } : {}) }
}

/** The computer a sign-in has to be done on, as the person names it: the card's machine, or the one in front of them. */
export const signInWhere = (machine: string | null): string => machine ?? thisMachine

/** Walk me through it: what goes in the chat's composer, for the person to send. */
export function stepMessage(step: YourStep): string {
  const parts = [`Walk me through the test “${step.name}”.`, step.blocker.why]
  if (step.todo) parts.push(step.tried ? `The test: ${step.todo}` : `What's left: ${step.todo}`)
  if (step.open.length) parts.push(`Then I check: ${step.open.join('; ')}.`)
  parts.push('Tell me what to do one step at a time, and what to look for.')
  return parts.join(' ')
}

/**
 * The tests waiting on the person's step now: the engine's one list says which (shared/open.ts cardNeeds), the same the
 * Next panel's sentence and the tab counts read, so Your step never disagrees with them (#84), then every test Flow
 * couldn't run that is theirs to try. An older engine's: its stop, less the tests a run going on tests again.
 */
export function stepsOf(s: Pick<TaskStatus, 'open' | 'needs_you' | 'test'> | null | undefined): YourStep[] {
  if (!s) return []
  const open = openOf(s)
  const stop = s.needs_you?.find((n) => n.code === 'test_needs_you')
  const run = s.test?.running ?? null
  const ids = open ? cardSteps(open) : null
  const listed = ids ? (ids.length ? yourSteps(s.test, ids) : []) : stop ? yourSteps(s.test, stop.scenarios) : []
  const tried = yourSteps(s.test, null).filter((x) => x.tried && !listed.some((l) => l.id === x.id))
  return [...listed, ...tried].filter((x) => open || !run || (run.only !== null && !run.only.includes(x.id)))
}
