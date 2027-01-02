// The demo's chats (design.md section 37), as the engine keeps them: a card's extra chats (each a session
// `chat:<id>` whose lines live with the card's other transcripts), whether the card's own conversation shown as a chat
// (Plan, a review's own chat) is closed, and the chats about a repository before there is a card. Turns stream the way
// the stand-in agent streams: a look at the code, then the answer word by word. A repo chat keeps the list of changes
// the talk settled on (shared/chatchanges.ts), as the engine does: one once the talk lands on something ("let's build
// it", or by its third turn), several in the chats FLOW_APP_DEMO_CHANGES=1 adds, changed by what is said ("start 1 and
// 2", call 2 "…", drop 3, add "…"), and Build this makes each picked change's card through New change's own stand-in
// (fixtures.ts repoChatBuild).
import type { Attachment } from '../shared/chat'
import type { CardChat, ChatBranches, ChatBrief, ChatPr, ChatRepo, ChatRepoRequest, NewerCommits, PullLookup, RepoChat } from '../shared/chats'
import { chatLink, NEW_CHAT_TITLE, titleFrom, toNewer, toPullLookup } from '../shared/chats'
import { MAX_CHANGES, offeredAtTop, OLD_CHANGE, repoKey, type ChatChange, type ChatStart, type StartChange, type TopOffer } from '../shared/chatchanges'
import type { StreamLine } from '../shared/types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** From an answer that is there to the end of its turn (ms). */
const FINISHES_MS = 300
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const now = () => new Date().toISOString()

/** The card's own conversations shown as chats, by the app's id, with their sessions (lib/flowchats.py
 * CARD_CONVERSATIONS). */
const CONVERSATIONS: Record<'build' | 'review', Record<string, string>> = { build: { plan: 'plan' }, review: { review: 'discuss' } }

/** The fixture repository: acme/app, checked out at /fixture/repo (fixtures.ts repos()). */
const APP: ChatRepo = { name: 'app', repo: '/fixture/repo', github: 'acme/app', branch: null, pr: null }
const API: ChatRepo = { name: 'api', repo: null, github: 'acme/api', branch: null, pr: null }

/** FLOW_APP_DEMO_OLD_CHATS=1: the demo's engine is one from before chats read a chosen branch (no `branch` on a
 * chat's repositories, no GET /api/chats/branches), so the app offers no branch. */
const oldChats = () => process.env.FLOW_APP_DEMO_OLD_CHATS === '1'

/** FLOW_APP_DEMO_OLD_CHANGES=1: the demo's engine is one from before a chat kept a list of changes: one proposal,
 * one draft, one card per request, as shared/chatchanges.ts reads an older Flow. */
const oldChanges = () => process.env.FLOW_APP_DEMO_OLD_CHANGES === '1'

/**
 * What an e2e spec sets in the main process (`globalThis.__flowChatDemo`) to hold back or break a start, and where
 * the demo notes each request to start as it took it (`starts`), for the spec to read: no card made yet
 * (`holdCards`), planning not answering yet (`holdPlan`), planning failing once the card exists (`planFails`), a
 * repository no longer on this machine (`goneRepo`, its owner/name), a base branch that is gone (`goneBase`), a
 * request that never reaches Flow (`unreached`, the error it fails with), and a draft that cannot be written
 * (`draftFails`).
 */
export interface ChatDemoKnobs {
  holdCards?: boolean
  holdPlan?: boolean
  planFails?: boolean
  goneRepo?: string
  goneBase?: string
  unreached?: string
  draftFails?: boolean
  starts?: { chat: string; changes: { change: string; title: string; notes: string; repos: string[]; bases: Record<string, string | undefined> }[] }[]
}
export const chatDemo = (): ChatDemoKnobs => ((globalThis as { __flowChatDemo?: ChatDemoKnobs }).__flowChatDemo ??= {})

/** A repository as the demo's engine keeps it on a chat, from the app's request: /fixture/repo is acme/app. */
export function demoChatRepo(r: ChatRepoRequest): ChatRepo {
  const github = 'github' in r ? r.github : r.repo === '/fixture/repo' ? 'acme/app' : null
  const read = { branch: r.pr ? null : r.branch ?? null, pr: r.pr && github && !oldChats() ? unread(github, r.pr) : null }
  return 'repo' in r
    ? { name: r.repo.split('/').pop() || r.repo, repo: r.repo, github, ...read }
    : { name: r.github.split('/').pop() || r.github, repo: null, github: r.github, ...read }
}

/** A pull request before GitHub has said anything of it: its number and link. */
const unread = (github: string, number: number): ChatPr =>
  ({ number, url: `https://github.com/${github}/pull/${number}`, title: null, state: null, head: null, base: null, fork: false, headOwner: null, author: null, build: null })

/** The demo's pull requests, by number, in any of its repositories: open, from a fork, merged, closed, and one whose
 * author pushes after the first answer (58). acme/secret is one the person cannot see, acme/offline one GitHub cannot
 * be reached for, and any other number no pull request. */
const PULLS: Record<number, { title: string; state: ChatPr['state']; head: string; author: string; fork?: string; base?: string }> = {
  42: { title: 'Refund an order from its page', state: 'open', head: 'feature/refunds', author: 'devon' },
  57: { title: 'Show totals in the shopper’s own currency', state: 'open', head: 'currency-totals', author: 'sam', fork: 'sam' },
  29: { title: 'Keep a cart for 30 days', state: 'merged', head: 'feature/keep-cart', author: 'priya' },
  36: { title: 'Try a shorter checkout', state: 'closed', head: 'spike/short-checkout', author: 'devon' },
  58: { title: 'Retry a payment that timed out', state: 'draft', head: 'fix/payment-retry', author: 'priya' }
}

/** What GitHub says of a demo pull request, as GET /api/chats/pull answers. */
export function demoPull(text: string): PullLookup | null {
  if (oldChats()) return null
  const link = chatLink(text)
  const p = link?.pr ? PULLS[link.pr] : undefined
  const [owner, name] = (link?.repo ?? '').split('/')
  const why = name === 'secret' ? 'no_access' : name === 'offline' ? 'network' : 'no_pr'
  if (!link?.pr || !p || why !== 'no_pr') return toPullLookup({ pr: null, error: { code: 'failed.repo_unread', fields: { why, repo: link?.repo, pr: link?.pr } } })
  const base = p.base ?? 'main'
  const build = p.fork ? { base, why: 'fork' } : p.state === 'merged' || p.state === 'closed' ? { base, why: p.state } : { base: p.head, why: 'open' }
  return toPullLookup({ pr: { number: link.pr, url: link.url, title: p.title, state: p.state, head: p.head, base, fork: Boolean(p.fork), head_owner: p.fork ?? owner, author: p.author, build } })
}

/** The branches a demo chat can read, as GET /api/chats/branches lists them: the default first, then the newest;
 * the checkout /fixture/repo is on main. */
export function demoChatBranches(repo: string): ChatBranches | null {
  if (oldChats()) return null
  const app = repo === '/fixture/repo' || repo === 'acme/app'
  const b = (name: string, minutes: number, local: boolean, remote: boolean) => ({ name, at: ago(minutes), local, remote })
  return app
    ? { default: 'main', current: repo === '/fixture/repo' ? 'main' : null, error: null, branches: [
        b('main', 50, true, true), b('feature/refunds', 95, false, true), b('release/2.4', 60 * 20, false, true),
        b('feature/invoice-pdf', 60 * 30, true, true), b('spike/totals', 60 * 24 * 3, true, false), b('release/2.3', 60 * 24 * 12, false, true)] }
    : { default: 'main', current: null, error: null, branches: [b('main', 30, false, true), b('feature/refunds', 60 * 3, false, true), b('release/1.8', 60 * 24 * 6, false, true)] }
}

let msg = 0

/** One finished exchange as a transcript keeps it: what the person said, then the answer. */
function exchange(question: string, answer: string, at: string, read?: string): StreamLine[] {
  const id = `msg_seed_${msg++}`
  return [
    { type: 'flow', event: 'turn_start', at, text: question },
    { type: 'stream_event', event: { type: 'message_start', message: { id } } },
    ...(read ? readFile(id, read) : []),
    { type: 'assistant', message: { id: `${id}_a`, content: [{ type: 'text', text: answer }] } },
    { type: 'result', subtype: 'success', duration_ms: 6400 },
    { type: 'flow', event: 'turn_end', code: 0, at }
  ]
}

/** What Flow's Fix it says to the change's discussion (lib/flowapi.py FIX_MESSAGE). */
export const FIX_MESSAGE = 'Make the fixes I decided now, then tell me in a few lines what you changed.'

/**
 * A round of Flow's own in a change's discussion, as the engine's Fix it leaves it (design.md section 37, What Flow
 * did): the fix turn, then the check of its edits. `message` is what it was asked (Fix it's, or a fix of its own).
 */
export function flowRound(message: string, answer: string, at: string, read = 'src/reports/range.ts'): StreamLine[] {
  return [
    ...exchange(message, answer, at, read),
    { type: 'flow', event: 'check_started', at },
    { type: 'flow', event: 'done', outcome: 'checked', code: 0, at }
  ]
}

/**
 * A demo card from before 0.4.3 (FLOW_APP_DEMO's report-timezones): its discussion was the Main chat, so it holds a
 * turn the person typed there (its Earlier discussion) and a round of Flow's fixes (What Flow did).
 */
export function oldDiscussion(): StreamLine[] {
  return [
    ...exchange('Does the weekly report still start on Monday for people in Auckland?',
      'Yes. The week starts from the viewer’s own Monday at midnight, so in Auckland it begins about a day before it does in London. The test with a +13:00 zone covers it.',
      ago(60 * 26), 'src/reports/week.ts'),
    ...flowRound(FIX_MESSAGE, 'I made the two fixes you decided:\n\n- The date range now ends at the viewer’s midnight, not the server’s.\n- A report opened across a daylight-saving change keeps its hours.\n\nBoth have a test; nothing else changed.', ago(60 * 20))
  ]
}

/** A file read, as Claude's stream-json gives the call and its result. */
function readFile(id: string, path: string): StreamLine[] {
  const tool = `toolu_${id}_read`
  return [
    { type: 'assistant', message: { id: `${id}_r`, content: [{ type: 'tool_use', id: tool, name: 'Read', input: { file_path: path } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: `(${path})` }] } }
  ]
}

/** Where the demo's work folder is said to be, for the paths a demo reply names. */
export const DEMO_WORK = '/fixture/work'

type Made = { tool: 'Write'; path: string; content: string } | { tool: 'Bash'; command: string; description: string }

/** A finished turn in which the agent made files in the chat's folder (a Write, a command), then answered. */
function madeFiles(question: string, at: string, made: Made[], answer: string): StreamLine[] {
  const id = `msg_seed_${msg++}`
  return [
    { type: 'flow', event: 'turn_start', at, text: question },
    { type: 'stream_event', event: { type: 'message_start', message: { id } } },
    ...made.flatMap((m, i): StreamLine[] => {
      const tool = `toolu_${id}_${i}`
      const input = m.tool === 'Write' ? { file_path: m.path, content: m.content } : { command: m.command, description: m.description }
      return [
        { type: 'assistant', message: { id: `${id}_${i}`, content: [{ type: 'tool_use', id: tool, name: m.tool, input }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: 'ok' }] } }
      ]
    }),
    { type: 'assistant', message: { id: `${id}_a`, content: [{ type: 'text', text: answer }] } },
    { type: 'result', subtype: 'success', duration_ms: 18400 },
    { type: 'flow', event: 'turn_end', code: 0, at }
  ]
}

/** A change as the demo's engine keeps it: the turn a draft was made from beside what the app is given. */
interface DemoChange extends ChatChange {
  turn?: number
  /** The bases its last start named, kept until it has started or is set aside (lib/flowchats.py start_take). */
  bases?: Record<string, string>
}

interface RepoChatRec extends Omit<RepoChat, 'branches' | 'prs' | 'changes' | 'proposal' | 'drafting' | 'cards'> {
  lines: StreamLine[]
  /** The turn something was last set aside or started at: the talk proposes again only after it. */
  dismissed: number
  /** Where the conversation was then: a draft made later is of what was said since. */
  since: number
  cards: { task: string; title: string; change: string | null }[]
  changes: DemoChange[]
  nextChange: number
  /** The draft Build this at the top is writing now: a second press waits for the same one. */
  drafting?: Promise<void> | null
}

/** One change of a demo chat, offered unless said otherwise. */
function change(n: number, title: string, line: string, repos: ChatRepo[], more: Partial<DemoChange> = {}): DemoChange {
  return { id: `ch${n}`, title, line, notes: `${line}\n\nDecided in the chat:\n- Keep it to what was asked.\n\nLeave alone: everything else.`,
    repos: repos.map(repoKey), state: 'offered', draft: false, row: true, waits: null, card: null, failed: null, ...more }
}

/** How a request to start is refused before anything starts: an HTTP error for the whole request, as the engine's. */
export class StartRefused extends Error {}

/** One change of a start the demo's engine took: what it makes the card from. */
export interface DemoStart {
  change: string
  title: string
  notes: string
  repos: ChatRepo[]
  /** Each repository's base branch, as picked or as the chat read it. */
  bases: Record<string, string | undefined>
  /** The bases the start names, which the change keeps until it has started. */
  picked?: Record<string, string>
  /** It made nothing: the change has started, or is starting, already. */
  refused?: { reason: 'already_started' | 'starting'; error: string; card: { task: string; title: string } | null }
}

export class DemoChats {
  /** Each card's extra chats, oldest first. */
  private cards = new Map<string, CardChat[]>()
  private repos = new Map<string, RepoChatRec>()
  /** The session of the turn that can edit, per card: only one at a time (the same lock as a discussion turn). */
  private editing = new Map<string, string>()
  /** The card's own conversations closed, by the app's id, per card. */
  private aside = new Map<string, Set<string>>()
  /** A chat's code coming from GitHub (flow repo-chat --ready): how far it is, and when it is there. */
  private getting = new Map<string, { line: StreamLine | null; done: Promise<void> }>()
  /** Pull requests whose author pushed since Flow last answered, by chat. */
  private pushed = new Set<string>()
  private next = 1

  constructor(private speed = 1) {
    // A build card being tried out, with a side question and a closed one; a review with one.
    this.cards.set('members-csv', [
      { id: 'c1', title: 'Will a large export time out?', created: ago(140), updated: ago(132), turns: 1, closed: false, running: false, edits: false },
      { id: 'c2', title: 'Column order in the file', created: ago(300), updated: ago(290), turns: 1, closed: true, running: false, edits: false }
    ])
    this.cards.set('review-fix-average', [
      { id: 'c1', title: 'What does an empty list average to now?', created: ago(90), updated: ago(85), turns: 1, closed: false, running: false, edits: false }
    ])
    const pdf = 'Download invoices as PDF'
    this.repos.set('rc-7f3a2c', {
      id: 'rc-7f3a2c', title: 'Could people download their invoices as PDFs?', repos: [APP], created: ago(48), updated: ago(22), turns: 2,
      running: false, closed: false, cards: [], dismissed: 0, since: 0, nextChange: 2,
      changes: [change(1, pdf, 'A Download PDF button on each row of the invoices page.', [APP], { notes: pdfNotes })],
      lines: [
        ...exchange('Could people download their invoices as PDFs?', 'Yes. The invoices page already renders each invoice as HTML in `src/billing/invoice.tsx`, so a PDF can come from the same markup. There is no PDF library in the app yet; the API has one for receipts (`acme/api`, `receipts/pdf.ts`).', ago(48), 'src/billing/invoice.tsx'),
        ...exchange('Keep it to the app, one button per invoice. Same layout as the page.', 'Then the smallest change is a **Download PDF** button on each invoice row that prints the invoice view to PDF in the browser, with the page’s own print styles. Nothing on the server changes, and the layout stays the page’s.', ago(22)),
        { type: 'flow', event: 'proposal', title: pdf, notes: pdfNotes }
      ]
    })
    this.repos.set('rc-91b0de', {
      id: 'rc-91b0de', title: 'Empty states across the billing pages', repos: [APP, API], created: ago(60 * 26), updated: ago(60 * 20), turns: 2,
      running: false, closed: false, dismissed: 2, since: 0, nextChange: 2,
      // Started before the chat kept a list: its card, with no line or notes, and no row.
      changes: [change(1, 'Show an empty state on the invoices page', '', [APP, API], { notes: '', state: 'started', row: false, card: { task: 'invoices-empty-state', title: 'Show an empty state on the invoices page' } })],
      cards: [{ task: 'invoices-empty-state', title: 'Show an empty state on the invoices page', change: 'ch1' }],
      lines: [
        ...exchange('Which billing pages show nothing at all when there is no data?', 'Three: invoices, payment methods and the usage chart. Invoices renders an empty table with its headers; the other two show a blank card. The API answers an empty list for each, so this is all in the app.', ago(60 * 26), 'src/billing/routes.ts'),
        ...exchange('Start with invoices, the others later.', 'Invoices first, then. Payment methods and usage can follow the same pattern once it is in.', ago(60 * 20))
      ]
    })
    // A chat whose agent made a page and a chart for the person, in the chat's own folder (fixtures/chat-files/).
    // FLOW_APP_DEMO_FILES=1 only, so every other suite sees the demo's chats exactly as before.
    const made = `${DEMO_WORK}/.chats/rc-5ee0a1/files`
    if (process.env.FLOW_APP_DEMO_FILES === '1') this.repos.set('rc-5ee0a1', {
      id: 'rc-5ee0a1', title: 'How do invoice totals add up?', repos: [APP], created: ago(12), updated: ago(4), turns: 1,
      running: false, closed: false, dismissed: 0, since: 0, nextChange: 1, changes: [], cards: [],
      lines: madeFiles('How do invoice totals add up? Show me.', ago(4), [
        { tool: 'Write', path: `${made}/demo.html`, content: '<!doctype html>\n<title>Invoice totals</title>\n…' },
        { tool: 'Bash', command: `python3 ${made}/chart.py`, description: 'Drew the chart' }
      ], [
        'Each invoice total is the sum of its lines, then the discount, then tax on what is left (`src/billing/totals.ts`).',
        '',
        `![Totals by month](${made}/chart.png)`,
        '',
        `I made a small page that walks through one invoice step by step: ${made}/demo.html. Number formatting follows [the number format guide](https://example.com/docs/number-format).`
      ].join('\n'))
    })
    this.repos.set('rc-4c2e11', {
      id: 'rc-4c2e11', title: 'A weekly digest email?', repos: [API], created: ago(60 * 24 * 3), updated: ago(60 * 24 * 3), turns: 1,
      running: false, closed: true, dismissed: 0, since: 0, nextChange: 1, changes: [], cards: [],
      lines: exchange('A weekly digest email?', 'The API sends only one-off emails today (`mail/send.ts`); a digest would need a scheduled job, which it has none of yet.', ago(60 * 24 * 3))
    })
    // Everything that chat settled has started, and nothing was said since.
    const built = this.repos.get('rc-91b0de')!
    built.since = built.lines.length
    if (process.env.FLOW_APP_DEMO_CHANGES === '1') for (const c of severalChanges()) this.repos.set(c.id, c)
  }

  // ---------------------------------------------------------------------------------------------- a card's chats

  list(task: string): CardChat[] {
    return (this.cards.get(task) ?? []).map((c) => ({ ...c, running: this.editing.get(task) === `chat:${c.id}` || c.running }))
  }

  /** Every chat the card shows, as `flow status --json` lists them: the person's, then the card's own conversations. */
  shown(task: string, kind: 'build' | 'review'): CardChat[] {
    return [...this.list(task), ...Object.entries(CONVERSATIONS[kind]).map(([id, session]) => this.conversation(task, id, session))]
  }

  private conversation(task: string, id: string, session: string): CardChat {
    return { id, session, title: NEW_CHAT_TITLE, created: null, updated: null, turns: 0, closed: Boolean(this.aside.get(task)?.has(id)), running: false, edits: null }
  }

  /** The card's status with its chats, as `flow status --json` carries them. */
  status<T extends object>(task: string, s: T): T {
    return { ...s, chats: this.shown(task, (s as { task?: { kind?: string } }).task?.kind === 'review' ? 'review' : 'build') }
  }

  create(task: string, title?: string): CardChat {
    const list = this.cards.get(task) ?? []
    const n = list.reduce((m, c) => Math.max(m, Number(c.id.slice(1)) || 0), 0) + 1
    const chat: CardChat = { id: `c${n}`, title: title?.trim() || NEW_CHAT_TITLE, created: now(), updated: null, turns: 0, closed: false, running: false, edits: false }
    this.cards.set(task, [...list, chat])
    return chat
  }

  set(task: string, kind: 'build' | 'review', id: string, op: 'rename' | 'close' | 'reopen', title?: string): CardChat {
    // The card's own conversation closes and reopens as any chat does (lib/flowchats.py conversation_set).
    const session = CONVERSATIONS[kind][id]
    if (session && op !== 'rename') {
      const aside = this.aside.get(task) ?? new Set<string>()
      if (op === 'close') aside.add(id)
      else aside.delete(id)
      this.aside.set(task, aside)
      return this.conversation(task, id, session)
    }
    const c = (this.cards.get(task) ?? []).find((x) => x.id === id)
    if (!c) throw new Error(`no chat ${id} on ${task}`)
    if (op === 'rename' && title?.trim()) c.title = title.trim()
    if (op === 'close') c.closed = true
    if (op === 'reopen') c.closed = false
    return { ...c }
  }

  /** A seeded chat's lines, for the card's transcript the first time it is asked. */
  seed(task: string, id: string): StreamLine[] | null {
    const c = (this.cards.get(task) ?? []).find((x) => x.id === id)
    if (!c || !c.turns) return null
    if (task === 'members-csv' && id === 'c1')
      return exchange(c.title, 'Not for the sizes this app sees. The export streams rows as it reads them (`src/members/export.ts`), so a 50,000-member file starts downloading at once and never holds the whole list in memory.', c.updated ?? now(), 'src/members/export.ts')
    if (task === 'members-csv' && id === 'c2')
      return exchange('Which order are the columns in?', 'Name, email, then joined, the same order as the members table on screen.', c.updated ?? now())
    return exchange(c.title, 'It answers 0 and says the list is empty, instead of dividing by zero. The change adds that check in `average()` and a test for it.', c.updated ?? now(), 'src/stats/average.ts')
  }

  /**
   * Starts a turn on one of a card's chats: the chat is titled by its first message and marked running. Another chat
   * working on the card never refuses it.
   */
  begin(task: string, session: string, message: string, edits: boolean): () => void {
    const id = session.slice('chat:'.length)
    const c = (this.cards.get(task) ?? []).find((x) => x.id === id)
    if (!c) throw new Error(`no chat ${id} on ${task}`)
    // Sending to a closed chat reopens it (bin/flow chat_turn).
    c.closed = false
    // Never refused while another chat works: each takes its turn on the code (the engine saves it until it is free).
    if (edits && !this.editing.get(task)) this.editing.set(task, session)
    if (!c.turns && c.title === NEW_CHAT_TITLE) c.title = titleFrom(message)
    c.running = true
    // A turn that may edit gives the chat Done discussing (bin/flow chat_turn `edits`).
    if (edits) c.edits = true
    return () => {
      c.running = false
      c.turns++
      c.updated = now()
      if (this.editing.get(task) === session) this.editing.delete(task)
    }
  }

  /** A turn the person sends to the card's own conversation (`plan`, `discuss`): closed, it is open again
   * (lib/flowchats.py talked). */
  talked(task: string, kind: 'build' | 'review', session: string): void {
    for (const [id, own] of Object.entries(CONVERSATIONS[kind])) if (own === session) this.aside.get(task)?.delete(id)
  }

  /** A discussion turn on the card holds the same lock (Flow's own fixes after approval). */
  holds(task: string, session: string): boolean {
    const other = this.editing.get(task)
    return Boolean(other && other !== session)
  }

  /** What an extra chat answers, streamed: a look at the code, then the answer. */
  reply(kind: 'build' | 'review', planning: boolean, message: string): StreamLine[] {
    const text = kind === 'review'
      ? `Looking at the pull request: ${answerFor(message)} Nothing is changed or recorded from here; raise it from the review when you want it said.`
      : planning
        ? `${answerFor(message)} This chat leaves the plan as it is; to change the plan, say so in the **Plan** chat.`
        : `${answerFor(message)} If you want that changed, say so and I will edit it here; **Done discussing**, above the box, checks these edits with the rest.`
    return streamText(text, kind === 'review' ? 'src/stats/average.ts' : 'src/members/export.ts')
  }

  // ---------------------------------------------------------------------------------------------- repo chats

  repoList(): RepoChat[] {
    return [...this.repos.values()].sort((a, b) => (b.updated ?? b.created ?? '').localeCompare(a.updated ?? a.created ?? '')).map(publicChat)
  }

  repo(id: string): RepoChatRec {
    const c = this.repos.get(id)
    if (!c) throw new Error(`no chat ${id}`)
    return c
  }

  /** `machine`: one of the demo's machines, which this data stands in for: the chat is named as one there is
   * (`<machine>:<id>`, main/homes.ts), and says where it is. */
  repoNew(repos: ChatRepo[], machine?: string | null): RepoChat {
    const own = `rc-${(Date.now() % 0xffffff).toString(16).padStart(6, '0')}${this.next++}`
    const id = machine ? `${machine}:${own}` : own
    const c: RepoChatRec = { id, title: NEW_CHAT_TITLE, repos, created: now(), updated: null, turns: 0, running: false, closed: false, cards: [],
      changes: [], nextChange: 1, lines: [], dismissed: 0, since: 0, ...(machine ? { machine } : {}) }
    this.repos.set(id, c)
    this.getReady(c, repos)
    return publicChat(c)
  }

  repoAdd(id: string, repos: ChatRepo[]): RepoChat {
    const c = this.repo(id)
    const key = (r: ChatRepo) => (r.github ?? r.repo ?? r.name).toLowerCase()
    const have = new Set(c.repos.map(key))
    const added = repos.filter((r) => !have.has(key(r)))
    if (c.repos.length + added.length > 3) throw new Error('a chat is about up to 3 repositories')
    // One it has already is read as it is asked for now (bin/flow repo_chat_reread).
    c.repos = [...c.repos.map((r) => ({ ...r, ...pick(repos.find((x) => key(x) === key(r) && (x.branch || x.pr))) })), ...added]
    this.getReady(c, repos)
    return publicChat(c)
  }

  /** The chat's code, got ready while the person types: a repository not on this computer is cloned, then the branch
   * or pull request is checked out, and the pull request's facts fill in. */
  private getReady(c: RepoChatRec, repos: ChatRepo[]) {
    const before = this.getting.get(c.id)?.done
    const at: { line: StreamLine | null; done: Promise<void> } = { line: null, done: Promise.resolve() }
    at.done = (async () => {
      await before
      for (const r of repos.filter((x) => x.pr || x.branch)) {
        const mine = c.repos.find((x) => x.github === r.github && x.name === r.name)
        const got = r.pr && r.github ? demoPull(r.pr.url) : null
        if (mine?.pr && got?.pr) mine.pr = got.pr
        for (let pct = 0; !r.repo && r.github !== 'acme/app' && pct < 100; pct += 25) {
          at.line = { type: 'flow', event: 'clone', repo: r.github, percent: pct }
          await sleep(500 / this.speed)
        }
        at.line = { type: 'flow', event: 'read_branch', repo: r.github ?? r.name, ...(r.pr ? { pr: r.pr.number } : { branch: r.branch }) }
        await sleep(900 / this.speed)
      }
      at.line = null
    })()
    this.getting.set(c.id, at)
  }

  /** The chat's branches and pull requests with commits Flow has not read for an answer yet. */
  repoNewer(id: string): NewerCommits[] {
    const c = this.repo(id)
    return this.pushed.has(id) ? toNewer({ newer: c.repos.filter((r) => r.pr?.number === 58).map((r) => ({ ...r, pr: 58 })) }) : []
  }

  repoSet(id: string, op: 'rename' | 'close' | 'reopen' | 'delete', title?: string): RepoChat | null {
    const c = this.repo(id)
    if (op === 'delete') {
      // Deleting a chat ends its turn, if one runs.
      this.repos.delete(id)
      return null
    }
    if (op === 'rename' && title?.trim()) c.title = title.trim()
    if (op === 'close') c.closed = true
    if (op === 'reopen') c.closed = false
    return publicChat(c)
  }

  /** Which branch or pull request the chat reads of one of its repositories from its next turn on; neither: its
   * checkout as it is. */
  repoSetBranch(id: string, key: string, branch: string | null, pr?: number): RepoChat {
    const c = this.repo(id)
    const r = c.repos.find((x) => x.repo === key || x.github === key)
    if (!r) throw new Error(`${key} is not one of this chat's repositories`)
    if (branch && !demoChatBranches(r.github ?? r.repo ?? '')?.branches.some((b) => b.name === branch) && !/^(feature|fix|release)\//.test(branch)) {
      throw new Error(`${r.github ?? r.name} has no branch ${branch}, on this machine or on its origin`)
    }
    r.branch = pr ? null : branch
    r.pr = pr && r.github ? unread(r.github, pr) : null
    this.getReady(c, [r])
    return publicChat(c)
  }

  // ---------------------------------------------------------------------------------------------- a chat's changes

  /** Not yet: one change set aside (`changeId`), or an older Flow's one proposal; the others stay. */
  dismiss(id: string, changeId?: string): RepoChat {
    const c = this.repo(id)
    const x = changeId && changeId !== OLD_CHANGE ? c.changes.find((y) => y.id === changeId) : proposed(c)
    if (changeId && changeId !== OLD_CHANGE && !x) throw new Error(`this chat has no change ${changeId}`)
    if (x?.state === 'started') throw new Error('this change has already started')
    if (x?.state === 'starting') throw new Error('this change is already starting')
    if (x) Object.assign(x, { state: 'aside', row: false, failed: null, bases: undefined })
    c.dismissed = c.turns
    return publicChat(c)
  }

  /**
   * What Build this at the top offers: the ready changes, else the waiting ones, else the ones set aside, else the
   * chat's kept draft, made or rewritten from the conversation first (a pass; a second press meanwhile waits for the
   * same draft). Everything settled started, and nothing said since: nothing to offer.
   */
  async top(id: string): Promise<TopOffer> {
    const c = this.repo(id)
    const offer = (list: DemoChange[]): TopOffer => ({ changes: list.map(shown), allStarted: false, cards: c.cards.map((x) => ({ task: x.task, title: x.title })) })
    if (oldChanges()) {
      await sleep(700 / this.speed)
      const words = proposed(c) ?? briefOf(c)
      return offer([change(0, words.title, '', c.repos, { id: OLD_CHANGE, notes: words.notes, draft: true, row: false })])
    }
    const listed = offeredAtTop(c.changes) as DemoChange[]
    if (listed.length) return offer(listed)
    if (!c.turns) throw new Error('nothing has been said in this chat yet, so there is nothing to build from')
    const draft = () => c.changes.find((x) => x.draft && x.state === 'offered')
    if (draft()?.turn === c.turns) return offer([draft()!])
    if (!draft() && c.changes.some((x) => x.state === 'started' || x.state === 'starting') && c.turns <= c.dismissed) return { ...offer([]), allStarted: true }
    c.drafting ??= (async () => {
      await sleep(700 / this.speed)
      if (chatDemo().draftFails) throw new Error('Flow could not write what to build this time')
      const words = briefOf(c)
      const kept = draft()
      if (kept) Object.assign(kept, words, { line: lineOf(words), turn: c.turns })
      else c.changes.push(change(c.nextChange++, words.title, lineOf(words), c.repos, { notes: words.notes, draft: true, row: false, turn: c.turns }))
    })().finally(() => (c.drafting = null))
    await c.drafting
    return offer([draft()!])
  }

  /**
   * A request to start changes, taken: each is marked starting under the chat's lock before any branch is made, so a
   * second start of one is refused while the first holds it. A request that could not start anything at all (no such
   * change, no title, no repository) is refused whole, with nothing marked.
   */
  starting(id: string, start: ChatStart): DemoStart[] {
    const c = this.repo(id)
    const old = start.changes[0]?.id === OLD_CHANGE
    if (!start.changes.length || start.changes.length > MAX_CHANGES) throw new StartRefused('changes lists 1 to 12 changes to start, each {id, title, notes}')
    if (new Set(start.changes.map((x) => x.id)).size !== start.changes.length) throw new StartRefused('a change is named once')
    if (!c.repos.length) throw new StartRefused('pick the repository to build in first')
    const key = (r: ChatRepo) => repoKey(r)
    const taken = start.changes.map((asked: StartChange): DemoStart => {
      // An older Flow's one request: the change its proposal shows, else its draft, else the words given.
      const x = old ? proposed(c) ?? c.changes.find((y) => y.draft && y.state === 'offered') ?? this.own(c, asked) : c.changes.find((y) => y.id === asked.id)
      if (!x) throw new StartRefused(`this chat has no change ${asked.id}`)
      if (!asked.title.trim()) throw new StartRefused('title is text of 1 to 120 characters')
      if (!asked.notes.trim()) throw new StartRefused('notes say what to build')
      const named = asked.repos?.length ? asked.repos : x.repos.length ? x.repos : c.repos.map(key)
      const gone = named.find((k) => !c.repos.some((r) => key(r) === k))
      if (gone) throw new StartRefused(`${gone} is not one of this chat's repositories`)
      const repos = c.repos.filter((r) => named.includes(key(r)))
      // The bases the request names, kept with the change; none named at all (Try again): the ones its last start named.
      const picked = start.bases ?? x.bases ?? {}
      const bases = Object.fromEntries(repos.map((r, i) => [key(r), picked[key(r)] ?? (old && i === 0 ? start.base : undefined) ?? r.pr?.build?.base ?? r.branch ?? undefined]))
      return { change: x.id, title: asked.title.trim(), notes: asked.notes, repos, bases, picked }
    })
    for (const t of taken) {
      const x = c.changes.find((y) => y.id === t.change)!
      if (x.state === 'started') t.refused = { reason: 'already_started', error: 'this change has already started', card: x.card }
      else if (x.state === 'starting') t.refused = { reason: 'starting', error: 'this change is already starting', card: null }
      // Its words are the ones it is started with, and a draft is an ordinary change from here.
      else Object.assign(x, { state: 'starting', row: true, draft: false, failed: null, title: t.title, notes: t.notes, repos: t.repos.map(key), bases: t.picked })
    }
    c.dismissed = c.turns
    c.since = c.lines.length
    ;(chatDemo().starts ??= []).push({ chat: id, changes: taken.filter((t) => !t.refused).map((t) => ({ change: t.change, title: t.title, notes: t.notes, repos: t.repos.map(repoKey), bases: t.bases })) })
    return taken
  }

  /** Words given with no change to start (an older app, with nothing proposed): a change of their own. */
  private own(c: RepoChatRec, asked: StartChange): DemoChange {
    const x = change(c.nextChange++, asked.title, '', c.repos, { notes: asked.notes, row: false })
    c.changes.push(x)
    return x
  }

  /** The card exists: the chat links it at once, before planning answers. A chat deleted meanwhile is left gone. */
  started(id: string, changeId: string, task: string, title: string) {
    const c = this.repos.get(id)
    const x = c?.changes.find((y) => y.id === changeId)
    if (!c || !x) return
    Object.assign(x, { state: 'started', row: true, card: { task, title }, failed: null, bases: undefined })
    c.cards = [...c.cards, { task, title, change: changeId }]
    c.updated = now()
  }

  /** The start made no card: the change is offered again, with why, until the next try or Not yet. */
  failedStart(id: string, changeId: string, message: string, reason: string | null) {
    const x = this.repos.get(id)?.changes.find((y) => y.id === changeId)
    if (x?.state === 'starting') Object.assign(x, { state: 'offered', failed: { message, reason } })
  }

  /** The chat as the app is given it now, for a line of a start's stream; null once it is deleted. */
  snapshot(id: string): RepoChat | null {
    const c = this.repos.get(id)
    return c ? publicChat(c) : null
  }

  /** The chat's turn, streamed; the pass after the answer then says what it left of the chat's changes. */
  async repoTurn(id: string, message: string, attachments: Attachment[], push: (l: StreamLine) => void, stopped: () => boolean): Promise<void> {
    const c = this.repo(id)
    // Sending to a closed chat reopens it (bin/flow repo_chat_turn).
    c.closed = false
    const keep = (l: StreamLine) => (c.lines.push(l), push(l))
    if (!c.turns && c.title === NEW_CHAT_TITLE) c.title = titleFrom(message)
    c.running = true
    // The person's next message: with no change offered or starting, the started ones leave the rows for good.
    if (!c.changes.some((x) => (x.state === 'offered' && !x.draft) || x.state === 'starting')) for (const x of c.changes) if (x.state === 'started') x.row = false
    // A message sent before the chat's code is here waits for it and says so (bin/flow repo_chat_checkout).
    const getting = this.getting.get(id)
    let here = !getting
    let told: StreamLine | null = null
    void getting?.done.then(() => (here = true))
    while (!here) {
      if (getting?.line && getting.line !== told) push((told = getting.line))
      await sleep(40)
      if (stopped()) {
        c.running = false
        return push({ type: 'flow', event: 'exit', code: 143, stopped: true, at: now() })
      }
    }
    const missing = c.repos.find((r) => r.pr && demoPull(r.pr.url)?.error)
    if (missing) {
      c.running = false
      const why = missing.name === 'secret' ? 'no_access' : missing.name === 'offline' ? 'network' : 'no_pr'
      return push({ type: 'flow', event: 'exit', code: 1, at: now(), reason: { code: 'failed.repo_unread', fields: { why, repo: missing.github, pr: missing.pr?.number } } })
    }
    keep({ type: 'flow', event: 'turn_start', at: now(), text: message, ...(attachments.length ? { attachments } : {}) })
    try {
      const first = c.repos[0]
      const reading = c.repos.filter((r) => r.branch || r.pr).map((r) => (r.pr ? `${r.github} #${r.pr.number} at its newest commit` : `${r.branch} of ${r.github ?? r.name}`))
      const reply = streamText(`${reading.length ? `Reading ${reading.join(' and ')}: ` : ''}${repoAnswer(message, c.turns)} (Demo data: the stand-in answers every chat this way.)`,
        `${first?.github ?? first?.name ?? 'app'}/src/routes.ts`)
      for (const l of reply) {
        if (stopped()) {
          keep({ type: 'flow', event: 'turn_end', code: 143, at: now() })
          keep({ type: 'flow', event: 'exit', code: 143, stopped: true, at: now() })
          return
        }
        if (l.type === 'stream_event') await sleep(14 / this.speed)
        keep(l)
      }
      // The answer is there; the agent ends and the conversation is read for what to build, as the engine goes on after it.
      push({ type: 'flow', event: 'answered', at: now() })
      await sleep(FINISHES_MS / this.speed)
      keep({ type: 'flow', event: 'turn_end', code: 0, at: now() })
      c.turns++
      c.updated = now()
      if (c.turns === 1) this.pushed.add(id)
      else this.pushed.delete(id)
      // A cheap pass reads the conversation and gives the list back, updated; one that fails changes nothing.
      const before = JSON.stringify(proposed(c) ?? null)
      const asked = this.pass(c, message)
      if (asked) {
        const p = proposed(c)
        if (p && JSON.stringify(p) !== before) keep({ type: 'flow', event: 'proposal', title: p.title, notes: p.notes, chat: id })
        if (!oldChanges()) keep({ type: 'flow', event: 'changes', chat: id, changes: c.changes.map(shown), asked: asked.length ? { turn: c.turns, ids: asked } : null })
      }
      keep({ type: 'flow', event: 'result', code: 0 })
    } finally {
      c.running = false
    }
  }

  /**
   * The pass after an answer, as the stand-in plays it: what the message did to the list, and the changes it asked
   * to start. It changes only changes that are still offered; a started, starting or set-aside change keeps its
   * words and its state. Null: the pass failed ("Demo: the pass fails").
   */
  private pass(c: RepoChatRec, message: string): string[] | null {
    if (/\bthe pass fails\b/i.test(message)) return null
    // What the person numbers: the rows, in the chat's order. Only one still offered is the pass's to change.
    const rows = c.changes.filter((x) => x.row)
    const nth = (n: string): DemoChange | undefined => [rows[Number(n) - 1]].find((x) => x?.state === 'offered' && !x.draft)
    const quoted = '[“"]([^”"]+)[”"]'
    let said = false
    const start = /\bstart (?:changes? |numbers? )?(\d+(?:(?:,| and|, and)? \d+)*)\b/i.exec(message)
    const asked = start ? [...start[1].matchAll(/\d+/g)].flatMap((m) => (nth(m[0]) ? [nth(m[0])!.id] : [])) : []
    for (const m of message.matchAll(new RegExp(`\\b(?:rename|call) (\\d+) (?:to )?${quoted}`, 'gi'))) {
      const x = nth(m[1])
      if (x) (said = true, Object.assign(x, { title: m[2], notes: x.notes.replace(x.line, `${m[2]}.`), line: `${m[2]}.` }))
    }
    for (const m of message.matchAll(/\bdrop (\d+)\b/gi)) {
      const x = nth(m[1])
      if (x) (said = true, c.changes.splice(c.changes.indexOf(x), 1))
    }
    for (const m of message.matchAll(new RegExp(`\\badd ${quoted}`, 'gi'))) {
      said = true
      this.offer(c, { title: m[1], notes: `${m[1]}.\n\nFrom the chat:\n- ${message.split('\n')[0]}` })
    }
    // A change set aside comes back once the talk asks for it by name.
    for (const x of c.changes) if (x.state === 'aside' && message.toLowerCase().includes(x.title.toLowerCase())) (said = true, Object.assign(x, { state: 'offered', row: true }))
    // The talk landed on something: buildable once it is asked for, or by a chat's third turn when it has no change yet.
    if (!said && !start && c.turns > c.dismissed && (BUILD_WORDS.test(message) || (c.turns >= 3 && !c.changes.length))) {
      const words = briefOf(c)
      const draft = c.changes.find((x) => x.draft && x.state === 'offered')
      // A draft the talk settles becomes its row, under the same id.
      if (draft) Object.assign(draft, words, { line: lineOf(words), draft: false, row: true })
      else if (!c.changes.some((x) => x.state === 'offered' && !x.draft)) this.offer(c, words)
    }
    return asked
  }

  /** A new offered change, unless it repeats a started one (the same title) or the chat offers twelve already. */
  private offer(c: RepoChatRec, words: ChatBrief) {
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    if (c.changes.some((x) => (x.state === 'started' || x.state === 'starting') && same(x.title, words.title))) return
    if (c.changes.filter((x) => x.row && (x.state === 'offered' || x.state === 'starting')).length >= MAX_CHANGES) return
    c.changes.push(change(c.nextChange++, words.title, lineOf(words), c.repos, { notes: words.notes }))
  }
}

/** The one proposal an older app is given: the first ready change, else the first offered one. */
function proposed(c: RepoChatRec): DemoChange | undefined {
  const offered = c.changes.filter((x) => x.state === 'offered' && !x.draft)
  return offered.find((x) => !x.waits) ?? offered[0]
}

/** A change as the app is given it. */
function shown(x: DemoChange): ChatChange {
  const { turn: _turn, ...rest } = x
  return { ...rest, repos: [...rest.repos] }
}

/** One line on what a change does, from its notes' first sentence. */
const lineOf = (words: ChatBrief) => words.notes.split('\n')[0].trim() || `${words.title}.`


/**
 * The chats FLOW_APP_DEMO_CHANGES=1 adds, each having settled on more than one change (design.md section 37,
 * "Several changes from one chat"): three about acme/app, one of them waiting for another; two across acme/app and
 * acme/api, each at a branch the chat read; seven, and twelve, for a long list; two that both wait; two in a chat
 * with no repository yet; and one whose start Flow stopped before it made the card.
 */
function severalChanges(): RepoChatRec[] {
  const chat = (id: string, title: string, repos: ChatRepo[], minutes: number, asked: string, answer: string, changes: DemoChange[]): RepoChatRec => ({
    id, title, repos, created: ago(minutes + 6), updated: ago(minutes), turns: 2, running: false, closed: false, cards: [], dismissed: 0, since: 0,
    changes, nextChange: changes.length + 1,
    lines: [
      ...exchange(title, 'I read the pages and the routes they use. Each of these is small enough to be its own change.', ago(minutes + 6), repos[0] ? 'src/billing/routes.ts' : undefined),
      ...exchange(asked, answer, ago(minutes))
    ]
  })
  const app = { ...APP, branch: 'release/2.4' }
  const api = { ...API, branch: 'feature/refunds' }
  const ideas = ['Sort orders by any column', 'Filter orders by status', 'Search orders by customer', 'Show an order’s history', 'Export the filtered orders', 'Remember the last filter',
    'Bulk-select orders', 'Print an order', 'Copy an order’s link', 'Show totals under the table', 'Keyboard shortcuts for the table', 'Group orders by day']
  return [
    chat('rc-c30001', 'Invoices, exports and a weekly summary', [APP], 6, 'Split it into three: PDFs, the export, then the summary.',
      'Three changes, then:\n\n1. **Invoice PDFs**: a download on each invoice.\n2. **Export orders as CSV**: the orders page gets an export.\n3. **Weekly summary email**: built on the export, so it comes after it.', [
        change(1, 'Invoice PDFs', 'Each invoice can be downloaded as a PDF.', [APP]),
        change(2, 'Export orders as CSV', 'People download their orders as a CSV file.', [APP]),
        change(3, 'Weekly summary email', 'A weekly email sums up the exports.', [APP], { waits: { id: 'ch2', words: 'After the export' } })
      ]),
    chat('rc-c30002', 'Refunds across the app and the API', [app, api], 14, 'A button in the app, and the API does the refund.',
      'Three changes: the button is the app’s alone, the refund itself touches both, and the log is the API’s.', [
        change(1, 'Show a refund button on an order', 'An order’s page gets a Refund button.', [app]),
        change(2, 'Refund an order through the API', 'The API refunds an order and the app shows the result.', [app, api]),
        change(3, 'Log each refund', 'The API keeps a line for every refund it makes.', [api])
      ]),
    chat('rc-c30007', 'Tidy up the billing pages', [APP], 20, 'List everything worth doing, smallest first.',
      'Seven small changes, in the order I would do them.', [
        'Empty state on payment methods', 'Empty state on the usage chart', 'Loading rows on the invoices table', 'One date format across billing', 'A retry on a failed card',
        'Show the next invoice date', 'Link each invoice to its order'
      ].map((t, i) => change(i + 1, t, `${t}, on the billing pages.`, [APP], i === 6 ? { waits: { id: 'ch3', words: 'After the loading rows' } } : {}))),
    chat('rc-c30012', 'Ideas for the orders page', [APP], 30, 'All twelve are worth having.', 'Twelve changes, then, each on its own.',
      ideas.map((t, i) => change(i + 1, t, `${t}, on the orders page.`, [APP]))),
    chat('rc-c300a8', 'A digest and its settings', [API], 40, 'Both wait for the scheduler.', 'Both wait: the digest for the scheduler, and its settings for the digest.', [
      change(1, 'Send a weekly digest', 'A scheduled job sends each person a digest.', [API], { waits: { id: null, words: 'After the scheduler' } }),
      change(2, 'Let people turn the digest off', 'A setting stops the digest for one person.', [API], { waits: { id: 'ch1', words: 'After the digest' } })
    ]),
    chat('rc-c30000', 'Two small ideas', [], 50, 'Both, each on its own.', 'Two changes. Neither has a repository yet: Build this asks where.', [
      change(1, 'Add a changelog page', 'A page lists what changed in each release.', []),
      change(2, 'Add a status badge', 'The header shows whether everything is up.', [])
    ]),
    chat('rc-c300f1', 'Archive old projects', [APP], 60, 'Let’s build it.', 'One change: an Archive action in the sidebar.', [
      change(1, 'Archive old projects from the sidebar', 'A project can be archived from its row in the sidebar.', [APP],
        { failed: { message: 'Flow stopped before it made the card.', reason: 'stopped' } })
    ])
  ]
}

const BUILD_WORDS = /\b(build|let'?s (do|make|go)|go ahead|do it|ship it|make it|sounds good)\b/i

const pdfNotes = [
  'Add a Download PDF button to each row of the invoices page.',
  '',
  'Why: people ask support for PDF copies of their invoices for their accounts.',
  '',
  'Decided in the chat:',
  '- In the app only; the API and its receipts code stay as they are.',
  '- The PDF is the invoice view printed with the page’s own print styles, so the layout matches the page.',
  '',
  'Leave alone: the invoice emails and the API.'
].join('\n')

function publicChat(c: RepoChatRec): RepoChat {
  const { lines: _lines, dismissed: _dismissed, since: _since, nextChange: _next, drafting, changes, ...rest } = c
  const old = oldChats()
  const has = !old && rest.repos.length > 0
  // An older Flow has one proposal, gone once it is built or set aside until the talk lands on something again.
  const p = oldChanges() && c.turns <= c.dismissed ? undefined : proposed(c)
  // Before anything is said it is called by its repositories, as the engine has it.
  const title = rest.title === NEW_CHAT_TITLE && rest.repos.length ? rest.repos.map((r) => r.name).join(', ') : rest.title
  return { ...rest, title, repos: rest.repos.map((r) => ({ ...r, branch: old ? null : r.branch, pr: old ? null : r.pr })),
    cards: rest.cards.map((x) => (oldChanges() ? { task: x.task, title: x.title } : { ...x })),
    proposal: p ? { title: p.title, notes: p.notes } : null, changes: oldChanges() ? null : changes.map(shown),
    ...(drafting ? { drafting: true } : {}), branches: has, prs: has }
}

/** What a chat reads of a repository, from one asked for again. */
const pick = (r: ChatRepo | undefined) => (r ? { branch: r.branch, pr: r.pr } : {})

/** The brief from what the person said: the first message as the title, every message as what was asked. */
function briefOf(c: RepoChatRec): ChatBrief {
  // Of what was said since the chat last started something: the rest is on its cards already.
  const said = c.lines.slice(c.since).filter((l) => l.type === 'flow' && l.event === 'turn_start' && typeof l.text === 'string').map((l) => String(l.text).trim())
  const first = said[0] ?? c.title
  const title = titleFrom(first.replace(/^(idea:|could (we|people)|can (we|people)|should we|let'?s( build)?:?|what if we)\s*/i, '').replace(/\?+$/, ''))
  const t = title.charAt(0).toUpperCase() + title.slice(1)
  return {
    title: t,
    notes: [`${t}.`, '', 'From the chat:', ...said.map((s) => `- ${s.split('\n')[0]}`), '',
      ...c.repos.filter((r) => r.branch).map((r) => `Builds on ${r.branch}, the branch this chat read${c.repos.length > 1 ? ` of ${r.github ?? r.name}` : ''}.`),
      ...c.repos.flatMap((r) => (r.pr ? [`About pull request #${r.pr.number} of ${r.github}${r.pr.title ? ` (${r.pr.title})` : ''}.`] : [])),
      c.repos.length ? `Leave alone: anything outside ${c.repos.map((r) => r.github ?? r.name).join(' and ')}.` : 'Leave alone: anything the chat did not ask for.'].join('\n')
  }
}

function answerFor(message: string): string {
  const m = message.toLowerCase()
  if (/time ?out|slow|large|big/.test(m)) return 'It streams the rows as it reads them, so a large file starts at once and never sits in memory whole.'
  if (/test/.test(m)) return 'There is a test for the empty case and one for a long list; neither covers a list with only blanks yet.'
  if (/empty|zero|nothing/.test(m)) return 'An empty list now gives 0 and says so, where it used to divide by zero.'
  return 'Here is how that part works today: the code reads it once when the page loads and keeps it for the session.'
}

function repoAnswer(message: string, turn: number): string {
  if (BUILD_WORDS.test(message)) return 'Agreed. That is small enough for one change: one button per row, the page’s own layout, nothing on the server. I have written it up below so you can build it.'
  if (turn === 0) return `Good question. I read the routes and the page that handles it. ${answerFor(message)} The nearest existing feature does the same for receipts, so there is a pattern to follow.`
  return 'That keeps it small. The parts it touches are the page and its row component; the API stays as it is.'
}

/** An answer streamed the way Claude streams: a file read, then the words a few at a time, then the whole message. */
export function streamText(text: string, read: string): StreamLine[] {
  const id = `msg_chat_${msg++}`
  const words = text.split(/(?<= )/)
  const lines: StreamLine[] = [{ type: 'stream_event', event: { type: 'message_start', message: { id } } }, ...readFile(id, read)]
  const tid = `${id}_t`
  lines.push({ type: 'stream_event', event: { type: 'message_start', message: { id: tid } } })
  for (let i = 0; i < words.length; i += 3)
    lines.push({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words.slice(i, i + 3).join('') } } })
  lines.push({ type: 'assistant', message: { id: tid, content: [{ type: 'text', text }] } })
  lines.push({ type: 'result', subtype: 'success', duration_ms: 2400 })
  return lines
}
