// A DataSource over flow's own service: `flow home start --json` gives {port, token, version}; every /api/ call
// carries the token. The endpoints follow app/docs/design.md section 3. The token stays in the main process.
import { toMarkSet, toMeaningAnswer, type MeaningAsk, type ReadSeen } from '../shared/readmarks'
import type { LanesPatch, LanesView } from '../shared/lanes'
import type { MachineStorage } from '../shared/storage'
import { toLine } from '../shared/line'
import type { TestingSettings } from '../shared/unblock'
import type { ModelCheck, ModelsPatch, ModelsView, ToolId } from '../shared/models'
import { runs, settleStops, summarize } from '../shared/logic'
import { toFirstSeen } from '../shared/early'
import { apiError, FLOW_BUSY } from '../shared/errors'
import { onCard, type IntentAnswer, type IntentBody } from '../shared/intent'
import { isReason } from '../shared/reasons'
import { boardMemory, tileRead, tilesListed, tileUnread } from '../shared/steady'
import { toBranches, toMyTickets, toRepoSearch, type Branches, type MyTickets, type RepoSearch } from '../shared/repos'
import { toCardRepos } from '../shared/multi'
import { prRef, toCommentsPosted } from '../shared/review'
import { toDeleteCheck, toDone, toMerge, type MergeMethod } from '../shared/done'
import { asRework, toWorking } from '../shared/progress'
import { REPAIR_TASK } from '../shared/machines'
import type { ActionName, ActionOptions, BatchDecision, BrowserInfo, CardRequest, PrAddition, PrInfo, ReviewRequest, WaitingPr, DecisionChoice, FlowEvent, OwnFinding, Reached, ScreenComment, StreamLine, TaskStatus, TaskSummary } from '../shared/types'
import { toConnections, toLookup, type Connection, type TicketLookup } from '../shared/tickets'
import { flowRun } from './flow'
import { checkEnv } from './doctor'
import type { Attachment } from '../shared/chat'
import type { TryAsk } from '../shared/tryit'
import type { AppAction, EngineSlot } from '../shared/browser'
import { cardRecord, historyOf, intoRepo, toRepoRecord, type DecisionRequest, type EvidenceRequest, type RepoRecord } from '../shared/record'
import { toDraft, type Draft, type DraftAsk } from '../shared/draft'
import { toCardSearch, type CardSearch } from '../shared/search'
import type { CaseOp, CaseResult } from '../shared/tests'
import type { StepMark, StepUnblock } from '../shared/step'
import type { RetestAnswer, RetestQueue } from '../shared/retest'
import { replayRefusal, type ReplayStart } from '../shared/replay'
import type { CommentAbout, CommentDraft, FileAt } from '../shared/behaviour'
import type { PatchEntry } from '../shared/diff'
import { toRepliesPosted, type RoundReply } from '../shared/rounds'
import { ServiceUnavailable, type ChatOp, type DataSource, type LiveProgress, type SessionKind, type TurnOptions, type Upload } from './datasource'
import { OLD_CHANGE, startBody, startEvent, TOP_OFFER_BODY, toTopOffer, type ChatStart, type TopOffer } from '../shared/chatchanges'
import { toCardChat, toCardChats, toChatBranches, toNewer, toPullLookup, toRepoChat, toRepoChats, type CardChat, type ChatBranches, type ChatRepoRequest, type NewerCommits, type PullLookup, type RepoChat } from '../shared/chats'
import { serviceMachines, type MachinesApi } from './machines'
import { drop, httpFetch, type HttpInit } from './http'
import { toAddress, toPosted, type AddressDecision, type AddressView, type FixOptions } from '../shared/address'
import { toSavedLogins, type SavedLogin } from '../shared/test-logins'
import { inboxPath, toGlance, toInbox, toInboxPreview, type Glance, type Inbox, type InboxPreview } from '../shared/inbox'
import { feedPath, toFeedLine, type FeedLine } from '../shared/feed'

export interface Endpoint {
  port: number
  token: string
  version?: string
}

/** How a picker's list is asked for (lib/flowkept.py): what Flow knows now, or once it has something newer than `after`.
 * An older engine reads neither and answers when GitHub has. */
const asOf = (after?: number): Record<string, string> => (after === undefined ? { now: '1' } : { after: String(after) })

/** Said when a pull request is asked of an engine from before chats read them (its answer carries no `pr`). */
const NO_CHAT_PRS = "This Flow can't read a pull request in a chat yet. Update Flow."
const missedPr = (asked: ChatRepoRequest[], c: RepoChat) => asked.some((r) => r.pr) && !c.prs

/** A Flow older than push: GET /api/feed answered 404, so its views poll (feed.ts marks the machine `old`). */
export class FeedMissing extends Error {}

/** Each line of an NDJSON body, parsed, to `onValue`; a line that is not JSON is not part of the protocol and is
 * skipped, and so is a line `onValue` fails on. Resolves when the body ends (a last line without its newline too). */
export async function readLines(body: ReadableStream<Uint8Array>, onValue: (v: unknown) => void): Promise<void> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const one = (raw: string) => {
    const line = raw.trim()
    if (!line) return
    try {
      onValue(JSON.parse(line))
    } catch {
      // not part of the protocol
    }
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      one(buf.slice(0, i))
      buf = buf.slice(i + 1)
    }
  }
  one(buf + dec.decode())
}

/** The wait before the next try after `failures` failed connects in a row: 2 s, doubling, at most 30 s. */
export function connectBackoff(failures: number): number {
  return failures <= 0 ? 0 : Math.min(30_000, 2000 * 2 ** (failures - 1))
}

export class ServiceSource implements DataSource {
  readonly kind = 'service' as const
  private ep: Endpoint | null = null

  /** What the boards last read of each card, for a listing that cannot read one (shared/steady.ts). */
  private board = boardMemory()
  private connects = 0
  // One connect at a time, shared by every request that failed together; after it fails, the next waits (connectBackoff)
  // and the requests in between fail at once with its error, instead of each starting `flow home start`.
  private connecting: Promise<void> | null = null
  private failures = 0
  private retryAt = 0
  private lastError: Error | null = null
  /** The service answered `flow home start` as running but too busy to answer its health check. */
  busy = false

  /** `endpoint`: where the service is when it is not this Mac's flow home (another machine's, through an SSH
   * forward); `fresh` asks again after the first connect (it restarted, or its token changed). Its port is read at
   * each request, since a forward can move. */
  constructor(private flow: string, private endpoint?: (fresh: boolean) => Promise<Endpoint>) {}

  /** Starts (or finds) the service. Throws ServiceUnavailable when this flow has no app API. Callers at the same time
   * share one try; after a failed one, callers fail at once with its error until the backoff ends. */
  connect(): Promise<void> {
    if (this.connecting) return this.connecting
    if (Date.now() < this.retryAt && this.lastError) return Promise.reject(this.lastError)
    const p = this.connectNow().then(
      () => {
        this.failures = 0
        this.retryAt = 0
        this.lastError = null
      },
      (e: Error) => {
        this.failures++
        // Another machine's endpoint comes through its SSH connection, which keeps its own backoff and catches up
        // when it is back (catchup.ts): only this Mac's `flow home start` waits here.
        if (!this.endpoint) this.retryAt = Date.now() + connectBackoff(this.failures)
        this.lastError = e
        throw e
      }
    ).finally(() => {
      if (this.connecting === p) this.connecting = null
    })
    this.connecting = p
    return p
  }

  private async connectNow(): Promise<void> {
    if (this.endpoint) {
      try {
        this.ep = await this.endpoint(this.connects++ > 0)
      } catch (e) {
        throw new ServiceUnavailable(String((e as Error)?.message ?? e))
      }
      // Not retried: the endpoint comes with a forward just checked, and put back if it was lost (ssh.ts), so no answer
      // here is Flow's own, and trying again would reconnect forever.
      const probe = await this.request('/api/machine', {}, false).catch(() => null)
      drop(probe)
      if (!probe?.ok) throw new ServiceUnavailable(probe ? `flow's app API answered ${probe.status}` : "Can't reach Flow on that machine.")
      return
    }
    // Started with what This Mac's doctor runs with (checkEnv), so placement judges This Mac as its page does.
    const r = await flowRun(this.flow, ['home', 'start', '--json'], undefined, await checkEnv())
    let data: Partial<Endpoint> & { busy?: boolean } = {}
    try {
      data = JSON.parse(r.stdout.trim().split('\n').pop() || '{}')
    } catch {
      // older flow prints a URL
    }
    if (r.code !== 0 || !data.port) throw new ServiceUnavailable(`flow home did not start: ${(r.stderr || r.stdout).trim()}`)
    if (!data.token) throw new ServiceUnavailable('This flow has no app API yet (flow home gave no token); update flow.')
    this.ep = { port: data.port, token: data.token, version: data.version }
    this.busy = Boolean(data.busy)
    // A busy service is there: its requests answer when they can, and probing it now only adds to the load.
    if (this.busy) return
    const probe = await this.request('/api/machine', {}, false)
    drop(probe)
    if (!probe.ok) throw new ServiceUnavailable(`flow's app API answered ${probe.status}`)
  }

  /** Every call to flow home; a caller that does not read the answer's body drops it (http.ts says why). */
  private async request(path: string, init: HttpInit = {}, again = true): Promise<Response> {
    if (!this.ep) await this.connect()
    const ep = this.ep!
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${ep.token}`)
    if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    let r: Response
    try {
      r = await httpFetch(`http://127.0.0.1:${ep.port}${path}`, { ...init, headers })
    } catch (e) {
      // Ended on purpose (a waiting request no one wants any more): not a reason to reconnect.
      if (init.signal?.aborted) throw e
      // flow home went away (stopped, crashed, replaced): start it again once and retry, unless the body was a stream.
      // Every request that failed together waits on the same connect (connect()).
      if (!again || (init.body && typeof init.body !== 'string')) throw new ServiceUnavailable(this.busy ? FLOW_BUSY : "Can't reach Flow.")
      if (this.ep === ep) this.ep = null
      await this.connect()
      return this.request(path, init, false)
    }
    // Another flow home took the port with its own token: connect to that one.
    if (r.status === 401 && again) {
      drop(r)
      if (this.ep === ep) this.ep = null
      await this.connect()
      return this.request(path, init, false)
    }
    this.busy = false
    return r
  }

  private async json<T>(path: string, init?: HttpInit): Promise<T> {
    const r = await this.request(path, init)
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return (await r.json()) as T
  }

  private async stream(path: string, body: unknown, onLine: (l: StreamLine) => void): Promise<void> {
    const r = await this.request(path, { method: 'POST', body: JSON.stringify(body ?? {}) })
    if (!r.ok || !r.body) throw new Error(apiError(r.status, await r.text()))
    await readLines(r.body, (v) => onLine(v as StreamLine))
  }

  /** Flow home's push (GET /api/feed, shared/feed.ts): each line of the contract to `onLine` until the stream ends or
   * `signal` aborts it; a line of another shape is skipped. A Flow without the route (404) throws FeedMissing. A
   * failed connection is tried again once, as every call is (request); trying after that is the caller's (feed.ts). */
  async feed(cards: string[], board: boolean, onLine: (l: FeedLine) => void, signal: AbortSignal): Promise<void> {
    const r = await this.request(feedPath(cards, board), { signal })
    if (!r.ok || !r.body) {
      const why = await r.text()
      if (r.status === 404) throw new FeedMissing(apiError(r.status, why))
      throw new Error(apiError(r.status, why))
    }
    await readLines(r.body, (v) => {
      const l = toFeedLine(v)
      if (l) onLine(l)
    })
  }

  private t(name: string) {
    return `/api/tasks/${encodeURIComponent(name)}`
  }

  async machine() {
    const m = await this.json<{ version?: string; doctor?: unknown }>('/api/machine')
    return { source: 'service' as const, flowVersion: m.version ?? this.ep?.version ?? null,
      doctor: Array.isArray(m.doctor) ? (m.doctor as never) : undefined }
  }

  async tasks(): Promise<TaskSummary[]> {
    const data = await this.json<unknown>('/api/tasks')
    const list = (Array.isArray(data) ? data : ((data as { tasks?: unknown[] }).tasks ?? [])) as Record<string, unknown>[]
    const mem = this.board
    const now = Date.now()
    const items = await Promise.all(
      list
        .filter((x) => !x.kind || x.kind === 'build' || x.kind === 'review')
        .map(async (x) => {
          // A card whose status could not be read this time keeps its last tile (shared/steady.ts): it never leaves
          // the board for a poll.
          if (x.error) return tileUnread(mem, String(x.name), now)
          // A card whose first status is still being built (the service just started, or the card was just made):
          // its last tile, else what the listing says. Never a wait here: Flow pushes the card once it is built.
          if (x.building) return mem.last.get(String(x.name)) ?? boardItem(x)
          if ('task' in x) return tileRead(mem, summarize(x as unknown as TaskStatus))
          // A review's column needs more than its summary says (flow reads stale reviews as "reviewing" after the
          // author pushes); its full status is cached by the service, so ask for it. Unread, its last tile.
          if (x.kind === 'review')
            return this.task(String(x.name)).then((s) => tileRead(mem, summarize(s)), () => tileUnread(mem, String(x.name), now) ?? boardItem(x))
          return tileRead(mem, boardItem(x))
        })
    )
    tilesListed(mem, new Set(list.map((x) => String(x.name))))
    // Flow lists a card's helper folders (a follow-up round's review, its address and fixes tasks) as part of the card,
    // never beside it (lib/flowres.py cards). An older Flow on another machine listed a round's folder apart and
    // answered its status as the review's: still one card per name.
    const seen = new Set<string>()
    return items.filter((x): x is TaskSummary => Boolean(x) && !seen.has(x!.name) && Boolean(seen.add(x!.name)))
  }

  async task(name: string) {
    return settleStops(await this.json<TaskStatus>(this.t(name)))
  }

  /** The card's progress alone (0.4.1 on); null from an older engine, which has no such route. */
  async progress(name: string): Promise<LiveProgress | null> {
    const p = await this.maybe<Record<string, unknown>>(`${this.t(name)}/progress`)
    return p && typeof p === 'object' ? { working: p.working ?? null, drafting: p.drafting ?? null } : null
  }

  async events(name: string, after: number) {
    const data = await this.json<unknown>(`${this.t(name)}/events?after=${after}`)
    return (Array.isArray(data) ? data : ((data as { events?: FlowEvent[] }).events ?? [])) as FlowEvent[]
  }

  private sessionPath(name: string, session: string) {
    // Repair with Claude is the machine's own conversation, not a card's; a card's Fix it with Flow is the card's.
    if (session === 'repair') return name === REPAIR_TASK ? '/api/machine/repair' : `${this.t(name)}/sessions/repair`
    // A repository chat is named by its id where a card's name goes; a card's extra chat is under the card.
    if (session === 'repo') return `/api/chats/${encodeURIComponent(name)}`
    if (session.startsWith('chat:')) return `${this.t(name)}/chats/${encodeURIComponent(session.slice('chat:'.length))}`
    return session.startsWith('thread:')
      ? `${this.t(name)}/threads/${encodeURIComponent(session.slice('thread:'.length))}`
      : `${this.t(name)}/sessions/${session}`
  }

  async transcript(name: string, session: string) {
    const data = await this.json<unknown>(this.sessionPath(name, session))
    return (Array.isArray(data) ? data : ((data as { lines?: StreamLine[] }).lines ?? [])) as StreamLine[]
  }

  async turn(name: string, session: SessionKind | `thread:${string}`, message: string, attachments: string[], onLine: (l: StreamLine) => void,
    opts?: TurnOptions) {
    const at = opts?.at && /^https?:\/\//.test(opts.at) ? { at: opts.at } : {}
    await this.stream(`${this.sessionPath(name, session)}/turn`, { message, ...(attachments.length ? { attachments } : {}), ...at }, onLine)
  }

  /** A file for a task's next message; with no task yet (New card), for the card's first message. */
  upload(name: string, file: Upload): Promise<Attachment> {
    return this.uploadTo(name === REPAIR_TASK ? '/api/machine/repair/attachments' : name ? `${this.t(name)}/attachments` : '/api/attachments', file)
  }

  private async uploadTo(path: string, file: Upload): Promise<Attachment> {
    const r = await this.request(path, {
      method: 'POST', body: file.bytes as Uint8Array<ArrayBuffer>, headers: {
        'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name),
        ...(file.anyKind ? { 'X-Flow-Any-Kind': '1' } : {})
      }
    })
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    const body = (await r.json()) as Record<string, unknown>
    return {
      id: String(body.id), name: String(body.name ?? file.name), kind: body.kind === 'image' ? 'image' : 'file', size: Number(body.size ?? file.bytes.length),
      ...(typeof body.path === 'string' && body.path ? { path: body.path } : {})
    }
  }

  async stopTurn(name: string, session: SessionKind | `thread:${string}`) {
    await this.json(`${this.sessionPath(name, session)}/stop`, { method: 'POST', body: '{}' })
  }

  async warmTurn(name: string, session: SessionKind | `thread:${string}`) {
    // An engine from before live sessions has no such route: the turn then starts when it is sent, as before.
    await this.maybe(`${this.sessionPath(name, session)}/warm`, this.post())
  }

  done(name: string, session: SessionKind, onLine: (l: StreamLine) => void) {
    return this.stream(`${this.sessionPath(name, session)}/done`, {}, onLine)
  }

  // ---- chats (design.md section 37). A route an older flow lacks answers 404 "no such endpoint": null, so the app
  // hides what it cannot do rather than fail.

  /** `path`'s JSON, or null when this flow has no such route. */
  private async maybe<T>(path: string, init?: HttpInit): Promise<T | null> {
    const r = await this.request(path, init)
    if (r.ok) return (await r.json()) as T
    const why = await r.text()
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  private post(body: unknown = {}): HttpInit {
    return { method: 'POST', body: JSON.stringify(body) }
  }

  private chatPath(name: string, id: string) {
    return `${this.t(name)}/chats/${encodeURIComponent(id)}`
  }

  async chats(name: string): Promise<CardChat[] | null> {
    const v = await this.maybe<unknown>(`${this.t(name)}/chats`)
    return v === null ? null : toCardChats(v) ?? []
  }

  async chatNew(name: string, title?: string): Promise<CardChat> {
    const c = toCardChat(await this.json<unknown>(`${this.t(name)}/chats`, this.post(title ? { title } : {})))
    if (!c) throw new Error('Flow did not make the chat.')
    return c
  }

  async chatSet(name: string, id: string, op: ChatOp, title?: string): Promise<CardChat> {
    const c = toCardChat(await this.json<unknown>(`${this.chatPath(name, id)}/${op}`, this.post(op === 'rename' ? { title } : {})))
    if (!c) throw new Error(`Flow did not ${op} the chat.`)
    return c
  }

  private repoChatPath(id: string) {
    return `/api/chats/${encodeURIComponent(id)}`
  }

  async repoChats(): Promise<RepoChat[] | null> {
    const v = await this.maybe<unknown>('/api/chats')
    return v === null ? null : toRepoChats(v)
  }

  async repoChatNew(repos: ChatRepoRequest[]): Promise<RepoChat> {
    const c = toRepoChat(await this.json<unknown>('/api/chats', this.post({ repos })))
    if (!c) throw new Error('Flow did not start the chat.')
    if (missedPr(repos, c)) {
      // An engine from before chats read pull requests left it out: no chat about something else is left behind.
      await this.repoChatSet(c.id, 'delete').catch(() => null)
      throw new Error(NO_CHAT_PRS)
    }
    return c
  }

  async repoChatAddRepos(id: string, repos: ChatRepoRequest[]): Promise<RepoChat> {
    const c = toRepoChat(await this.json<unknown>(`${this.repoChatPath(id)}/repos`, this.post({ repos })))
    if (!c) throw new Error('Flow did not add the repository.')
    if (missedPr(repos, c)) throw new Error(NO_CHAT_PRS)
    return c
  }

  async repoChatBranches(repo: string, after?: number): Promise<ChatBranches | null> {
    const r = await this.request(`/api/chats/branches?${new URLSearchParams({ repo, ...asOf(after) })}`)
    if (r.ok) return toChatBranches(await r.json())
    const why = await r.text()
    // An engine from before chats read branches: "no such endpoint", or "no chat branches" from GET /api/chats/<id>.
    if (r.status === 404 && /no such endpoint|no chat branches|"no_chat"/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async repoChatSetBranch(id: string, repo: ChatRepoRequest): Promise<RepoChat> {
    const c = toRepoChat(await this.json<unknown>(`${this.repoChatPath(id)}/branch`, this.post({ ...(repo.pr ? {} : { branch: null }), ...repo })))
    if (!c) throw new Error('Flow did not change the branch.')
    if (missedPr([repo], c)) throw new Error(NO_CHAT_PRS)
    return c
  }

  async repoChatPull(pr: string): Promise<PullLookup | null> {
    const r = await this.request(`/api/chats/pull?pr=${encodeURIComponent(pr)}`)
    if (r.ok) return toPullLookup(await r.json())
    const why = await r.text()
    // An engine from before chats read pull requests: "no such endpoint", or GET /api/chats/<id> has no chat "pull".
    if (r.status === 404 && /no such endpoint|no chat pull|"no_chat"/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async repoChatNewer(id: string): Promise<NewerCommits[]> {
    const v = await this.maybe<unknown>(`${this.repoChatPath(id)}/newer`)
    return v === null ? [] : toNewer(v)
  }

  repoChatUpload(id: string, file: Upload): Promise<Attachment> {
    return this.uploadTo(`${this.repoChatPath(id)}/attachments`, file)
  }

  /** What Build this at the top offers. An older Flow ignores the body and answers its one draft ({title, notes}). */
  async repoChatBrief(id: string): Promise<TopOffer> {
    return toTopOffer(await this.json<unknown>(`${this.repoChatPath(id)}/brief`, this.post(TOP_OFFER_BODY)))
  }

  /** Not yet on one change; with no id (an older Flow's chat), on its one proposal. */
  async repoChatDismiss(id: string, change?: string): Promise<RepoChat> {
    const path = change && change !== OLD_CHANGE ? `changes/${encodeURIComponent(change)}/dismiss` : 'proposal/dismiss'
    const c = toRepoChat(await this.json<unknown>(`${this.repoChatPath(id)}/${path}`, this.post()))
    if (!c) throw new Error('Flow did not answer with the chat.')
    return c
  }

  /**
   * Starts changes (POST /api/chats/<id>/build): the stream of POST /api/cards for each, every line naming its
   * change, with Flow's own lines on how each start goes (shared/chatchanges.ts startEvent), then exit. Resolves
   * with the first card made; throws with why when none was. The chat a line carries (`snapshot`) is left out: the
   * window reads the chat itself.
   */
  async repoChatBuild(id: string, start: ChatStart, onLine: (l: StreamLine) => void): Promise<string> {
    let task = ''
    let failed = ''
    await this.stream(`${this.repoChatPath(id)}/build`, startBody(start), (l) => {
      const e = startEvent(l)
      if ((e?.kind === 'card' || e?.kind === 'ready') && !task) task = e.task
      if (e?.kind === 'failed' && !failed) failed = e.error
      if (e?.kind === 'exit' && e.code && !failed) failed = e.error
      const { snapshot: _snapshot, ...line } = l as StreamLine & { snapshot?: unknown }
      onLine(line as StreamLine)
    })
    if (!task) throw new Error(failed || 'flow made the branch but did not report the new change')
    return task
  }

  async repoChatSet(id: string, op: ChatOp | 'delete', title?: string): Promise<RepoChat | null> {
    if (op === 'delete') {
      await this.json(this.repoChatPath(id), { method: 'DELETE' })
      return null
    }
    const c = toRepoChat(await this.json<unknown>(`${this.repoChatPath(id)}/${op}`, this.post(op === 'rename' ? { title } : {})))
    if (!c) throw new Error(`Flow did not ${op} the chat.`)
    return c
  }

  async models(_machine: string | null) {
    return this.json<ModelsView>('/api/machine/models')
  }

  async setModels(_machine: string | null, patch: ModelsPatch) {
    return this.json<ModelsView>('/api/machine/models', { method: 'POST', body: JSON.stringify(patch) })
  }

  async checkModel(_machine: string | null, runner: ToolId, model: string) {
    const r = await this.request('/api/machine/models/check', { method: 'POST', body: JSON.stringify({ runner, model }) })
    // A Flow from before the check has no such route: nothing to ask, and the choice is saved as it always was.
    const body = await r.text()
    if (r.status === 404) return null
    if (!r.ok) throw new Error(apiError(r.status, body))
    return JSON.parse(body) as ModelCheck
  }

  async lanes(_machine: string | null, repos: string[]) {
    return this.json<LanesView>(`/api/machine/lanes?${new URLSearchParams(repos.map((r) => ['repo', r]))}`)
  }

  /** How Flow tests here (Flow sets a blocked test up by itself); null from a Flow without the route. */
  async testing(_machine: string | null) {
    return this.maybe<TestingSettings>('/api/machine/testing')
  }

  async setTesting(_machine: string | null, patch: TestingSettings) {
    // A Flow without the route has nothing to change: null, so giving every machine the setting skips it.
    return this.maybe<TestingSettings>('/api/machine/testing', { method: 'POST', body: JSON.stringify(patch) })
  }

  /** Docker's storage here: what its clean-up last did; null from a Flow without the route. */
  async storage(_machine: string | null) {
    return this.maybe<MachineStorage | null>('/api/machine/storage')
  }

  async setStorage(_machine: string | null, patch: { trim: boolean }) {
    return this.maybe<MachineStorage | null>('/api/machine/storage', { method: 'POST', body: JSON.stringify(patch) })
  }

  /** How many changes this machine works on at a time, with the ones working and waiting (design.md section 55);
   * null from a Flow without the route, and for an answer that is not a line. */
  async line(_machine: string | null) {
    return toLine(await this.maybe<unknown>('/api/machine/line'))
  }

  async setLine(_machine: string | null, limit: number) {
    return toLine(await this.maybe<unknown>('/api/machine/line', { method: 'POST', body: JSON.stringify({ limit }) }))
  }

  async setLanes(_machine: string | null, patch: LanesPatch, repos: string[]) {
    return this.json<LanesView>(`/api/machine/lanes?${new URLSearchParams(repos.map((r) => ['repo', r]))}`, { method: 'POST', body: JSON.stringify(patch) })
  }

  async repairUndo(name: string) {
    // A card's Fix it with Flow undoes its own backup there (POST /api/tasks/<id>/sessions/repair/undo).
    return this.json<{ restored: string }>(name === REPAIR_TASK ? '/api/machine/repair/undo' : `${this.t(name)}/sessions/repair/undo`,
      { method: 'POST', body: '{}' })
  }

  async action(name: string, action: ActionName, opts: ActionOptions = {}) {
    // flow posts every unposted draft; it cannot hold one back yet, so the app refuses rather than post it.
    if (action === 'post' && opts.hold?.length) throw new Error('flow cannot hold a draft back yet: post them all, or edit the draft first.')
    const path = action === 'draft' ? 'draft-comments' : action === 'post' ? 'post-comments' : action
    // Prove it reruns just the scenarios named (`only`); the engine refuses unknown ids or no free slot.
    // Show it working shows these behaviours in the app (`show`), writing a test for each one that has none there.
    // A change of direction left for a new card, or made here: only the one decision named (`decision`).
    const body = action === 'test' && opts.show?.length ? { show: opts.show } : action === 'test' && opts.only?.length ? { only: opts.only }
      : (action === 'change-new-card' || action === 'change-here') && opts.decision ? { decision: opts.decision }
      : opts.args?.length ? { args: opts.args } : opts.anyway ? { args: ['--anyway'] } : {}
    await this.json(`${this.t(name)}/actions/${path}`, { method: 'POST', body: JSON.stringify(body) })
  }

  /** Whether this Flow has an owner to take intents (API level 21): unknown until the first one is sent. */
  private intents: boolean | null = null

  async intent(name: string, body: IntentBody): Promise<IntentAnswer | null> {
    // The machine's own (the inbox, a new card) go by their own calls: nothing on a card waits for them.
    if (this.intents === false || !onCard(body.kind)) return null
    const r = await this.request(`${this.t(name)}/intents`, this.post(body))
    const text = await r.text()
    if (r.status === 404 && /no such endpoint/.test(text)) {
      this.intents = false
      return null
    }
    this.intents = true
    if (r.ok) return JSON.parse(text) as IntentAnswer
    // A refusal with its reason code ({error, reason, fields}): the app writes the sentence (shared/reasons.ts).
    let j: { reason?: unknown; fields?: unknown } = {}
    try {
      j = JSON.parse(text)
    } catch {
      // plain text
    }
    if (isReason(j.reason)) return { id: body.id, state: 'failed', reason: { code: j.reason, fields: (j.fields as Record<string, unknown>) ?? {} } }
    return { id: body.id, state: 'failed', error: apiError(r.status, text) }
  }

  async cancelIntent(name: string, id: string): Promise<IntentAnswer> {
    return this.json<IntentAnswer>(`${this.t(name)}/intents/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  async stopEntry(name: string, entry: string, confirm: boolean) {
    return this.json<unknown>(`${this.t(name)}/work/${encodeURIComponent(entry)}/stop`, this.post(confirm ? { confirm: true } : {}))
  }

  // The Behaviour view (design.md section 17): Update, Comment on this, and code the diff leaves out.
  async doc(name: string, force: boolean) {
    await this.json(`${this.t(name)}/doc`, { method: 'POST', body: JSON.stringify(force ? { args: ['--force'] } : {}) })
  }

  commentDraft(name: string, about: CommentAbout | null, text: string | null, screen?: ScreenComment) {
    const body = { ...(about ? { about } : {}), ...(text ? { text } : {}), ...(screen ? { screenshot: screen.screenshot, path: screen.path } : {}) }
    return this.json<CommentDraft>(`${this.t(name)}/comment-drafts`, { method: 'POST', body: JSON.stringify(body) })
  }

  ownFinding(name: string, f: OwnFinding) {
    const body = { own: true, text: f.text, ...(f.file ? { file: f.file } : {}), ...(f.file && f.line ? { line: f.line } : {}),
      ...(f.screenshot ? { screenshot: f.screenshot } : {}), ...(f.path ? { path: f.path } : {}),
      ...(f.pictures?.length ? { pictures: f.pictures } : {}) }
    return this.json<CommentDraft>(`${this.t(name)}/comment-drafts`, { method: 'POST', body: JSON.stringify(body) })
  }

  async dropFindingPicture(name: string, point: string, picture: string) {
    await this.json(`${this.t(name)}/comment-drafts/${encodeURIComponent(point)}/pictures/${encodeURIComponent(picture)}`, { method: 'DELETE' })
  }

  fileAt(name: string, path: string, repo: string, rev: string) {
    return this.json<FileAt>(`${this.t(name)}/file?${new URLSearchParams({ path, repo, rev })}`)
  }

  fix(name: string, key: string | null, onLine: (l: StreamLine) => void, opts: FixOptions = {}) {
    return this.stream(`${this.t(name)}/fix`, { ...(key ? { key } : {}), ...(opts.message ? { message: opts.message } : {}),
      ...(key && opts.note?.trim() ? { note: opts.note.trim() } : {}), ...(opts.noNext ? { no_next: true } : {}) }, onLine)
  }

  decide(name: string, subject: string, choice: DecisionChoice, reason: string) {
    return this.json<unknown>(`${this.t(name)}/decisions`, { method: 'POST', body: JSON.stringify({ key: subject, decision: choice, note: reason }) })
  }

  planAnswer(name: string, id: string, answer: 'change' | 'keep' | 'undo', text: string) {
    return this.json<import('../shared/types').PlanAnswerResult>(`${this.t(name)}/plan-review/answers`, { method: 'POST', body: JSON.stringify({ id, answer, text }) })
  }

  async rename(name: string, title: string) {
    await this.json(`${this.t(name)}/title`, { method: 'POST', body: JSON.stringify({ title }) })
  }

  async lineFirst(name: string) {
    await this.json(`${this.t(name)}/line/first`, { method: 'POST', body: '{}' })
  }

  async dismissStop(name: string, code: string) {
    const r = await this.request(`${this.t(name)}/stops/${encodeURIComponent(code)}/dismiss`, { method: 'POST', body: '{}' })
    if (r.ok) {
      drop(r)
      return true
    }
    const text = await r.text()
    // An engine older than the route answers "no such endpoint".
    if (r.status === 404 && /no such endpoint/.test(text)) return false
    throw new Error(apiError(r.status, text))
  }

  async readMarks(name: string) {
    return toMarkSet(await this.json(`${this.t(name)}/read`))
  }

  async markRead(name: string, key: string, hash: string | null, seen?: ReadSeen | null) {
    return toMarkSet(await this.json(`${this.t(name)}/read`, { method: 'POST', body: JSON.stringify({ key, hash, ...(hash && seen ? { seen } : {}) }) }))
  }

  async keepChoice(name: string, id: string, key: string | null) {
    const r = await this.request('/api/decisions/keep', { method: 'POST', body: JSON.stringify({ task: name, id, ...(key ? { key } : {}) }) })
    if (r.status === 404 || r.status === 405) {
      drop(r)
      throw new Error("This Flow can't keep a choice yet. Update Flow.")
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    drop(r)
  }

  async readMeaning(name: string, pairs: MeaningAsk[]) {
    return toMeaningAnswer(await this.json(`${this.t(name)}/read/meaning`, { method: 'POST', body: JSON.stringify({ pairs }) }))
  }

  async refreshPr(name: string) {
    await this.json(`${this.t(name)}/pr/refresh`, { method: 'POST', body: '{}' })
  }

  async mergeCheck(name: string, fresh = false) {
    return toMerge(await this.json(`${this.t(name)}/merge${fresh ? '?fresh=1' : ''}`))
  }

  async merge(name: string, method: MergeMethod | null, onLine: (l: StreamLine) => void) {
    await this.stream(`${this.t(name)}/merge`, method ? { method } : {}, onLine)
  }

  async markDone(name: string, force: boolean, onLine: (l: StreamLine) => void) {
    await this.stream(`${this.t(name)}/done`, force ? { force: true } : {}, onLine)
  }

  async reopen(name: string) {
    await this.json(`${this.t(name)}/reopen`, { method: 'POST', body: '{}' })
  }

  async deleteCheck(name: string) {
    const r = await this.request(`${this.t(name)}/delete`)
    if (r.ok) return toDeleteCheck(await r.json())
    const why = await r.text()
    // An engine older than the route (API level 14) answers "no such endpoint".
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async deleteCard(name: string, force: boolean, onLine: (l: StreamLine) => void) {
    await this.stream(`${this.t(name)}/delete`, force ? { force: true } : {}, onLine)
  }

  async doneBrowser(name: string, stack: string, slot: number) {
    await this.json(`${this.t(name)}/done/browser`, { method: 'POST', body: JSON.stringify({ stack, slot }) })
  }

  async decideBatch(name: string, items: BatchDecision[]) {
    await this.json(`${this.t(name)}/decisions`, { method: 'POST', body: JSON.stringify({ batch: items }) })
  }

  async editDraft(name: string, n: number, body: string) {
    await this.json(`${this.t(name)}/comments/${n}`, { method: 'PUT', body: JSON.stringify({ body }) })
  }

  async reviewsWaiting(repos: string[] = []): Promise<WaitingPr[]> {
    // The repositories the app knows go along; flow asks gh in each (design.md section 6).
    const q = repos.map((r) => `repo=${encodeURIComponent(r)}`).join('&')
    const data = await this.json<{ repos?: { repo: string; error?: string | null; prs?: Record<string, unknown>[] }[] }>(
      `/api/reviews/waiting${q ? `?${q}` : ''}`)
    const seen = new Set<string>()
    const out: WaitingPr[] = []
    for (const r of data.repos ?? [])
      for (const p of r.prs ?? []) {
        const url = String(p.url ?? '')
        if (!url || seen.has(url)) continue
        seen.add(url)
        const m = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)
        out.push({ url, number: Number(p.number), title: String(p.title ?? url), author: (p.author as string) ?? undefined,
          repo: m?.[1], repoPath: r.repo, updatedAt: (p.updated as string) ?? undefined, draft: Boolean(p.draft) })
      }
    // Every repository failed (gh signed out, offline): say why rather than "nothing waiting".
    const failed = (data.repos ?? []).filter((r) => r.error)
    if (!out.length && failed.length && failed.length === (data.repos ?? []).length) throw new Error(String(failed[0].error))
    return out
  }

  /** GET /api/reviews/inbox (docs/shapes-review-inbox.md); with `after` and `wait` it answers when a PR arrives. */
  async inbox(opts: { fresh?: boolean; after?: number; wait?: number; signal?: AbortSignal } = {}): Promise<Inbox> {
    const q = [opts.fresh ? 'fresh=1' : '', opts.after != null ? `after=${opts.after}` : '',
      opts.wait ? `wait=${Math.min(60, Math.max(0, opts.wait))}` : ''].filter(Boolean).join('&')
    return toInbox(await this.json(`/api/reviews/inbox${q ? `?${q}` : ''}`, { signal: opts.signal }))
  }

  async inboxPreview(key: string): Promise<InboxPreview> {
    return toInboxPreview(await this.json(`/api/reviews/inbox/${inboxPath(key)}`))
  }

  async inboxGlance(key: string, head?: string | null, start?: boolean): Promise<Glance> {
    const q = [head ? `head=${encodeURIComponent(head)}` : '', start ? 'start=1' : ''].filter(Boolean).join('&')
    return toGlance(await this.json(`/api/reviews/inbox/${inboxPath(key)}/glance${q ? `?${q}` : ''}`))
  }

  async inboxHide(key: string): Promise<void> {
    await this.json(`/api/reviews/inbox/${inboxPath(key)}/hide`, { method: 'POST', body: '{}' })
  }

  async inboxStart(key: string, machine?: string, related?: string[], wait = false,
    waiting?: (machine: string | null) => void): Promise<{ card: string | null }> {
    const r = await this.json<{ card?: string }>(`/api/reviews/inbox/${inboxPath(key)}/start`,
      { method: 'POST', body: JSON.stringify({ ...(machine ? { machine } : {}), ...(related?.length ? { related } : {}) }) })
    if (r.card || !wait) return { card: r.card ?? null }
    // `wait` (New review): until it is handed over, here or to the machine it was placed on (GET .../start), saying
    // whose Flow update it waits for while it does (`waits`).
    const deadline = Date.now() + 15 * 60_000
    let waits: string | null = null
    while (Date.now() < deadline) {
      await new Promise((ok) => setTimeout(ok, 1000))
      const s = await this.json<{ running?: boolean; error?: string | null; card?: string | null; waits?: { machine?: string } | null }>(
        `/api/reviews/inbox/${inboxPath(key)}/start`)
      if (s.error) throw new Error(s.error)
      if (!s.running) return { card: s.card ?? null }
      const now = (s.running && s.waits?.machine) || null
      if (now !== waits) waiting?.((waits = now))
    }
    throw new Error('Flow is still getting it ready. It shows on the Review board once it starts.')
  }

  async inboxCancel(key: string): Promise<{ cancelled: boolean }> {
    const r = await this.json<{ cancelled?: boolean }>(`/api/reviews/inbox/${inboxPath(key)}/start`, { method: 'DELETE' })
    return { cancelled: r.cancelled === true }
  }

  /** `POST /api/repos/clone`: progress lines, then `exit {code, path}`; resolves with the checkout's path. */
  async clone(repo: string, onLine: (l: StreamLine) => void): Promise<string> {
    let path = ''
    let failed = ''
    await this.stream('/api/repos/clone', { repo }, (l) => {
      if (l.type === 'flow' && l.event === 'exit') {
        if (Number(l.code ?? 0)) failed = String(l.error ?? 'The clone failed')
        else path = String(l.path ?? '')
      }
      onLine(l)
    })
    if (failed || !path) throw new Error(failed || 'flow cloned it but did not say where')
    return path
  }

  /** flow answers 202 with the worktree it made; the task gets its name once `flow review` has checked the PR out. */
  async createReview(req: ReviewRequest) {
    const r = await this.json<{ worktree?: string; log?: string }>('/api/reviews', { method: 'POST', body: JSON.stringify(req) })
    if (!r.worktree) throw new Error('flow started the review but did not say where')
    // Related PRs are checked out first (a clone can take minutes), then the review starts.
    const deadline = Date.now() + (req.related?.length ? 15 * 60_000 : 60_000)
    while (Date.now() < deadline) {
      const data = await this.json<{ tasks?: Record<string, unknown>[] }>('/api/tasks')
      const found = (data.tasks ?? []).find((t) => t.worktree === r.worktree)
      if (found) return String(found.name)
      await new Promise((ok) => setTimeout(ok, 700))
    }
    throw new Error(`flow review has not started in ${r.worktree} after a minute${r.log ? `; see ${r.log}` : ''}`)
  }

  async record(repo: string | null, q: string): Promise<unknown> {
    const query = [repo ? `repo=${encodeURIComponent(repo)}` : '', q ? `q=${encodeURIComponent(q)}` : ''].filter(Boolean).join('&')
    const r = await this.request(`/api/record${query ? `?${query}` : ''}`)
    if (r.ok) return r.json()
    if (r.status !== 404) throw new Error(apiError(r.status, await r.text()))
    drop(r)
    // An engine without the record's store: what the cards on this Mac say, finished ones only while their folder lasts.
    let out: RepoRecord = { repo, behaviours: [], decisions: [], evidence: [], cards: [] }
    for (const t of await this.tasks()) {
      // A card across repositories is in each one's record (design.md section 20).
      const of = (r: { github: string | null; name: string; worktree: string }) => r.github === repo || r.name === repo || r.worktree.startsWith(repo!)
      if (repo && t.repo !== repo && !t.worktree.startsWith(repo) && !(t.repos ?? []).some(of)) continue
      const s = await this.task(t.name).catch(() => null)
      if (s) out = intoRepo(out, cardRecord(s), { task: t.name, title: t.title, pr: t.pr ? { number: t.pr.number, url: t.pr.url } : null, finished: t.phase === 'finished' })
    }
    return out
  }

  /** Words inside every card on this machine (GET /api/search, design.md section 44); null from an engine without it. */
  async searchCards(q: string): Promise<CardSearch | null> {
    return toCardSearch(await this.maybe<unknown>(`/api/search?${new URLSearchParams({ q, limit: '50' })}`))
  }

  /** What changed lately (GET /api/record/recent, docs/shapes-record.md); null from an engine without the route. */
  async recordRecent(repo: string | null): Promise<unknown> {
    const r = await this.request(`/api/record/recent?${new URLSearchParams({ ...(repo ? { repo } : {}), limit: '500' })}`)
    if (r.status === 404) {
      drop(r)
      return null
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return r.json()
  }

  async recordBehaviour(repo: string | null, uid: string): Promise<unknown> {
    const r = await this.request(`/api/record/behaviour?${new URLSearchParams({ ...(repo ? { repo } : {}), uid })}`)
    if (r.ok) return r.json()
    if (r.status !== 404) throw new Error(apiError(r.status, await r.text()))
    drop(r)
    // An engine from before behaviours were linked (or an unknown uid): the line the repository's record gives.
    const found = historyOf(toRepoRecord(await this.record(repo, '')), uid)
    if (!found) throw new Error('That behavior is not in the record.')
    return found
  }

  async recordDecision(d: DecisionRequest) {
    // The engine checks it against the repo's earlier decisions first (an agent pass), so this takes seconds.
    const r = await this.request('/api/decisions', { method: 'POST', body: JSON.stringify(d) })
    if (r.status === 404 || r.status === 405) {
      drop(r)
      return { recorded: false }
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return { recorded: true, decision: (await r.json()) as unknown }
  }

  async address(name: string, opts?: { fresh?: boolean }): Promise<AddressView | null> {
    // The engine serves the threads it saved at once and asks GitHub in the background (at most once a minute);
    // `fresh` asks GitHub now, which takes a few seconds.
    const r = await this.request(`${this.t(name)}/address${opts?.fresh ? '?fresh=1' : ''}`)
    if (r.ok) return toAddress(await r.json())
    const why = await r.text()
    // An engine older than the route (API level 5): no Review comments.
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async addressDecide(name: string, key: string, body: AddressDecision) {
    return toAddress(await this.json(`${this.t(name)}/address/threads/${encodeURIComponent(key)}`, { method: 'POST', body: JSON.stringify(body) }))
  }

  async addressRedraft(name: string, key: string, hint: string) {
    return toAddress(await this.json(`${this.t(name)}/address/threads/${encodeURIComponent(key)}/redraft`, { method: 'POST', body: JSON.stringify({ hint }) }))
  }

  async addressPushBack(name: string, key: string, reason: string) {
    return toAddress(await this.json(`${this.t(name)}/address/threads/${encodeURIComponent(key)}/push-back`, { method: 'POST', body: JSON.stringify({ reason }) }))
  }

  async logins(name: string) {
    return toSavedLogins(await this.json(`${this.t(name)}/logins`))
  }

  async saveLogins(name: string, logins: SavedLogin[]) {
    return toSavedLogins(await this.json(`${this.t(name)}/logins`, { method: 'POST', body: JSON.stringify({ logins }) }))
  }

  async addressUndo(name: string, key: string) {
    return toAddress(await this.json(`${this.t(name)}/address/threads/${encodeURIComponent(key)}/undo`, { method: 'POST' }))
  }

  async addressPost(name: string, replies: { key: string; text: string }[], push: boolean) {
    return toPosted(await this.json(`${this.t(name)}/address/post`, { method: 'POST', body: JSON.stringify({ replies, push }) }))
  }

  async postReplies(name: string, replies: RoundReply[]) {
    return toRepliesPosted(await this.json(`${this.t(name)}/followup/replies`, { method: 'POST', body: JSON.stringify({ replies }) }))
  }

  async postComments(name: string, drafts: string[][]) {
    const r = await this.request(`${this.t(name)}/comments/post`, { method: 'POST', body: JSON.stringify({ drafts }) })
    if (r.ok) return toCommentsPosted(await r.json())
    const why = await r.text()
    // An engine older than the route (API level 20) answers "no such endpoint": it posts every draft together only.
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async raiseFinding(name: string, id: string) {
    await this.json(`${this.t(name)}/followup/raise`, { method: 'POST', body: JSON.stringify({ id }) })
  }

  async cases(name: string, op: CaseOp): Promise<CaseResult | null> {
    // A draft is a cheap agent pass: seconds. Keep and remove answer at once.
    const path = op.op === 'draft' ? 'scenarios/draft' : `scenarios/${encodeURIComponent(op.id)}/${op.op}`
    const body = op.op === 'draft' ? { words: op.words, check_of: op.check_of, correct: op.correct } : {}
    const r = await this.request(`${this.t(name)}/${path}`, { method: 'POST', body: JSON.stringify(body) })
    if (r.ok) return (await r.json()) as CaseResult
    const why = await r.text()
    // An engine older than the routes (API level 6) answers "no such endpoint".
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async markStep(name: string, id: string, mark: StepMark): Promise<boolean> {
    const r = await this.request(`${this.t(name)}/scenarios/${encodeURIComponent(id)}/mark`, { method: 'POST', body: JSON.stringify(mark) })
    if (r.ok) {
      drop(r)
      return true
    }
    const why = await r.text()
    // An engine older than the route (API level 9) answers "no such endpoint".
    if (r.status === 404 && /no such endpoint/.test(why)) return false
    throw new Error(apiError(r.status, why))
  }

  async unblockStep(name: string, id: string, unblock: StepUnblock): Promise<boolean> {
    const r = await this.request(`${this.t(name)}/scenarios/${encodeURIComponent(id)}/unblock`, { method: 'POST', body: JSON.stringify(unblock) })
    if (r.ok) {
      drop(r)
      return true
    }
    const why = await r.text()
    // An engine older than the route (API level 10) answers "no such endpoint".
    if (r.status === 404 && /no such endpoint/.test(why)) return false
    throw new Error(apiError(r.status, why))
  }

  async rememberSetup(name: string, id: string): Promise<boolean> {
    const r = await this.request(`${this.t(name)}/scenarios/${encodeURIComponent(id)}/remember`, { method: 'POST', body: '{}' })
    if (r.ok) {
      drop(r)
      return true
    }
    const why = await r.text()
    // An engine older than the route (API level 13) answers "no such endpoint".
    if (r.status === 404 && /no such endpoint/.test(why)) return false
    throw new Error(apiError(r.status, why))
  }

  async retest(name: string, scenarios: string[] | null): Promise<RetestAnswer | null> {
    const r = await this.request(`${this.t(name)}/retest`, { method: 'POST', body: JSON.stringify(scenarios ? { scenarios } : {}) })
    if (r.ok) return (await r.json()) as RetestAnswer
    const why = await r.text()
    // An engine older than the route (API level 11) answers "no such endpoint": the app starts the run itself.
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async retestCancel(name: string, scenarios: string[] | null): Promise<RetestQueue> {
    const r = await this.request(`${this.t(name)}/retest/cancel`, { method: 'POST', body: JSON.stringify(scenarios ? { scenarios } : {}) })
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return ((await r.json()) as { queued: RetestQueue }).queued
  }

  /** GET /api/tasks/<id>/replay (design.md section 41); null from an engine older than the route. */
  async replay(name: string): Promise<unknown | null> {
    // It can open a terminal for a test that runs commands (replayTerminal), so those are offered too.
    const r = await this.request(`${this.t(name)}/replay?terminal=1`)
    if (r.ok) return r.json()
    const why = await r.text()
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  /** POST /api/tasks/<id>/replay: started (202), or refused with the engine's own plain words and its `reason`. */
  async replayStart(name: string, scenario: string): Promise<ReplayStart> {
    const r = await this.request(`${this.t(name)}/replay`, { method: 'POST', body: JSON.stringify({ scenario }) })
    if (r.ok) {
      drop(r)
      return { started: true }
    }
    const text = await r.text()
    if (r.status === 404 && /no such endpoint/.test(text))
      return { started: false, reason: 'old', message: 'This copy of Flow is too old to replay a test. Update Flow, then try again.' }
    let body: { error?: unknown; reason?: unknown } = {}
    try {
      body = JSON.parse(text)
    } catch {
      // plain text
    }
    // The engine's sentence is already the person's ("Flow is testing; replay when it's done."): its `reason` is for
    // the app, never added to it (shared/errors.ts apiError would).
    if (r.status === 409 || r.status === 404) {
      const message = typeof body.error === 'string' ? body.error : text.trim()
      return { started: false, reason: typeof body.reason === 'string' ? body.reason : r.status === 404 ? 'no_recording' : 'other', message }
    }
    throw new Error(apiError(r.status, text))
  }

  /** POST /api/tasks/<id>/replay/terminal: what the replay's terminal runs, on the card's machine. */
  async replayTerminal(name: string, scenario: string): Promise<{ argv: string[]; cwd: string }> {
    const r = await this.request(`${this.t(name)}/replay/terminal`, { method: 'POST', body: JSON.stringify({ scenario }) })
    const text = await r.text()
    if (!r.ok) throw new Error(replayRefusal(r.status, text) ?? apiError(r.status, text))
    const v = JSON.parse(text) as { argv?: unknown; cwd?: unknown }
    if (!Array.isArray(v.argv) || !v.argv.length || !v.argv.every((a) => typeof a === 'string') || typeof v.cwd !== 'string') throw new Error('Flow couldn’t say how to replay this test.')
    return { argv: v.argv as string[], cwd: v.cwd }
  }

  /** POST /api/tasks/<id>/replay/stop: Stop, or with `takeOver` Pause and take over. */
  async replayStop(name: string, takeOver: boolean, scenario?: string): Promise<{ result: string }> {
    const body = { ...(takeOver ? { take_over: true } : {}), ...(scenario ? { scenario } : {}) }
    const r = await this.request(`${this.t(name)}/replay/stop`, { method: 'POST', body: JSON.stringify(body) })
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    const j = (await r.json()) as { result?: unknown }
    return { result: typeof j.result === 'string' ? j.result : 'not running' }
  }

  async draftRecord(name: string, ask: DraftAsk): Promise<Draft | null> {
    // A cheap agent pass reads the conversation, so this takes seconds.
    const r = await this.request(`${this.t(name)}/record/draft`, { method: 'POST', body: JSON.stringify(ask) })
    if (r.ok) return toDraft(await r.json())
    const why = await r.text()
    // An engine older than the route (API level 2) answers "no such endpoint": the app shows its form.
    if (r.status === 404 && /no such endpoint/.test(why)) return null
    throw new Error(apiError(r.status, why))
  }

  async addEvidence(e: EvidenceRequest) {
    const r = await this.request('/api/evidence', { method: 'POST', body: JSON.stringify(e) })
    if (r.status === 404 || r.status === 405) {
      drop(r)
      return { recorded: false }
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    drop(r)
    return { recorded: true }
  }

  async connections(): Promise<Connection[]> {
    const r = await this.request('/api/connections')
    // An engine from before connections has no such route: no sources, nothing to connect.
    if (r.status === 404) {
      drop(r)
      return []
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return toConnections(await r.json())
  }

  async connectSource(source: string, key: string) {
    const r = await this.request(`/api/connections/${encodeURIComponent(source)}`, { method: 'POST', body: JSON.stringify({ key }) })
    if (r.ok) return drop(r)
    // One sentence, and never the key itself, whatever the engine said.
    let why = apiError(r.status, await r.text())
    if (key) why = why.split(key).join('…')
    throw new Error(why)
  }

  async disconnectSource(source: string) {
    const r = await this.request(`/api/connections/${encodeURIComponent(source)}`, { method: 'DELETE' })
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    drop(r)
  }

  async ticket(ref: string, repo?: string): Promise<TicketLookup> {
    const connections = await this.connections().catch(() => [])
    // With the repository, the engine gives the branch it will really use (name-2 when name is taken).
    const r = await this.request(`/api/tickets?ref=${encodeURIComponent(ref)}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`)
    const body = await r.json().catch(() => null)
    return toLookup(r.status, body, connections)
  }

  async createCard(req: CardRequest, onLine: (l: StreamLine) => void) {
    let task = ''
    // A ticket ref goes as `ticket` (the engine reads it from its source); what the person wrote goes as `notes`, and
    // as `description` too for an engine from before section 14.
    const notes = req.description?.trim() || undefined
    const body = {
      ...(req.repos?.length ? { repos: req.repos } : req.repo ? { repo: req.repo } : { github: req.github }),
      ...(req.base && !req.repos?.length ? { base: req.base } : {}),
      ...(req.branch ? { branch: req.branch } : {}),
      ...(req.ticket ? { ticket: req.ticket } : {}),
      ...(notes ? { notes, ...(req.ticket ? {} : { description: notes }) } : {}),
      ...(req.attachments?.length ? { attachments: req.attachments } : {}),
      ...(req.machine ? { machine: req.machine } : {})
    }
    // "auto" with no room anywhere answers {queued, placement} instead of a stream: the card waits (section 13).
    let queued = false
    await this.stream('/api/cards', body, (l) => {
      const q = (l as { queued?: unknown }).queued
      if (q && !l.type) {
        queued = true
        return onLine({ type: 'flow', event: 'queued', queued: q } as StreamLine)
      }
      if (l.type === 'flow' && l.event === 'card_ready' && typeof l.task === 'string') task = l.task
      onLine(l)
    })
    if (queued) return ''
    if (!task) throw new Error('flow made the branch but did not report the new change')
    return task
  }

  /** `POST /api/tasks/<id>/related {pr}`: clone and checkout lines, then `related {repo}` and `exit`. */
  async relatedPr(name: string, pr: string, onLine: (l: StreamLine) => void) {
    let failed = ''
    await this.stream(`${this.t(name)}/related`, { pr }, (l) => {
      if (l.type === 'flow' && l.event === 'exit' && Number(l.code ?? 0)) failed = String(l.error ?? "Couldn't add the PR")
      onLine(l)
    })
    if (failed) throw new Error(failed)
  }

  async repos(q: string, known: string[], after?: number): Promise<RepoSearch> {
    const params = new URLSearchParams({ q, ...asOf(after) })
    for (const k of known) params.append('repo', k)
    const r = await this.request(`/api/repos?${params}`)
    // An engine from before section 14: the checkouts the app knows, nothing from GitHub.
    if (r.status === 404) {
      drop(r)
      return { ...toRepoSearch({ local: known.map((path) => ({ path })) }), error: null }
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return toRepoSearch(await r.json())
  }

  async branches(repo: string, after?: number): Promise<Branches> {
    const r = await this.request(`/api/repos/branches?${new URLSearchParams({ repo, ...asOf(after) })}`)
    if (r.status === 404) {
      drop(r)
      return { default: null, branches: [] }
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return toBranches(await r.json())
  }

  async myTickets(): Promise<MyTickets> {
    const r = await this.request('/api/tickets/mine')
    if (r.status === 404) {
      drop(r)
      return { tickets: [], connections: await this.connections(), error: null }
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    const mine = toMyTickets(await r.json())
    return mine.connections.length ? mine : { ...mine, connections: await this.connections() }
  }

  recordMedia(repo: string, card: string, path: string, range: string | null) {
    return this.request(`/api/record/media?${new URLSearchParams({ repo, card, path })}`, { headers: range ? { Range: range } : {} })
  }

  file(name: string, path: string, range: string | null) {
    return this.request(`${this.t(name)}/files/${path.split('/').map(encodeURIComponent).join('/')}`,
      { headers: range ? { Range: range } : {} })
  }

  async walkthrough(name: string): Promise<unknown> {
    const r = await this.request(`${this.t(name)}/walkthrough`)
    if (r.ok) return ((await r.json()) as { data?: unknown }).data ?? null
    const body = await r.text()
    // No walkthrough written yet is an answer; anything else (the card is gone, Flow failed) is said.
    if (r.status === 404 && /"no_walkthrough"/.test(body)) return null
    throw new Error(apiError(r.status, body))
  }

  chatPicture(name: string, id: string) {
    return this.request(`/api/chats/${encodeURIComponent(name)}/attachments/${encodeURIComponent(id)}`)
  }

  chatFile(name: string, chat: string, path: string, range: string | null) {
    const where = chat === 'repo' ? `/api/chats/${encodeURIComponent(name)}` : `${this.chatPath(name, chat)}`
    return this.request(`${where}/files/${path.split('/').map(encodeURIComponent).join('/')}`, { headers: range ? { Range: range } : {} })
  }

  async app(name: string): Promise<EngineSlot> {
    return this.json<EngineSlot>(`${this.t(name)}/app`)
  }

  appAction(name: string, body: { action: AppAction; slot?: number }, onLine: (l: StreamLine) => void) {
    return this.stream(`${this.t(name)}/app`, body, onLine)
  }

  /** Try it's terminal (design.md section 26): one command in the change's worktree, its output as it comes. */
  tryRun(name: string, ask: TryAsk, onLine: (l: StreamLine) => void) {
    return this.stream(`${this.t(name)}/try`, ask, onLine)
  }

  async tryStop(name: string, log = false) {
    return this.json<{ result: string }>(`${this.t(name)}/try/stop`, { method: 'POST', body: JSON.stringify(log ? { log: true } : {}) })
  }

  /** What the person adds in the chat for the pull request (design.md section 25): kept, never posted from here. */
  async prAdd(name: string, addition: { where: 'comment' | 'description'; body: string }) {
    return this.json<PrAddition>(`${this.t(name)}/pr-additions`, { method: 'POST', body: JSON.stringify(addition) })
  }

  async prDrop(name: string, id: string) {
    await this.json(`${this.t(name)}/pr-additions/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  async appMocks(name: string): Promise<unknown> {
    const r = await this.request(`${this.t(name)}/app/mocks`)
    // A flow from before mocks: none to show.
    if (r.status === 404) {
      drop(r)
      return { mocks: [] }
    }
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    return r.json()
  }

  async appLog(name: string): Promise<string> {
    return (await this.json<{ text?: string }>(`${this.t(name)}/app/log`)).text ?? ''
  }

  machines(): MachinesApi {
    return serviceMachines({ json: (p, i) => this.json(p, i), stream: (p, b, f) => this.stream(p, b, f) })
  }

  async browser(): Promise<BrowserInfo> {
    const b = await this.json<{ running?: boolean; endpoint?: string | null }>('/api/browser')
    return { running: Boolean(b.running), endpoint: b.running ? (b.endpoint ?? null) : null }
  }

  async diff(name: string, since?: string | null): Promise<PatchEntry[]> {
    const r = await this.request(`${this.t(name)}/diff${since ? `?since=${encodeURIComponent(since)}` : ''}`)
    if (!r.ok) throw new Error(apiError(r.status, await r.text()))
    const d = (await r.json()) as { files?: PatchEntry[] }
    return Array.isArray(d.files) ? d.files : []
  }
}

/** A board item from GET /api/tasks (flow's own summary) in the app's shape. */
function progressFrom(p: unknown): number {
  if (typeof p === 'number') return p
  const { done, total } = (p ?? {}) as { done?: number; total?: number }
  return total ? Math.min(1, (done ?? 0) / total) : 0
}

export function boardItem(x: Record<string, unknown>): TaskSummary {
  // The stops, and what the card's record waits on (open or conflicting decisions; lib/flowapi.py record_needs).
  const needs = (Array.isArray(x.needs_you) ? x.needs_you.length : Number(x.needs_you || 0)) + (Number(x.record_needs) || 0)
  const running = Array.isArray(x.running) ? runs({ running: x.running }).length > 0 : Boolean(x.running)
  const pr = typeof x.pr === 'string' ? { url: x.pr, title: null } : (x.pr as PrInfo | null | undefined)
  const review = x.kind === 'review'
  // The furthest stage a build card reached (status `reached`): its column never moves back on its own, and a run on
  // a change already in Discussion is a re-check there, never "Building" (as summarize does from a full status).
  const r = x.reached as { stage?: unknown } | null | undefined
  const reached: Reached | null = !review && r && typeof r.stage === 'string' ? { stage: r.stage } : null
  const first = toFirstSeen(x.first_tests)
  // Its work waits for one of its machine's turns (lib/flowapi.py card_line): its place, and the machine's number.
  const l = x.line as { n?: unknown; of?: unknown } | null | undefined
  const place = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null)
  return {
    name: String(x.name),
    kind: x.kind === 'review' ? 'review' : 'build',
    pr: prRef(pr),
    title: String(x.title ?? x.name),
    branch: String(x.branch ?? ''),
    worktree: String(x.worktree ?? ''),
    phase: (x.phase as TaskSummary['phase']) ?? 'planning',
    needsYou: needs,
    running,
    // A blocked test Flow is setting up by itself (lib/flowunblock.py setting_up; its stop is already left out).
    settingUp: Number(x.setting_up) || 0,
    progress: progressFrom(x.progress),
    next: (x.next as TaskSummary['next']) ?? null,
    done: toDone(x.done),
    repos: toCardRepos(x.repos),
    working: review ? toWorking(x.working) : asRework(toWorking(x.working), reached?.stage),
    ...(reached ? { reached } : {}),
    ...(first ? { firstTests: first } : {}),
    ...(l && typeof l === 'object' ? { line: { n: place(l.n), of: place(l.of) } } : {})
  }
}
