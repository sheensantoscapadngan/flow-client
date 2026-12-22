// A review card, the same anatomy as a build card (design.md section 24): the PR's title as the heading, a head row
// (PR, repo, author), the labelled stepper and the Next panel, then the tabs that have something in them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { codeNotRun, runs, summarize } from '../../../shared/logic'
import { replying } from '../../../shared/running'
import { REVIEW_AGAIN, commentsFree, defaultReviewTab, drafting, draftsDueKey, prRef, reviewSecondary, reviewTabNow, reviewView, togetherReady, triageCounts, type ReviewPrimary, type ReviewTab, type ReviewView } from '../../../shared/review'
import { REVIEW_STAGES, nextState, offersTests, reviewNextView, reviewStage, steps, type NextNote, type ReviewAct } from '../../../shared/stages'
import { endOffer } from '../../../shared/done'
import type { ActionName } from '../../../shared/types'
import { savedLine, savedOf, startKind, type CardIntent } from '../../../shared/intent'
import { tryHeld } from '../../../shared/tryit'
import { openOf, tabCount } from '../../../shared/open'
import { recordOnlyNeeds } from '../../../shared/attention'
import { flow, usePrRefresh } from '../api'
import { useResource } from '../resource'
import { STATUS_MS, taskStatus } from '../resources'
import { Banner } from '../ui/feedback'
import { Changes } from '../components/panels'
import { PrChip } from '../components/PrChip'
import { PrComments, PrHeaderLine, prSized } from '../components/PrDetails'
import { Avatar } from '../components/TicketCard'
import { toPrDetails } from '../../../shared/github'
import { CommentsPanel, OverviewPanel, usePosting, useTogether } from '../components/review'
import { FindingChoices, Findings, firstOpen, useFindings } from '../components/record/Findings'
import { heldComments } from '../../../shared/findings'
import { pageEntity } from '../../../shared/page'
import { Button } from '../ui/button'
import { Confirm } from '../ui/confirm'
import { reviewAgainSays } from '../../../shared/owes'
import { MoreMenu } from '../ui/menu'
import { TabView } from '../ui/tab-view'
import { CardSkeleton, HeadLink, TabRow } from '../ui/card-parts'
import { Page, PageHeader } from '../ui/page'
import { CardEnd, cardEnded, cardEndLine, FinishDialog, useMarkDone, useReadiness } from '../components/Done'
import { useDeleteCard } from '../components/DeleteCard'
import { NextPanel, Stepper } from '../components/Next'
import { FixHost, FixWithFlowButton } from '../components/Repair'
import type { Toast } from '../intent'
import { cancelRequest, startsOf, stopWork, useIntent } from '../intent'
import { useCardPush } from '../push'
import { useLiveProgress } from '../live'
import { besideWork } from '../../../shared/review'
import { BrowserPane, BrowserSplit, ScreenNote, useAppState, usePaneLayout } from '../components/BrowserPane'
import { TryItButton } from '../components/TryIt'
import { TerminalButton } from '../components/Terminal'
import { RepoChips } from '../components/RepoChips'
import { PrDetailsButton, PrSheet } from '../components/PrSheet'
import { AddRelatedPr } from '../components/RelatedPr'
import { spansRepos, toCardRepos } from '../../../shared/multi'
import { reviewSince } from '../../../shared/rounds'
import { decisionRequest, type RecDecision } from '../../../shared/record'
import { couldnt, offlineLine } from '../../../shared/errors'
import { displayText, displayTitle, noTicks } from '../../../shared/display'
import '../components/record/Slots'
import { Decisions } from '../components/record/Decisions'
import { HowBuilt, useHowBuilt } from '../components/behaviour/HowBuilt'
import { useCardFind } from '../components/FindBar'
import { behaviourModel, changeChoices } from '../../../shared/behaviour'
import { RecordDecision } from '../components/record/RecordDecision'
import { MachineLabel, runsOn } from '../components/Machines'
import { switchModel } from '../components/Models'
import { openStackSetup, useStackSetupUnderway } from '../components/StackSetup'
import { ChevronRight } from 'lucide-react'
import { InlineAsk } from '../components/InlineAsk'
import { RunGate } from '../components/RunGate'
import { runGate } from '../../../shared/rungate'
import { AuthorSays } from '../components/behaviour/Behaviour'
import { Chat, useChatSession, type Pending } from '../components/Chat'
import { ChatStrip, useCardChats } from '../components/CardChats'
import { cardChatEmpty, DRAFT_SESSION, REVIEW_CHAT, REVIEW_DRAFT_EMPTY } from '../../../shared/chats'
import { useYourStep, YourStepPanel } from '../components/YourStep'
import { stepMessage } from '../../../shared/step'
import { cn } from '../ui/cn'
import { offerShot, setFocus as focusEntity, useCardRecord, type OpenView } from '../components/record/store'
import { useCardReading } from '../components/record/reading'
import { FullRetest, RunTests, useRetest } from '../components/record/Retest'
import { lastStep } from '../../../shared/retest'
import { proveError } from '../../../shared/record'
import { goToNextUnread, useReadRounds } from '../components/record/ReadMark'
import { FailedReviews } from '../components/FailedReviews'
import { LogView } from '../components/LogView'
import { failedReviews } from '../../../shared/failed'
// A finding decided in its own conversation shows on its row as a click's decision does.
import '../threadDecide'

// The one Chat, as on a change; Behaviour (design.md section 17), under "The author says", each of the author's
// behaviours with its proof (there is no Evidence tab, 2026-12-18); Findings (section 32), what Flow and you found, each
// your comment or dropped; How it's built; then Comments, everything between you and the PR's author (section 31).
// There is no Activity tab (2026-12-18): what needs the person is the Next panel's. There is no Pull request tab either
// (2026-12-18): its description is "The author says" at the top of Behaviour, its checks are on Behaviour's header, its
// line (author, reviewers, labels, size) is the head row's, and others' latest comments are on Comments.
const TABS: { id: ReviewTab; label: string }[] = [
  { id: 'conversation', label: 'Chat' },
  { id: 'read', label: 'Behaviour' },
  { id: 'decisions', label: 'Findings' },
  { id: 'built', label: 'How it’s built' },
  // What goes to GitHub, then your threads with the author, round by round (design.md section 31); what is new to
  // decide is on Findings.
  { id: 'comments', label: 'Comments' }
]

/** The open decisions the Findings rows already ask (Decisions' hideOpen): a finding's own, and a walkthrough risk or
 * point worth raising (shared/findings.ts). The decided ones are placed by their role (shared/attention.ts). */
const onFindings = (d: RecDecision) => d.source === 'triage' || /^(Risk|Raise): /.test(d.title)

/** Tabs that moved, as a stored tab or a link may still name them: `triage` is the Findings tab now, Conversation
 * (`followup`) is part of Comments, and Evidence and Pull request are Behaviour (2026-12-18). As TAB_NOW on a change
 * (views/Card.tsx). */
const tabOf = reviewTabNow

/** The tab a review was last on, per card: Behaviour the first time (2026-12-18; it was the Pull request tab from
 * 2026-12-14). */
const tabKey = (name: string) => `flow.reviewTab.${name}`
function storedTab(name: string): ReviewTab | null {
  try {
    const t = localStorage.getItem(tabKey(name)) as ReviewTab | null
    return t ? tabOf(t) : null
  } catch {
    return null
  }
}
function storeTab(name: string, t: ReviewTab) {
  try {
    localStorage.setItem(tabKey(name), t)
  } catch {
    // Not kept: the card opens on Behaviour next time.
  }
}

/** The tabs with something in them; Comments once there is something to post or your review is up, or a comment you
 * decided waits for the rest to be decided (`held`, where it says so). Behaviour always: the author's words are there
 * before Flow has read the PR. */
function visibleTabs(v: ReviewView, record: { decisions: number; built: boolean; findings: number; held: number }): Set<ReviewTab> {
  const tabs = new Set<ReviewTab>(['read', 'conversation'])
  if (triageCounts(v).total || v.followup.findings?.length || v.stage === 'triage' || record.decisions || record.findings || ['ready_to_read', 'comments'].includes(v.stage)) tabs.add('decisions')
  if (record.built) tabs.add('built')
  // Comments holds what is still to post and, once your review is up, each thread with the author and where it stands.
  if (v.drafts.length || v.toDraft.length || v.posted.length || v.followup.points.length || record.held || ['comments', 'round'].includes(v.stage)) tabs.add('comments')
  return tabs
}

/** Where a review is sent as it opens, or while it is open (a minimized conversation's chip): a tab, or View changes. */
export interface ReviewShow {
  tab?: ReviewTab
  changes?: boolean
}

export function ReviewCard({ name, show, onBack, onDeleted, toast }: { name: string; show?: ReviewShow; onBack: () => void; onDeleted?: () => void; toast: Toast }) {
  // The card's status, shared and kept (renderer/src/resources.ts): opened again, it shows what it last was at once;
  // a part the engine could not build this time stays as it was (shared/steady.ts).
  const status = useResource(taskStatus, name, { every: STATUS_MS, arg: undefined })
  // Pushed by Flow while the review is open (push.ts); polled as before where there is no feed.
  useCardPush(name)
  const { refresh, error } = status
  // While a run goes, its progress every second over the status (live.ts).
  const s = useLiveProgress(name, status.value, refresh)
  // Flow unreachable: the card as it last was, its actions waiting. Said once reads keep failing, never for one
  // slow or failed read.
  const stale = status.note && Boolean(s)
  const [tab, pickTab] = useState<ReviewTab | undefined>(() => (show?.tab && tabOf(show.tab)) || (storedTab(name) ?? undefined))
  const setTab = (t: ReviewTab) => (pickTab(tabOf(t)), storeTab(name, tabOf(t)))
  // Show details on a review that did not finish: each failed review's log, under the panel.
  const [failLog, setFailLog] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [confirmAgain, setConfirmAgain] = useState(false)
  // View changes; `since`: opened on what changed since your last review.
  const [changes, setChanges] = useState<false | 'all' | 'since'>(show?.changes ? 'all' : false)
  // Sent to a tab or to View changes (a minimized conversation's chip): there, as its click would, also while open.
  useEffect(() => {
    if (show?.tab) setTab(show.tab)
    if (show?.changes) setChanges('all')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show])
  const [relating, setRelating] = useState(false)
  // Every PR's description and checks, on a review across repositories (PrSheet.tsx).
  const [readPr, setReadPr] = useState(false)
  const v = s ? reviewView(s) : null
  const markDone = useMarkDone(s, refresh, toast)
  // Delete card… until the review has ended; its PR then shows in the inbox as waiting again.
  const deleting = useDeleteCard(name, 'review', !s || cardEnded(s), onDeleted ?? onBack, toast)
  // Merge, or Mark done on a PR merged on GitHub: the confirm the Next panel's button opens.
  const [ending, setEnding] = useState<'merge' | 'done' | null>(null)
  const summary = useMemo(() => (s ? summarize(s) : null), [s])
  const offer = summary ? endOffer(summary) : ({ kind: 'none' } as const)
  const readiness = useReadiness(name, offer.kind === 'open')
  // Every click is a request that shows its result at once (intent.ts): the panel's starts show starting from the
  // press, and nothing on the review waits for other work to finish first (design.md section 43).
  // The log of the last attempt that did not finish, under the panel (shared/attempt.ts): See what it did.
  const [attemptLog, setAttemptLog] = useState<string | null>(null)
  const intents = useIntent(name, toast)
  const starts = startsOf(intents.all)
  const { busy: starting, start, retry: retryStart, dismiss: dismissStart } = starts
  const { run } = intents
  const act = useCallback((action: ActionName) => (action === 'stop' ? void stopWork(name, null, toast)
    : void run(startKind(action), {}, { line: true })), [name, run, toast])

  // Each comment's and reply's own Post (design.md section 31), and Comment on all clear defects, which posts them
  // together once Flow has drafted them all.
  const posting = usePosting(name, toast)
  const [together, setTogether] = useTogether(name)
  useEffect(() => {
    if (!together || !s || !v || drafting(s, v) || posting.busy) return
    const ready = togetherReady(v, together)
    if (!ready) return
    setTogether(null)
    if (ready.length) posting.postDrafts(ready, 'together')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [together, s, v, posting.busy])
  usePrRefresh(name, true, v?.stage)
  // A later round: a read row that changed, changed in the author's new commits (design.md section 31).
  useReadRounds(name, Boolean(v?.followup.rounds.length))
  // Every finding decided: Flow drafts the comments by itself, and later only the drafts a changed decision (or a new turn
  // in their finding's thread) touched. Once
  // per set of drafts due, so one that fails waits for Draft again instead of starting over and over. Drafting is text
  // only: it starts at once, also while a test pass runs (commentsFree). Asked for before the frame that shows the
  // drafts due is painted (a layout effect), so its request shows from that first frame: the card says it is drafting
  // from the saved decision on, never that drafting didn't finish while it starts (shared/review.ts drafting).
  const drafts = v && (v.stage === 'comments' || (v.stage === 'round' && !v.followup.author_pushed))
  const due = s && v && drafts && commentsFree(s) && !cardEnded(s) ? draftsDueKey(v) : ''
  const drafted = useRef(new Set<string>())
  useLayoutEffect(() => {
    if (!due || drafted.current.has(due)) return
    drafted.current.add(due)
    act('draft')
  }, [due, act])
  // The browser pane (Try it, ⌘T): this PR's app, beside the review.
  const pane = usePaneLayout(name)
  const app = useAppState(name)
  // Do the step: the tests waiting on the person, each in its behaviour's row, as on a change (components/YourStep.tsx).
  const step = useYourStep(name, s, pane)
  // Test again (shared/retest.ts) in the PR's slot, as on a change: asked while the card is busy, it waits its turn.
  const retest = useRetest(name, s, { enabled: Boolean(s && !cardEnded(s)), onError: (why) => toast(proveError(why)), toast })
  const [pending, setPending] = useState<Pending | null>(null)
  // The chats (design.md section 37): the review's own (its discussion) first, titled by its first message, then the
  // others; no Main chat. Something sent to the chat from elsewhere (a step's walk) goes to the review's own, closed or
  // not: sending to it reopens it.
  const reviewFirst = useChatSession(name, 'discuss').lines.find((l) => l.type === 'user_message' || (l.type === 'flow' && l.event === 'turn_start' && l.text))
  const chats = useCardChats(name, s, { kind: 'review', planning: false, planned: false, earlier: false, reviewFirst: reviewFirst ? String(reviewFirst.text ?? '') : null,
    replying: { plan: false, discuss: replying(s, 'discuss') } }, toast)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (pending && chats.pick(REVIEW_CHAT)), [pending])
  const [shot, setShot] = useState<{ file: File; path: string } | null>(null)
  const details = toPrDetails(s?.pr)
  // The record (design.md section 19): published for the chips and Ask about this; its views open from them.
  const openRef = useRef<OpenView>(() => {})
  const openView = useCallback<OpenView>((v, id) => openRef.current(v, id), [])
  const record = useCardRecord(name, s, openView)
  // How it's built (the choices made while building, the system diagrams): a tab once there are any.
  const builtRead = useHowBuilt(name, 'review', s, record)
  // Until the walkthrough's first read is known, a card opened on How it's built stays there rather than jumping to
  // Overview and back.
  const howBuilt = builtRead.has || (tab === 'built' && !builtRead.read && !builtRead.error)
  // What is left to read (design.md section 28): once Flow has read the PR, until the review ends.
  const reading = useCardReading(name, 'review', s, record, Boolean(s && v && !cardEnded(s) && v.stage !== 'reviewing'))
  // Findings, one row per problem (shared/findings.ts): the tab, its count and the Next panel's tally.
  const findings = useFindings(name, s, v, record)

  // Behaviour the first time (2026-12-18): the author's words and View changes are at its top before Flow has read
  // the PR, its rows after.
  useEffect(() => {
    if (v && !tab) setTab('read')
  }, [v, tab])

  // When the review moves on by itself (every finding decided, the comments drafted), follow it to the next useful tab.
  // Flow's reviews finishing leaves the page where it is: the Next panel's Go through findings is the way on.
  const stage = v?.stage
  const [seenStage, setSeenStage] = useState(stage)
  useEffect(() => {
    if (!v || stage === seenStage) return
    if (seenStage && stage !== 'ready_to_read') setTab(defaultReviewTab(v))
    setSeenStage(stage)
  }, [stage, seenStage, v])

  openRef.current = (view, id) => (focusEntity(name, id), setTab(view === 'behaviour' ? 'read' : view))
  // ⌘F on the review (design.md section 44): every tab's rows and every chat, found and gone to.
  const findInput = useMemo(() => (s ? {
    kind: 'review' as const, s, record,
    choices: builtRead.w && !cardEnded(s) ? changeChoices(behaviourModel(builtRead.w), 'review') : [],
    built: { choices: builtRead.choices, intro: builtRead.flows?.intro, chapters: builtRead.w?.chapters ?? [] }
  } : null), [s, record, builtRead.choices, builtRead.flows, builtRead.w])
  useCardFind({ task: name, input: findInput, chats, open: openView, toChat: (id) => (setTab('conversation'), chats.pick(id)) })
  // No way to run the app is not a question for every review (a library, a PR read for its code): Not needed sets the
  // stop aside in the engine's state.json. An engine older than that route: this app keeps it.
  const [notNeeded, setNotNeeded] = useNotNeeded(name)

  if (!s || !v)
    return (
      <Page narrow>
        <PageHeader title="" back={{ label: 'Review', onClick: onBack }} />
        <CardSkeleton error={status.note ? error : null} />
      </Page>
    )

  const go = (p: ReviewPrimary) => {
    if (p.kind === 'tab') setTab(p.tab)
    else if (p.kind === 'action') {
      act(p.action)
      // Drafting shows where the drafts appear.
      if (p.action === 'draft' && v.stage === 'comments') setTab('comments')
    } else if (p.kind === 'link') void flow().openGithub(p.url)
  }

  const secondary = reviewSecondary(s, v)
  // Flow works on it from the moment the work is asked for, before its command holds the card (shared/stages.ts nextState).
  const running = runs(s).length > 0 || nextState(s) === 'running'
  // The PR's title in full, without the backticks GitHub draws as code: the heading wraps, and the
  // top bar cuts it only when it runs out of room. It is GitHub's title, so it is not renamed here.
  const title = noTicks(s.pr?.title || s.task?.title || name)
  // A done review (design.md section 23) offers no more stage work; its strip offers Reopen where allowed.
  const ended = cardEnded(s)
  const noStack = !ended && (s.needs_you ?? []).find((x) => x.code === 'no_stack' && !notNeeded)
  const runTests = async (ids: string[] | null) => void (await retest?.start(ids))
  // Set up how it runs, in the pane beside the card.
  const setUp = () => {
    openStackSetup(name)
    if (pane.layout === 'closed') pane.cycle()
  }
  // Someone else's PR Flow has not run (lib/flowtrust.py): nothing of it runs until Run their code.
  const notRun = ended ? null : codeNotRun(s)
  // Run their code, the same wherever it is offered (Behaviour's notice, the pane Try it opens): the button, or the
  // approval already saved behind what runs, with Cancel.
  const runCode = notRun ? <RunCodeAction saved={savedOf(s, 'start.run-code')} busy={starting === 'run-code'} onRun={() => act('run-code')} onCancel={(id) => cancelRequest(name, id)} /> : null
  const pr = prRef(v.pr)
  const repos = toCardRepos(s.repos)
  const multi = spansRepos(repos)
  // Your comments waiting for the rest of the findings to be decided (shared/findings.ts heldComments).
  const held = findings ? heldComments(findings, v) : 0
  const visible = visibleTabs(v, { decisions: record?.decisions.length ?? 0, built: howBuilt, findings: findings?.tally.total ?? 0, held })
  const current = tab && visible.has(tab) ? tab : 'read'
  // A tab the card has, and how to go there (Comments, from a finding's row).
  const inTab = (t: ReviewTab, label: string) => (visible.has(t) ? { label, open: () => setTab(t) } : undefined)
  // The chat takes the window below the tabs, its box pinned to the bottom, as a change's does.
  const chat = current === 'conversation'
  // An open decision answered on the Findings tab that is not a finding's: recorded as chosen, at once.
  const choose = async (d: RecDecision, option: string) => {
    const req = decisionRequest({ task: name, question: d.title, chosen: option, why: '', options: d.options, settles: d.question, about: d.about, conversation: d.from?.conversation ?? 'discuss', quote: d.from?.quote })
    if ('error' in req) return
    run('record.decision', { ...req }, { target: `${name}/${d.id}` })
  }
  // What needs the person on Findings, as the engine lists it once (shared/open.ts), when it does; else the Findings
  // tab's own. Without an open list, the faults and conflicts the record says to answer are counted with the findings,
  // as the tab lists them.
  const opened = openOf(s)
  const recordLeft = recordOnlyNeeds(record, s, 'review')
  const leftHere = opened ? tabCount(opened, 'findings') + tabCount(opened, 'decisions')
    : (findings?.left.findings ?? 0) + recordLeft.faults + recordLeft.conflicts
  // And the findings a seen failure shows, each decided on its Doesn't work row on Behaviour (shared/findings.ts Left).
  const leftThere = findings?.left.behaviour ?? 0
  const findingsLeft = leftHere + leftThere
  const author = details?.author ?? (v.pr?.author ? { login: v.pr.author, avatar: null, name: null } : null)

  // Where the review is (the same steps as its board column), and the one thing to do next (design.md section 24).
  const next = reviewNextView(s, v, {
    canStop: Boolean(secondary),
    plainError: displayText,
    merge: offer.kind === 'open' && readiness.ready ? { ready: readiness.ready.ready, canMerge: readiness.ready.canMerge } : null,
    closed: offer.kind === 'closed' ? offer.state : null,
    read: reading ? { read: reading.behaviours.read, total: reading.behaviours.total } : null,
    findings: findings ? { ...findings.tally, left: findingsLeft } : null
  }, cardEndLine(s))
  // Drafting shows where the drafts will appear, on the Comments tab: the panel says it, without a second bar.
  const viewed = next.working?.command === 'draft-comments' && current === 'comments' ? { ...next, working: null } : next
  const failedStop = (s.needs_you ?? []).find((n) => n.code === 'review_failed')
  const failed = failedStop && viewed.secondary?.kind === 'details' ? failedReviews(failedStop) : null
  const shown0 = failed && failLog ? { ...viewed, secondary: { kind: 'details' as const, label: 'Hide details' } } : viewed
  // Work reported beside a test pass (posting the comments or replies) shows as its own progress when the panel has none.
  const shown = shown0.working ? shown0 : { ...shown0, working: besideWork(s) }
  const needsYou = next.state === 'needs_you' || next.state === 'stopped'
  // Go through findings: the first one not decided, opened: on the Findings tab, else on the Doesn't work row on
  // Behaviour that waits on it.
  const goFindings = () => {
    const first = firstOpen(findings)
    const row = findings?.left.rows[0]
    if (!first && row) return openView('behaviour', pageEntity(row.key))
    focusEntity(name, first)
    setTab('decisions')
  }
  const onAct = (a: ReviewAct) => {
    if (a.kind === 'details') return setFailLog(!failLog)
    if (a.kind === 'model') return void switchModel(runsOn(name), a, toast).then((ok) => ok && a.then && act(a.then as ActionName))
    if (a.kind === 'tab' && a.tab === 'decisions') return goFindings()
    if (a.kind === 'stop') return setConfirmStop(true)
    if (a.kind === 'merge') return setEnding('merge')
    if (a.kind === 'clean') return setEnding('done')
    if (a.kind === 'action' && a.action === 'test') return act('test')
    if (a.kind === 'step') return (setTab('read'), step.show())
    if (a.kind === 'read') return nextUnread()
    if (a.kind === 'tests') return void runTests(null)
    // Review again is the full rerun: it says what it runs again, and what becomes of your decisions, first.
    if (a.kind === 'action' && a.action === 'review' && a.label === REVIEW_AGAIN) return setConfirmAgain(true)
    go(a)
  }
  const onNote = (n: NextNote) => {
    // The last attempt that did not finish: its log; and its command started again (Carry on, Start over).
    if (n.act?.kind === 'attempt') return setAttemptLog(attemptLog === n.act.log ? null : n.act.log)
    if (n.act?.kind === 'again') return void run(startKind(n.act.action), { args: n.act.args }, { line: true })
    if (n.act?.kind === 'read') return nextUnread()
    if (n.act?.kind === 'tests') return void runTests(null)
    // A case you added that fails: the finding it shows, opened and marked; its test on Behaviour when no finding has it.
    if (n.focus?.startsWith('scenario:')) {
      const id = n.focus.slice('scenario:'.length)
      const row = [...(findings?.rows ?? []), ...(findings?.tidy ?? [])].find((r) => r.scenarios.some((x) => x.id === id))
      if (row) return (focusEntity(name, row.key), setTab('decisions'))
      return (focusEntity(name, `test:${id}`), setTab('read'))
    }
    // Behaviour is the review's `read` tab.
    if (n.tab) setTab(n.tab === 'behaviour' ? 'read' : n.tab as ReviewTab)
  }
  // The first thing not read yet, on its tab: Behaviour's, then Findings'.
  const nextUnread = () => {
    const first = reading?.first
    if (!first) return
    setTab(first.tab === 'behaviour' ? 'read' : first.tab)
    goToNextUnread(name, first.tab)
  }


  // Raise a finding, from the pane: the screenshot and the page with what the person says.
  const addScreenComment = async (text: string) => {
    if (!shot) return false
    const up = await flow().upload(name, { name: shot.file.name, type: shot.file.type, bytes: await shot.file.arrayBuffer() })
    if (!up.ok || !up.value) {
      toast(up.error ?? 'The screenshot was not saved.')
      return false
    }
    // A finding of your own, with the screenshot: it joins Findings as Yours, and Flow drafts the comment.
    const r = await flow().ownFinding(name, { text, screenshot: up.value.id, path: shot.path })
    if (!r.ok) {
      toast(couldnt('add the finding', r.error))
      return false
    }
    refresh()
    toast('Added to your findings, with the screenshot.', 'info')
    return true
  }

  return (
    <BrowserSplit layout={pane.layout} ratio={pane.ratio} onLayout={pane.set}
      pane={<BrowserPane task={name} layout={pane.layout} onLayout={(l) => pane.set({ layout: l })} kind="review" status={s} app={app}
        notice={ended ? null : <RunTests s={s} retest={retest} place="pane" />}
        // You started this review: its pane runs the PR's app itself, unless Flow may not run their code yet: then it
        // says why, with Run their code.
        runsItself={!ended && !notRun}
        held={notRun ? { state: 'not_allowed', title: 'Not allowed yet',
          line: `${notRun} Run their code to start their app here and test it, now and after each of their pushes.`, action: runCode } : null}
        onCapture={(file, path) => {
          // "Add what you saw" waiting for a screenshot takes it; otherwise it becomes a finding of your own.
          if (!offerShot(name, file, path)) setShot({ file, path })
        }}
        overlay={shot && <ScreenNote key={shot.file.name + shot.path} shot={shot.file} path={shot.path} onSend={addScreenComment} onClose={() => setShot(null)} />} />}>
    <Page narrow={!chat} className={cn('review-card @container/card', chat && 'flex h-full flex-col px-0 pb-0')}>
      {/* The top bar: where the page is, then its tools. The title is the page's heading; here it only says where. */}
      <PageHeader back={{ label: 'Review', onClick: onBack }} crumb onTitle={pane.covered ? pane.showCard : undefined} title={<span data-testid="crumb" title={title}>{title}</span>}>
        <TryItButton task={name} app={app} status={s} pane={pane} live={!ended} held={tryHeld({ kind: 'review', codeNotRun: Boolean(notRun) })} />
        {/* A shell in the card's folder, in a panel below the page and the browser pane (Terminal.tsx). */}
        {!ended && <TerminalButton card={name} kind="review" />}
        {/* ⋯ holds only what is rare or can't be undone (design.md section 24): linking a second PR, ending the card
            or deleting it. View changes is the head row's. */}
        <MoreMenu items={ended ? [] : [{ label: 'Add a related PR', onSelect: () => setRelating(true), testid: 'add-related-pr' },
          ...(markDone.item ? [markDone.item] : []), ...(deleting.item ? [deleting.item] : [])]} />
      </PageHeader>
      {stale && <Banner className="mb-3" testid="card-offline">{offlineLine(error, 'review')}</Banner>}
      {markDone.dialog}
      {deleting.dialog}
      <div className={chat ? 'mx-auto w-full max-w-[880px] shrink-0 px-6' : undefined}>
      <header className="card-head mb-3 flex min-w-0 flex-col gap-2 pt-1">
        <h1 className="m-0 text-[20px] leading-[1.3] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" data-testid="change-title">{title}</h1>
        <div className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="head-row">
          {/* A review across repositories (design.md section 20) shows a chip per repository, each with its PR. */}
          {multi ? (
            <>
              <RepoChips repos={repos} />
              <PrDetailsButton onOpen={() => setReadPr(true)} palette="Read the PR descriptions" />
            </>
          ) : <PrChip pr={pr} />}
          {!multi && v.pr?.owner && v.pr.repo && <span className="flex-none text-[12px] text-muted">{v.pr.owner}/{v.pr.repo}</span>}
          {author && (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted" data-testid="author">
              <Avatar src={author.avatar} name={author.name ?? author.login} size={16} />
              <span className="truncate">{author.login}</span>
            </span>
          )}
          {/* Who reviewed it, its labels, and its size, which opens View changes. */}
          {details && <PrHeaderLine d={details} onChanges={ended ? undefined : () => setChanges('all')} />}
          {/* View changes, when the PR's size (which opens it) isn't on the row. */}
          {!ended && !(details && prSized(details)) && <HeadLink onClick={() => setChanges('all')} testid="view-changes" palette="View changes">Changes</HeadLink>}
          <MachineLabel name={name} />
          {/* ⌘K's Add a finding, from any tab: the Findings tab, the cursor in its box. */}
          {!ended && (
            <button type="button" className="sr-only" tabIndex={-1} data-palette="Add a finding" data-testid="palette-add-finding"
              onClick={() => (setTab('decisions'), setTimeout(() => window.dispatchEvent(new Event('flow-add-finding')), 80))}>Add a finding</button>
          )}
        </div>
        <Stepper steps={steps(REVIEW_STAGES, reviewStage(v.stage, running), !ended && needsYou, ended)} className="mt-1" />
      </header>

      {ended ? <CardEnd s={s} stale={stale} onChanged={refresh} toast={toast} /> : (
        // Fix it with Flow beside a stop of Flow's own running (design.md section 13), as on a change.
        <FixHost kind="review" task={name}>
        <NextPanel view={shown} onAct={onAct} onNote={onNote} compact={chat} card={name} s={s} toast={toast}
          busy={starting} start={start} onRetryStart={retryStart} onDismissStart={dismissStart}
          fix={next.fix ? <FixWithFlowButton task={name} fix={next.fix} says={next.says} onTryAgain={onAct} disabled={stale} /> : null}
          onRetry={shown.working?.command === 'review' ? () => act('review') : undefined}
          extra={failed && failLog ? <FailedReviews task={name} reviews={failed} /> : attemptLog ? <LogView task={name} log={attemptLog} testid="attempt-log" /> : noStack ? (
            <NoStackReview name={name} title={noStack.title}
              onSetUp={setUp}
              // Gone at once; an engine older than setting it aside answers false, and this app keeps it instead.
              onNotNeeded={() => void run('stop.dismiss', { code: 'no_stack' }, {
                status: (x) => ({ ...x, needs_you: (x.needs_you ?? []).filter((n) => n.code !== 'no_stack') }),
                onAnswer: (a) => a.state === 'done' && a.result === false && setNotNeeded(true)
              })} />
          // Before posting the review: a last Test everything again (shared/retest.ts).
          ) : retest && lastStep(next.primary) && s.test?.scenarios.length && !offersTests(next) ? <FullRetest retest={retest} /> : null} />
        </FixHost>
      )}

      {relating && (
        <AddRelatedPr task={name} onCancel={() => setRelating(false)}
          onAdded={() => {
            setRelating(false)
            refresh()
            toast('Linked. The next review covers both PRs.', 'info')
          }} />
      )}

      <TabRow
        tabs={TABS.filter((t) => visible.has(t.id)).map((t) => ({
          ...t,
          testid: `tab-${t.id}`,
          // Distinct problems still to decide, in any round (what came after your review is up counts too), where each is
          // decided: Findings, or Behaviour for one a seen failure shows.
          count: ended ? 0 : t.id === 'decisions' ? leftHere : t.id === 'read' ? leftThere : 0,
          // What is not read yet, quietly (design.md section 28).
          unread: t.id === 'read' ? reading?.behaviours.unread.length : t.id === 'built' ? reading?.built.unread.length : 0
        }))}
        current={current}
        onPick={setTab}
        className={chat ? 'mb-0' : undefined}
      />
      {chat && <ChatStrip chats={chats} ended={ended} />}
      </div>

      {chat && chats.entry && chats.entry.id !== REVIEW_CHAT && (
        <Chat key={chats.current} task={name} session={chats.entry.session} bare autoFocus
          closed={ended ? 'This review is finished.' : undefined}
          aboveComposer={<RecordDecision task={name} from="conversation" session={chats.entry.session} onRecorded={refresh} className="mb-2" />}
          empty={cardChatEmpty('review', false)} />
      )}

      {/* The review's own chat (QA fresh P13), its first: its discussion, where what is worth raising is drafted as a
          comment for the person to confirm. An ordinary chat in the row, titled by its first message, closed and
          reopened as any other. */}
      {chat && (!chats.supported || chats.current === REVIEW_CHAT) && (
        <Chat key="discuss" task={name} session="discuss" bare pending={pending}
          closed={ended ? 'This review is finished.' : undefined}
          aboveComposer={<RecordDecision task={name} from="conversation" session="discuss" onRecorded={refresh} className="mb-2" />}
          empty="Ask about the pull request, or say what you would raise with its author." />
      )}

      {/* Every chat closed, the review's own too: the box alone, where sending starts a chat. */}
      {chat && chats.supported && !chats.entry && (
        <Chat key="draft" task={name} session={DRAFT_SESSION} bare autoFocus closed={ended ? 'This review is finished.' : undefined}
          onSend={(text, files) => void chats.start(text, files)} empty={REVIEW_DRAFT_EMPTY} />
      )}

      {/* Highlight anything on these tabs and ask about it in line, or raise it as a finding (design.md section 19). */}
      {!chat && (
      <InlineAsk task={name} kind="review" session="discuss" at={{ view: 'review', name, tab: current }} place={TABS.find((t) => t.id === current)?.label ?? 'Review'} passages={s.passages} threads={s.threads}>
      {/* One column under the tab bar; a view opened inside it (a behaviour's detail) takes all of it (ui/tab-view.tsx). */}
      <TabView>
      {/* What the review run is still writing waits for it (design.md "Progress, not machinery"): Do the step and the
          chat stay outside. */}
      {/* Flow has not run their code: why, and Run their code, at the top of Behaviour. */}
      {current === 'read' && notRun && (
        <RunTheirCode why={notRun} action={runCode} />
      )}
      {/* A step only the person can do never waits for the run: while the run still holds Behaviour, its steps show above
          the wait; once Behaviour shows, each is in the row it proves. */}
      {current === 'read' && !ended && step.steps.length > 0 && runGate(s, 'review', 'behaviour').state === 'waiting' && (
        <YourStepPanel task={name} steps={step.steps} groups={step.groups} at={step.at} onMarked={refresh} className="mb-3"
          onWalk={(st) => (setTab('conversation'), setPending({ message: stepMessage(st), nonce: Date.now(), send: false }))}
          onRerun={retest ? (ids) => runTests(ids) : null} />
      )}
      {/* The author's words first: before Flow has read the PR, in full with its size and View changes, above the run's
          wait; after, two lines over Flow's own summary. */}
      {current === 'read' && <AuthorSays s={s} onChanges={ended ? undefined : () => setChanges('all')} />}
      {current === 'read' && (
        <RunGate s={s} kind="review" tab="behaviour">
          <OverviewPanel s={s} v={v} proof={record ? {
            record, change: { s, kind: 'review' }, retest, setUp,
            // A finding a seen failure shows is decided on its broken row of the Behaviour page, with Findings' choices.
            finding: findings ? (keys, heading) => <FindingChoices s={s} v={v} model={findings} keys={keys} heading={heading} toast={toast} onChanged={refresh} /> : null,
            left: findings?.left ?? null,
            steps: ended ? null : { steps: step.steps, groups: step.groups, at: step.at, onMarked: refresh,
              onWalk: (st) => (setTab('conversation'), setPending({ message: stepMessage(st), nonce: Date.now(), send: false })),
              onRerun: retest ? (ids) => runTests(ids) : null }
          } : null} />
        </RunGate>
      )}
      {current === 'decisions' && record && (
        <RunGate s={s} kind="review" tab="decisions">
        {/* One row per problem (design.md section 32): the findings' own decisions, and the walkthrough's risks and
            points they restate, show there and nowhere else: decided items show once. */}
        <Decisions task={name} record={record} threads={s.threads} onChoose={choose} hideOpen={onFindings} change={{ s, kind: 'review' }}
          deciding={findings ? <Findings s={s} v={v} model={findings} record={record} toast={toast} onChanged={refresh} onComments={inTab('comments', '')?.open}
            together={together} onTogether={setTogether} /> : undefined}
          onBehaviour={(id) => openView('behaviour', id)}
          footer={<RecordDecision task={name} from="decisions" session="discuss" onRecorded={refresh} />}
          session="discuss" onRecorded={refresh} />
        </RunGate>
      )}
      {current === 'built' && <RunGate s={s} kind="review" tab="built"><HowBuilt task={name} kind="review" s={s} session="discuss" record={record} /></RunGate>}
      {current === 'comments' && (
        <CommentsPanel s={s} v={v} toast={toast} posting={posting} onDraft={() => act('draft')}
          onViewChanges={() => setChanges('since')} newFindings={leftHere} onFindings={goFindings}
          held={held && findings ? { comments: held, left: findings.left } : null} />
      )}
      {/* What others said on the PR's conversation, under your threads with the author. */}
      {current === 'comments' && <PrComments d={details} className="mt-6" />}
      </TabView>
      </InlineAsk>
      )}
    </Page>
    {readPr && <PrSheet d={details} repos={repos} multi={multi} sub={title} onClose={() => setReadPr(false)} />}
    {ending && summary && <FinishDialog t={summary} mode={ending} onClose={() => setEnding(null)} onFinished={refresh} toast={toast} />}
    {/* A Flow too old to post one comment by itself (on another machine) posts every draft together, as before. */}
    {posting.all && (
      <Confirm title={`Post all ${v.drafts.filter((d) => !d.posted).length} drafted comments?`} action="Post them all" testid="post-all-confirm"
        onCancel={() => posting.setAll(null)}
        onConfirm={() => (posting.setAll(null), act('post'))}>
        The Flow this review runs on posts every drafted comment together, as one review. Update Flow there to post them one at a time.
      </Confirm>
    )}
    {confirmAgain && (
      <Confirm title="Review again?" action={REVIEW_AGAIN} testid="confirm-review-again" onCancel={() => setConfirmAgain(false)}
        onConfirm={() => (setConfirmAgain(false), act('review'))}>
        <span data-testid="review-again-runs">{reviewAgainSays(s).runs}</span>{' '}
        <span data-testid="review-again-keeps">{reviewAgainSays(s).keeps}</span>
      </Confirm>
    )}
    {confirmStop && secondary && (
      <Confirm title="Stop the review?" action="Stop" testid="confirm-stop" onCancel={() => setConfirmStop(false)}
        onConfirm={() => (setConfirmStop(false), act('stop'))}>
        What it found so far is kept.
      </Confirm>
    )}
    {/* The diff takes Ask and Raise as finding on a highlight, as the tabs do. */}
    {changes && (
      <InlineAsk task={name} kind="review" session="discuss" at={{ view: 'review', name, part: 'changes' }} place="View changes" passages={s.passages} threads={s.threads}>
        <Changes task={name} own={repos.find((r) => r.primary)?.name} onClose={() => setChanges(false)} round={reviewSince(v)} startSince={changes === 'since'} />
      </InlineAsk>
    )}
    </BrowserSplit>
  )
}

/** The Next panel's actions that start under another kind's name (shared/intent.ts kinds), and back. */

/** Whether Not needed was chosen for this review's no-stack stop, kept in this app per card: only for an engine older
 * than POST .../stops/no_stack/dismiss, which keeps it in the card's state.json instead. */
function useNotNeeded(name: string): [boolean, (v: boolean) => void] {
  const key = `flow.noStackNotNeeded.${name}`
  const [v, setV] = useState(() => {
    try {
      return localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })
  return [v, (next: boolean) => {
    setV(next)
    try {
      if (next) localStorage.setItem(key, '1')
      else localStorage.removeItem(key)
    } catch {
      // Not kept: it holds for as long as the card is open.
    }
  }]
}

/** Flow has not run someone else's PR (lib/flowtrust.py): why, in one line, and the one button that allows it for
 * this PR. After it, Flow tests the PR now, and again whenever the person asks (Test again). */
function RunTheirCode({ why, action }: { why: string; action: ReactNode }) {
  return (
    <div className="mb-4 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface-2 px-4 py-3" data-testid="run-code" data-intent-region="">
      <span className="min-w-0 flex-1 basis-[260px] text-[13px]">
        <span data-testid="run-code-why">{why}</span>{' '}
        <span className="text-muted">Flow reviews it from the code alone. Running their code starts their app and tests it, now and after each of their pushes.</span>
      </span>
      {action}
    </div>
  )
}

/** Run their code: the button, spinning from the press; or, once the approval is saved behind what runs on the card
 * (a round in progress), what it waits for, with Cancel. */
function RunCodeAction({ saved, busy, onRun, onCancel }: { saved: CardIntent | null; busy: boolean; onRun: () => void; onCancel: (id: string) => void }) {
  if (saved)
    return (
      <span className="inline-flex min-w-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12px] text-muted" role="status" data-testid="run-code-saved" data-intent-region="">
        <span className="min-w-0">{savedLine(saved.kind, saved.waits)}</span>
        <Button variant="link" size="sm" className="h-auto p-0 text-[12px] text-muted" onClick={() => onCancel(saved.id)} data-testid="run-code-cancel" data-intent="intent.cancel">Cancel</Button>
      </span>
    )
  return <Button variant="outline" size="sm" className="flex-none" loading={busy} onClick={onRun} data-testid="run-code-button" data-intent="start.run-code">Run their code</Button>
}

/** No way to run the app, on a review: set it up in the pane, or say the review does without. A line
 * in the Next panel: it does not hold the review. */
function NoStackReview({ name, title, onSetUp, onNotNeeded }: { name: string; title: string; onSetUp: () => void; onNotNeeded: () => void }) {
  if (useStackSetupUnderway(name))
    return (
      <button type="button" onClick={onSetUp} data-testid="setup-underway"
        className="flex w-fit cursor-pointer items-center gap-1 rounded-sm text-left text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        Setting up how it runs · in the pane <ChevronRight className="size-3.5" />
      </button>
    )
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-2.5" data-testid="stop" data-code="no_stack">
      <span className="min-w-0 flex-1 basis-[240px] text-[12px] text-muted">{displayTitle(title).replace(/\.?$/, '.')} A review of the code alone does without.</span>
      <div className="flex flex-none items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onNotNeeded} data-testid="stop-not-needed" data-intent="stop.dismiss">Not needed for this review</Button>
        <Button variant="outline" size="sm" onClick={onSetUp} data-testid="stop-action">Set up how to run it</Button>
      </div>
    </div>
  )
}
