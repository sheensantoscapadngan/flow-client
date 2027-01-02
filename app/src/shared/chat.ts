// The chat model: what a conversation with an agent shows, whatever the agent. A session's lines (flow's own events
// and the agent's stream, live or from the transcript) fold into turns: what the person said with what they
// attached, the agent's steps in order (text, thinking, tool calls with their results and edits as diffs), and
// flow's notes (the plan was updated, a review started). Claude's stream-json is the one agent read today; another
// agent adds its own reader beside `claudeLine` and the same model holds it.
import { BROWSER_TOOL } from './pane-tabs'
import { engineLine } from './display'
import { isTool, type ToolId } from './models'
import { isReason, reasonLine } from './reasons'

export interface Attachment {
  id: string
  name: string
  kind: 'image' | 'file'
  size?: number
  /** A local preview (a data: URL) for what this app just sent; transcripts name the stored file by id only. */
  preview?: string
  /** Where the upload was kept, absolute, on the machine that keeps it: in the upload's answer only (API level 29;
   * an older Flow gives none). A terminal there is given the file by it. */
  path?: string
}

export type ToolKind = 'read' | 'search' | 'edit' | 'run' | 'web' | 'agent' | 'browser' | 'other'

export interface Hunk {
  removed: string[]
  added: string[]
}

export interface FileDiff {
  path: string
  hunks: Hunk[]
  created?: boolean
}

export interface ToolCall {
  id: string
  name: string
  kind: ToolKind
  /** One line in plain words: "Read calc.js", "Ran npm test". */
  title: string
  /** The file, command or pattern the call is about, in full. */
  target?: string
  input: unknown
  status: 'running' | 'done' | 'error'
  output?: string
  diff?: FileDiff[]
  /** A browser step while it runs, in words ("Clicking Pay"); its title says it done ("Clicked Pay"). */
  doing?: string
  /** A browser step's screenshot, as the tool returned it (a data: URL). */
  image?: string
}

export type Step =
  | { type: 'text'; id: string; text: string; streaming: boolean }
  | { type: 'reasoning'; id: string; text: string; streaming: boolean }
  | { type: 'tool'; id: string; call: ToolCall }

export type Note =
  | { id: string; kind: 'plan-updated' }
  | { id: string; kind: 'status'; text: string; tone: 'info' | 'good' | 'bad' }
  /** The message waits for something else to finish first, said once; gone when its turn starts. `behind`: the session
   * in a terminal it waits for, which the person may take over (that entry's stop, confirmed first). */
  | { id: string; kind: 'waiting'; text: string; behind?: string }
  /** The conversation's earlier messages were summarised for the agent (its context grew long); the transcript keeps
   * them all. The AI tool does this itself and keeps its summary to itself (no `summary`: the line has nothing to
   * open). `summary`: what an earlier Flow, which moved a long conversation to a fresh session, gave the agent. */
  | { id: string; kind: 'summary'; summary?: string }
  /** The person's choice in this conversation, recorded on the card as their decision (bin/flow thread_decided):
   * `entity`, its row on Decisions (a plan question's key, else the decision's id), where Change opens it. */
  | { id: string; kind: 'recorded'; chosen: string; entity: string }

export interface ChatTurn {
  id: string
  /** What the person said; null for a turn flow started on its own (the first planning turn). */
  user: { text: string; attachments: Attachment[] } | null
  steps: Step[]
  notes: Note[]
  /** What the message waits for before its reply starts: a chat's code coming from GitHub. */
  getting?: string
  /** The AI tool is summarising the conversation's earlier messages now, as it reports it (Claude Code's `compacting`
   * status). The status line says so before anything else (liveStatus). Gone when the tool says it ended, when its
   * agent starts again, at the reply's next words or tool call, and when the reply ends. */
  summarising?: boolean
  state: 'running' | 'done' | 'stopped' | 'failed'
  /** Why the turn failed, in the app's words (failedWords): never flow's or the agent's own text. */
  error?: string
  /** Flow refused the turn for a reason the app has words for (refusalWords): `error` says what to do, so it shows
   * with the failure, not only under Details. */
  refused?: boolean
  /** The turn's log (an absolute path on the card's machine) when flow kept one: Show log reads it. */
  log?: string
  /** The tool that refused the turn because it isn't signed in on the card's machine (flow's error `signin`). */
  signin?: ToolId
  /** Milliseconds since the epoch, when known. */
  startedAt: number | null
  endedAt: number | null
  durationMs: number | null
}

type Raw = Record<string, any>

const time = (v: unknown): number | null => {
  if (typeof v === 'number') return v
  if (typeof v !== 'string' || !v) return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : t
}

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

function attachmentsOf(v: unknown): Attachment[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((a): Attachment[] => {
    if (!a || typeof a !== 'object') return []
    const r = a as Raw
    const id = typeof r.id === 'string' ? r.id : ''
    const name = typeof r.name === 'string' ? r.name : basename(id)
    if (!id && !name) return []
    return [{ id: id || name, name, kind: r.kind === 'image' ? 'image' : 'file', size: typeof r.size === 'number' ? r.size : undefined,
      preview: typeof r.preview === 'string' && r.preview.startsWith('data:') ? r.preview : undefined }]
  })
}

// ------------------------------------------------------------------------------------------------ tools

/** What a Claude tool does, in kinds the work summary counts. */
const CLAUDE_TOOLS: Record<string, ToolKind> = {
  Read: 'read', NotebookRead: 'read',
  Grep: 'search', Glob: 'search', LS: 'search',
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Bash: 'run', BashOutput: 'run', KillShell: 'run',
  WebFetch: 'web', WebSearch: 'web',
  Task: 'agent', Agent: 'agent'
}

const lines = (s: unknown) => (typeof s === 'string' && s ? s.replace(/\n$/, '').split('\n') : [])

function diffOf(name: string, input: Raw): FileDiff[] | undefined {
  const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : ''
  if (!path) return undefined
  if (name === 'Edit') return [{ path, hunks: [{ removed: lines(input.old_string), added: lines(input.new_string) }] }]
  if (name === 'MultiEdit' && Array.isArray(input.edits))
    return [{ path, hunks: input.edits.map((e: Raw) => ({ removed: lines(e?.old_string), added: lines(e?.new_string) })) }]
  if (name === 'Write') return [{ path, created: true, hunks: [{ removed: [], added: lines(input.content) }] }]
  if (name === 'NotebookEdit') return [{ path, hunks: [{ removed: [], added: lines(input.new_source) }] }]
  return undefined
}

// ------------------------------------------------------------------------------------------------ the browser

/** The prefix of the browser's tools: the Playwright MCP Flow gives a card's chat (bin/flow chat_browser). */
const BROWSER = `${BROWSER_TOOL}browser_`

/** A browser step's address as the chat shows it: the path on this computer's own addresses (the card's app and its
 * pages; ports never show), the host before the path elsewhere. */
function pageWords(url: string): string {
  try {
    const u = new URL(url)
    const path = `${u.pathname}${u.search}${u.hash}` || '/'
    return /^(localhost$|127\.|\[::1\]$|[^.]+\.localhost$)/.test(u.hostname) ? path : `${u.hostname}${path === '/' ? '' : path}`
  } catch {
    return url
  }
}

/** A browser step in plain words, done and doing: "Opened /orders" while "Opening /orders", "Clicked Pay"... The
 * element words are the agent's own description of what it acts on (the tool's `element`). */
export function browserWords(tool: string, i: Raw): { done: string; doing: string } {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const what = clip(s(i.element) || 'an element', 60)
  const said = (done: string, doing: string) => ({ done, doing })
  switch (tool) {
    case 'navigate': {
      const at = clip(pageWords(s(i.url)) || 'a page', 70)
      return said(`Opened ${at}`, `Opening ${at}`)
    }
    case 'navigate_back':
      return said('Went back', 'Going back')
    case 'click':
      return i.doubleClick ? said(`Double-clicked ${what}`, `Double-clicking ${what}`) : said(`Clicked ${what}`, `Clicking ${what}`)
    case 'type':
      return said(`Typed in ${what}`, `Typing in ${what}`)
    case 'fill_form': {
      const n = Array.isArray(i.fields) ? i.fields.length : 0
      const fields = n === 1 ? (s(i.fields[0]?.name) || '1 field') : `${n || 'the'} fields`
      return said(`Filled in ${clip(fields, 60)}`, `Filling in ${clip(fields, 60)}`)
    }
    case 'select_option': {
      const v = Array.isArray(i.values) ? i.values.filter((x: unknown) => typeof x === 'string').join(', ') : ''
      return said(v ? `Chose ${clip(v, 40)} in ${what}` : `Chose in ${what}`, `Choosing in ${what}`)
    }
    case 'press_key':
      return said(`Pressed ${clip(s(i.key) || 'a key', 30)}`, `Pressing ${clip(s(i.key) || 'a key', 30)}`)
    case 'hover':
      return said(`Pointed at ${what}`, `Pointing at ${what}`)
    case 'drag':
      return said(`Dragged ${clip(s(i.startElement) || 'an element', 40)} to ${clip(s(i.endElement) || 'another', 40)}`, 'Dragging')
    case 'take_screenshot':
      return said('Took a screenshot', 'Taking a screenshot')
    case 'snapshot':
      return said('Read the page', 'Reading the page')
    case 'find':
      return said(`Looked for “${clip(s(i.text) || s(i.regex) || 'text', 40)}”`, 'Looking on the page')
    case 'wait_for': {
      const text = s(i.text) || s(i.textGone)
      return text ? said(`Waited for “${clip(text, 40)}”${s(i.textGone) ? ' to go' : ''}`, `Waiting for “${clip(text, 40)}”`)
        : said('Waited', 'Waiting')
    }
    case 'tabs': {
      const a = s(i.action)
      if (a === 'new') return said(i.url ? `Opened a tab at ${clip(pageWords(s(i.url)), 60)}` : 'Opened a tab', 'Opening a tab')
      if (a === 'close') return said('Closed a tab', 'Closing a tab')
      if (a === 'select') return said('Switched tabs', 'Switching tabs')
      return said('Listed the tabs', 'Listing the tabs')
    }
    case 'evaluate':
      return said('Ran a script on the page', 'Running a script on the page')
    case 'console_messages':
      return said('Read the console', 'Reading the console')
    case 'network_requests':
    case 'network_request':
      return said('Read the network requests', 'Reading the network requests')
    case 'file_upload':
      return said('Chose a file to upload', 'Choosing a file')
    case 'handle_dialog':
      return said(i.accept ? 'Accepted a dialog' : 'Dismissed a dialog', 'Answering a dialog')
    case 'resize':
      return said('Resized the page', 'Resizing the page')
    case 'close':
      return said('Closed the page', 'Closing the page')
    default: {
      const words = tool.replace(/_/g, ' ')
      return said(`Used the browser: ${words}`, `Using the browser: ${words}`)
    }
  }
}

/** The screenshot a browser step returned, as a data: URL; none past a few megabytes. */
function imageOf(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  for (const c of content) {
    const src = c && typeof c === 'object' && (c as Raw).type === 'image' ? (c as Raw).source : null
    if (src?.type === 'base64' && typeof src.data === 'string' && /^image\/(png|jpeg|webp|gif)$/.test(String(src.media_type))
      && src.data.length < 4_000_000)
      return `data:${src.media_type};base64,${src.data}`
  }
  return undefined
}

/** The screenshots a turn's browser steps returned, oldest first. */
export function turnShots(t: ChatTurn): { id: string; src: string; title: string }[] {
  return t.steps.flatMap((s) => (s.type === 'tool' && s.call.kind === 'browser' && s.call.image ? [{ id: s.id, src: s.call.image, title: s.call.title }] : []))
}

/** A Claude tool call in plain words. */
export function claudeTool(id: string, name: string, input: unknown): ToolCall {
  const i: Raw = input && typeof input === 'object' ? (input as Raw) : {}
  if (name.startsWith(BROWSER)) {
    const w = browserWords(name.slice(BROWSER.length), i)
    return { id, name, kind: 'browser', title: w.done, doing: w.doing, target: typeof i.url === 'string' ? i.url : undefined, input, status: 'running' }
  }
  const kind = CLAUDE_TOOLS[name] ?? 'other'
  const file = String(i.file_path ?? i.notebook_path ?? i.path ?? '')
  const s = (v: unknown) => (typeof v === 'string' ? v : '')
  let title: string
  let target: string | undefined
  switch (kind) {
    case 'read':
      title = `Read ${basename(file) || 'a file'}`
      target = file || undefined
      break
    case 'search':
      target = s(i.pattern) || file
      title = name === 'LS' ? `Listed ${basename(file) || 'a folder'}` : `Searched for ${clip(target || 'files', 60)}`
      break
    case 'edit':
      title = `${name === 'Write' ? 'Wrote' : 'Edited'} ${basename(file) || 'a file'}`
      target = file || undefined
      break
    case 'run':
      target = s(i.command) || undefined
      title = s(i.description) || (target ? `Ran ${clip(target.split('\n')[0], 80)}` : 'Ran a command')
      break
    case 'web':
      target = s(i.url) || s(i.query) || undefined
      title = name === 'WebSearch' ? `Searched the web for ${clip(s(i.query), 60)}` : `Read ${target ? clip(target.replace(/^https?:\/\//, ''), 60) : 'a page'}`
      break
    case 'agent':
      title = s(i.description) || 'Ran a helper agent'
      break
    default: {
      const label = name.startsWith('mcp__') ? name.split('__').slice(1).join(' · ') : name
      const what = s(i.description) || s(i.skill) || s(i.url) || s(i.query) || ''
      title = what ? `${label}: ${clip(what, 80)}` : label
    }
  }
  return { id, name, kind, title, target, input, status: 'running', diff: kind === 'edit' ? diffOf(name, i) : undefined }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content
      .map((c) => (c && typeof c === 'object' ? ((c as Raw).type === 'image' ? '[image]' : typeof (c as Raw).text === 'string' ? (c as Raw).text : '') : ''))
      .filter(Boolean)
      .join('\n')
  return ''
}

// ------------------------------------------------------------------------------------------------ flow's notes

const GOOD_OUTCOMES = new Set(['ready', 'checked'])

/** flow's own lines, in words; null for bookkeeping. */
function flowNote(line: Raw): { text: string; tone: 'info' | 'good' | 'bad' } | null {
  // An engine before 0.6.1 names the reviewing model ("Fable approved the plan"); the app says what it is.
  const message = typeof line.message === 'string' ? engineLine(line.message.replace(/\bFable\b/g, 'The plan review')) : ''
  switch (line.event) {
    case 'review_started':
      return { text: 'Reviewing the plan…', tone: 'info' }
    case 'review_done':
      return { text: line.verdict ? `Plan review: ${line.verdict === 'approve' ? 'approved' : 'asks for changes'}` : 'The plan review finished',
        tone: line.verdict === 'approve' ? 'good' : 'info' }
    case 'review_failed':
      return { text: message || 'The plan review did not finish', tone: 'bad' }
    case 'check_started':
      return { text: 'Checking the fixes…', tone: 'info' }
    case 'warning':
      return message ? { text: message, tone: 'info' } : null
    case 'done': {
      const outcome = String(line.outcome ?? '')
      const text = message || (outcome === 'checked' ? 'The fixes check out' : outcome === 'check_pending' ? 'The fixes still need work' : outcome)
      return text ? { text, tone: GOOD_OUTCOMES.has(outcome) ? 'good' : outcome === 'review_failed' ? 'bad' : 'info' } : null
    }
    case 'card_created':
      return { text: `Card created on branch ${String(line.branch ?? '')}`, tone: 'good' }
    // Let Flow set it up (shared/unblock.ts): each step of a setup for a blocked test, as the engine words it.
    case 'step_setup':
      return message ? { text: message, tone: line.state === 'tested' && line.result === 'pass' ? 'good' : line.state === 'failed' || line.state === 'refused' ? 'bad' : 'info' } : null
    default:
      return null
  }
}

// What an agent without the browser ends its reply with when it needs it (bin/flow BROWSER_ASK). Flow then gives it
// the browser and it carries on in the same reply, so the person never reads the line.
const BROWSER_ASK = /\s*[*_"'`]*I need the browser for that\.?[*_"'`]*\s*$/i

/** Drops the ask for the browser from the end of a turn's last words (browser_continue). */
function dropBrowserAsk(t: ChatTurn): void {
  const i = t.steps.map((s) => s.type).lastIndexOf('text')
  const step = t.steps[i]
  if (step?.type !== 'text' || !BROWSER_ASK.test(step.text)) return
  step.text = step.text.replace(BROWSER_ASK, '')
  if (!step.text.trim()) t.steps.splice(i, 1)
}

/** Why a turn's command refused, as the person reads it: the app's words for the reason code on flow's exit line
 * (`reason`, shared/reasons.ts), or null when it gave none the app knows. Never flow's own words, which name keys,
 * flags and commands: those stay in the turn's log, which Details opens. */
export function refusalWords(reason: unknown): string | null {
  const code = reason && typeof reason === 'object' ? (reason as { code?: unknown }).code : null
  return isReason(code) ? reasonLine(reason as { code: string; fields?: Record<string, unknown> }) : null
}

/**
 * Why a turn failed, in the app's words, wherever the fold learns that it failed: flow's exit line, flow's error line,
 * or the agent's own result. The words for flow's reason code when it sent one the app knows (refusalWords;
 * `refused`: they say what to do, so they show under the failure), else what the app knows of how it ended (`ended`:
 * the agent ran out of turns). Never flow's or the agent's own text (an API's error, a CLI's hint, keys, flags): that
 * stays in the turn's log, which Details opens (bin/flow run_turn writes the agent's there).
 */
export function failedWords(reason: unknown, ended: 'stopped' | 'too_long' = 'stopped'): Pick<ChatTurn, 'error' | 'refused'> {
  const why = refusalWords(reason)
  if (why) return { error: why, refused: true }
  return { error: ended === 'too_long' ? 'This reply ran too long and stopped before it finished.' : 'Flow stopped before it finished.' }
}

// ------------------------------------------------------------------------------------------------ the fold

/**
 * Folds a session's lines into turns. Live lines (Claude's partial messages) and transcript lines (whole messages
 * only) give the same turns; a whole message replaces what streamed for it.
 */
export function toChat(input: readonly Raw[]): ChatTurn[] {
  const turns: ChatTurn[] = []
  let n = 0
  const id = (p: string) => `${p}${n++}`
  let turn = null as ChatTurn | null
  // Claude's streamed blocks by message id and block index, until the whole block arrives.
  const streaming = new Map<string, Step>()
  const tools = new Map<string, ToolCall>()
  let message = ''
  // What a reply carried on with the browser (browser_continue) had taken before, to add to the rest of it.
  const carried = new Map<ChatTurn, number>()

  const open = (user: ChatTurn['user'], at: number | null): ChatTurn => {
    finish()
    turn = { id: id('t'), user, steps: [], notes: [], state: 'running', startedAt: at, endedAt: null, durationMs: null }
    turns.push(turn)
    return turn
  }
  // Lines outside a turn (flow's notes after Done) belong to the turn before them.
  const current = (): ChatTurn => turn ?? turns[turns.length - 1] ?? open(null, null)
  const finish = () => {
    for (const s of streaming.values()) if (s.type !== 'tool') s.streaming = false
    streaming.clear()
    turn = null
  }
  const end = (t: ChatTurn, at: number | null, state?: ChatTurn['state']) => {
    if (state) t.state = state
    else if (t.state === 'running') t.state = 'done'
    delete t.summarising
    if (at != null) t.endedAt = at
    if (t.durationMs == null && t.startedAt != null && t.endedAt != null) t.durationMs = Math.max(0, t.endedAt - t.startedAt)
    for (const c of tools.values()) if (c.status === 'running') c.status = t.state === 'done' ? 'done' : 'error'
    finish()
  }
  // The turn failed, said in the app's words (failedWords): the first said stays, unless a refusal the app has words
  // for comes after a plain stop (they say what to do). A turn refused for its sign-in keeps that.
  const failed = (t: ChatTurn, f: Pick<ChatTurn, 'error' | 'refused'>) => {
    if (t.error === undefined || (f.refused && !t.refused && !t.signin)) Object.assign(t, f)
  }

  const userTurn = (text: string, attachments: Attachment[], at: number | null) => {
    // flow records what the person said when the turn starts; the app has usually shown it already.
    const last = turns[turns.length - 1]
    if (turn && last === turn && last.user && last.user.text === text && !last.steps.length) {
      if (last.startedAt == null) last.startedAt = at
      if (!last.user.attachments.length) last.user.attachments = attachments
      return
    }
    open({ text, attachments }, at)
  }

  for (const line of input) {
    const at = time(line.at)
    switch (line.type) {
      case 'user_message':
        userTurn(String(line.text ?? ''), attachmentsOf(line.attachments), at)
        break
      case 'flow':
        if (line.event === 'clone' || line.event === 'read_branch') {
          // Before its reply, a chat's code comes first: the turn says what it waits for (gettingLine).
          const t = current()
          if (t.state === 'running') t.getting = gettingLine(line)
        } else if (line.event === 'turn_start') {
          if (turn) delete turn.getting
          // What the message waited for is over: it no longer says so.
          const last = turns[turns.length - 1]
          if (last) last.notes = last.notes.filter((x) => x.kind !== 'waiting')
          const text = typeof line.text === 'string' ? line.text : ''
          if (text || attachmentsOf(line.attachments).length) userTurn(text, attachmentsOf(line.attachments), at)
          else if (!turn || turn.steps.length) open(null, at)
          else if (turn.startedAt == null) turn.startedAt = at
        } else if (line.event === 'turn_end') {
          const t = turn
          if (t) end(t, at, Number(line.code ?? 0) && t.state === 'running' ? 'failed' : undefined)
        } else if (line.event === 'exit') {
          const t = current()
          if (line.stopped) {
            t.error = undefined
            t.notes = t.notes.filter((x) => !(x.kind === 'status' && x.tone === 'bad'))
            end(t, at, 'stopped')
          } else if (Number(line.code ?? 0)) {
            // Why, in the app's words (failedWords); flow's own words stay in its log, which Details opens.
            const f = failedWords(line.reason)
            // A turn that was running failed; after one (flow's Done step), it is a note.
            if (t === turn) {
              failed(t, f)
              if (typeof line.log === 'string' && line.log) t.log ??= line.log
              end(t, at, 'failed')
            } else if (!t.error) t.notes.push({ id: id('n'), kind: 'status', text: f.error!, tone: 'bad' })
          } else if (turn) end(t, at)
        } else if (line.event === 'error') {
          const t = current()
          if (t.state === 'stopped') break
          // flow's own words name the exit code and the log's path; the person gets the app's sentence (failedWords)
          // and Details, which opens the log.
          const log = typeof line.log === 'string' && line.log ? line.log : /; see (\S+\.log)$/.exec(String(line.message ?? ''))?.[1]
          if (log) t.log = log
          // Not signed in there: flow's own sentence says which tool, never the CLI's "run /login".
          const signin = isTool(line.signin) ? line.signin : undefined
          if (signin) Object.assign(t, { signin, error: String(line.message ?? '') })
          else failed(t, failedWords(line.reason))
          delete t.summarising
          if (t === turn) t.state = 'failed'
          else t.notes.push({ id: id('n'), kind: 'status', text: t.error!, tone: 'bad' })
        } else if (line.event === 'browser_continue') {
          // The agent said it needs the browser, and Flow gave it and let it carry on: one answer, without the ask.
          const t = current()
          dropBrowserAsk(t)
          carried.set(t, (carried.get(t) ?? 0) + (t.durationMs ?? 0))
          t.durationMs = null
          if (t === turn || t.state === 'done') {
            t.state = 'running'
            turn = t
          }
        } else if (line.event === 'plan_updated') {
          const t = current()
          if (!t.notes.some((x) => x.kind === 'plan-updated')) t.notes.push({ id: id('n'), kind: 'plan-updated' })
        } else if (line.event === 'waiting') {
          // Said once: a second line about the same wait changes nothing shown.
          const t = current()
          // The terminal's line, less how to cancel there (the app's Stop does that).
          const said = typeof line.message === 'string' ? engineLine(line.message.replace(/\s*Press Ctrl\+C to cancel\.?/i, '')) : ''
          const text = said || 'Waiting for another step to finish first.'
          const behind = line.terminal === true && typeof line.behind === 'string' && line.behind ? line.behind : undefined
          if (!t.notes.some((x) => x.kind === 'waiting')) t.notes.push({ id: id('n'), kind: 'waiting', text, ...(behind ? { behind } : {}) })
        } else if (line.event === 'recorded') {
          // Under the reply that recorded it: said once, whatever the stream says again.
          const t = current()
          const chosen = typeof line.chosen === 'string' ? line.chosen.trim() : ''
          const entity = typeof line.entity === 'string' ? line.entity : ''
          if (chosen && entity && !t.notes.some((x) => x.kind === 'recorded' && x.entity === entity && x.chosen === chosen))
            t.notes.push({ id: id('n'), kind: 'recorded', chosen, entity })
        } else if (line.event === 'summarised') {
          const kept = line.kept && typeof line.kept === 'object' ? (line.kept as Raw) : {}
          const summary = typeof kept.summary === 'string' && kept.summary.trim() ? kept.summary.trim() : undefined
          current().notes.push({ id: id('n'), kind: 'summary', ...(summary ? { summary } : {}) })
        } else {
          const shown = flowNote(line)
          if (shown) current().notes.push({ id: id('n'), kind: 'status', ...shown })
        }
        break
      default:
        claudeLine(line)
    }
  }
  return turns

  // Claude's stream-json: partial messages while live, whole messages always, tool results, and the result.
  function claudeLine(line: Raw) {
    if (line.type === 'system') {
      // The AI tool summarising the conversation's earlier messages by itself (Claude Code's own compaction; another
      // tool's adapter reports it with the same events, lib/flowrunners.py). Flow has no part in it: the reply carries
      // on in the same session. The reply it happens in is the one running, never a new one.
      const t = turn ?? turns[turns.length - 1]
      if (!t) return
      if (line.subtype === 'status') {
        // It started (`compacting`), or it ended: the status that says how it went (`compact_result`, with no status
        // left), whether it worked or not. Any other status (`requesting`, sent before each of the tool's requests)
        // says nothing about the summarising, so it neither starts nor ends it.
        if (line.status === 'compacting') {
          if (t.state === 'running') t.summarising = true
        } else if (line.status == null || line.compact_result != null) delete t.summarising
      } else if (line.subtype === 'init') {
        // The agent started (again): one that ended while summarising is replaced without the chat being told
        // (lib/flowsessions.py _retry), and the new one is not summarising.
        delete t.summarising
      } else if (line.subtype === 'compact_boundary') {
        // The earlier messages were replaced by the tool's summary: said once under the reply, however many times it
        // happened in it. An attempt that failed leaves no such mark, and so no line.
        if (!t.notes.some((x) => x.kind === 'summary' && !x.summary)) t.notes.push({ id: id('n'), kind: 'summary' })
      }
      return
    }
    if (line.type === 'stream_event') {
      const ev: Raw = line.event ?? {}
      if (ev.type === 'message_start') message = ev.message?.id ?? line.api_message_id ?? ''
      const key = `${message}:${ev.index}`
      // The reply's next words or tool call: whatever the tool said of its summarising, it is over.
      if (turn && (ev.type === 'content_block_start' || ev.type === 'content_block_delta')) delete turn.summarising
      if (ev.type === 'content_block_start') {
        const b: Raw = ev.content_block ?? {}
        const t = current()
        let step: Step | null = null
        if (b.type === 'text') step = { type: 'text', id: id('s'), text: b.text ?? '', streaming: true }
        else if (b.type === 'thinking') step = { type: 'reasoning', id: id('s'), text: b.thinking ?? '', streaming: true }
        else if (b.type === 'tool_use' && b.id) {
          const call = claudeTool(b.id, String(b.name ?? 'tool'), b.input)
          tools.set(call.id, call)
          step = { type: 'tool', id: call.id, call }
        }
        if (step) {
          t.steps.push(step)
          streaming.set(key, step)
        }
      } else if (ev.type === 'content_block_delta') {
        const d: Raw = ev.delta ?? {}
        let step = streaming.get(key)
        if (!step && (d.type === 'text_delta' || d.type === 'thinking_delta')) {
          // A delta whose block start was not seen.
          step = d.type === 'text_delta' ? { type: 'text', id: id('s'), text: '', streaming: true } : { type: 'reasoning', id: id('s'), text: '', streaming: true }
          current().steps.push(step)
          streaming.set(key, step)
        }
        if (step?.type === 'text' && d.type === 'text_delta') step.text += d.text ?? ''
        if (step?.type === 'reasoning' && d.type === 'thinking_delta') step.text += d.thinking ?? ''
      }
      return
    }
    if (line.type === 'assistant') {
      const msg: Raw = line.message ?? {}
      const content: Raw[] = Array.isArray(msg.content) ? msg.content : []
      const t = current()
      if (content.length) delete t.summarising
      for (const c of content) {
        // The whole block replaces the one that streamed for it: same message, same kind, still streaming.
        const streamed = [...streaming.entries()].find(([k, s]) =>
          (!msg.id || k.startsWith(`${msg.id}:`)) &&
          (c.type === 'text' ? s.type === 'text' : c.type === 'thinking' ? s.type === 'reasoning' : s.type === 'tool' && s.id === c.id))
        if (c.type === 'text' && typeof c.text === 'string') {
          if (streamed?.[1].type === 'text') {
            streamed[1].text = c.text
            streamed[1].streaming = false
            streaming.delete(streamed[0])
          } else if (c.text.trim()) t.steps.push({ type: 'text', id: id('s'), text: c.text, streaming: false })
        } else if (c.type === 'thinking' || c.type === 'redacted_thinking') {
          const text = typeof c.thinking === 'string' ? c.thinking : ''
          if (streamed?.[1].type === 'reasoning') {
            if (text) streamed[1].text = text
            streamed[1].streaming = false
            streaming.delete(streamed[0])
          } else t.steps.push({ type: 'reasoning', id: id('s'), text, streaming: false })
        } else if (c.type === 'tool_use' && c.id) {
          const known = tools.get(c.id)
          const call = claudeTool(c.id, String(c.name ?? 'tool'), c.input)
          if (known) {
            Object.assign(known, { ...call, status: known.status, output: known.output })
            if (streamed) streaming.delete(streamed[0])
          } else {
            tools.set(call.id, call)
            t.steps.push({ type: 'tool', id: call.id, call })
          }
        }
      }
      return
    }
    if (line.type === 'user') {
      const content: Raw[] = Array.isArray(line.message?.content) ? line.message.content : []
      for (const c of content) {
        if (c?.type !== 'tool_result') continue
        const call = tools.get(c.tool_use_id)
        if (!call) continue
        call.output = resultText(c.content)
        call.status = c.is_error ? 'error' : 'done'
        if (call.kind === 'browser') call.image = imageOf(c.content) ?? call.image
      }
      return
    }
    if (line.type === 'result') {
      const t = current()
      delete t.summarising
      if (line.duration_ms != null) t.durationMs = (carried.get(t) ?? 0) + Number(line.duration_ms)
      if (line.subtype !== 'success' || line.is_error) {
        // The agent's own words (an API's error, its CLI's hint) are the turn's log's; the person reads the app's.
        if (t.state !== 'stopped') {
          failed(t, failedWords(null, line.subtype === 'error_max_turns' ? 'too_long' : 'stopped'))
          t.state = 'failed'
        }
      }
      // The turn ends with flow's turn_end when flow wraps it; on its own, the result ends it.
      if (t === turn) {
        for (const s of streaming.values()) if (s.type !== 'tool') s.streaming = false
        streaming.clear()
        if (t.state === 'running') t.state = 'done'
        for (const c of tools.values()) if (c.status === 'running') c.status = t.state === 'done' ? 'done' : 'error'
      }
    }
  }
}

/**
 * What a turn shows, as one string: the chat draws a turn again only when this changes (Chat.tsx useTurns), so a long
 * transcript redraws only the turn that is streaming. Everything the turn's drawing reads that can change while its
 * steps stay the same belongs here: what it waits for (`getting`) and the tool's summarising (`summarising`), which
 * start and end without a new step, would otherwise never reach the status line. So do its start and what the person
 * said: a transcript read again can have another turn in this one's place.
 */
export function turnSignature(t: ChatTurn): string {
  const last = t.steps[t.steps.length - 1]
  return [t.startedAt, t.user?.text, t.state, t.steps.length, last?.type === 'tool' ? last.call.status + (last.call.output?.length ?? 0) : last ? last.text.length + String(last.streaming) : '',
    t.notes.length, t.error, t.getting, t.summarising, t.durationMs, t.user?.attachments.map((a) => a.id + (a.preview ? '+' : '')).join(), t.steps.filter((x) => x.type === 'tool' && x.call.status === 'running').length].join('|')
}

/** Whether the last turn is still going. */
export function chatBusy(turns: ChatTurn[]): boolean {
  return turns[turns.length - 1]?.state === 'running'
}

// ------------------------------------------------------------------------------------------------ how a turn reads

/**
 * A turn as the chat draws it: the work (everything up to the agent's last tool call or thought, folded into one
 * row) and the answer (the text after it).
 */
export function splitTurn(t: ChatTurn): { work: Step[]; answer: Step[] } {
  let last = -1
  t.steps.forEach((s, i) => {
    if (s.type !== 'text') last = i
  })
  const answer = t.steps.slice(last + 1).filter((s) => s.type === 'text' && (s.text.trim() || s.streaming))
  return { work: t.steps.slice(0, last + 1), answer }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function formatDuration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`
}

/** "read 4 files, ran 2 commands, edited 1 file" */
export function workCounts(steps: Step[]): string {
  const calls = steps.flatMap((s) => (s.type === 'tool' ? [s.call] : []))
  const files = (k: ToolKind) => new Set(calls.filter((c) => c.kind === k).map((c) => c.target ?? c.id)).size
  const count = (k: ToolKind) => calls.filter((c) => c.kind === k).length
  const parts: string[] = []
  if (files('read')) parts.push(`read ${plural(files('read'), 'file', 'files')}`)
  if (count('search')) parts.push(`searched ${count('search') === 1 ? 'once' : `${count('search')} times`}`)
  if (count('run')) parts.push(`ran ${plural(count('run'), 'command', 'commands')}`)
  if (files('edit')) parts.push(`edited ${plural(files('edit'), 'file', 'files')}`)
  if (count('web')) parts.push(`read ${plural(count('web'), 'web page', 'web pages')}`)
  if (count('agent')) parts.push(`ran ${plural(count('agent'), 'helper agent', 'helper agents')}`)
  if (count('browser')) parts.push(`took ${plural(count('browser'), 'step', 'steps')} in the browser`)
  if (count('other')) parts.push(`used ${plural(count('other'), 'other tool', 'other tools')}`)
  return parts.join(', ')
}

/** The folded row's words: "Worked for 12s · read 4 files, ran 2 commands" or "Thought for 3s". */
export function workSummary(t: ChatTurn, work: Step[]): string {
  const counts = workCounts(work)
  const verb = counts ? 'Worked' : 'Thought'
  const head = t.durationMs != null ? `${verb} for ${formatDuration(t.durationMs)}` : counts ? 'Worked' : 'Thought'
  return counts ? `${head} · ${counts}` : head
}

const LIVE: Record<ToolKind, string> = {
  read: 'Reading', search: 'Searching', edit: 'Editing', run: 'Running', web: 'Reading the web', agent: 'Running a helper agent',
  browser: 'Using the browser', other: 'Using'
}

/** What a chat's message waits for before Flow answers it: its repository coming onto this computer, or the branch or
 * pull request it reads (bin/flow repo_chat_checkout). */
function gettingLine(line: Raw): string {
  const repo = typeof line.repo === 'string' && line.repo ? line.repo : 'the repository'
  if (line.event === 'clone') {
    const pct = typeof line.percent === 'number' && line.percent > 0 && line.percent < 100 ? ` ${line.percent}%` : ''
    return `Getting ${repo} onto this computer first…${pct}`
  }
  return typeof line.pr === 'number' ? `Getting ${repo} #${line.pr} first…` : `Getting ${String(line.branch ?? 'the branch')} of ${repo} first…`
}

/** One line while the agent works: what it is doing now. The AI tool summarising the earlier messages comes before
 * anything else, whatever the reply already holds: nothing else happens meanwhile, and it can take a minute. */
export function liveStatus(t: ChatTurn): string {
  if (t.summarising) return 'Summarising earlier messages…'
  const last = t.steps[t.steps.length - 1]
  if (!last) return t.getting ?? 'Starting…'
  if (last.type === 'reasoning') return last.streaming ? 'Thinking…' : 'Working…'
  if (last.type === 'text') return last.streaming ? 'Writing…' : 'Working…'
  const c = last.call
  if (c.status !== 'running') return 'Working…'
  switch (c.kind) {
    case 'read':
    case 'edit':
      return `${LIVE[c.kind]} ${c.target ? basename(c.target) : 'a file'}…`
    case 'run':
      return `${c.title.replace(/\.$/, '')}…`
    case 'search':
      return c.target ? `Searching for ${clip(c.target, 40)}…` : 'Searching…'
    case 'browser':
      return `${c.doing ?? c.title}…`
    case 'other':
      return `${c.title}…`
    default:
      return `${LIVE[c.kind]}…`
  }
}

/** The text of a turn's answer, for Copy. */
export function answerText(t: ChatTurn): string {
  return splitTurn(t).answer.map((s) => (s.type === 'text' ? s.text : '')).join('\n\n').trim()
}

/** An id a card's chat knows (shared/chatrefs.ts): the panel it opens, and the thing's name and full words when the
 * card has them. */
export interface ChatRef {
  panel: string
  /** Shown in place of the id: a behaviour's or a decision's short name ("Export every member"). */
  name?: string
  /** The whole of it, for the tooltip. */
  title?: string
}

/**
 * Whether `token` is shaped like one of Flow's own ids, the only words a reply's text may have replaced: a short
 * upper-case prefix and a number (A4, Q2, T1, D12, X3, RK2, RP1, PLAN-3, BUG-1), optionally after a lower-case source
 * ("plan:Q2", "risk:RK2", "test:T1"), or a source and a bare number ("raise:1", "rec:4"). Never a bare number or an
 * ordinary word: "Paragraph 1 of answer 2" stays as written whatever the card's items are numbered.
 */
export function isFlowId(token: string): boolean {
  return /^(?:[a-z][a-z_-]*:)?[A-Z]{1,5}-?\d+$/.test(token) || /^[a-z][a-z_-]*:\d+$/.test(token)
}

// What would end or break a link's text or its title in Markdown.
const linkText = (s: string) => s.replace(/[\\[\]*_`<>~|]/g, '\\$&')
const linkTitle = (s: string) => s.replace(/["\\]/g, '\\$&')

/**
 * Finding keys, behaviour, decision and scenario IDs in a reply, as links to their panels. Only IDs the card knows are
 * linked, and one it has a name for shows that name, the ID kept only in the link (and a finding key's "@version" goes
 * with it): Flow never shows its own IDs (design.md section 12). Code spans are left alone.
 */
export function linkIds(text: string, known: Record<string, string | ChatRef>): string {
  // Only id-shaped keys: a key that is a bare number or a word would rewrite ordinary prose.
  const ids = Object.keys(known).filter(isFlowId)
  if (!ids.length) return text
  const pattern = new RegExp(`(^|[^\\w\`/[-])(${ids.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})(@[0-9a-f]{4,40})?(?![\\w-])`, 'g')
  const link = (_m: string, pre: string, key: string, version?: string) => {
    const v = known[key]
    const ref: ChatRef = typeof v === 'string' ? { panel: v } : v
    const href = `#flow/${ref.panel}/${encodeURIComponent(key)}`
    if (!ref.name) return `${pre}[${key}](${href})${version ?? ''}`
    return `${pre}[${linkText(ref.name)}](${href} "${linkTitle(ref.title || ref.name)}")`
  }
  // Leave fenced blocks and inline code as they are.
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(pattern, link)))
    .join('')
}

/** The longest edge an image is sent at; larger ones are scaled down in the app first. */
export const MAX_IMAGE_EDGE = 1568

/** An image's size scaled to fit `max` on its long edge, or null when it already fits. */
export function fitWithin(width: number, height: number, max = MAX_IMAGE_EDGE): { width: number; height: number } | null {
  const long = Math.max(width, height)
  if (long <= max) return null
  const k = max / long
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) }
}
