// The renderer's only door to the app: named calls over IPC. No Node, no token, no file system.
import type { MarkSet, MeaningAnswer, MeaningAsk, ReadSeen } from '../shared/readmarks'
import type { LanesPatch, LanesView } from '../shared/lanes'
import type { MachineStorage } from '../shared/storage'
import type { MachineLine } from '../shared/line'
import type { TestingSettings } from '../shared/unblock'
import type { UpdateView } from '../shared/update'
import type { LinkView } from '../shared/link'
import { recordingPage, type OverlayNeeds, type OverlayOpen, type OverlaySettings, type OverlayView } from '../shared/overlay'
import type { SharedTurn, TurnShare } from '../shared/turnshare'
import type { LiveProgress } from '../main/datasource'
import type { ModelCheck, ModelsPatch, ModelsView, ToolId } from '../shared/models'
import type { Attachment } from '../shared/chat'
import type { CardChat, ChatBranches, ChatRepoRequest, NewerCommits, PullLookup, RepoChat } from '../shared/chats'
import type { ChatStart, TopOffer } from '../shared/chatchanges'
import type { Connection, TicketLookup } from '../shared/tickets'
import type { Branches, MyTickets, RepoSearch } from '../shared/repos'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BehaviourRead, BehaviourWant, CommentAbout, CommentDraft, FileAt } from '../shared/behaviour'
import type { PatchEntry } from '../shared/diff'
import type { RepliesPosted, RoundReply } from '../shared/rounds'
import type { CommentsPosted } from '../shared/review'
import type { DecisionRequest, EvidenceRequest } from '../shared/record'
import type { CardSearch } from '../shared/search'
import type { Draft, DraftAsk } from '../shared/draft'
import type { CaseOp, CaseResult } from '../shared/tests'
import type { StepMark, StepUnblock } from '../shared/step'
import type { RetestAnswer, RetestQueue } from '../shared/retest'
import type { ReplayStart } from '../shared/replay'
import type { AppAction, AppLine, AppState } from '../shared/browser'
import type { TryAsk } from '../shared/tryit'
import type { RemoteLogin, SetupLine, SetupRunId, SetupState } from '../shared/setup'
import type { MachineEntry, Placement, QueuedCard } from '../shared/machines'
import type { MockReport } from '../shared/mocks'
import type { Glance, Inbox, InboxPreview } from '../shared/inbox'
import type { DeleteCheck, MergeMethod, MergeReadiness } from '../shared/done'
import type { AddressDecision, AddressPosted, AddressView, FixOptions } from '../shared/address'
import type { SavedLogin, SavedLogins } from '../shared/test-logins'
import type { SupportSaved } from '../shared/support'
import type { CardPush, FeedState } from '../shared/feed'
import type { Asked } from '../shared/askdock'
import type { InFront, NoticePlace, NoticeSettings, NoticeView } from '../shared/notice'
import type { IntentAnswer, IntentBody } from '../shared/intent'
import type { TermInfo, TermWhere } from '../shared/terminal'
import type { ActionName, ActionOptions, BatchDecision, CardRequest, DecisionChoice, ReviewRequest, WaitingPr, FlowEvent, LiveFrame, LiveInput, LiveStatus, MachineInfo, PrAddition, OwnFinding, StreamLine, TaskStatus, TaskSummary } from '../shared/types'

type Result = { ok: boolean; error?: string }
type LinkResult<T> = { ok: boolean; value?: T; error?: string; details?: string | null; code?: string }

/** A call the main process answers as {ok, value} or {ok: false, error} (index.ts `polled`): the value, or that error thrown. */
async function polled<T>(channel: string, ...args: unknown[]): Promise<T> {
  const r = (await ipcRenderer.invoke(channel, ...args)) as { ok: boolean; value?: T; error?: string }
  if (!r.ok) throw new Error(r.error ?? 'Flow did not answer.')
  return r.value as T
}

const api = {
  /** Node's name for the system the app runs on ('darwin', 'linux'): the words and shortcut keys follow it. */
  platform: process.platform as string,
  /** The app was replaced on disk while running (true once, then for good), and a restart into the new one. */
  updated: {
    state: (): Promise<boolean> => ipcRenderer.invoke('app-updated'),
    on: (cb: (v: boolean) => void) => listen('app-updated', cb),
    restart: (): Promise<void> => ipcRenderer.invoke('app-restart')
  },
  /** Flow updating itself (main/autoupdate.ts): where it stands, its changes, a check now, and Restart into it. */
  update: {
    state: (): Promise<UpdateView> => ipcRenderer.invoke('update-state'),
    on: (cb: (v: UpdateView) => void) => listen('update-state', cb),
    check: (): Promise<UpdateView> => ipcRenderer.invoke('update-check'),
    restart: (): Promise<void> => ipcRenderer.invoke('update-restart')
  },
  /** `fresh`: check the Mac now rather than answer from the last half minute's check. */
  machine: (fresh?: boolean): Promise<MachineInfo> => ipcRenderer.invoke('machine', fresh),
  reconnect: (): Promise<MachineInfo> => ipcRenderer.invoke('reconnect'),
  tasks: (): Promise<TaskSummary[]> => polled('tasks'),
  task: (name: string): Promise<TaskStatus> => polled('task', name),
  /** The card's progress alone (status's `working` and `drafting`), cheap to ask every second while it runs; null
   * from a Flow without the route. */
  taskProgress: (name: string): Promise<LiveProgress | null> => polled('task-progress', name),
  /** After the Mac wakes, or a machine comes back: each card's events it missed (by key), and who didn't answer. */
  /** True while the app catches up after the Mac woke (main/catchup.ts), false once it has. */
  onCatchingUp: (cb: (on: boolean) => void) => listen('catching-up', cb),
  onCaughtUp: (cb: (c: { cards: { task: string; events: FlowEvent[] }[]; unreachable: { machine: string; error: string }[] }) => void) =>
    listen('caught-up', cb),
  /** Push (shared/feed.ts): watch a card by its key, or the boards by BOARD_KEY, and hear its lines and whether each
   * machine's feed delivers. `feedWatch` answers the machine's feed state now; the same key watched twice needs two
   * `feedUnwatch`. */
  feedWatch: (key: string): Promise<FeedState> => ipcRenderer.invoke('feed-watch', key),
  feedUnwatch: (key: string): Promise<void> => ipcRenderer.invoke('feed-unwatch', key),
  onCardPush: (cb: (p: CardPush) => void): (() => void) => listen('card-push', cb),
  onFeedState: (cb: (s: FeedState) => void): (() => void) => listen('feed-state', cb),
  transcript: (name: string, session: string): Promise<StreamLine[]> => polled('transcript', name, session),
  /** Sends a message with the attachments uploaded for it; `onLine` receives the turn as it streams. `at`: the page the
   * card's browser pane shows, for a card's chat that drives the browser. `asked`: where a thread is on its page, which
   * a notification of the reply opens. */
  turn: (name: string, session: string, message: string, attachments: Attachment[], onLine: (l: StreamLine) => void, at?: string, asked?: Asked | null): Promise<Result & { unsent?: boolean }> =>
    streamed((id) => ipcRenderer.invoke('turn', id, name, session, message, attachments.map((f) => f.id), at, asked, attachments), onLine),
  /** A turn another window sent, as it runs (shared/turnshare.ts), and the ones running now. */
  turnShare: {
    on: (cb: (v: TurnShare) => void) => listen('turn-share', cb),
    now: (): Promise<SharedTurn[]> => ipcRenderer.invoke('turns-now')
  },
  /** The card a screenshot brings (main/shotcard.ts): its picture, and what is done with it. */
  shotCard: {
    take: (): Promise<{ png: Uint8Array; keys: string } | null> => ipcRenderer.invoke('shot-card'),
    onTaken: (cb: () => void) => listen('shot-card-taken', cb),
    ready: () => ipcRenderer.send('shot-card-ready'),
    ask: () => ipcRenderer.send('shot-card-ask'),
    hide: () => ipcRenderer.send('shot-card-hide')
  },
  /** Ask from anywhere (shared/overlay.ts), on a Mac: Settings' side, and the small window's own. */
  overlay: {
    state: (): Promise<OverlayView> => ipcRenderer.invoke('overlay'),
    set: (patch: Partial<OverlaySettings>): Promise<OverlayView> => ipcRenderer.invoke('overlay-set', patch),
    /** Settings waits for new keys, or is done. */
    recording: (on: boolean): Promise<void> => ipcRenderer.invoke('overlay-recording', on),
    /** macOS's own page for letting Flow read highlighted text, or take a picture of a window. */
    allow: (needs: OverlayNeeds): Promise<void> => ipcRenderer.invoke('overlay-allow', needs),
    recordingPage: recordingPage(process.getSystemVersion()),
    /** What the last press brought, once. */
    take: (): Promise<OverlayOpen | null> => ipcRenderer.invoke('overlay-take'),
    /** The window of the last press, as it is on the screen; null when there is no picture of it. */
    picture: (window: number): Promise<Uint8Array | null> => ipcRenderer.invoke('overlay-picture', window),
    onOpen: (cb: () => void) => listen('overlay-open', cb),
    /** What it brought is there and the box can be typed in: the window shows now. */
    ready: () => ipcRenderer.send('overlay-ready'),
    shows: (chat: string | null) => ipcRenderer.send('overlay-chat', chat),
    hide: (): Promise<void> => ipcRenderer.invoke('overlay-hide'),
    /** A question could not go after all: a window hidden meanwhile is back in sight. True when it was hidden. */
    back: (): Promise<boolean> => ipcRenderer.invoke('overlay-back'),
    /** The chat in Flow's own window, with one of its files beside it (`file`). */
    openChat: (id: string, file?: string): Promise<void> => ipcRenderer.invoke('overlay-open-chat', id, file)
  },
  /** Interrupts the running turn; the next message resumes the session. */
  stopTurn: (name: string, session: string): Promise<Result> => ipcRenderer.invoke('stop-turn', name, session),
  /** The person is about to write: the conversation's next turn and agent made ready, no message sent. */
  warmTurn: (name: string, session: string): Promise<Result> => ipcRenderer.invoke('warm-turn', name, session),
  /** Stores a file for the next message: an image Claude sees, or a file it reads by path. */
  upload: (name: string, file: { name: string; type: string; bytes: ArrayBuffer }): Promise<Result & { value?: Attachment }> =>
    ipcRenderer.invoke('upload', name, file),
  /** A card's extra chats (design.md section 37): each a session `chat:<id>` for transcript, turn and stopTurn. `list`
   * answers null where this Flow keeps one chat only. */
  chats: {
    list: (name: string): Promise<CardChat[] | null> => polled('chats', name),
    create: (name: string, title?: string): Promise<Result & { value?: CardChat }> => ipcRenderer.invoke('chat-new', name, title),
    rename: (name: string, id: string, title: string): Promise<Result & { value?: CardChat }> => ipcRenderer.invoke('chat-set', name, id, 'rename', title),
    close: (name: string, id: string): Promise<Result & { value?: CardChat }> => ipcRenderer.invoke('chat-set', name, id, 'close'),
    reopen: (name: string, id: string): Promise<Result & { value?: CardChat }> => ipcRenderer.invoke('chat-set', name, id, 'reopen')
  },
  /** Chats about a repository before there is a card (the Chat page): the session `repo`, the chat's id as its name.
   * `list` answers null where this Flow has no Chat yet. */
  repoChats: {
    list: (): Promise<RepoChat[] | null> => polled('repo-chats'),
    /** None is fine: a chat may start before the person knows which repository it is about. */
    /** `machine`: another of the person's machines to have the chat on; none is this computer. */
    create: (repos: ChatRepoRequest[], machine?: string | null): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-new', repos, machine ?? null),
    /** Adds repositories to the chat; its next turn reads them. */
    addRepos: (id: string, repos: ChatRepoRequest[]): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-repos', id, repos),
    /** The branches a chat can read of a repository (its GitHub owner/name or checkout path); value null where this
     * Flow cannot read a chosen branch, and the picker is not shown. */
    branches: (repo: string, after?: number, machine?: string | null): Promise<Result & { value?: ChatBranches | null }> => ipcRenderer.invoke('repo-chat-branches', repo, after, machine ?? null),
    /** Which branch the chat reads of one of its repositories from its next turn on; no `branch`: its checkout. */
    setBranch: (id: string, repo: ChatRepoRequest): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-branch', id, repo),
    /** What GitHub says of a pull request (its link, or owner/name#42); value null where this Flow cannot read one. */
    pull: (pr: string): Promise<Result & { value?: PullLookup | null }> => ipcRenderer.invoke('repo-chat-pull', pr),
    /** The chat's branches and pull requests with commits Flow has not read for an answer yet. */
    newer: (id: string): Promise<Result & { value?: NewerCommits[] }> => ipcRenderer.invoke('repo-chat-newer', id),
    upload: (id: string, file: { name: string; type: string; bytes: ArrayBuffer }): Promise<Result & { value?: Attachment }> =>
      ipcRenderer.invoke('repo-chat-upload', id, file),
    /** What Build this at the top offers: the chat's changes to start, or Flow's draft from the conversation. */
    brief: (id: string): Promise<Result & { value?: TopOffer }> => ipcRenderer.invoke('repo-chat-brief', id),
    /** Not yet on one change (its id); none: an older Flow's one proposal. */
    dismiss: (id: string, change?: string): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-dismiss', id, change),
    /** Starts the picked changes, each as its own card, in one request; streams as New change does, each line naming
     * its change. `task` is the first card made. */
    build: (id: string, start: ChatStart, onLine: (l: StreamLine) => void): Promise<Result & { task?: string }> =>
      streamed((sid) => ipcRenderer.invoke('repo-chat-build', sid, id, start), onLine) as Promise<Result & { task?: string }>,
    rename: (id: string, title: string): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-set', id, 'rename', title),
    close: (id: string): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-set', id, 'close'),
    reopen: (id: string): Promise<Result & { value?: RepoChat }> => ipcRenderer.invoke('repo-chat-set', id, 'reopen'),
    remove: (id: string): Promise<Result> => ipcRenderer.invoke('repo-chat-set', id, 'delete')
  },
  done: (name: string, session: 'plan' | 'discuss' | 'stack-init' | 'repair' | `chat:${string}`, onLine: (l: StreamLine) => void): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('done', id, name, session), onLine),
  /** Repair with Claude's Undo: the settings back from the backup this repair made (`flow fix --undo`). */
  repairUndo: (name: string): Promise<Result & { value?: { restored: string } }> => ipcRenderer.invoke('repair-undo', name),
  /** Which AI runs what on a machine (null: This Mac), and a change to it (design.md section 33). */
  models: (machine: string | null): Promise<Result & { value?: ModelsView }> => ipcRenderer.invoke('models', machine),
  setModels: (machine: string | null, patch: ModelsPatch): Promise<Result & { value?: ModelsView }> => ipcRenderer.invoke('set-models', machine, patch),
  /** Whether a tool accepts a model on a machine (shared/models.ts ModelCheck); no value from a Flow too old to check. */
  checkModel: (machine: string | null, runner: ToolId, model: string): Promise<Result & { value?: ModelCheck | null }> => ipcRenderer.invoke('check-model', machine, runner, model),
  /** Which reviews run on a change, for every repository and those in `repos`, and one change (design.md section 34). */
  lanes: (machine: string | null, repos: string[]): Promise<Result & { value?: LanesView }> => ipcRenderer.invoke('lanes', machine, repos),
  setLanes: (machine: string | null, patch: LanesPatch, repos: string[]): Promise<Result & { value?: LanesView }> =>
    ipcRenderer.invoke('set-lanes', machine, patch, repos),
  /** How Flow tests on a machine: whether it sets up a blocked test by itself (null value: a Flow without it). */
  testing: (machine: string | null): Promise<Result & { value?: TestingSettings | null }> => ipcRenderer.invoke('testing', machine),
  setTesting: (machine: string | null, patch: TestingSettings): Promise<Result & { value?: TestingSettings | null }> => ipcRenderer.invoke('set-testing', machine, patch),
  /** Docker's storage on a machine: what its clean-up last did (null value: nothing to say, or a Flow without it). */
  storage: (machine: string | null): Promise<Result & { value?: MachineStorage | null }> => ipcRenderer.invoke('storage', machine),
  setStorage: (machine: string | null, trim: boolean): Promise<Result & { value?: MachineStorage | null }> => ipcRenderer.invoke('set-storage', machine, trim),
  /** A machine's line: how many changes it works on at a time, who works and who waits (null value: a Flow without it). */
  line: (machine: string | null): Promise<Result & { value?: MachineLine | null }> => ipcRenderer.invoke('line', machine),
  setLine: (machine: string | null, limit: number): Promise<Result & { value?: MachineLine | null }> => ipcRenderer.invoke('set-line', machine, limit),
  action: (name: string, action: ActionName, opts?: ActionOptions): Promise<Result> => ipcRenderer.invoke('action', name, action, opts),
  /** One click as an intent (main/intents.ts): answered done, started, saved, not needed or failed; never throws. */
  intent: (name: string, body: IntentBody): Promise<IntentAnswer> => ipcRenderer.invoke('intent', name, body),
  cancelIntent: (name: string, id: string): Promise<Result & { value?: IntentAnswer }> => ipcRenderer.invoke('cancel-intent', name, id),
  stopEntry: (name: string, entry: string, confirm = false): Promise<Result> => ipcRenderer.invoke('stop-entry', name, entry, confirm),
  /** "Fix it": the fix recorded (with a finding's key), made, checked, and the run resumed, as one stream. */
  fix: (name: string, key: string | null, onLine: (l: StreamLine) => void, opts?: FixOptions): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('fix', id, name, key, opts), onLine),
  /** `value`: what the engine answered (fixes due). */
  decide: (name: string, subject: string, choice: DecisionChoice, reason: string): Promise<Result & { value?: unknown }> =>
    ipcRenderer.invoke('decide', name, subject, choice, reason),
  /** Several triage decisions at once (the clear defects list, a pick list). */
  decideBatch: (name: string, items: BatchDecision[]): Promise<Result> => ipcRenderer.invoke('decide-batch', name, items),
  /** The person's answer to one plan review finding; `value` says how many are answered and whether the plan's revise
   * pass started. */
  planAnswer: (name: string, id: string, answer: 'change' | 'keep' | 'undo', text: string): Promise<Result & { value?: import('../shared/types').PlanAnswerResult }> =>
    ipcRenderer.invoke('plan-answer', name, id, answer, text),
  /** Renames the card; its branch and folder keep their names. */
  rename: (name: string, title: string): Promise<Result> => ipcRenderer.invoke('rename', name, title),
  /** Sets a stop aside on the card; `value` is false when the engine is older than the route. */
  dismissStop: (name: string, code: string): Promise<Result & { value?: boolean }> => ipcRenderer.invoke('dismiss-stop', name, code),
  editDraft: (name: string, n: number, body: string): Promise<Result> => ipcRenderer.invoke('edit-draft', name, n, body),
  /** The person's read marks on the card: item key to the hash of what they read, and what they saw where kept. */
  readMarks: (name: string): Promise<Result & { value?: MarkSet }> => ipcRenderer.invoke('read-marks', name),
  /** Marks one item read as it is now, with what it says (`seen`), or unmarks it (`hash` null); `value` is every mark. */
  markRead: (name: string, key: string, hash: string | null, seen?: ReadSeen | null): Promise<Result & { value?: MarkSet }> =>
    ipcRenderer.invoke('mark-read', name, key, hash, seen ?? null),
  /** Asks whether rows whose words changed since they were read still mean the same: the verdicts kept, and the keys a
   * check started in the background is still on (they come with the marks, readMarks, once it is done). */
  readMeaning: (name: string, pairs: MeaningAsk[]): Promise<Result & { value?: MeaningAnswer }> => ipcRenderer.invoke('read-meaning', name, pairs),
  /** PRs waiting on your review; `error` when GitHub could not be asked (signed out, offline). */
  reviewsWaiting: (): Promise<Result & { value?: WaitingPr[] }> => ipcRenderer.invoke('reviews-waiting'),
  /** The Review board's inbox: every PR on GitHub waiting on you. With `after` (the last `seq`) and `wait` (seconds),
   * it answers as soon as a PR arrives. */
  inbox: (opts: { fresh?: boolean; after?: number; wait?: number } = {}): Promise<Result & { value?: Inbox }> => ipcRenderer.invoke('inbox', opts),
  /** Ends this window's waiting `inbox` call (the board stopped listening). */
  inboxStop: (): Promise<void> => ipcRenderer.invoke('inbox-stop'),
  /** A PR's light preview from GitHub; nothing is cloned. */
  inboxPreview: (key: string): Promise<Result & { value?: InboxPreview }> => ipcRenderer.invoke('inbox-preview', key),
  /** What a PR changes, from its diff, before the review; `running` until it is ready. */
  /** `start`: the person asked (Read what it changes); without it nothing is read, only a glance already made is given. */
  inboxGlance: (key: string, head?: string | null, start?: boolean): Promise<Result & { value?: Glance }> => ipcRenderer.invoke('inbox-glance', key, head, start),
  /** "Not for me": hidden on this Mac until your review is asked again. */
  inboxHide: (key: string): Promise<Result> => ipcRenderer.invoke('inbox-hide', key),
  /** New review's Start review with other machines (`related`: other repositories' PRs that go with it): answers once
   * it is handed over, with `card` when it was made here; meanwhile a `waits` line names the machine whose Flow update
   * it waits for (null once it no longer waits). */
  inboxStart: (key: string, machine: string | undefined, related: string[] | undefined, onLine: (l: StreamLine) => void): Promise<Result & { card?: string | null }> =>
    streamed((id) => ipcRenderer.invoke('inbox-start', id, key, machine, related), onLine) as Promise<Result & { card?: string | null }>,
  /** Clones a GitHub repository (or finds it cloned), with progress; `path` is the checkout. */
  clone: (repo: string, onLine: (l: StreamLine) => void): Promise<Result & { path?: string }> =>
    streamed((id) => ipcRenderer.invoke('clone', id, repo), onLine) as Promise<Result & { path?: string }>,
  refreshPr: (name: string): Promise<Result> => ipcRenderer.invoke('refresh-pr', name),
  /** A card's end (design.md section 23): whether GitHub lets the person merge its PRs now. */
  mergeCheck: (name: string, fresh?: boolean): Promise<Result & { value?: MergeReadiness }> => ipcRenderer.invoke('merge-check', name, fresh),
  /** Merges the card's PRs with the person's gh (they confirmed), then cleans up after it, with progress. */
  merge: (name: string, method: MergeMethod | null, onLine: (l: StreamLine) => void): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('card-merge', id, name, method), onLine),
  /** Marks the card done and cleans up after it; `force` deletes a kept worktree anyway. */
  markDone: (name: string, force: boolean, onLine: (l: StreamLine) => void): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('card-done', id, name, force), onLine),
  reopen: (name: string): Promise<Result> => ipcRenderer.invoke('card-reopen', name),
  /** What deleting the card removes and would lose; `value` null when its Flow can't delete cards yet. */
  deleteCheck: (name: string): Promise<Result & { value?: DeleteCheck | null }> => ipcRenderer.invoke('card-delete-check', name),
  /** Deletes the card (the person confirmed), stopping what runs on it first, with progress; `force` loses work not
   * pushed. Nothing on GitHub changes. */
  deleteCard: (name: string, force: boolean, onLine: (l: StreamLine) => void): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('card-delete', id, name, force), onLine),
  /** Clears the browser pane's profile of a slot a done card gave back, then tells flow. */
  clearSlotProfile: (stack: string, slot: number): Promise<Result> => ipcRenderer.invoke('clear-slot-profile', stack, slot),
  doneBrowser: (name: string, stack: string, slot: number): Promise<Result> => ipcRenderer.invoke('done-browser', name, stack, slot),
  createReview: (req: ReviewRequest): Promise<Result & { task?: string }> => ipcRenderer.invoke('create-review', req),
  /** Opens a GitHub page in the default browser. Anything else is refused (false). */
  openGithub: (url: string): Promise<boolean> => ipcRenderer.invoke('open-github', url),
  /** A page of a connected ticket source (a ticket, where its key lives); anything else is refused. */
  openSourceUrl: (url: string): Promise<boolean> => ipcRenderer.invoke('open-source-url', url),
  connections: (): Promise<Connection[]> => ipcRenderer.invoke('connections'),
  connectSource: (source: string, key: string): Promise<Result> => ipcRenderer.invoke('connection-connect', source, key),
  disconnectSource: (source: string): Promise<Result> => ipcRenderer.invoke('connection-disconnect', source),
  ticket: (ref: string, repo?: string): Promise<TicketLookup> => ipcRenderer.invoke('ticket', ref, repo),
  /** New card's repository picker: checkouts here and what GitHub has for `q` (`home` shortens paths to ~). */
  /** `after`: the `rev` of the answer held; the engine then answers once it has something newer (shared/picks.ts). */
  repos: (q: string, after?: number): Promise<Result & { value?: RepoSearch & { home: string } }> => ipcRenderer.invoke('repos', q, after),
  branches: (repo: string, after?: number): Promise<Result & { value?: Branches }> => ipcRenderer.invoke('branches', repo, after),
  myTickets: (): Promise<Result & { value?: MyTickets }> => ipcRenderer.invoke('my-tickets'),
  /** Makes the card and runs its first planning turn; `onLine` receives that turn as it streams. */
  createCard: (req: CardRequest, onLine: (l: StreamLine) => void): Promise<Result & { task?: string }> =>
    streamed((id) => ipcRenderer.invoke('create-card', id, req), onLine) as Promise<Result & { task?: string }>,
  /** A review card's "Add a related PR": the PR's repository cloned if needed, the PR checked out and linked. */
  relatedPr: (name: string, pr: string, onLine: (l: StreamLine) => void): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('related-pr', id, name, pr), onLine),
  diff: (name: string, since?: string | null): Promise<PatchEntry[]> => ipcRenderer.invoke('diff', name, since ?? null),
  /** The Behaviour view's walkthrough data (walkthrough.json, or the page's embedded data) and plan.md when asked. */
  behaviour: (name: string, want: BehaviourWant): Promise<BehaviourRead> => ipcRenderer.invoke('behaviour', name, want),
  /** Writes the walkthrough again for the code as it is now (Behaviour's Update); progress comes through events. */
  behaviourDoc: (name: string, force = false): Promise<void> => ipcRenderer.invoke('behaviour-doc', name, force),
  /** A review comment draft on a walkthrough item or quote, anchored to the line it is about. */
  commentDraft: (name: string, about: CommentAbout, text: string | null): Promise<CommentDraft> => ipcRenderer.invoke('comment-draft', name, about, text),
  /** A finding of the reviewer's own, in their words (and where, when they know): Flow drafts its comment. */
  ownFinding: (name: string, f: OwnFinding): Promise<Result & { value?: CommentDraft }> => ipcRenderer.invoke('own-finding', name, f),
  /** A file of the task's worktrees at a commit (`repo` "" for the main one). */
  fileAt: (name: string, path: string, repo: string, rev: string): Promise<FileAt> => ipcRenderer.invoke('file-at', name, path, repo, rev),
  /** A repository's record (behaviours, decisions, evidence across its cards; null for every repository). */
  record: (repo: string | null, q: string): Promise<Result & { value?: unknown }> => ipcRenderer.invoke('record', repo, q),
  /** Words inside every card (GET /api/search): ⌘K's "In cards"; `value` null from a Flow without it. */
  searchCards: (q: string): Promise<Result & { value?: CardSearch | null }> => ipcRenderer.invoke('search-cards', q),
  /** What changed lately in a repository's record (GET /api/record/recent); null from a Flow without it. */
  recordRecent: (repo: string | null): Promise<Result & { value?: unknown }> => ipcRenderer.invoke('record-recent', repo),
  /** One behaviour's history across cards, oldest first (`<card>/<id>`). */
  recordBehaviour: (repo: string | null, uid: string): Promise<Result & { value?: unknown }> => ipcRenderer.invoke('record-behaviour', repo, uid),
  /** Records a decision from a conversation and returns it as stored, after flow checks it against earlier ones (seconds);
   *  `recorded` false: flow cannot yet, and the app says it in the chat. */
  recordDecision: (body: DecisionRequest): Promise<Result & { value?: { recorded: boolean; decision?: unknown } }> => ipcRenderer.invoke('record-decision', body),
  /** Records what the person saw, with a screenshot already uploaded to the task. */
  addEvidence: (body: EvidenceRequest): Promise<Result & { value?: { recorded: boolean } }> => ipcRenderer.invoke('add-evidence', body),
  /** What a conversation settled, proposed for the record; `value` null: this flow cannot draft, so the app shows its form. */
  draftRecord: (name: string, ask: DraftAsk): Promise<Result & { value?: Draft | null }> => ipcRenderer.invoke('draft-record', name, ask),
  /** A test case in the person's words, drafted, kept or removed; `value` null: this flow cannot add cases yet. */
  cases: (name: string, op: CaseOp): Promise<Result & { value?: CaseResult | null }> => ipcRenderer.invoke('cases', name, op),
  /** A step only the person could do, done: It worked or It didn't on the scenario; `value` false: this flow cannot yet. */
  markStep: (name: string, id: string, mark: StepMark): Promise<Result & { value?: boolean }> => ipcRenderer.invoke('mark-step', name, id, mark),
  /** What blocked such a step, removed (a stand-in allowed, a key given): Flow runs that test again; `value` false: this flow cannot yet. */
  unblockStep: (name: string, id: string, unblock: StepUnblock): Promise<Result & { value?: boolean }> => ipcRenderer.invoke('unblock-step', name, id, unblock),
  /** Let Flow set it up: keep for the repository what Flow set up so this test could run (its proposed stack profile
   * change); `value` false: this flow cannot yet. */
  rememberSetup: (name: string, id: string): Promise<Result & { value?: boolean }> => ipcRenderer.invoke('remember-setup', name, id),
  /** Test again: these tests (null: every one) on the code as it is, now or once the card is free; `value` null: this
   * flow has no such route, so the app starts the run itself. */
  retest: (name: string, scenarios: string[] | null): Promise<Result & { value?: RetestAnswer | null }> => ipcRenderer.invoke('retest', name, scenarios),
  /** A waiting Test again cancelled (null: every one); answers what still waits. */
  retestCancel: (name: string, scenarios: string[] | null): Promise<Result & { value?: RetestQueue }> => ipcRenderer.invoke('retest-cancel', name, scenarios),
  /** Replay a test in Flow's browser (design.md section 41): the card's recordings and their replays (`value` null:
   * this Flow can't replay), one started or refused in plain words, and one stopped or taken over. */
  replay: {
    view: (name: string): Promise<Result & { value?: unknown }> => ipcRenderer.invoke('replay', name),
    start: (name: string, scenario: string): Promise<Result & { value?: ReplayStart }> => ipcRenderer.invoke('replay-start', name, scenario),
    stop: (name: string, takeOver: boolean, scenario?: string): Promise<Result & { value?: { result: string } }> =>
      ipcRenderer.invoke('replay-stop', name, takeOver, scenario)
  },
  /** Keeps a comment or a line for the description for the pull request; Flow posts it when it opens the PR or pushes. */
  prAdd: (name: string, where: 'comment' | 'description', body: string): Promise<Result & { value?: PrAddition }> => ipcRenderer.invoke('pr-add', name, where, body),
  prDrop: (name: string, id: string): Promise<Result> => ipcRenderer.invoke('pr-drop', name, id),
  /** Try it's terminal: one command in the change's worktree, its output streamed ({event: started|output|exit}). */
  tryRun: (name: string, ask: TryAsk, onLine: (l: StreamLine) => void): Promise<Result> =>
    streamed((id) => ipcRenderer.invoke('try-run', id, name, ask), onLine),
  /** Stops the command, or with `log` the run log it follows. */
  tryStop: (name: string, log?: boolean): Promise<Result & { value?: { result: string } }> => ipcRenderer.invoke('try-stop', name, log),
  /** Review comments: the review comments waiting on you on your PR; `value` null: this Flow cannot list them yet. */
  /** `fresh`: ask GitHub now rather than serve what Flow saved (after posting). */
  address: (name: string, opts?: { fresh?: boolean }): Promise<Result & { value?: AddressView | null }> => ipcRenderer.invoke('address', name, opts),
  addressDecide: (name: string, key: string, body: AddressDecision): Promise<Result & { value?: AddressView }> => ipcRenderer.invoke('address-decide', name, key, body),
  addressRedraft: (name: string, key: string, hint: string): Promise<Result & { value?: AddressView }> => ipcRenderer.invoke('address-redraft', name, key, hint),
  addressUndo: (name: string, key: string): Promise<Result & { value?: AddressView }> => ipcRenderer.invoke('address-undo', name, key),
  /** The test logins saved for the card's repository, and saving them (flow#6). */
  logins: (name: string): Promise<Result & { value?: SavedLogins }> => ipcRenderer.invoke('logins', name),
  saveLogins: (name: string, logins: SavedLogin[]): Promise<Result & { value?: SavedLogins }> => ipcRenderer.invoke('logins-save', name, logins),
  /** Commits and pushes the fixes, then posts exactly these replies: only from the person's click on Post. */
  addressPost: (name: string, replies: { key: string; text: string }[], push: boolean): Promise<Result & { value?: AddressPosted }> => ipcRenderer.invoke('address-post', name, replies, push),
  postReplies: (name: string, replies: RoundReply[]): Promise<Result & { value?: RepliesPosted }> => ipcRenderer.invoke('post-replies', name, replies),
  /** Posts these drafted comments at once, as one review; `value` null: this Flow posts every draft together only. */
  postComments: (name: string, drafts: string[][]): Promise<Result & { value?: CommentsPosted | null }> => ipcRenderer.invoke('post-comments', name, drafts),
  raiseFinding: (name: string, id: string): Promise<Result> => ipcRenderer.invoke('raise-finding', name, id),
  settings: (): Promise<{ repos?: string[]; newCard?: { repo?: string; base?: string }; bases?: Record<string, string> }> => ipcRenderer.invoke('settings'),
  setSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke('set-settings', patch),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-folder'),
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  /** The Dock's progress bar: how far along the most advanced running command is (0..1), or null for none. */
  dockProgress: (fraction: number | null) => ipcRenderer.send('dock-progress', fraction),
  /** Notifications (design.md "Notifications"): this computer's switches and what keeps them back (the bar at the top and
   * Settings read the same), a test, the system's own page for them, what this window shows (so what is in front of the
   * person is not told), and where a click on one leads. */
  notices: {
    state: (): Promise<NoticeView> => ipcRenderer.invoke('notices'),
    set: (patch: Partial<NoticeSettings>): Promise<NoticeView> => ipcRenderer.invoke('set-notices', patch),
    on: (cb: (v: NoticeView) => void) => listen('notices-changed', cb),
    test: (): Promise<NoticeView> => ipcRenderer.invoke('notices-test'),
    systemSettings: (): Promise<void> => ipcRenderer.invoke('notices-system'),
    inFront: (at: InFront) => ipcRenderer.send('in-front', at),
    /** The place a click asked for, once; null when none waits. */
    place: (): Promise<NoticePlace | null> => ipcRenderer.invoke('open-place'),
    onPlace: (cb: () => void) => listen('open-place', cb)
  },
  /** Puts text on the clipboard (the window need not have focus, as navigator.clipboard does). */
  copy: (text: string): Promise<void> => ipcRenderer.invoke('copy-text', text),
  /** Settings' Troubleshooting: Flow's own logs saved as a zip for its developer (null: the person closed the save
   * dialog), the diagnostics put on the clipboard (and returned), that zip in Finder, and the app's logs folder. */
  support: {
    save: (): Promise<Result & { value?: SupportSaved | null }> => ipcRenderer.invoke('support-save'),
    diagnostics: (): Promise<Result & { value?: string }> => ipcRenderer.invoke('support-diagnostics'),
    show: (): Promise<void> => ipcRenderer.invoke('support-show'),
    logsFolder: (): Promise<string> => ipcRenderer.invoke('support-logs-folder')
  },
  /** Other machines (design.md section 13): the list, adding one (streamed), where a card would run, the queue. */
  machines: {
    list: (fresh = false): Promise<Result & { value?: MachineEntry[] }> => ipcRenderer.invoke('machines', fresh),
    add: (host: string, onLine: (l: StreamLine) => void): Promise<Result> => streamed((id) => ipcRenderer.invoke('machine-add', id, host), onLine),
    /** Puts a machine on this app's Flow; without `force`, `running` names the cards that stopped it. `auto`: flow
     * home's own update (Try now), which never puts an older Flow there. */
    update: (host: string, force: boolean, onLine: (l: StreamLine) => void = () => {}, auto = false): Promise<Result & { running?: string[] }> =>
      streamed((id) => ipcRenderer.invoke('machine-update', id, host, force, auto), onLine),
    forget: (host: string): Promise<Result> => ipcRenderer.invoke('machine-forget', host),
    placement: (repos: string[]): Promise<Result & { value?: Placement | null }> => ipcRenderer.invoke('placement', repos),
    queue: (): Promise<Result & { value?: QueuedCard[] }> => ipcRenderer.invoke('queue'),
    cancel: (id: string): Promise<Result> => ipcRenderer.invoke('queue-cancel', id),
    /** Setting up another machine with This Mac's checklist, its commands over SSH; close forgets its sudo password. */
    setup: {
      state: (host: string): Promise<Result & { value?: SetupState; login?: RemoteLogin }> => ipcRenderer.invoke('machine-setup-state', host),
      /** Signs in there once with its password and puts Flow's key there; then its checklist. */
      login: (host: string, password: string): Promise<Result & { value?: SetupState; login?: RemoteLogin }> => ipcRenderer.invoke('machine-setup-login', host, password),
      run: (host: string, step: SetupRunId, input: Record<string, unknown>, onLine: (l: SetupLine) => void): Promise<Result> =>
        streamed((id) => ipcRenderer.invoke('machine-setup-run', id, host, step, input), onLine as unknown as (l: StreamLine) => void),
      input: (host: string, step: string, text: string): Promise<boolean> => ipcRenderer.invoke('machine-setup-input', host, step, text),
      stop: (host: string, step: string): Promise<boolean> => ipcRenderer.invoke('machine-setup-stop', host, step),
      identity: (host: string): Promise<{ name: string; email: string }> => ipcRenderer.invoke('machine-setup-identity', host),
      close: (host: string): Promise<void> => ipcRenderer.invoke('machine-setup-close', host)
    }
  },
  /** Remote access (docs/shapes-link.md): reaching machines from anywhere through a relay server of the person's own.
   * `state` is everything the window shows, asked for and pushed on every change (`on`). Each call answers
   * {ok, value?, error?, details?}: `error` is a plain sentence, `details` what a program said, for a Details fold. */
  link: {
    state: (): Promise<LinkResult<LinkView>> => ipcRenderer.invoke('link-state'),
    on: (cb: (v: LinkView) => void) => listen('link-state', cb),
    /** Sets remote access up on a relay server at this public IPv4 address; `value.line` is what to paste there. */
    setupRelay: (address: string): Promise<LinkResult<{ line: string; expiresAt: number }>> => ipcRenderer.invoke('link-relay-setup', address),
    /** Opens the join for one machine; `value.line` is what to paste there. */
    addMachine: (): Promise<LinkResult<{ line: string; expiresAt: number }>> => ipcRenderer.invoke('link-machine-add'),
    /** "Yes, it's mine" for the machine the state shows (`join.candidate`); `value.host` is the host it will have. */
    /** `phrase`: the words the window showed, so the yes is for that machine and no other. */
    confirm: (phrase?: string): Promise<LinkResult<{ host: string }>> => ipcRenderer.invoke('link-join-confirm', phrase),
    /** "Not mine" or Cancel, and closing a join that ended; also stops a move under way. Once you approved it, it
     * is too late: the call fails with a sentence saying so and the join goes on. */
    cancel: (): Promise<LinkResult<void>> => ipcRenderer.invoke('link-join-cancel'),
    /** Moves a machine added by address onto remote access, under the same host; answers when it ended. */
    move: (host: string): Promise<LinkResult<{ host: string }>> => ipcRenderer.invoke('link-machine-move', host),
    /** Forget machine (the same call as `machines.forget`): a machine reached through remote access leaves that too. */
    forget: (host: string): Promise<Result> => ipcRenderer.invoke('machine-forget', host),
    /** Removes remote access, once no machine is reached through it. */
    removeRelay: (): Promise<LinkResult<void>> => ipcRenderer.invoke('link-relay-remove'),
    /** Asks every machine whether it answers now, then gives the state: for a Check again button. */
    check: (): Promise<LinkResult<LinkView>> => ipcRenderer.invoke('link-check'),
    /** Clears what Flow did by itself (the state's `work`) once it ended. */
    dismiss: (): Promise<LinkResult<void>> => ipcRenderer.invoke('link-work-dismiss')
  },
  /** Setting up this Mac: where it stands, one step at a time with its output, and text for a step's terminal. */
  setup: {
    state: (fresh?: boolean): Promise<SetupState> => ipcRenderer.invoke('setup-state', fresh),
    auto: (): Promise<boolean> => ipcRenderer.invoke('setup-auto'),
    /** Whether the app sets up AI tools here (Settings' AI tools): with demo data too, where it is only acted out. */
    aiTools: (): Promise<boolean> => ipcRenderer.invoke('setup-ai-tools'),
    run: (step: SetupRunId, input: Record<string, unknown>, onLine: (l: SetupLine) => void): Promise<Result> =>
      streamed((id) => ipcRenderer.invoke('setup-run', id, step, input), onLine as unknown as (l: StreamLine) => void),
    input: (step: string, text: string): Promise<boolean> => ipcRenderer.invoke('setup-input', step, text),
    stop: (step: string): Promise<boolean> => ipcRenderer.invoke('setup-stop', step),
    identity: (): Promise<{ name: string; email: string }> => ipcRenderer.invoke('setup-identity')
  },
  /** The card's app for the browser pane: its state, start/stop/restart (streamed), and its pages. The main process
   * gives URLs; nothing here builds one. */
  app: {
    state: (task: string): Promise<AppState> => ipcRenderer.invoke('app-state', task),
    /** The page to load and the webview's session, once the app runs; `repo`: that repository's app of a card across
     * several. */
    open: (task: string, repo?: string): Promise<{ url: string; partition: string } | null> => ipcRenderer.invoke('app-open', task, repo),
    /** One of the stack's pages beyond the app (AppState.pages), by its id: its URL and the session it loads in. */
    page: (task: string, id: string): Promise<{ url: string; partition: string } | null> => ipcRenderer.invoke('app-page', task, id),
    /** The URL for a path (or a pasted URL of the same app) typed in the address bar; null for anything else. */
    go: (task: string, input: string, repo?: string): Promise<string | null> => ipcRenderer.invoke('app-go', task, input, repo),
    log: (task: string): Promise<string> => ipcRenderer.invoke('app-log', task),
    action: (task: string, action: AppAction, slot: number | undefined, onLine: (l: AppLine) => void): Promise<Result> =>
      streamed((id) => ipcRenderer.invoke('app-action', id, task, action, slot), onLine as unknown as (l: StreamLine) => void),
    /** Whether Claude's browser is open, on the card's machine. */
    agent: (task: string): Promise<boolean> => ipcRenderer.invoke('app-agent', task),
    /** One of this window's webviews as a PNG. */
    capture: (webContentsId: number): Promise<Uint8Array | null> => ipcRenderer.invoke('app-capture', webContentsId),
    devtools: (webContentsId: number): Promise<void> => ipcRenderer.invoke('app-devtools', webContentsId),
    copy: (url: string): Promise<void> => ipcRenderer.invoke('app-copy', url),
    external: (url: string): Promise<void> => ipcRenderer.invoke('app-external', url),
    /** A page asked for a new window: its webview's id and the URL, for a new tab in the pane. */
    onNewTab: (cb: (t: { from: number; url: string }) => void) => listen('app-new-tab', cb),
    /** One of Flow's shortcuts pressed while the page in the pane had the keyboard (shared/shortcuts.ts). */
    onShortcut: (cb: (key: string) => void) => listen('app-shortcut', cb),
    /** A page's server is not answering yet (main/unanswered.ts): waiting, then reloaded once it answered, or given up. */
    onUnanswered: (cb: (n: { from: number; waiting: boolean; answered?: boolean }) => void) => listen('app-unanswered', cb),
    /** What the card's mocks received, and screenshots for "Add as evidence": a mock's page, or part of this window. */
    mocks: (task: string): Promise<Result & { value?: MockReport[] }> => ipcRenderer.invoke('app-mocks', task),
    /** A mock's page to load in the pane: on another machine, its port joins the card's proxy first. */
    mockOpen: (task: string, url: string, repo?: string | null): Promise<Result & { value?: { url: string; partition: string | null } }> =>
      ipcRenderer.invoke('mock-open', task, url, repo),
    mockPageShot: (task: string, url: string, repo?: string | null): Promise<Result & { value?: Uint8Array }> =>
      ipcRenderer.invoke('mock-page-shot', task, url, repo),
    mockLineShot: (line: { mock: string; title: string; detail?: string | null; code?: 'title' | 'detail' }): Promise<Result & { value?: Uint8Array }> =>
      ipcRenderer.invoke('mock-line-shot', line)
  },
  /** Terminals (main/terminals.ts): opened for a card, the home folder, a known repository or one of the person's machines, never a command line.
   * They live in the main process; a window attaches to one for its recent output and what follows. */
  terminal: {
    list: (pane?: string): Promise<TermInfo[]> => ipcRenderer.invoke('term-list', pane),
    open: (where: TermWhere, size?: { cols: number; rows: number }): Promise<Result & { value?: TermInfo }> => ipcRenderer.invoke('term-open', where, size),
    attach: (id: string): Promise<{ info: TermInfo; data: Uint8Array; end: number } | null> => ipcRenderer.invoke('term-attach', id),
    input: (id: string, data: string | Uint8Array): void => ipcRenderer.send('term-input', id, data),
    resize: (id: string, cols: number, rows: number): void => ipcRenderer.send('term-resize', id, cols, rows),
    busy: (id: string): Promise<{ busy: boolean; name: string | null }> => ipcRenderer.invoke('term-busy', id),
    restart: (id: string): Promise<TermInfo | null> => ipcRenderer.invoke('term-restart', id),
    close: (id: string): Promise<void> => ipcRenderer.invoke('term-close', id),
    /** A file pasted or dropped onto a terminal, kept where its shell runs: its absolute path there. */
    place: (id: string, file: { name: string; type: string; bytes: ArrayBuffer }): Promise<Result & { value?: string }> =>
      ipcRenderer.invoke('term-place', id, file),
    /** Where a dropped or pasted file already is on this computer ('' for one that is only in memory, a pasted picture). */
    pathOf: (file: File): string => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    },
    onData: (cb: (d: { id: string; at: number; data: Uint8Array }) => void) => listen('term-data', cb),
    onState: (cb: (s: TermInfo | { id: string; closed: true }) => void) => listen('term-state', cb)
  },
  /** The agent's browser, live: frames and status arrive through the listeners; input counts only while taken over. */
  live: {
    /** Claude's browser on the card's machine; `page`: that one browser tab only (a replay's, design.md section 41),
     * never following Flow to another. */
    start: (task: string, page?: string): Promise<LiveStatus> => ipcRenderer.invoke('live-start', task, page),
    stop: (): Promise<void> => ipcRenderer.invoke('live-stop'),
    takeOver: (on: boolean): Promise<boolean> => ipcRenderer.invoke('live-takeover', on),
    input: (e: LiveInput): Promise<boolean> => ipcRenderer.invoke('live-input', e),
    /** Back, forward or reload in Claude's page, while taken over. */
    history: (dir: 'back' | 'forward' | 'reload'): Promise<boolean> => ipcRenderer.invoke('live-history', dir),
    navigate: (url: string): Promise<boolean> => ipcRenderer.invoke('live-navigate', url),
    capture: (): Promise<Uint8Array | null> => ipcRenderer.invoke('live-capture'),
    onFrame: (cb: (f: LiveFrame) => void) => listen('live-frame', cb),
    onStatus: (cb: (s: LiveStatus) => void) => listen('live-status', cb)
  }
}

function listen<T>(channel: string, cb: (v: T) => void): () => void {
  const listener = (_e: unknown, v: T) => cb(v)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

let next = 0
/** A streamed call: lines arrive on 'turn-line', then the result as the last message (the invoke's own reply can
 * arrive before the last lines, so it only matters when the main process failed before it could answer). */
function streamed(start: (id: string) => Promise<Result>, onLine: (l: StreamLine) => void): Promise<Result> {
  const id = `t${Date.now()}-${next++}`
  return new Promise((resolve) => {
    const done = (r: Result) => {
      ipcRenderer.removeListener('turn-line', listener)
      resolve(r)
    }
    const listener = (_e: unknown, msg: { id: string; line?: StreamLine; end?: Result }) => {
      if (msg.id !== id) return
      if (msg.end) done(msg.end)
      else if (msg.line) onLine(msg.line)
    }
    ipcRenderer.on('turn-line', listener)
    start(id).catch((e) => done({ ok: false, error: String(e?.message ?? e) }))
  })
}

contextBridge.exposeInMainWorld('flow', api)
export type FlowApi = typeof api
