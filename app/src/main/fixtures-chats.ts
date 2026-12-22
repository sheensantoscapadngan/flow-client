// The demo's chats (design.md section 37), as the engine keeps them: a card's extra chats (each a session
// `chat:<id>` whose lines live with the card's other transcripts), whether the card's own conversation shown as a chat
// (Plan, a review's own chat) is closed, and the chats about a repository before there is a card. Turns stream the way
// the stand-in agent streams: a look at the code, then the answer word by word. A repo chat proposes what to build once
// the talk lands on something ("let's build it", or by its third turn), and Build this makes the card through New
// change's own stand-in (fixtures.ts createCard).
import type { CardChat, ChatBranches, ChatBrief, ChatRepo, ChatRepoRequest, RepoChat } from '../shared/chats'
import { NEW_CHAT_TITLE, titleFrom } from '../shared/chats'
import type { StreamLine } from '../shared/types'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
const now = () => new Date().toISOString()

/** The card's own conversations shown as chats, by the app's id, with their sessions (lib/flowchats.py
 * CARD_CONVERSATIONS). */
const CONVERSATIONS: Record<'build' | 'review', Record<string, string>> = { build: { plan: 'plan' }, review: { review: 'discuss' } }

/** The fixture repository: acme/app, checked out at /fixture/repo (fixtures.ts repos()). */
const APP: ChatRepo = { name: 'app', repo: '/fixture/repo', github: 'acme/app', branch: null }
const API: ChatRepo = { name: 'api', repo: null, github: 'acme/api', branch: null }

/** FLOW_APP_DEMO_OLD_CHATS=1: the demo's engine is one from before chats read a chosen branch (no `branch` on a
 * chat's repositories, no GET /api/chats/branches), so the app offers no branch. */
const oldChats = () => process.env.FLOW_APP_DEMO_OLD_CHATS === '1'

/** A repository as the demo's engine keeps it on a chat, from the app's request: /fixture/repo is acme/app. */
export function demoChatRepo(r: ChatRepoRequest): ChatRepo {
  const branch = r.branch ?? null
  return 'repo' in r
    ? { name: r.repo.split('/').pop() || r.repo, repo: r.repo, github: r.repo === '/fixture/repo' ? 'acme/app' : null, branch }
    : { name: r.github.split('/').pop() || r.github, repo: null, github: r.github, branch }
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

interface RepoChatRec extends Omit<RepoChat, 'branches'> {
  lines: StreamLine[]
  /** Proposals Not yet set aside: the next turn may propose again. */
  dismissed: number
}

export class DemoChats {
  /** Each card's extra chats, oldest first. */
  private cards = new Map<string, CardChat[]>()
  private repos = new Map<string, RepoChatRec>()
  /** The session of the turn that can edit, per card: only one at a time (the same lock as a discussion turn). */
  private editing = new Map<string, string>()
  /** The card's own conversations closed, by the app's id, per card. */
  private aside = new Map<string, Set<string>>()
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
      running: false, closed: false, cards: [], dismissed: 0,
      proposal: { title: pdf, notes: pdfNotes },
      lines: [
        ...exchange('Could people download their invoices as PDFs?', 'Yes. The invoices page already renders each invoice as HTML in `src/billing/invoice.tsx`, so a PDF can come from the same markup. There is no PDF library in the app yet; the API has one for receipts (`acme/api`, `receipts/pdf.ts`).', ago(48), 'src/billing/invoice.tsx'),
        ...exchange('Keep it to the app, one button per invoice. Same layout as the page.', 'Then the smallest change is a **Download PDF** button on each invoice row that prints the invoice view to PDF in the browser, with the page’s own print styles. Nothing on the server changes, and the layout stays the page’s.', ago(22)),
        { type: 'flow', event: 'proposal', title: pdf, notes: pdfNotes }
      ]
    })
    this.repos.set('rc-91b0de', {
      id: 'rc-91b0de', title: 'Empty states across the billing pages', repos: [APP, API], created: ago(60 * 26), updated: ago(60 * 20), turns: 2,
      running: false, closed: false, dismissed: 0, proposal: null,
      cards: [{ task: 'invoices-empty-state', title: 'Show an empty state on the invoices page' }],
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
      running: false, closed: false, dismissed: 0, proposal: null, cards: [],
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
      running: false, closed: true, dismissed: 0, proposal: null, cards: [],
      lines: exchange('A weekly digest email?', 'The API sends only one-off emails today (`mail/send.ts`); a digest would need a scheduled job, which it has none of yet.', ago(60 * 24 * 3))
    })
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

  repoNew(repos: ChatRepo[]): RepoChat {
    const id = `rc-${(Date.now() % 0xffffff).toString(16).padStart(6, '0')}${this.next++}`
    const c: RepoChatRec = { id, title: NEW_CHAT_TITLE, repos, created: now(), updated: null, turns: 0, running: false, closed: false, cards: [],
      proposal: null, lines: [], dismissed: 0 }
    this.repos.set(id, c)
    return publicChat(c)
  }

  repoAdd(id: string, repos: ChatRepo[]): RepoChat {
    const c = this.repo(id)
    const key = (r: ChatRepo) => (r.github ?? r.repo ?? r.name).toLowerCase()
    const have = new Set(c.repos.map(key))
    const added = repos.filter((r) => !have.has(key(r)))
    if (c.repos.length + added.length > 3) throw new Error('a chat is about up to 3 repositories')
    c.repos = [...c.repos, ...added]
    return publicChat(c)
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

  /** Which branch the chat reads of one of its repositories from its next turn on; null: its checkout as it is. */
  repoSetBranch(id: string, key: string, branch: string | null): RepoChat {
    const c = this.repo(id)
    const r = c.repos.find((x) => x.repo === key || x.github === key)
    if (!r) throw new Error(`${key} is not one of this chat's repositories`)
    if (branch && !demoChatBranches(r.github ?? r.repo ?? '')?.branches.some((b) => b.name === branch) && !/^(feature|fix|release)\//.test(branch)) {
      throw new Error(`${r.github ?? r.name} has no branch ${branch}, on this machine or on its origin`)
    }
    r.branch = branch
    return publicChat(c)
  }

  dismiss(id: string): RepoChat {
    const c = this.repo(id)
    c.proposal = null
    c.dismissed = c.turns
    return publicChat(c)
  }

  /** What to build from what was said, drafted now. */
  async brief(id: string): Promise<ChatBrief> {
    const c = this.repo(id)
    await sleep(700 / this.speed)
    return c.proposal ?? briefOf(c)
  }

  /** The chat's turn, streamed; the stream ends with a proposal when the talk has landed on something to build. */
  async repoTurn(id: string, message: string, push: (l: StreamLine) => void, stopped: () => boolean): Promise<void> {
    const c = this.repo(id)
    // Sending to a closed chat reopens it (bin/flow repo_chat_turn).
    c.closed = false
    const keep = (l: StreamLine) => (c.lines.push(l), push(l))
    if (!c.turns && c.title === NEW_CHAT_TITLE) c.title = titleFrom(message)
    c.running = true
    keep({ type: 'flow', event: 'turn_start', at: now(), text: message })
    try {
      const first = c.repos[0]
      const reading = c.repos.filter((r) => r.branch).map((r) => `${r.branch} of ${r.github ?? r.name}`)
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
      keep({ type: 'flow', event: 'turn_end', code: 0, at: now() })
      c.turns++
      c.updated = now()
      // A cheap pass reads the conversation: buildable once it is asked for, or by the third turn.
      if (c.turns > c.dismissed && (BUILD_WORDS.test(message) || c.turns >= 3)) {
        c.proposal = briefOf(c)
        keep({ type: 'flow', event: 'proposal', ...c.proposal })
      }
      keep({ type: 'flow', event: 'result', code: 0 })
    } finally {
      c.running = false
    }
  }

  /** The card Build this made: listed on the chat, and what was proposed is done. */
  built(id: string, task: string, title: string) {
    const c = this.repo(id)
    c.cards = [...c.cards, { task, title }]
    c.proposal = null
    c.dismissed = c.turns
    c.updated = now()
  }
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
  const { lines: _lines, dismissed: _dismissed, ...rest } = c
  const old = oldChats()
  return { ...rest, repos: rest.repos.map((r) => ({ ...r, branch: old ? null : r.branch })), cards: [...rest.cards], branches: !old && rest.repos.length > 0 }
}

/** The brief from what the person said: the first message as the title, every message as what was asked. */
function briefOf(c: RepoChatRec): ChatBrief {
  const said = c.lines.filter((l) => l.type === 'flow' && l.event === 'turn_start' && typeof l.text === 'string').map((l) => String(l.text).trim())
  const first = said[0] ?? c.title
  const title = titleFrom(first.replace(/^(idea:|could (we|people)|can (we|people)|should we|let'?s( build)?:?|what if we)\s*/i, '').replace(/\?+$/, ''))
  const t = title.charAt(0).toUpperCase() + title.slice(1)
  return {
    title: t,
    notes: [`${t}.`, '', 'From the chat:', ...said.map((s) => `- ${s.split('\n')[0]}`), '',
      ...c.repos.filter((r) => r.branch).map((r) => `Builds on ${r.branch}, the branch this chat read${c.repos.length > 1 ? ` of ${r.github ?? r.name}` : ''}.`),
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
function streamText(text: string, read: string): StreamLine[] {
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
