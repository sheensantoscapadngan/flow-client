// Where the app's data comes from. The renderer only ever talks to a DataSource through IPC, so switching between the
// captured fixtures and the real flow service changes nothing above this file.
import type { MarkSet, MeaningAnswer, MeaningAsk, ReadSeen } from '../shared/readmarks'
import type { LanesPatch, LanesView } from '../shared/lanes'
import type { MachineStorage } from '../shared/storage'
import type { MachineLine } from '../shared/line'
import type { TestingSettings } from '../shared/unblock'
import type { ModelCheck, ModelsPatch, ModelsView, ToolId } from '../shared/models'
import type {
  ActionName,
  ActionOptions,
  BatchDecision,
  ReviewRequest,
  WaitingPr,
  BrowserInfo,
  CardRequest,
  DecisionChoice,
  DoctorItem,
  FlowEvent,
  MachineInfo,
  PrAddition,
  DiscussPoint,
  OwnFinding,
  ScreenComment,
  StreamLine,
  TaskStatus,
  TaskSummary
} from '../shared/types'
import type { Attachment } from '../shared/chat'
import type { CardChat, ChatBranches, ChatRepoRequest, NewerCommits, PullLookup, RepoChat } from '../shared/chats'
import type { ChatStart, TopOffer } from '../shared/chatchanges'
import type { Connection, TicketLookup } from '../shared/tickets'
import type { Branches, MyTickets, RepoSearch } from '../shared/repos'
import type { AppAction, EngineSlot } from '../shared/browser'
import type { TryAsk } from '../shared/tryit'
import type { DecisionRequest, EvidenceRequest } from '../shared/record'
import type { CardSearch } from '../shared/search'
import type { Draft, DraftAsk } from '../shared/draft'
import type { CaseOp, CaseResult } from '../shared/tests'
import type { StepMark, StepUnblock } from '../shared/step'
import type { RetestAnswer, RetestQueue } from '../shared/retest'
import type { ReplayStart } from '../shared/replay'
import type { MachinesApi } from './machines'
import type { CommentAbout, CommentDraft, FileAt } from '../shared/behaviour'
import type { PatchEntry } from '../shared/diff'
import type { RepliesPosted, RoundReply } from '../shared/rounds'
import type { CommentsPosted } from '../shared/review'
import type { Glance, Inbox, InboxPreview } from '../shared/inbox'
import type { DeleteCheck, MergeMethod, MergeReadiness } from '../shared/done'
import type { AddressDecision, AddressPosted, AddressView, FixOptions } from '../shared/address'
import type { SavedLogin, SavedLogins } from '../shared/test-logins'
import type { FeedLine } from '../shared/feed'
import type { IntentAnswer, IntentBody } from '../shared/intent'

/** A card's conversations, the machine's repair, and the chats (shared/chats.ts): `chat:<id>` is a card's extra chat,
 * and `repo` a repository chat, named by its id where a card's name goes. */
export type SessionKind = 'plan' | 'discuss' | 'stack-init' | 'repair' | 'repo' | `chat:${string}`

/** What a turn carries besides its message: `at`, the page the card's browser pane shows (a card's chat starts there
 * when it drives the browser). */
export interface TurnOptions {
  at?: string
}

export interface DataSource {
  readonly kind: 'fixtures' | 'service' | 'none'
  machine(): Promise<Omit<MachineInfo, 'doctor' | 'engine'> & { doctor?: DoctorItem[] }>
  tasks(): Promise<TaskSummary[]>
  task(name: string): Promise<TaskStatus>
  /** A card's progress alone, cheap enough to ask every second while it runs (`GET /api/tasks/<name>/progress`, 0.4.1
   * on): status's `working` and `drafting`. Null from an engine without the route; the card then polls its status. */
  progress?(name: string): Promise<LiveProgress | null>
  /** Flow home's push for these cards (and the board's, with `board`): its lines until the stream ends or `signal`
   * aborts it (GET /api/feed, shared/feed.ts; main/feed.ts keeps one per machine). A Flow without the route throws
   * FeedMissing (service.ts); a source without it (the demo data) is taken as an older Flow, whose views poll. */
  feed?(cards: string[], board: boolean, onLine: (l: FeedLine) => void, signal: AbortSignal): Promise<void>
  events(name: string, after: number): Promise<FlowEvent[]>
  transcript(name: string, session: SessionKind | `thread:${string}`): Promise<StreamLine[]>
  /**
   * Sends one message with the files uploaded for it (their ids); `onLine` gets each line of the turn as it streams.
   * Resolves when the turn ends, stopped or not. `opts.at`: the page the card's browser pane shows, where a card's chat
   * starts when it drives the browser (design.md section 16); an older flow ignores it.
   */
  turn(name: string, session: SessionKind | `thread:${string}`, message: string, attachments: string[], onLine: (l: StreamLine) => void,
    opts?: TurnOptions): Promise<void>
  /** Stores a file for the task's next message; the agent sees an image as an image, other files by path. */
  upload(name: string, file: Upload): Promise<Attachment>
  /** Interrupts the session's running turn; the session survives and the next message resumes it. */
  stopTurn(name: string, session: SessionKind | `thread:${string}`): Promise<void>
  /** The person is about to write in a conversation (its box took focus): Flow gets its next turn and its agent ready,
   * with no message and so no tokens (POST .../warm, design.md section 45). Nothing from an engine without it. */
  warmTurn?(name: string, session: SessionKind | `thread:${string}`): Promise<void>
  /** What leaving a session does in the terminal: validate the plan and run the plan review, or the fixes check. */
  done(name: string, session: SessionKind, onLine: (l: StreamLine) => void): Promise<void>
  action(name: string, action: ActionName, opts?: ActionOptions): Promise<void>
  /**
   * One of the person's requests, as an intent (design.md section 43, POST /api/tasks/<id>/intents): done, started, or
   * saved until what it needs is free, never refused for being busy. Null from a Flow without an owner (API level
   * below 21), and absent from the demo data: the main process then carries it out by the older call (main/intents.ts).
   */
  intent?(name: string, body: IntentBody): Promise<IntentAnswer | null>
  /** Takes back a saved request (DELETE /api/tasks/<id>/intents/<intent>). */
  cancelIntent?(name: string, id: string): Promise<IntentAnswer>
  /** Stops one thing running on the card (POST /api/tasks/<id>/work/<entry>/stop); `confirm` for one that asks first (a
   * session in a terminal, which ends someone's conversation: Take it over, once the person confirmed). */
  stopEntry?(name: string, entry: string, confirm: boolean): Promise<unknown>
  /**
   * Repair with Claude's Undo (`flow fix --undo`, POST /api/machine/repair/undo): the private folder back from the
   * backup this repair made, and only that one. `name` is the repair's (shared/machines.ts repairTask), or a card's
   * for its Fix it with Flow (POST /api/tasks/<id>/sessions/repair/undo).
   */
  repairUndo?(name: string): Promise<{ restored: string }>
  /**
   * Which AI runs what on a machine (`flow models --json` there, GET /api/machine/models; design.md section 33), and a
   * change to it. `machine`: null for this Mac; a home already on that machine ignores it (the demo data does not).
   */
  models?(machine: string | null): Promise<ModelsView>
  setModels?(machine: string | null, patch: ModelsPatch): Promise<ModelsView>
  /** Whether a tool accepts a model there (POST /api/machine/models/check, `flow models check`): at once for one the
   * tool lists, else one small real run. null from a Flow too old to check. */
  checkModel?(machine: string | null, runner: ToolId, model: string): Promise<ModelCheck | null>
  /**
   * Which reviews run on a change (`flow lanes --json` there, GET /api/machine/lanes; design.md section 34), for every
   * repository and the ones named in `repos`, and one change to it. `machine` as for models.
   */
  lanes?(machine: string | null, repos: string[]): Promise<LanesView>
  setLanes?(machine: string | null, patch: LanesPatch, repos: string[]): Promise<LanesView>
  /**
   * How Flow tests there (GET/POST /api/machine/testing; design.md section 19, Flow sets it up by itself): null from a
   * Flow too old to have it. `machine` as for models.
   */
  testing?(machine: string | null): Promise<TestingSettings | null>
  setTesting?(machine: string | null, patch: TestingSettings): Promise<TestingSettings | null>
  /**
   * Docker's storage there (GET/POST /api/machine/storage; design.md section 13): what the clean-up last did, and
   * whether it trims the build cache. null from a Flow too old to have it, and where no app was ever set up.
   */
  storage?(machine: string | null): Promise<MachineStorage | null>
  setStorage?(machine: string | null, patch: { trim: boolean }): Promise<MachineStorage | null>
  /**
   * The machine's line (GET/POST /api/machine/line; design.md section 55): how many changes it works on at a time,
   * the ones working now and the ones waiting their turn, and a new number for it (1 to 12). null from a Flow too old
   * to have it. `machine` as for models.
   */
  line?(machine: string | null): Promise<MachineLine | null>
  setLine?(machine: string | null, limit: number): Promise<MachineLine | null>
  /**
   * "Fix it" in one step: records a finding's fix when `key` is given, has Claude make every fix decided, checks its
   * edits, then resumes the run. Streams each step's lines.
   */
  fix(name: string, key: string | null, onLine: (l: StreamLine) => void, opts?: FixOptions): Promise<void>
  /** One decision: a build finding (fix/drop/note/defer, with a reason) or a review finding (comment/drop/ask, with a note).
   * Answers what the engine said: `fixes_due` (every finding that needs the person is decided and a fix waits; the
   * card's owner then starts the fixes itself, lib/flowintent.py DUE). */
  decide(name: string, subject: string, choice: DecisionChoice, reason: string): Promise<unknown>
  /** The person's answer to one plan review finding (POST /api/tasks/<id>/plan-review/answers): change the plan (`text`:
   * how), keep it (`text`: why) or undo; once every serious one is answered the engine starts revising the plan. */
  planAnswer?(name: string, id: string, answer: 'change' | 'keep' | 'undo', text: string): Promise<import('../shared/types').PlanAnswerResult>
  /** Renames the card (POST /api/tasks/<id>/title): its display title only; the branch and folder keep their names. */
  rename(name: string, title: string): Promise<void>
  /**
   * Sets a stop aside on the card for good (POST /api/tasks/<id>/stops/<code>/dismiss; only no_stack). False when the
   * engine is older than that route, so the app keeps the choice itself.
   */
  dismissStop(name: string, code: string): Promise<boolean>
  /** Build next (POST /api/tasks/<id>/line/first; design.md section 55): the card goes first among the ones waiting
   * for a turn on its machine; nothing that works is stopped for it. Absent on an engine without the line. */
  lineFirst?(name: string): Promise<void>
  /** The person's read marks on the card (GET /api/tasks/<id>/read): item key to the hash of what they read, and what
   * they saw on it in words where that was kept. */
  readMarks?(name: string): Promise<MarkSet>
  /** Marks one item read as it is now, with what it says (`seen`), or unmarks it with a null hash (POST
   * /api/tasks/<id>/read); answers every mark. */
  markRead?(name: string, key: string, hash: string | null, seen?: ReadSeen | null): Promise<MarkSet>
  /** Keeps a choice worth a second look as it is (Keep it, Fine as is: POST /api/decisions/keep, API level 25), while it
   * says what it says now (`key`, the engine's decision_key). */
  keepChoice?(name: string, id: string, key: string | null): Promise<void>
  /** Whether rows whose words changed since they were read still mean the same (POST /api/tasks/<id>/read/meaning):
   * the verdicts kept, and the keys a check started in the background is still on. */
  readMeaning?(name: string, pairs: MeaningAsk[]): Promise<MeaningAnswer>
  /** Several triage decisions at once: the clear defects list, a pick list. */
  decideBatch(name: string, items: BatchDecision[]): Promise<void>
  /** Rewrites one comment draft of a review. */
  editDraft(name: string, n: number, body: string): Promise<void>
  /** Asks GitHub about the task's PR now instead of waiting for the cached answer to age. */
  refreshPr(name: string): Promise<void>
  /**
   * A card's end (design.md section 23): whether its PRs can be merged now by the person, as GitHub has it (kept
   * briefly; `fresh` asks again). The rest merge it with the person's gh and clean up after it, mark it done
   * (`force`: a kept worktree deleted anyway), take it out of Done, and say the app cleared a slot's browser profile.
   * Absent where the engine has no such routes.
   */
  mergeCheck?(name: string, fresh?: boolean): Promise<MergeReadiness>
  merge?(name: string, method: MergeMethod | null, onLine: (l: StreamLine) => void): Promise<void>
  markDone?(name: string, force: boolean, onLine: (l: StreamLine) => void): Promise<void>
  reopen?(name: string): Promise<void>
  doneBrowser?(name: string, stack: string, slot: number): Promise<void>
  /**
   * Deleting a card (design.md section 23, `flow delete`): what it removes and loses, for the confirm (null where the
   * engine has no such route, flowops.API_LEVEL below 14), then the delete itself, with progress; `force` loses work
   * not pushed. Its answer names the browser profiles the app still has to clear.
   */
  deleteCheck?(name: string): Promise<DeleteCheck | null>
  deleteCard?(name: string, force: boolean, onLine: (l: StreamLine) => void): Promise<void>
  /** PRs waiting on the person's review, across the repositories the app knows. */
  reviewsWaiting(repos: string[]): Promise<WaitingPr[]>
  /**
   * The Review board's inbox (design.md section 6): every open PR on GitHub waiting on you, read through gh, nothing
   * cloned. `after` and `wait`: answer when a PR arrives after that `seq`, or after `wait` seconds. Absent where the
   * engine has no inbox (flowops.API_LEVEL below 3; the glance, below 4).
   */
  inbox?(opts: { fresh?: boolean; after?: number; wait?: number; signal?: AbortSignal }): Promise<Inbox>
  /** A PR's light preview from GitHub (`key` owner/name#number): description, files, checks, reviewers. */
  inboxPreview?(key: string): Promise<InboxPreview>
  /** What a PR changes, from its description and diff, before the review (skills/glance-pr): started when asked,
   * kept per head commit; `running` until it is ready. */
  inboxGlance?(key: string, head?: string | null, start?: boolean): Promise<Glance>
  /** "Not for me": hidden on this Mac until your review is asked again. Nothing is written to GitHub. */
  inboxHide?(key: string): Promise<void>
  /** Start review from the inbox, or from New review when there are other machines: the card is made in the
   * background (cloning first if needed); `machine` "auto" lets flow place it, and `related` PRs go with it. Resolves
   * with the card when it already exists, or with `wait`, once it is handed over (the card, when it was made here);
   * `waiting` hears the machine whose Flow update it waits for meanwhile, and null once it no longer waits. */
  inboxStart?(key: string, machine?: string, related?: string[], wait?: boolean, waiting?: (machine: string | null) => void): Promise<{ card: string | null }>
  /** Cancel on a start that waits for its machine's Flow update: taken back before anything is made there, and the PR
   * waits for you again. `cancelled` false when nothing was starting; a start already being made there is refused. */
  inboxCancel?(key: string): Promise<{ cancelled: boolean }>
  /** Clones a GitHub repository into the clones folder (or reuses it), streaming progress; resolves with its path. */
  clone(repo: string, onLine: (l: StreamLine) => void): Promise<string>
  /** Starts a review of a PR: a worktree for its branch, then flow review. Returns the task. */
  createReview(req: ReviewRequest): Promise<string>
  /** Makes the branch and worktree, then runs the first planning turn on the description, streaming it. */
  createCard(req: CardRequest, onLine: (l: StreamLine) => void): Promise<string>
  /** A review card's "Add a related PR" (design.md section 20): another repository's PR checked out and linked to the
   * review, streaming its progress; absent where the engine cannot. */
  relatedPr?(name: string, pr: string, onLine: (l: StreamLine) => void): Promise<void>
  /** A task file (screenshot, video, report) as an HTTP response, for the flow-file:// protocol: only what a card's
   * pages read (shared/taskfiles.ts); anything else is 404, on the demo data as on a real Flow. */
  file(name: string, path: string, range: string | null): Promise<Response>
  /** The card's walkthrough as Flow wrote it (GET /api/tasks/<card>/walkthrough's `data`); null when it has none.
   * Throws when it could not be read. */
  walkthrough(name: string): Promise<unknown>
  /** A file in a chat's own folder (design.md section 37), as an HTTP response: `chat` is the card's chat (`main`,
   * `c1`...) with `name` its card, or `repo` with `name` a repository chat's id. Absent where the engine cannot. */
  chatFile?(name: string, chat: string, path: string, range: string | null): Promise<Response>
  /** A picture sent in the repository chat `name`, by its attachment's id. Absent where the engine cannot. */
  chatPicture?(name: string, id: string): Promise<Response>
  /** The change, file by file, as `flow diff --json` lists it (shared/diff.ts reads it); with `since`, only what
   * changed after that commit (the one a reviewer last reviewed). */
  diff(name: string, since?: string | null): Promise<PatchEntry[]>
  /** The agent's browser and its debugging endpoint, for the live pane; `task`: the card's, on that card's machine
   * (this Mac's without one). */
  browser(task?: string): Promise<BrowserInfo>
  /** The ticket sources the engine knows (Linear today), each connected or not and as whom. */
  connections(): Promise<Connection[]>
  /** Connects a source with a key the person pasted. Throws with one line saying why it was not accepted. */
  connectSource(source: string, key: string): Promise<void>
  disconnectSource(source: string): Promise<void>
  /** What a pasted ref is: a ticket from a connected source, a source not connected, or nothing (a description). */
  ticket(ref: string, repo?: string): Promise<TicketLookup>
  /** New card's repositories: checkouts on this Mac (with `known`, the app's own), and GitHub's matching `q`. */
  repos(q: string, known: string[], after?: number): Promise<RepoSearch>
  /** A repository's branches (its `owner/name` or checkout path), the default first. Like `repos`, what Flow knows now;
   * with `after` (the `rev` of the answer held), once there is something newer. */
  branches(repo: string, after?: number): Promise<Branches>
  /** Open tickets assigned to the person, from every connected source. */
  myTickets(): Promise<MyTickets>
  /** The task's app for the browser pane (GET /api/tasks/<id>/app); absent where the engine has no such route. */
  app?(name: string): Promise<EngineSlot>
  /** Starts, stops or restarts the task's app, streaming its steps; the last line is `exit` with the final state. */
  appAction?(name: string, body: { action: AppAction; slot?: number }, onLine: (l: StreamLine) => void): Promise<void>
  /** The output of the app's last start. */
  appLog?(name: string): Promise<string>
  /** What the mocks of the card's running app received (GET /api/tasks/<id>/app/mocks, src/shared/mocks.ts). */
  appMocks?(name: string): Promise<unknown>
  /** Try it's terminal (POST /api/tasks/<id>/try, …/try/stop): one command in the change's worktree, streamed. */
  tryRun?(name: string, ask: TryAsk, onLine: (l: StreamLine) => void): Promise<void>
  tryStop?(name: string, log?: boolean): Promise<{ result: string }>
  /** What goes on the pull request from the chat (POST /api/tasks/<id>/pr-additions, DELETE …/<id>): kept until Flow
   * opens the PR or pushes to it; never posted from here. */
  prAdd?(name: string, addition: { where: 'comment' | 'description'; body: string }): Promise<PrAddition>
  prDrop?(name: string, id: string): Promise<void>
  /**
   * A repository's record (GET /api/record, design.md section 19): behaviours, decisions and evidence across its
   * cards, finished ones included. `repo` is a repository's name or checkout, or null for every one.
   */
  record?(repo: string | null, q: string): Promise<unknown>
  /** Words inside every card (GET /api/search, design.md section 44): ⌘K's "In cards". Null from an engine without the
   * route. */
  searchCards?(q: string): Promise<CardSearch | null>
  /** What changed lately (GET /api/record/recent, src/shared/record.ts toRecent); null where flow cannot say. */
  recordRecent?(repo: string | null): Promise<unknown>
  /** A behaviour's history across cards, oldest first (GET /api/record/behaviour, src/shared/record.ts toHistory). */
  recordBehaviour?(repo: string | null, uid: string): Promise<unknown>
  /** A finished card's media from the record's store (GET /api/record/media); 404 when it is not there. */
  recordMedia?(repo: string, card: string, path: string, range: string | null): Promise<Response>
  /** Records a decision from a conversation (POST /api/decisions); `recorded` is false where flow cannot yet. */
  recordDecision?(d: DecisionRequest): Promise<{ recorded: boolean; decision?: unknown }>
  /** Records what a person saw for themselves (POST /api/evidence); `recorded` is false where flow cannot yet. */
  addEvidence?(e: EvidenceRequest): Promise<{ recorded: boolean }>
  /**
   * What one of the card's conversations settled, proposed for the record (POST /api/tasks/<id>/record/draft,
   * skills/draft-record); null where flow cannot draft yet, so the app shows its form.
   */
  draftRecord?(name: string, ask: DraftAsk): Promise<Draft | null>
  /**
   * The test cases a person adds in plain words (POST /api/tasks/<id>/scenarios/draft, …/<id>/keep, …/<id>/remove):
   * Claude's draft, kept so every later test pass runs it, or taken off; null where flow cannot yet (API level 5).
   */
  cases?(name: string, op: CaseOp): Promise<CaseResult | null>
  /**
   * A step only the person could do, done (POST /api/tasks/<id>/scenarios/<id>/mark, `flow test --mark`): the
   * scenario that waited on them passes or fails with what they saw. False where flow cannot yet (API level 9).
   */
  markStep?(name: string, id: string, mark: StepMark): Promise<boolean>
  /**
   * What blocked such a step, removed (POST /api/tasks/<id>/scenarios/<id>/unblock): a stand-in allowed, or a key or
   * login given; Flow then runs that test again by itself. False where flow cannot yet (API level 10).
   */
  unblockStep?(name: string, id: string, unblock: StepUnblock): Promise<boolean>
  /**
   * Let Flow set it up (POST /api/tasks/<id>/scenarios/<id>/remember, API level 13): keeps in the repository's stack
   * profile what Flow set up by itself so a blocked test could run, as the person confirmed. False where flow has no
   * such route yet.
   */
  rememberSetup?(name: string, id: string): Promise<boolean>
  /**
   * Test again (POST /api/tasks/<id>/retest, API level 11): these tests (null: every one, the person's own cases too)
   * on the code as it is; started now, or waiting until the card is free. Null where flow has no such route yet.
   */
  retest?(name: string, scenarios: string[] | null): Promise<RetestAnswer | null>
  /** A waiting Test again taken out of the card's queue (POST /api/tasks/<id>/retest/cancel); null: every one. */
  retestCancel?(name: string, scenarios: string[] | null): Promise<RetestQueue>
  /**
   * Replay a test in Flow's browser (design.md section 41, app/docs/shapes-replay.md): the card's recorded tests and
   * their last replays (GET /api/tasks/<id>/replay, read by shared/replay.ts toReplayView; null where flow has no such
   * route), one started (POST …/replay: started, or refused in plain words), and one stopped or taken over (POST
   * …/replay/stop; `scenario`: a replay of that test that already ended is taken over where it left its page).
   */
  replay?(name: string): Promise<unknown | null>
  replayStart?(name: string, scenario: string): Promise<ReplayStart>
  /** What replays a test that runs commands, in a terminal of the app's on the card's machine (POST …/replay/terminal);
   * throws why it can't be replayed, in plain words. */
  replayTerminal?(name: string, scenario: string): Promise<{ argv: string[]; cwd: string }>
  replayStop?(name: string, takeOver: boolean, scenario?: string): Promise<{ result: string }>
  /** The demo data's own: the stand-in page a demo replay shows for one of its made-up browser tabs, instead of a real
   * browser (main/standin-browser.ts); null when the tab is not one of its own. */
  replayStandIn?(name: string, page: string): Promise<{ url: string; html: string } | null>
  /**
   * Review comments (design.md section 21, GET /api/tasks/<id>/address): the review comments waiting on the person on
   * their own PR, each with Claude's proposal; null where flow cannot list them yet (flowops.API_LEVEL below 5).
   */
  address?(name: string, opts?: { fresh?: boolean }): Promise<AddressView | null>
  /** The person's decision on one thread: fix (then `applied` once made), reply, or skip, with the reply to post. */
  addressDecide?(name: string, key: string, body: AddressDecision): Promise<AddressView>
  /** Claude's proposal for a thread again, changed by the person's one-line correction. */
  addressRedraft?(name: string, key: string, hint: string): Promise<AddressView>
  /** The person disagrees with the reviewer: Claude drafts the reply in their words from `reason` and checks the
   * reason against the code (the proposal's push_back says whether it holds). */
  addressPushBack?(name: string, key: string, reason: string): Promise<AddressView>
  /** Takes back a decision on a thread, or a fix an earlier Flow made by itself (it comes back out of the code); the
   * thread then waits on you. */
  addressUndo?(name: string, key: string): Promise<AddressView>
  /** The test logins the person saved for the card's repository (flow#6). */
  logins?(name: string): Promise<SavedLogins>
  /** Replaces them; answers what is kept. */
  saveLogins?(name: string, logins: SavedLogin[]): Promise<SavedLogins>
  /** The only step that writes to GitHub, from the person's click: commits and pushes the fixes, then posts exactly these replies. */
  addressPost?(name: string, replies: { key: string; text: string }[], push: boolean): Promise<AddressPosted>
  /** A review's next round (design.md section 29): posts the replies the person confirmed on their own threads,
   * resolving the ones they marked done. Writes to GitHub, only from the person's click on Post. */
  postReplies?(name: string, replies: RoundReply[]): Promise<RepliesPosted>
  /** Posts these drafted comments at once, as they are (each named by the decision ids it covers), as one review on
   * the PR; the others stay to post. Writes to GitHub, only from the person's Post on a comment (or Comment on all
   * clear defects). Null where the Flow cannot post one comment by itself (flowops.API_LEVEL below 20): the app then
   * posts every draft together, as before. */
  postComments?(name: string, drafts: string[][]): Promise<CommentsPosted | null>
  /** Keeps a new finding of the latest round as a comment to post with the others. */
  raiseFinding?(name: string, id: string): Promise<void>
  /** Other machines (design.md section 13, src/main/machines.ts): the registry, adding one, placement, the queue. */
  machines?(): MachinesApi
  /** The Behaviour view's actions (src/main/behaviour.ts stands in where these are missing): write the walkthrough
   * again (POST …/doc), draft a review comment on an item (POST …/comment-drafts), read a file at a commit (GET …/file). */
  doc?(name: string, force: boolean): Promise<void>
  commentDraft?(name: string, about: CommentAbout | null, text: string | null, screen?: ScreenComment): Promise<CommentDraft>
  /** A finding the reviewer raises themselves (POST …/comment-drafts {own: true}): kept as a comment to draft. */
  ownFinding?(name: string, f: OwnFinding): Promise<CommentDraft>
  /** Takes one picture off a finding of the person's own whose comment is not posted, and deletes it (DELETE
   * /api/tasks/<id>/comment-drafts/<point>/pictures/<picture>). */
  dropFindingPicture?(name: string, point: string, picture: string): Promise<void>
  /** The demo data's own: keeps a point the stand-in comment draft made, as flow keeps it in the review's notes, and
   * says its id. */
  keepPoint?(name: string, p: Omit<DiscussPoint, 'id'>): Promise<string>
  fileAt?(name: string, path: string, repo: string, rev: string): Promise<FileAt>
  /**
   * A card's extra chats (design.md section 37, GET/POST /api/tasks/<id>/chats, …/<id>/rename|close|reopen); their
   * turns go through transcript/turn/stopTurn as the session `chat:<id>`. `chats` is null where flow has none yet.
   */
  chats?(name: string): Promise<CardChat[] | null>
  chatNew?(name: string, title?: string): Promise<CardChat>
  chatSet?(name: string, id: string, op: ChatOp, title?: string): Promise<CardChat>
  /**
   * Chats about a repository before there is a card (GET/POST /api/chats): null where flow has none yet. Their turns go
   * through transcript/turn/stopTurn as the session `repo`, the chat's id in the card's place.
   */
  repoChats?(): Promise<RepoChat[] | null>
  /** `machine`: the machine the chat is on, when not this computer (main/homes.ts makes it there; a home's own
   * source takes none). */
  repoChatNew?(repos: ChatRepoRequest[], machine?: string | null): Promise<RepoChat>
  /** Adds repositories to a chat (one that began with none, flow#7); its next turn reads them. */
  repoChatAddRepos?(id: string, repos: ChatRepoRequest[]): Promise<RepoChat>
  /**
   * The branches a chat can read of a repository (GET /api/chats/branches; design.md section 38, "Reading a
   * branch"): null where flow cannot read a chosen branch yet, and the app then offers none.
   */
  repoChatBranches?(repo: string, after?: number, machine?: string | null): Promise<ChatBranches | null>
  /** Which branch or pull request the chat reads of one of its repositories from its next turn on (neither: its
   * checkout). */
  repoChatSetBranch?(id: string, repo: ChatRepoRequest): Promise<RepoChat>
  /**
   * What GitHub says of a pull request a person pasted (GET /api/chats/pull, a link or owner/name#42; design.md
   * section 38, "Reading a pull request"): null where flow cannot read one in a chat yet.
   */
  repoChatPull?(pr: string): Promise<PullLookup | null>
  /** The chat's branches and pull requests with commits Flow has not read for an answer yet. */
  repoChatNewer?(id: string): Promise<NewerCommits[]>
  repoChatUpload?(id: string, file: Upload): Promise<Attachment>
  /** What Build this at the top of a chat offers (shared/chatchanges.ts TopOffer): the ready changes, else the
   * waiting ones, else the ones set aside, else Flow's draft from the conversation, written now. */
  repoChatBrief?(id: string): Promise<TopOffer>
  /** Not yet: sets one change aside (`change`, its id), or an older Flow's one proposal. */
  repoChatDismiss?(id: string, change?: string): Promise<RepoChat>
  /** Starts the picked changes, each as its own card, in one request that goes on in Flow if the app closes;
   * streams as New change does, each line naming its change. Resolves with the first card made. */
  repoChatBuild?(id: string, start: ChatStart, onLine: (l: StreamLine) => void): Promise<string>
  repoChatSet?(id: string, op: ChatOp | 'delete', title?: string): Promise<RepoChat | null>
}

/** What can be done to a chat besides talking in it. */
export type ChatOp = 'rename' | 'close' | 'reopen'

export interface Upload {
  name: string
  type: string
  bytes: Uint8Array
  /** Kept whatever its kind (a file pasted into a card's terminal, X-Flow-Any-Kind): a chat's upload takes only what
   * the agent can be given. An older Flow ignores it. */
  anyKind?: boolean
}

/** What the agent can take: images it sees (png, jpeg, gif, webp up to 5 MB) and other files it reads by path. */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
export const MAX_IMAGE = 5 * 1024 * 1024

export class ServiceUnavailable extends Error {}

/**
 * No Flow to talk to: not on this Mac yet, or its service would not start (`why`). Boards are empty and every other
 * call says why; nothing pretends to be real data.
 */
export function offlineSource(why: string): DataSource {
  const fail = async () => {
    throw new ServiceUnavailable(why)
  }
  const known: Partial<DataSource> = {
    kind: 'none',
    machine: async () => ({ source: 'none' as const, flowVersion: null }),
    tasks: async () => [],
    reviewsWaiting: async () => [],
    connections: async () => [],
    ticket: async () => ({ kind: 'none' as const }),
    repos: async () => ({ recent: [], local: [], remote: [], sso: [], resolved: null, error: why, resolveError: null }),
    branches: async () => ({ default: null, branches: [] }),
    myTickets: async () => ({ tickets: [], connections: [], error: null })
  }
  // Not a thenable: `await` asks every object for `then`, and a function there would make this a failing promise.
  return new Proxy(known as DataSource, { get: (t, k) => (k in t ? t[k as keyof DataSource] : k === 'then' || typeof k === 'symbol' ? undefined : fail) })
}

/** What `GET /api/tasks/<name>/progress` answers: status's `working` and `drafting`, as the engine writes them. */
export interface LiveProgress {
  working: unknown
  drafting: unknown
}
