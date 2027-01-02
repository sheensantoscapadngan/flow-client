// One change (design.md section 24): its full name as the heading, the repository and branch, the labelled stages,
// and the Next panel, which says what is happening or what the person should do, with its one button. Then the tabs
// that have something in them, for the detail.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { chatSession, DECISION_STOPS, primaryAction, repoName, runs, secondaryAction, summarize, type Primary, type TabId } from '../../../shared/logic'
import { replying } from '../../../shared/running'
import type { ToolId } from '../../../shared/models'
import type { ActionOptions, DecisionChoice, TaskStatus } from '../../../shared/types'
import { couldnt, offlineLine } from '../../../shared/errors'
import { reasonLine } from '../../../shared/reasons'
import { cardNames, chatRefs } from '../../../shared/chatrefs'
import { BUILD_STAGES, nextView, offersTests, shownStage, steps, type NextAct, type NextNote } from '../../../shared/stages'
import { passedOver, PR_NOW_LABEL, prNowLine } from '../../../shared/prnow'
import { endOffer } from '../../../shared/done'
import { flow, usePrRefresh } from '../api'
import { useResource } from '../resource'
import { STATUS_MS, taskStatus } from '../resources'
import { Banner } from '../ui/feedback'
import { Chat, sendTurn, useChatSession, type Pending } from '../components/Chat'
import { answerTurn, planAnswerRequest, planKey, withPlanAnswer } from '../../../shared/planquestions'
import { savingAnswer, sendPlanAnswer } from '../planAnswer'
import { ChatStrip, useCardChats, useToChat } from '../components/CardChats'
import { withoutEditsOf } from '../../../shared/chatsteps'
import { cardChatEmpty, DRAFT_CHAT, DRAFT_EMPTY, DRAFT_SESSION, EARLIER_CHAT, flowRoundLine, flowsOwnTurn, personsTurn, PLAN_CHAT, type StripChat } from '../../../shared/chats'
import { toChat } from '../../../shared/chat'
import { Changes, ClaimedFindings, Findings, hasTests, PlanPanel } from '../components/panels'
import { buildDecisionsCount, buildLeft } from '../../../shared/findings'
import { pageOf } from '../../../shared/page'
import { PlanReviewRows } from '../components/PlanReviewRows'
import { planReviewSection } from '../../../shared/planreview'
import { cardNeeds, commentsOpen, openOf, tabCount } from '../../../shared/open'
import { changeContext, notFollowedOf, plainStop } from '../../../shared/nextcontext'
import { openStackSetup, SetupLeft, useStackSetupUnderway } from '../components/StackSetup'
import { BrowserPane, BrowserSplit, useAppState, usePaneLayout } from '../components/BrowserPane'
import { offerToComposer } from '../composer'
import { PrChip } from '../components/PrChip'
import { RepoChips } from '../components/RepoChips'
import { PrDetailsButton, PrSheet } from '../components/PrSheet'
import { spansRepos, toCardRepos } from '../../../shared/multi'
import { TicketChip } from '../components/TicketChip'
import { TicketCard } from '../components/TicketCard'
import { PrHeaderLine, prSized } from '../components/PrDetails'
import { Behaviour } from '../components/behaviour/Behaviour'
import { useOpenChoices } from '../components/behaviour/ToDecide'
import { useCardChoose, usePublishChoose } from '../components/SuggestedChoice'
import { HowBuilt, useHowBuilt } from '../components/behaviour/HowBuilt'
import { useCardFind } from '../components/FindBar'
import { buildBegun } from '../../../shared/built'
import { Sheet } from '../components/behaviour/Side'
import '../components/record/Slots'
import { useCommentsNeed } from '../components/address/ReviewComments'
import { Decisions } from '../components/record/Decisions'
import { RecordDecision } from '../components/record/RecordDecision'
import { ChatOffers, WaitingEdits } from '../components/ChatOffers'
import { canChangePlan, ChatProposalCard, ChatTools, reopenPlan, useProposing } from '../components/ChatPlan'
import { PlanUnapprovedAsk, ReplanBanner, ReplanStarts } from '../components/Replan'
import { ChangeWhatItDoes, type ChangeRecorded } from '../components/ChangeWhatItDoes'
import { CHANGE_LABEL, CHANGE_TITLE, canChangeWhatItDoes, isBuilt, onlyChangesPending, REPLAN_LABEL } from '../../../shared/change'
import { openNewCard } from './newcard-open'
import { asksFirst, REPLAN_PLACEHOLDER, type PlanAsk } from '../../../shared/replan'
import { TryItButton } from '../components/TryIt'
import { CardTerminalButton } from '../components/Terminal'
import { firstSeen } from '../../../shared/early'
import { tryHeld } from '../../../shared/tryit'
import { timeOf } from '../../../shared/timeline'
import { DecidedBeforeHint, FromRecord, recordQuery, recordRepos } from '../components/record/Earlier'
import { offerShot, setFocus as focusEntity, useCardRecord, type OpenView, type RecordView } from '../components/record/store'
import { actOnRow, fixMessage } from '../components/record/Followed'
import { CardNames, displayWith, useCardOnScreen } from '../names'
import { recordOnlyNeeds } from '../../../shared/attention'
import { decisionRequest, proveError, scenariosFor, type FollowedView, type RecBehaviour, type RecDecision } from '../../../shared/record'
import type { FixOptions } from '../../../shared/address'
import { decidedHere, fixNowOnList } from '../../../shared/deciding'
import { startKind } from '../../../shared/intent'
import { ledgerSummary } from '../../../shared/ledger'
import { hasDetails, toPrDetails } from '../../../shared/github'
import { ticketRef, toTicket } from '../../../shared/tickets'
import { isGithubUrl, prRef } from '../../../shared/review'
import { Confirm } from '../ui/confirm'
import { Play } from 'lucide-react'
import { Button } from '../ui/button'
import { MoreMenu } from '../ui/menu'
import { TabView } from '../ui/tab-view'
import { CardSkeleton, HeadLink, RepoBranch, TabRow } from '../ui/card-parts'
import { Page, PageHeader } from '../ui/page'
import { AboveConversation } from '../ui/room'
import { CardEnd, cardEnded, cardHasFolder, FinishDialog, useMarkDone, useReadiness } from '../components/Done'
import { useDeleteCard } from '../components/DeleteCard'
import { EditableHeading } from '../ui/editable-title'
import type { Toast } from '../intent'
import { lineAct, startsOf, stopWork, useIntent } from '../intent'
import { useCardPush } from '../push'
import { useToNext, wayToNext } from '../to-next'
import { useLiveProgress } from '../live'
import { besideWork } from '../../../shared/review'
import { MachineLabel, runsOn, useCardEngine } from '../components/Machines'
import { switchModel } from '../components/Models'
import { updateToUse } from '../../../shared/fleet'
import { SignInAgain } from '../components/SignInAgain'
import { InlineAsk } from '../components/InlineAsk'
import { actKey, NextPanel, Stepper } from '../components/Next'
import { FixHost, FixWithFlowButton } from '../components/Repair'
import { useMinePr } from '../components/address/mine'
import { useYourStep } from '../components/YourStep'
import { stepMessage } from '../../../shared/step'
import { useCardReading } from '../components/record/reading'
import { FullRetest, RunTests, useRetest } from '../components/record/Retest'
import { fullState, lastStep, retestState, type RetestOutcome } from '../../../shared/retest'
import { goToNextUnread } from '../components/record/ReadMark'
import { RunGate } from '../components/RunGate'
import { runGate } from '../../../shared/rungate'
import { reviewerSince } from '../../../shared/rounds'
import { baseLine, baseName, toBase, updateWaiting } from '../../../shared/base'
import { BaseLineView, BaseNote, UpdateSheet } from '../components/BaseUpdate'
import { updateOver } from '../base-over'
import { mod } from '../os'
import { FailedReviews } from '../components/FailedReviews'
import { LogView } from '../components/LogView'
import { failedReviews } from '../../../shared/failed'
import '../threadDecide'

export interface CardNav {
  name: string
  tab?: TabId
  pending?: Pending
  /** On to where the Next panel's button goes: opened from a notification (to-next.ts). */
  next?: boolean
  /** One of its chats, by its session, on the Chat tab. */
  chat?: string
  /** Opened from a notification: `tab` holds while the status is read anew, wherever the card moved meanwhile (a window
   * that was hidden still holds what the card was before). */
  told?: boolean
}

/** The plan and the findings live in Decisions now (design.md section 19), each behaviour's proof on its row in
 * Behaviour, and the pull request's parts where they are used (2026-12-18: its checks on Behaviour's header, its
 * description in ⋯, its comments on Decisions): old links to their tabs land there. */
const TAB_NOW: Partial<Record<TabId, TabId>> = { plan: 'decisions', findings: 'decisions', evidence: 'behaviour', pr: 'behaviour' }

/** The view a link opens at one entity (a Next panel note's tab): where its tab is now. */
const viewOf = (t: TabId | string | undefined): RecordView => {
  const now = TAB_NOW[t as TabId] ?? t
  return now === 'decisions' || now === 'built' ? now : 'behaviour'
}

// The tab a card opens on by default is the first in the row: a tab that opens first
// also comes first (2026-12-14). A build card opens on the Chat while Flow works on it (what it is doing is the Next
// panel's line, which opens to its steps), so the Chat leads; then Behaviour, each behaviour with its proof (there is
// no Evidence tab, 2026-12-18), Decisions (design.md section 19) and How it's built. Only something waiting on the person opens another tab (phaseTab), the one the Next panel names.
// There is no Pull request tab (2026-12-18): the PR's line is the head row's, its checks are on Behaviour's header,
// its description is the head row's PR details and its comments are on Decisions.
// The plan document is the head row's Plan. There is no Activity tab (2026-12-18): a card's history was more to read
// than it was worth; what needs the person is the Next panel's.
const TABS: { id: TabId; label: string }[] = [
  { id: 'conversation', label: 'Chat' },
  { id: 'behaviour', label: 'Behavior' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'built', label: 'How it’s built' }
]

/** A stop that holds the card up (a stop that does not block, like "flow cannot test this app yet", only shows). The
 *  fix of a change the person just asked for after the build (Change what’s built, design.md section 25) is Flow's to
 *  make, not a place to send them: the card stays where they asked. */
const blockingStop = (s: TaskStatus) => s.needs_you?.find((n) => n.blocks !== false && !(n.code === 'fixes_pending' && onlyChangesPending(s, n)))

/** The tabs with something in them. The Chat always. */
function visibleTabs(s: TaskStatus, rec: { decisions: number; behaviours: number; built: boolean }): Set<TabId> {
  const tabs = new Set<TabId>(['conversation'])
  // Behaviour (design.md section 17): the plan's intended behaviour, then the walkthrough once the change is read, and
  // what proves each behaviour.
  if (s.plan?.exists || (s as { walkthrough?: unknown }).walkthrough || hasTests(s) || rec.behaviours) tabs.add('behaviour')
  // Decisions holds the open questions, what was decided, and the findings to decide.
  if (s.plan?.exists || rec.decisions || s.findings?.open?.length || s.findings?.error) tabs.add('decisions')
  // How it's built: how it works as built, the choices made while building and the system diagrams; from the start of
  // the build, saying when it will be written until it is (`rec.built` counts that).
  if (rec.built) tabs.add('built')
  return tabs
}

/** The tab for the phase. A card always has one: the first tab, the Chat, unless
 *  something waits on the person: a stop opens Decisions or Behaviour, planning and talking it over the chat, a built
 *  change Behaviour to read. */
function phaseTab(s: TaskStatus, visible: Set<TabId>): TabId {
  const pick = (...t: TabId[]) => t.find((x) => visible.has(x)) ?? 'conversation'
  // The plan being changed: the chat, where it changes; the old build's stops wait (shared/replan.ts).
  if (s.replan?.open) return 'conversation'
  const stop = blockingStop(s)
  if (stop) return DECISION_STOPS.has(stop.code) ? pick('decisions', 'behaviour') : pick('behaviour', 'decisions')
  // Approved, building, finishing, talking it over: the Chat, with what Flow is doing in the Next panel over it.
  switch (s.phase) {
    case 'ready_to_test':
      return pick('behaviour')
    case 'planning':
      return s.plan?.open_decisions?.some((d) => !d.answer) ? pick('decisions', 'conversation') : 'conversation'
    case 'finished':
      return pick('behaviour')
    default:
      return 'conversation'
  }
}

/** What the tab choice is kept for: the person's pick holds until the card moves on. */
const phaseKey = (s: TaskStatus) => (s.replan?.open ? 'replan|' : `${s.phase ?? ''}|${blockingStop(s)?.code ?? ''}`)
/** A tab picked holds while the card stays where it was, and when a stop clears (the person settled it where they
 *  are, so they stay there); a new phase or a new stop moves the card to its own tab. A plan change ends where the
 *  person is, whether Done changing or Cancel ended it. */
// A turn that may edit (the discussion, or a chat after approval) holds the discussion's lock, and flow says
// "discussing" while it runs: that is not the card moving, so the pick holds through it when the stop is the same.
const inTurn = (k: string) => k.startsWith('discussing|')
const holds = (picked: string, now: string) => picked === now || picked === 'replan|' || (!picked.endsWith('|') && now.endsWith('|'))
  || ((inTurn(picked) || inTurn(now)) && picked.split('|')[1] === now.split('|')[1])

const sessionFor = (s: TaskStatus) => chatSession(s)

/** Flow's own work on the change, read apart from the chats (design.md section 37). */
const FLOW_LOG = 'What Flow did'

let nonce = 1


export function Card({ nav, onBack, onMerged, onDeleted, toast }: {
  nav: CardNav
  onBack: () => void
  /** Merged and cleaned up: the change leaves the board, and the board says so. */
  onMerged?: (pr: string | null) => void
  /** Deleted from its ⋯ (`flow delete`): the page leaves it for the board. */
  onDeleted?: () => void
  toast: Toast
}) {
  const name = nav.name
  // The card's status, shared and kept (renderer/src/resources.ts): opened again, it shows what it last was at once;
  // a part the engine could not build this time stays as it was (shared/steady.ts).
  const status = useResource(taskStatus, name, { every: STATUS_MS, arg: undefined })
  // Pushed by Flow while the card is open (push.ts); polled as before where there is no feed.
  useCardPush(name)
  const { refresh, error } = status
  // While a run goes, its progress every second over the status (live.ts).
  const s = useLiveProgress(name, status.value, refresh)
  // The card on screen from here on: what is built below reads with its names (names.tsx).
  const showNames = useCardOnScreen(s ? cardNames(s) : null)
  // Flow unreachable: the card as it last was, its actions waiting. Said once reads keep failing, never for one
  // slow or failed read.
  const stale = status.note && Boolean(s)
  // `held`: whatever the card's phase, until its status was read anew.
  const [picked, setPicked] = useState<{ tab: TabId; phase: string | null; held?: boolean } | null>(nav.tab ? { tab: nav.tab, phase: null, held: nav.told } : null)
  // Sent to one of its tabs while it is open (a minimized conversation's chip): that tab, as a click on it would.
  const sentTo = useRef(nav)
  useEffect(() => {
    if (sentTo.current === nav) return
    sentTo.current = nav
    if (nav.tab) setPicked({ tab: TAB_NOW[nav.tab] ?? nav.tab, phase: s ? phaseKey(s) : null, held: nav.told })
    // Nothing stays over what it was sent to.
    setChanges(false)
    setReadPlan(false)
    setReadPr(false)
    setFlowLog(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav])
  const statusNow = useRef(s)
  statusNow.current = s
  useEffect(() => {
    if (!nav.told || !nav.tab || !s) return
    let live = true
    void Promise.resolve(taskStatus.refresh(name)).catch(() => {}).then(() => setTimeout(() => {
      if (live && statusNow.current) setPicked((p) => (p?.held ? { tab: p.tab, phase: phaseKey(statusNow.current!) } : p))
    }, 0))
    return () => void (live = false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, Boolean(s)])
  const toNext = useToNext(nav.next ? nav : null, Boolean(s), () => taskStatus.refresh(name))
  const [pending, setPending] = useState<Pending | null>(nav.pending ?? null)
  const [confirmStop, setConfirmStop] = useState(false)
  // Show details on a review that did not finish (failed below).
  const [details, setDetails] = useState(false)
  // The log of the last attempt that did not finish, under the panel (shared/attempt.ts): See what it did.
  const [attemptLog, setAttemptLog] = useState<string | null>(null)
  const [changes, setChanges] = useState(false)
  // The browser pane (Try it, ⌘T): this branch's app beside the conversation.
  const pane = usePaneLayout(name)
  const app = useAppState(name)
  // Do the step: the tests waiting on the person, each in its behaviour's row, with the pane beside when it is in the app.
  const step = useYourStep(name, s, pane)
  // Every click is a request that shows its result at once (intent.ts): the panel's starts show starting from the
  // press, and nothing on the card waits for another to finish (design.md section 43).
  const intents = useIntent(name, toast)
  const { busy: starting, start, retry: retryStart, dismiss: dismissStart } = startsOf(intents.all)
  usePrRefresh(name, Boolean(s?.pr?.url), s?.phase)
  const markDone = useMarkDone(s, refresh, toast)
  // Delete card… at any stage until it has ended (design.md section 23).
  const deleting = useDeleteCard(name, 'build', !s || cardEnded(s), onDeleted ?? onBack, toast)
  // What the Flow this card runs on can do (shared/fleet.ts NEEDS_API): an older one is not offered what it would take
  // as something else.
  const engine = useCardEngine(name)
  // A chat's reply proposing Change what’s built: the tab row's own button steps aside while it shows.
  const proposing = useProposing(name)
  // The card's record (design.md section 19): its header line, its Decisions, the chips and the proof in Behaviour.
  const openRef = useRef<OpenView>(() => {})
  const openView = useCallback<OpenView>((v, id) => openRef.current(v, id), [])
  const record = useCardRecord(name, s, openView)
  const [readPlan, setReadPlan] = useState(false)
  // The pull request one click away (PrSheet.tsx): "Read the PR description" in ⋯, or the head row's PR details on a
  // card across repositories.
  const [readPr, setReadPr] = useState(false)
  // Change what’s built, open over the chat's box (design.md section 25), with words to start from when given.
  const [changeWhat, setChangeWhat] = useState<{ text: string; done?: ChangeRecorded } | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const proving = useProving(s, toast)
  // Test again (shared/retest.ts): one test, a behaviour's tests, the failed ones, or every one, on the code as it is,
  // once the change is built. Never refused while the card is busy: it waits its turn and starts by itself once free.
  const retest = useRetest(name, s, {
    enabled: Boolean(s?.stages?.some((st) => st.name === 'implement' && st.status === 'done')) && !(s && cardEnded(s)),
    onError: (why) => toast(proveError(why)), toast })
  const [renaming, setRenaming] = useState(false)
  // Merge, or clean up a PR merged on GitHub: the confirm the Next panel's button opens.
  const [ending, setEnding] = useState<'merge' | 'done' | null>(null)
  // Sign in again, from a run refused because a sign-in ended (the Next panel's stop): which one is signing in.
  const [signingIn, setSigningIn] = useState<ToolId | null>(null)
  const summary = useMemo(() => (s ? summarize(s) : null), [s])
  const offer = summary ? endOffer(summary) : ({ kind: 'none' } as const)
  const readiness = useReadiness(name, offer.kind === 'open')
  // Comments on the person's own PR waiting on them (Review comments, design.md section 21): what needs them, as the
  // Decisions tab's section reads it once the comments were read; the inbox's count until then.
  const mine = useMinePr(s)
  const commentsNeed = useCommentsNeed(name, s)
  // One count wherever it shows: the engine's open list when it lists them (shared/open.ts commentsOpen).
  const commentsLeft = cardNeeds(s, commentsNeed ? commentsNeed.comments : mine?.waiting ?? 0).comments
  // Finish or Open the PR asked while the plan has changes not approved: which one waits on the person's answer.
  const [planAsk, setPlanAsk] = useState<PlanAsk | null>(null)
  // The risks and points worth raising that need the person: counted with the open decisions, as Decisions lists them.
  const choices = useOpenChoices(name, 'build', s, record)
  const choicesLeft = choices.filter((x) => x.c.stake && x.open).length
  // What a reply in the card's chats and threads suggests answering, as buttons under it (components/SuggestedChoice
  // .tsx), recorded as each item's own row records it (decide and choose, below).
  const answers = useRef<{ decide: typeof decide; answerOpen: typeof answerOpen } | null>(null)
  const chooseHost = useCardChoose({ task: name, s, record, choices, session: s ? sessionFor(s) : 'discuss', refresh,
    decide: (k, c, r) => answers.current?.decide(k, c, r) ?? Promise.resolve(false),
    answerOpen: (d, o, why) => answers.current?.answerOpen(d, o, why) ?? Promise.resolve(null) })
  usePublishChoose(name, chooseHost)
  // The plan review's serious findings still to answer: counted too, as Decisions lists them (PlanReviewRows).
  const planReviewLeft = planReviewSection(s?.plan)?.needed ?? 0
  // The faults and conflicts Decisions lists under Needs your answer, counted too when the status has no open list.
  const recordLeft = useMemo(() => recordOnlyNeeds(record, s, 'build'), [record, s])
  // How it's built shows from the start of the build: before Flow writes how it works, it says when it will.
  const builtRead = useHowBuilt(name, 'build', s, record)
  // Until the walkthrough's first read is known, a card opened on How it's built stays there rather than jumping.
  const howBuilt = builtRead.has || Boolean(s && buildBegun(s)) || (picked?.tab === 'built' && !builtRead.read && !builtRead.error)
  const settingUp = useStackSetupUnderway(name)
  // What is left to read (design.md section 28): once it is built, until it is merged.
  const readStage = s ? shownStage(s) : null
  const reading = useCardReading(name, 'build', s, record, Boolean(s && !cardEnded(s) && (readStage === 'discussion' || readStage === 'in_review')))
  // What Flow did bringing in the base branch (design.md section 36), and its Push or Undo under way.
  const [baseOpen, setBaseOpen] = useState(false)
  // The discussion (design.md section 37): Flow's own turns (the fixes it makes, their check) are What Flow did; on a
  // card from before 0.4.3, the turns the person typed there, when it was the Main chat, are its Earlier discussion.
  const discussLines = useChatSession(name, 'discuss').lines
  const discussTurns = useMemo(() => toChat(discussLines), [discussLines])
  const flowTurns = discussTurns.filter(flowsOwnTurn).length
  const [flowLog, setFlowLog] = useState(false)
  // The chats (design.md section 37): the plan's conversation is the chat Plan while the plan is open, then the
  // person's own chats; there is no Main chat.
  const planOpen = Boolean(s && (s.replan?.open || (s.phase ?? 'planning') === 'planning' || s.plan?.approved === false))
  const chats = useCardChats(name, s, { kind: 'build', planning: planOpen, planned: Boolean(s?.plan?.exists), earlier: discussTurns.some(personsTurn),
    replying: { plan: replying(s, 'plan'), discuss: false } }, toast)
  useToChat(nav.chat ? nav : null, chats)
  // Something sent to the chat from elsewhere (Walk me through it, a step, the Next panel's question) goes to the Plan
  // chat while the plan is open, else to a new chat, so it is seen.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (pending && chats.pick(planOpen ? PLAN_CHAT : DRAFT_CHAT)), [pending])
  // The plan reopened to change it: the Plan chat, where it changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void (s?.replan?.open && chats.pick(PLAN_CHAT)), [Boolean(s?.replan?.open)])

  useEffect(() => {
    // The tab the card opened on counts as picked in the phase it opened in.
    if (s && picked && picked.phase === null) setPicked({ ...picked, phase: phaseKey(s) })
    // Kept through a stop clearing: it holds from here on, until the card moves again.
    else if (s && picked?.phase && picked.phase !== phaseKey(s) && holds(picked.phase, phaseKey(s))) setPicked({ ...picked, phase: phaseKey(s) })
  }, [s, picked])

  // ⌘F on the card (design.md section 44): every tab's rows and every chat, found and gone to.
  const findInput = useMemo(() => (s ? {
    kind: 'build' as const, s, record, choices: choices.map((x) => x.c),
    built: { choices: builtRead.choices, intro: builtRead.flows?.intro, chapters: builtRead.w?.chapters ?? [] }
  } : null), [s, record, choices, builtRead.choices, builtRead.flows, builtRead.w])
  useCardFind({ task: name, input: findInput, chats, open: openView,
    toChat: (id) => (setPicked({ tab: 'conversation', phase: s ? phaseKey(s) : null }), chats.pick(id)) })

  const primary = s ? primaryAction(s) : null
  // ⌘↵ approves the plan from anywhere on the card but a text field (where it sends).
  useEffect(() => {
    if (!primary || primary.kind !== 'action' || primary.action !== 'approve') return
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable="true"]')
      if (e.key === 'Enter' && mod(e) && !typing) {
        e.preventDefault()
        document.querySelector<HTMLButtonElement>('[data-testid="primary"]')?.click()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [primary?.kind, primary?.kind === 'action' ? primary.action : null])

  // Fix it in one step: shown fixing at once (intent.ts), its stream the request. Flow starts it when the code is free
  // (design.md section 43): nothing here waits for other work to end.
  const run = intents.run
  const fix = useCallback(
    (key: string | null, opts?: FixOptions) =>
      void run('fix.make', key ? { key } : {}, {
        target: key ?? 'fixes',
        via: () => new Promise((started) => {
          const t = setTimeout(() => started({ ok: true }), 1500)
          void flow().fix(name, key, () => (clearTimeout(t), started({ ok: true })), opts).then((r) => (clearTimeout(t), started(r)))
        })
      }),
    [name, run]
  )

  // Change what's built, recorded: its panel says how the fix goes. Starting the fix is the card's, for every path.
  const afterChange = useCallback((c: ChangeRecorded) => {
    setChangeWhat((w) => (w ? { ...w, done: c } : w))
    refresh()
  }, [refresh])
  // A decided fix, from any path (a finding's button or its own thread, Change what's built, Record a decision, a
  // chat's proposal accepted), is made once every serious finding is decided (fixes_due): the card's owner starts it in
  // the engine, once per set of fixes waiting (lib/flowintent.py DUE), whether or not this page is open, and Flow
  // makes it when the code is free. The page shows it from the card's requests.

  if (!s || !primary)
    return (
      <Page narrow>
        <PageHeader title="" back={{ label: 'Build', onClick: onBack }} />
        <CardSkeleton error={status.note ? error : null} />
      </Page>
    )

  // Finish and Open the PR ask once while the plan has changes not approved (design.md section 25), never refuse.
  // Every other start shows at once (intent.ts); Stop stops whatever runs.
  const act = (action: (Primary & { kind: 'action' })['action'], opts?: ActionOptions) =>
    action === 'stop' ? stopWork(name, null, toast)
      : !opts?.anyway && asksFirst(s, action) ? setPlanAsk(action)
      : run(startKind(action), opts?.anyway ? { args: ['--anyway'] } : {}, { line: true })
  const pr = toPrDetails(s.pr)
  // A card across repositories (design.md section 20): a chip per repository, and a row each in its PR details.
  const repos = toCardRepos(s.repos)
  const multi = spansRepos(repos)
  // What there is to read of the pull request: its description, or, across repositories, any repository's PR.
  const prToRead = multi ? repos.some((r) => r.pr) : hasDetails(pr)
  const ticket = toTicket(s.ticket)
  const visible = visibleTabs(s, { decisions: record?.decisions.length ?? 0, behaviours: record?.behaviours.length ?? 0, built: howBuilt })
  const key = phaseKey(s)
  const chosen = picked && (picked.held || (picked.phase !== null && holds(picked.phase, key))) ? picked.tab : phaseTab(s, visible)
  const tab = visible.has(chosen) || chosen === 'preview' ? chosen : phaseTab(s, visible)
  const pick = (to: TabId) => {
    const t = TAB_NOW[to] ?? to
    setPicked({ tab: t, phase: key })
  }
  openRef.current = (v, id) => (focusEntity(name, id), pick(v))
  // A link in the chat: "Plan updated" opens the plan itself; a test opens Behaviour's All N tests Flow ran at it
  // (chatrefs.ts `tests`), a behaviour its row, a decision its view.
  const chatLink = (panel: string, id: string) => panel === 'plan' ? setReadPlan(true)
    : panel === 'tests' ? openView('behaviour', `test:${id.replace(/^test:/, '')}`)
    : panel === 'behaviour' || panel === 'decisions' ? openView(panel, id) : pick(panel as TabId)

  // Set up how it runs, in the pane beside the card.
  const setUp = () => {
    openStackSetup(name)
    pane.open()
  }
  const go = (p: Primary) => {
    if (p.kind === 'action') void act(p.action)
    else if (p.kind === 'fix') void fix(null)
    else if (p.kind === 'setup') setUp()
    else if (p.kind === 'link') void (isGithubUrl(p.url) ? flow().openGithub(p.url) : flow().openExternal(p.url))
    else if (p.kind === 'tab' && p.tab === 'preview') {
      // Trying the change happens in the browser pane, beside the card.
      pane.open()
    } else if (p.kind === 'tab') {
      pick(p.tab)
      // Go through them sends its message at once; other buttons only put theirs in the box.
      if (p.message) setPending({ message: p.message, nonce: nonce++, send: Boolean(p.send) })
    }
  }

  // A plan question answered on the card (shared/planquestions.ts): the answer is the person's decision from the click,
  // recorded under the question's key, its row folded to it in the same frame; the plan's conversation is told, and
  // writes it into the plan. Waiting there behind Flow's reply, it can be taken back (its Cancel, the queue's ✕).
  const answer = (id: string, chosen: string, why = '') => {
    const q = s.plan?.open_decisions?.find((d) => d.id === id)
    pick('conversation')
    chats.pick(PLAN_CHAT)
    if (!q) return void sendTurn(name, 'plan', answerTurn(id, chosen, null))
    const req = planAnswerRequest(name, q, chosen, why)
    if ('error' in req) return toast(req.error)
    savingAnswer(name, id, new Promise<void>((done) => intents.run('record.decision', { ...req }, { target: planKey(id), line: true, status: (v) => withPlanAnswer(v, id, chosen), onAnswer: () => done() })))
    sendAnswer(id, why ? `${chosen}, ${why}` : chosen, q.question)
  }
  // Taken back (Cancel while it waits for Flow's reply, or the queue's ✕), at once on the row (planAnswer.ts).
  const sendAnswer = (id: string, said: string, question: string) => void sendPlanAnswer(name, id, said, question, toast)

  // An open decision answered in Decisions: the plan's go to its conversation while the plan is open. Once it is
  // approved that chat is closed, so the answer is recorded as any other is, under the question's key (the engine's to_plan).
  const choose = (d: RecDecision, option: string) => void answerOpen(d, option, '').then((error) => error && toast(error))
  // With the reason a chat suggested it for (components/SuggestedChoice.tsx): why it was not recorded, or null.
  const answerOpen = async (d: RecDecision, option: string, why: string): Promise<string | null> => {
    const planned = d.id.startsWith('plan:')
    if (planned && planOpen) return (answer(d.id.slice(5), option, why), null)
    const req = decisionRequest({ task: name, question: d.title, chosen: option, why, options: d.options, settles: planned ? null : d.question, subject: planned ? d.id : null, about: d.about, conversation: d.from?.conversation ?? 'discuss', quote: d.from?.quote })
    if ('error' in req) return req.error
    const r = await flow().recordDecision(req)
    refresh()
    return r.ok ? null : couldnt('record the decision', r.error)
  }
  // Prove it: just the behaviour's scenarios run again (test --only), shown running on its row. With no scenario for
  // it yet, Claude is asked to add one first.
  const canTest = ['ready_to_test', 'discussing'].includes(s.phase ?? '') && !runs(s).length
  // Prove it and Show it rerun tests, which need the built code: a card still being planned or built has none yet.
  const built = (s.stages ?? []).some((st) => st.name === 'implement' && st.status === 'done')
  // All the tests Flow ran: one, the failed ones, or every one; each row shows how far it got while it runs.
  const runTests = async (ids: string[] | null, behaviour: string | null = null) => {
    if (!retest) return
    proving.start(ids, behaviour)
    proving.settle(await retest.start(ids))
  }
  const prove = async (b: RecBehaviour) => {
    if (!record) return
    const scenarios = scenariosFor(record, b)
    if (!scenarios.length) {
      // Asked in a new chat, sent at once: it is the person's click, so it is their conversation, not Flow's.
      pick('conversation')
      setPending({ message: `Nothing proves this yet: "${b.statement}". Add a test scenario that shows it, then test it.`, nonce: nonce++, send: true })
      return
    }
    // The spinner goes on this row alone: the others its tests prove say quietly that the run rechecks them.
    await runTests(scenarios, b.id)
  }

  // Show it, on a decision not seen yet or out of date: the tests its evidence came from, run again as Prove it runs
  // them; a decision no test shows yet gets a test pass, which adds one.
  const showIt = (_d: RecDecision, f: FollowedView) => runTests(f.tests.length ? f.tests : null)
  // Not followed: a Needs-you item each, from the record (the engine's decision_not_followed names the same ones).
  const notFollowed = notFollowedOf(record)

  // A finding's decision records the choice only (design.md section 19, "Deciding never blocks"), at once, whatever
  // runs: the row shows it decided, folded, in the same frame (intent.ts, decideFold.ts), and a failure opens it again
  // saying why on the row, with Try again. The fixes start once every serious finding is decided and one is a fix, one
  // pass for all of them: the card's owner starts them (lib/flowintent.py DUE).
  const decide = async (k: string, choice: DecisionChoice, reason: string): Promise<boolean> => {
    run('decide', { key: k, decision: choice, note: reason }, {
      target: k, line: true,
      status: (v) => decidedHere(v, k, choice, reason)
    })
    return true
  }
  answers.current = { decide, answerOpen }

  const secondary = secondaryAction(s)
  // A done change (design.md section 23) offers no more stage work: no primary, no stops, nothing in ⌘K or ⋯ that
  // needs its worktree. It is the kept record, opened from the board's Done list.
  const ended = cardEnded(s)
  // What needs the person, as one list (bin/flow open_items, shared/open.ts): the tabs' counts and the Next panel's
  // notes read it. An older engine sends none: then the app's own sums, as before.
  const opened = openOf(s)
  // Findings the run has not checked yet are not counted: Decisions shows them once they are (shared/rungate.ts).
  // What is left to decide (shared/findings.ts Left): a serious finding a seen failure shows is decided, and counted, on
  // its Doesn't work row on Behaviour, the rest on Decisions.
  const left = buildLeft(s, pageOf(s))
  // The ids a reply may still name, shown by their names (shared/chatrefs.ts).
  const refs = chatRefs(s, record, choices.map((x) => x.c))
  // What the card calls each of its ids: every text under it says the name where a sentence names an id (names.tsx).
  const names = cardNames(s, record, choices.map((x) => x.c))
  showNames(names)
  // The change's name in full: the heading wraps, and the top bar cuts it only when it runs out of room.
  const title = s.task?.title?.trim() || name
  // One chat (design.md section 25): it sends to the plan's conversation while the plan is open, the discussion after.
  const sess = sessionFor(s)
  const stops = ended ? [] : s.needs_you ?? []
  // Against its base branch (design.md section 36): a quiet line by the PR once there is code, until it ends.
  const base = toBase(s.base)
  const line = ended || s.phase === 'planning' || s.replan?.open ? null
    : baseLine(base, { running: runs(s).some((r) => r.command === 'update-base'), multi, over: updateOver(name, base) })
  // Push or Undo of what Flow resolved: the sheet closes at once and the base line says it is under way.
  // Use it or Discard of what a stopped update kept, the same way.
  const baseAct = (does: 'push' | 'undo' | 'accept') => {
    setBaseOpen(false)
    run(`start.update-base-${does}`)
  }
  const stopCodes = new Set(stops.map((n) => n.code))
  // The chat takes the window below the tabs, its box pinned to the bottom; the rest of the card stays above it.
  const chat = tab === 'conversation'
  // The chat on screen shows its own kept edits, so the Next panel leaves them to it (shared/chatsteps.ts).
  const onScreen = !chat ? null : chats.supported ? chats.entry?.session ?? null : sess

  // Where it is (one mapping for the board and this page): the furthest stage it reached, which never goes back
  // (shared/stages.ts shownStage), the plan reopened included; the Next panel says what is redone inside it.
  const stage = shownStage(s)
  // Nothing to try until the change is built: Try it says so, and so does the pane it opens.
  const held = ended ? null : tryHeld({ kind: 'build', stage, firstSeen: Boolean(firstSeen(s)) })
  const next = nextView(s, {
    ...changeContext(s, record, { choices: choicesLeft, comments: commentsLeft }),
    merge: offer.kind === 'open' && readiness.ready ? { ready: readiness.ready.ready, why: readiness.ready.why } : null,
    closed: offer.kind === 'closed' ? offer.state : null,
    settingUp,
    canProve: canTest || built,
    canStop: Boolean(secondary),
    plainError: plainStop,
    unread: reading?.unread,
    elsewhere: runsOn(name)
  })
  const needsYou = next.state === 'needs_you' || next.state === 'stopped'
  // Open the PR now, while it is offered: the line of what isn't done yet (shared/prnow.ts), or null.
  const prNow = prNowLine(s)
  const replanning = !ended && Boolean(s.replan?.open)
  // Show details on a review that did not finish: each failed review's log, under the panel.
  const failedStop = (s.needs_you ?? []).find((n) => n.code === 'review_failed')
  const failed = failedStop && next.secondary?.kind === 'details' ? failedReviews(failedStop) : null
  const shown0 = failed && details ? { ...next, secondary: { kind: 'details' as const, label: 'Hide details' } } : next
  // Work reported beside a test pass (posting, Open the PR now) shows as its own progress when the panel has none.
  const shown1 = shown0.working ? shown0 : { ...shown0, working: besideWork(s) }
  // Open the PR now is a button of the panel's (`also` below), its line of what it passes over a plain note.
  const shown = { ...shown1, notes: shown1.notes.map((n) => (n.act?.kind === 'action' && n.act.action === 'pr-now' ? { text: n.text } : n)) }
  // A change decided after the build that changes what the change is for (design.md section 25): New change, holding
  // its words, and once the new card exists this change leaves that one decision (`flow change --new-card --decision`).
  // New change closed without starting leaves it held here.
  const newCard = (text: string, decision?: string | null) => {
    setChangeWhat(null)
    openNewCard(text, () => void flow().action(name, 'change-new-card', decision ? { decision } : {}).then((r) => {
      if (!r.ok) toast(couldnt('leave it for a new change', r.error))
      refresh()
    }))
  }
  // After the build, Change what’s built is the way to change it, beside the tabs; planning it again from scratch
  // stays, rare, in ⋯. A Flow too old for it would record a plain decision and make nothing: there, only planning it
  // again is offered.
  const changeable = !ended && canChangeWhatItDoes(s)
  const changing = changeable && engine.has('changeWhatItDoes')
  // It opens where the person is: under the tabs on Behavior and How it's built, at the foot on Decisions, over the box
  // of a chat that can take it on Chat.
  const openChange = (text = '') => {
    if (chat && chats.entry?.readOnly) chats.pick(chats.open[0]?.id ?? DRAFT_CHAT)
    setChangeWhat({ text })
  }
  const replanFromScratch = () => {
    pick('conversation')
    chats.pick(PLAN_CHAT)
    void reopenPlan(name).then((e) => (e && toast(e), refresh()))
  }
  const onAct = (a: NextAct) => {
    if (a.kind === 'details') return setDetails(!details)
    if (a.kind === 'attempt') return setAttemptLog(attemptLog === a.log ? null : a.log)
    if (a.kind === 'again') return void run(startKind(a.action), { args: a.args }, { line: true })
    if (a.kind === 'stop') return setConfirmStop(true)
    if (a.kind === 'line') return lineAct(name, a, toast)
    if (a.kind === 'merge') return setEnding('merge')
    if (a.kind === 'clean') return setEnding('done')
    if (a.kind === 'plan') return setReadPlan(true)
    if (a.kind === 'signin') return setSigningIn(a.tool)
    if (a.kind === 'model') return void switchModel(runsOn(name), a, toast).then((ok) => ok && a.then && go({ kind: 'action', label: a.label, action: a.then as 'run' }))
    if (a.kind === 'base') return setBaseOpen(true)
    if (a.kind === 'keep') return void run('start.keep-plan', {}, { line: true })
    if (a.kind === 'newcard') return newCard(a.text, a.decision)
    if (a.kind === 'step') return (pick('behaviour'), step.show())
    if (a.kind === 'tab' && 'focus' in a) return (openView(viewOf(a.tab), a.focus), cursorTo(a.focus))
    if (a.kind === 'follow' || a.kind === 'change') {
      const n = notFollowed.find((x) => x.d.id === a.decision)
      if (!n) return
      // Fix the code: Fix it's path, told the decision, what you'd see and what was seen instead.
      if (a.kind === 'follow') return void fix(null, { message: fixMessage(n.d.chosen ?? n.d.title, n.f, displayWith(names).plainText) })
      // Change the decision: Decisions at that row, with Record a decision open to replace it.
      return (openView('decisions', n.d.id), actOnRow(n.d.id, 'flow-change'))
    }
    if (a.kind === 'prove') {
      const b = record?.behaviours.find((x) => x.id === a.behaviour)
      return b ? void prove(b) : undefined
    }
    if (a.kind === 'read') return nextUnread()
    if (a.kind === 'tests') return void runTests(null)
    go(a)
  }
  // The first thing not read yet, on its tab: Behaviour's, then Decisions'.
  const nextUnread = () => {
    const first = reading?.first
    if (!first) return
    pick(first.tab)
    goToNextUnread(name, first.tab)
  }
  const onNote = (n: NextNote) => (n.act ? onAct(n.act) : n.focus ? (openView(viewOf(n.tab), n.focus), cursorTo(n.focus)) : n.tab && pick(n.tab))
  toNext.current = wayToNext(next, onAct, onNote)
  // How Flow's latest round of its own went, a quiet line in the Next panel that opens What Flow did.
  const roundLine = ended ? null : flowRoundLine(discussTurns)

  // Change what’s built (design.md section 25), open over a chat's box or at the Decisions tab's foot.
  const changeBox = changeWhat && changing ? (
    <ChangeWhatItDoes task={name} s={s} initial={changeWhat.text} onClose={() => setChangeWhat(null)}
      done={changeWhat.done ?? null} onRecorded={afterChange} onNewCard={newCard}
      onHere={() => {
        setChangeWhat((w) => (w?.done ? { ...w, done: { ...w.done, fix: 'pending' } } : w))
        void run('start.change-here', {}, { line: true })
      }} />
  ) : null
  // Over every chat's box (design.md section 37): what the chat proposed (a decision, a note for the pull request, a
  // change after the build), Change what’s built, and its tools (Done discussing on a chat that may edit).
  const above = (session: string, edits?: boolean | null) => (
    <>
      {session !== DRAFT_SESSION && (
        <RecordDecision task={name} from="conversation" session={session} onRecorded={refresh} className="mb-2"
          chatProposal={(p, done) => <ChatProposalCard task={name} session={session} p={p} done={done} onChanged={refresh} base={baseName(base)} waiting={updateWaiting(base)}
            built={isBuilt(s) && engine.has('changeWhatItDoes')} onChangeRecorded={afterChange} />} />
      )}
      {changeBox}
      <ChatTools task={name} s={s} session={session} edits={edits} onChanged={refresh} />
      {session !== DRAFT_SESSION && <WaitingEdits task={name} s={s} session={session} />}
    </>
  )
  const finishedLine = ended ? 'This change is finished.' : undefined
  // Under a chat's last reply (design.md section 52): the change it worked out, and Flow's own steps it was asked for.
  const offers = (session: string) => ended ? undefined : (
    <ChatOffers task={name} s={s} session={session} base={baseName(base)} waiting={updateWaiting(base)} onChanged={refresh}
      onStep={(step) => (step === 'questions' ? pick('decisions') : void act(step))} />
  )
  // The Chat tab (design.md section 37): the chat picked in the row over it. No Main chat: the Plan chat while the plan
  // is open (then to read), the person's own chats, an old card's Earlier discussion to read, and with none open the
  // box alone, where sending starts a chat. An engine without chats has the plan's conversation, then the discussion.
  const cardChat = () => {
    const e: StripChat | null = chats.supported ? chats.entry : { id: sess, title: '', session: sess, own: false, running: false, readOnly: false }
    if (!e)
      return (
        <Chat key="draft" task={name} session={DRAFT_SESSION} pending={pending} bare closed={finishedLine} links={refs} onLink={chatLink} choose={chooseHost}
          onSend={(text, files) => void chats.start(text, files)} aboveComposer={ended ? null : above(DRAFT_SESSION)} empty={DRAFT_EMPTY} autoFocus />
      )
    if (e.id === EARLIER_CHAT)
      return (
        <Chat key="earlier" task={name} session="discuss" bare only={personsTurn} links={refs} onLink={chatLink}
          closed="What you said in this change’s chat before it had chats of its own, kept to read. Start a new chat to carry on." />
      )
    if (e.session === 'plan')
      return (
        <Chat key="plan" task={name} session="plan" pending={planOpen ? pending : null} bare links={refs} onLink={chatLink} choose={chooseHost}
          closed={finishedLine ?? (e.readOnly ? `The plan is approved, so this chat is closed. To change what’s built, use ${CHANGE_LABEL} above.` : undefined)}
          marks={{ approved: Boolean(s.plan?.approved) && !s.replan?.open, approvedAt: timeOf(s.stages?.find((x) => x.name === 'approve')?.finished),
            replanOpen: Boolean(s.replan?.open), replanAt: timeOf(s.replan?.at) }}
          atEnd={offers('plan')} aboveComposer={<>{above('plan')}<ReplanStarts s={s} onPick={(message) => setPending({ message, nonce: nonce++, send: false })} /></>}
          placeholder={replanning ? REPLAN_PLACEHOLDER : undefined}
          empty={s.replan?.open ? 'Say what to change in the plan.' : 'Ask about the change, or say how you want it built.'} />
      )
    return (
      <Chat key={e.id} task={name} session={e.session} pending={chats.supported ? null : pending} bare closed={finishedLine} links={refs} onLink={chatLink} choose={chooseHost}
        atEnd={offers(e.session)} aboveComposer={above(e.session, e.edits)} empty={cardChatEmpty('build', planOpen)} autoFocus={chats.supported} />
    )
  }

  return (
    <CardNames names={names}>
    <BrowserSplit at={pane}
      pane={<BrowserPane task={name} kind="build" status={s} app={app}
        notice={s && !ended ? <RunTests s={s} retest={retest} place="pane" /> : null}
        held={held && { state: held, ...(held === 'being_built'
          ? { title: 'Still being built', line: 'The code is written, and Flow is still reviewing it, so it may change. You can start the app and try it as it is now.' }
          : { title: 'Not built yet', line: 'Flow hasn’t built this change, so there is nothing of it to try yet. The app can be started as it is now.' }),
          action: <Button variant="outline" size="sm" loading={app.busy != null} onClick={() => void app.act('start')} data-testid="start-app"><Play strokeWidth={1.75} />Start it as it is</Button> }}
        onCapture={(shot, path) => {
          // "Add what you saw" waiting for a screenshot takes it; otherwise it goes to the chat's composer, where
          // the person says what is wrong and sends it.
          if (offerShot(name, shot, path)) return
          offerToComposer(name, [shot])
          pick('conversation')
        }} />}>
    <Page narrow={!chat} className={chat ? '@container/card flex h-full flex-col px-0 pb-0' : '@container/card'}>
      {/* The top bar: where the page is, then its actions. The name is the page's heading; here it only says where. */}
      <PageHeader back={{ label: 'Build', onClick: onBack }} crumb onTitle={pane.covered ? pane.showCard : undefined} title={<span data-testid="crumb" title={title}>{title}</span>}>
        {/* The one button for the pane, there until the card ends: before the change is built it says so, and so does
            the pane it opens (shared/tryit.ts tryHeld). */}
        <TryItButton task={name} app={app} status={s} pane={pane} live={!ended} held={held} />
        {/* A shell in the card's folder while it has one, in a panel below the page and the browser pane (Terminal.tsx);
            with none, the top bar's own button takes its place (App.tsx, by the same rule). */}
        {cardHasFolder(s) && <CardTerminalButton card={name} kind="build" />}
        {/* ⋯ holds only what is rare or can't be undone (design.md section 24); the everyday actions are on the card
            itself: Rename is the title's pencil, the plan and the changes are in the head row, Change what's built is
            beside the tabs and Open the PR now is in the Next panel. */}
        <MoreMenu items={[
          // Built (design.md section 25): what's built changes by a decision; re-planning from scratch is the rare way back.
          ...(changeable ? [{ label: REPLAN_LABEL, onSelect: replanFromScratch, testid: 'menu-replan',
            ...(changing ? {} : { hint: `${CHANGE_LABEL}: ${updateToUse(engine.machine)}` }) }] : []),
          // Flow's own work on the change, apart from the chats (design.md section 37): the Next panel's line opens it
          // too, but not while work runs.
          ...(flowTurns > 0 ? [{ label: FLOW_LOG, onSelect: () => setFlowLog(true), testid: 'menu-flow-log' }] : []),
          ...(markDone.item ? [markDone.item] : []),
          ...(deleting.item ? [deleting.item] : [])
        ]} />
      </PageHeader>
      {stale && <Banner className="mb-3" testid="card-offline">{offlineLine(error, 'change')}</Banner>}
      {markDone.dialog}
      {deleting.dialog}
      {/* What sits above the chat gives way to it (ui/room.tsx): the Next panel folds what does not fit. */}
      <AboveConversation on={chat}>
      <header className="card-head mb-3 flex min-w-0 flex-col gap-2 pt-1">
        {ended ? <h1 className="m-0 text-[20px] leading-[1.3] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]" data-testid="change-title">{title}</h1> : (
          // Renames the change in place (the `card.title` request), shown at once; the branch and folder keep their
          // names. A failure puts the old title back and says why under it.
          <EditableHeading value={title} label="Rename the change" error={renameError} editing={renaming}
            onEditing={(on) => (setRenaming(on), on || setRenameError(null))}
            onSave={(t) => {
              run('card.title', { title: t }, { line: true, status: (x) => (x.task ? { ...x, task: { ...x.task, title: t } } : x),
                onAnswer: (a) => {
                  if (a.state !== 'failed') return
                  setRenameError(a.reason ? reasonLine(a.reason) : couldnt('rename the change', a.error))
                  setRenaming(true)
                } })
            }} />
        )}
        <div className="flex min-h-5 min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-testid="head-row">
          {multi ? (
            // One change: the repositories, each chip with its PR and, in its tooltip, its branch; each PR's description
            // and checks one click away.
            <>
              <RepoChips repos={repos} />
              {prToRead && <PrDetailsButton onOpen={() => setReadPr(true)} palette="Read the PR descriptions" />}
            </>
          ) : (
            <>
              <RepoBranch repo={(pr && /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1]) || repoName(s.task?.worktree ?? s.worktree)} branch={s.task?.branch ?? s.branch} />
              <PrChip pr={prRef(s.pr)} />
              {/* Who reviewed it, each face named (QA R9), the decision in their tooltip; its labels; its size, which
                  opens View changes. */}
              {pr && <PrHeaderLine d={pr} onChanges={ended ? undefined : () => setChanges(true)} />}
              {/* The PR as GitHub has it, which Flow wrote from the card (there is no Pull request tab, 2026-12-18). */}
              {prToRead && <PrDetailsButton onOpen={() => setReadPr(true)} palette="Read the PR description" />}
            </>
          )}
          {/* View changes, when the PR's size (which opens it) isn't on the row. */}
          {!ended && !(!multi && pr && prSized(pr)) && <HeadLink onClick={() => setChanges(true)} testid="view-changes" palette="View changes">Changes</HeadLink>}
          {(s.plan?.exists || ticket) && <HeadLink onClick={() => setReadPlan(true)} testid="read-plan" palette="Read the plan">Plan</HeadLink>}
          {line && (
            <BaseLineView line={line} busy={starting === 'update-base'}
              onAct={() => (line.action?.does === 'review' ? setBaseOpen(true) : void act('update-base'))} />
          )}
          <TicketChip ticket={ticketRef(s.ticket)} />
          <MachineLabel name={name} />
        </div>
        {line && <BaseNote line={line} onOpen={() => setBaseOpen(true)} />}
        {/* The furthest stage reached: changing the plan, another attempt or a re-check is work inside it. */}
        <Stepper steps={steps(BUILD_STAGES, stage, !ended && needsYou, ended, passedOver(s, BUILD_STAGES))} className="mt-1" />
      </header>

      {ended ? <CardEnd s={s} stale={stale} onChanged={refresh} toast={toast} /> : replanning && next.state !== 'running' ? (
        <ReplanBanner view={next} onAct={onAct} onReadPlan={() => setReadPlan(true)} compact={chat}
          busy={starting && [next.primary, next.secondary].some((a) => a && actKey(a) === starting) ? starting : null} />
      ) : (
        // Fix it with Flow beside a stop of Flow's own running (design.md section 13): its panel opens over the card.
        <FixHost kind="build" task={name}>
        <NextPanel view={shown} onAct={onAct} onNote={onNote} compact={chat} card={name} s={withoutEditsOf(s, onScreen)} toast={toast}
          busy={starting} start={start} onRetryStart={retryStart} onDismissStart={dismissStart}
          also={prNow ? { act: { kind: 'action', label: PR_NOW_LABEL, action: 'pr-now' }, title: prNow, testid: 'pr-now' } : null}
          flowLine={roundLine ? { text: roundLine, onOpen: () => setFlowLog(true) } : null}
          fix={next.fix ? <FixWithFlowButton task={name} fix={next.fix} says={next.says} onTryAgain={onAct} disabled={stale} /> : null}
          extra={failed && details ? <FailedReviews task={name} reviews={failed} /> : attemptLog ? <LogView task={name} log={attemptLog} testid="attempt-log" />
            : signingIn && next.state === 'stopped' ? (
            // Signed in: the step that was refused runs again by itself.
            <SignInAgain tool={signingIn} onDone={() => (setSigningIn(null), next.secondary?.kind === 'action' && go(next.secondary))} />
          ) : s.stack_setup?.left.length && s.phase !== 'finished' ? <SetupLeft left={s.stack_setup.left} />
            // Before opening the pull request or merging: a last Test everything again (shared/retest.ts).
            : retest && lastStep(next.primary) && s.test?.scenarios.length && !offersTests(next) ? <FullRetest retest={retest} /> : null} />
        </FixHost>
      )}

      <TabRow
        // The comments on the PR that need the person are answered on Decisions: counted there, as the Next panel says.
        // Decisions: its serious findings are the count its Reviews label says (shared/findings.ts buildDecisionsCount).
        tabs={TABS.filter((t) => visible.has(t.id)).map((t) => ({ ...t, testid: `tab-${t.id}`, count: ended ? 0 : (t.id === 'decisions' && commentsOpen(opened) == null ? commentsLeft : 0)
          + (t.id === 'decisions' ? buildDecisionsCount(s, left, runGate(s, 'build', 'findings').state === 'open',
            (record?.summary.open ?? 0) + choicesLeft + planReviewLeft + recordLeft.faults + recordLeft.conflicts, choicesLeft)
            : opened ? tabCount(opened, t.id, choicesLeft) : t.id === 'behaviour' ? left.behaviour : 0),
          // What is not read yet, quietly (design.md section 28).
          unread: t.id === 'behaviour' ? reading?.behaviours.unread.length : t.id === 'built' ? reading?.built.unread.length : 0 }))}
        current={tab}
        onPick={pick}
        // Change what’s built (design.md section 25), in sight from every tab once it is built; it steps aside while
        // its box is open, and while a chat's reply proposes it (that offer says what to change).
        extra={changing && !changeWhat && !proposing ? (
          <Button variant="ghost" size="sm" className="text-muted" onClick={() => openChange()} data-testid="change-what-open"
            title={CHANGE_TITLE}>{CHANGE_LABEL}</Button>
        ) : null}
        className={chat ? 'mb-0' : undefined}
      />
      {chat && <ChatStrip chats={chats} ended={ended} />}
      </AboveConversation>

      {chat && cardChat()}
      {/* ⌘K's Change the plan from any tab: the chat is where the plan changes. */}
      {!chat && !ended && canChangePlan(s) && (
        <button type="button" hidden data-palette="Change the plan" onClick={() => (pick('conversation'), void reopenPlan(name).then(refresh))} />
      )}
      {/* ⌘K's Change what’s built from every tab, the Chat's included, once it is built. */}
      {changing && <button type="button" hidden data-palette={CHANGE_LABEL} onClick={() => openChange()} />}
      {/* ⌘K's What Flow did, once Flow has done anything of its own here (the Next panel's line and ⋯ open it too). */}
      {flowTurns > 0 && <button type="button" hidden data-palette={FLOW_LOG} onClick={() => setFlowLog(true)} />}
      {/* ⌘K's Open the PR now from any tab, the chat's included, while it is offered. */}
      {prNow && !ended && <button type="button" hidden data-palette={PR_NOW_LABEL} onClick={() => act('pr-now')} />}
      {!chat && (
      // Highlight anything on these tabs and ask about it in line (design.md section 19).
      <InlineAsk task={name} kind="build" session={sess} at={{ view: 'card', name, tab }} place={TABS.find((t) => t.id === tab)?.label ?? 'Change'} passages={s.passages} threads={s.threads}
        change={!ended && engine.has('changeThis')}>
      {tab !== 'decisions' && changeBox}
      {/* One column under the tab bar; a view opened inside it (a behaviour's detail) takes all of it (ui/tab-view.tsx). */}
      <TabView>
      {tab === 'behaviour' && (
        <Behaviour task={name} kind="build" s={s} session={sess} proof={record ? {
          record, change: { s, kind: 'build' }, retest, built: canTest || built, setUp,
          // A finding a seen failure shows is decided on its Doesn't work row, as Decisions would (the same choices),
          // and each row says how many it waits on (shared/findings.ts Left).
          finding: (keys, heading) => <ClaimedFindings s={s} keys={keys} heading={heading} onDecide={decide} />,
          left,
          // While the plan is being changed, the old build's step waits with its other stops (shared/replan.ts).
          steps: ended || replanning ? null : { steps: step.steps, groups: step.groups, at: step.at, onMarked: refresh,
            onWalk: (st) => (pick('conversation'), setPending({ message: stepMessage(st), nonce: nonce++, send: false })),
            onRerun: retest ? (ids) => runTests(ids) : null }
        } : null} />
      )}
      {/* The plan review's findings while it asks for changes, each answered on its row (design.md section 24). */}
      {tab === 'decisions' && !ended && <PlanReviewRows s={s} toast={toast} onChanged={refresh} />}
      {tab === 'decisions' && record && (
        // The plan's open questions list first, with their answers, as the stop card above asks them.
        <Decisions task={name} record={record} threads={s.threads} onChoose={choose} change={{ s, kind: 'build' }}
          // While it plans, a question an earlier card already answered says so here, with Use this.
          answerOpen={(d, answers) => stopCodes.has('open_decisions') && d.id.startsWith('plan:') ? (
            <DecidedBeforeHint repos={recordRepos(s)} task={name} about={recordQuery(s)} question={d.title} options={d.options}
              onUse={(a, why) => void answerOpen(d, a, why).then((error) => error && toast(error))}>
              {answers}
            </DecidedBeforeHint>
          ) : answers}
          onConversation={(f) => {
            const c = f.conversation ?? ''
            if (/^thread[:-]/.test(c)) return
            setPicked({ tab: 'conversation', phase: key })
          }}
          onBehaviour={(id) => openView('behaviour', id)}
          onResendAnswer={(a) => sendAnswer(a.id, a.chosen, a.question)}
          onShow={retest ? showIt : null} proving={proving.ids}
          // A ledger of only screened entries is no finding to show (shared/ledger.ts).
          deciding={s.findings?.open?.length || s.findings?.decided?.some((f) => !f.decided?.made) || s.findings?.error || s.findings?.carried?.length || ledgerSummary(s.run?.loop?.ledger ?? []).rows.length
            ? <RunGate s={s} kind="build" tab="findings"><Findings s={s} onDecide={decide}
              // Make the fixes now, while others still need a decision and nothing else holds the card; on the list
              // only when the notice above offers no way to make them, so it shows once (shared/deciding.ts).
              onFixNow={!(s.running ?? []).length && !s.findings?.fixes_due && fixNowOnList(ended ? null : next)
                ? () => void fix(null) : undefined} /></RunGate> : undefined}
          // Record a decision, visible at the tab's foot (design.md section 25); Change what’s built, from beside the
          // tabs, opens here, over it.
          footer={
            <div className="flex flex-col gap-2" data-testid="decisions-foot">
              {changeWhat && changing && changeBox}
              <div className="flex flex-wrap items-start gap-1">
                <RecordDecision task={name} from="decisions" session={sess} onRecorded={refresh} visible />
              </div>
            </div>
          }
          session={sess} onRecorded={refresh} />
      )}
      {/* Earlier thinking where new thinking happens: what earlier changes decided about this, while it plans. Below
          what needs the person: it is reference, not the question. */}
      {tab === 'decisions' && s.phase === 'planning' && <FromRecord repos={recordRepos(s)} query={recordQuery(s)} task={name} className="mt-6" />}
      {tab === 'built' && <HowBuilt task={name} kind="build" s={s} session={sess} record={record} />}
      </TabView>
      </InlineAsk>
      )}
    </Page>
    {confirmStop && secondary && (
      <Confirm title={secondary.title} action="Stop" testid="confirm-stop"
        onCancel={() => setConfirmStop(false)}
        onConfirm={() => (setConfirmStop(false), void stopWork(name, null, toast))}>
        {secondary.body}
      </Confirm>
    )}
    {ending && summary && (
      <FinishDialog t={summary} mode={ending} onClose={() => setEnding(null)} onFinished={refresh} toast={toast}
        // Merged and cleaned up while they watched, the change leaves the board; anything else it says is a toast here.
        onMerged={onMerged ? () => onMerged(s.pr?.url ?? null) : undefined} />
    )}
    {baseOpen && base?.update && (
      <UpdateSheet view={base} sub={title} onClose={() => setBaseOpen(false)}
        onPush={() => baseAct('push')} onUndo={() => baseAct('undo')} onAccept={() => baseAct('accept')}
        onAgain={() => (setBaseOpen(false), void act('update-base'))}
        onFindings={() => (setBaseOpen(false), pick('decisions'))} />
    )}
    {planAsk && (
      <PlanUnapprovedAsk onCancel={() => setPlanAsk(null)}
        onAnyway={() => (setPlanAsk(null), void act(planAsk, { anyway: true }))}
        onApprove={() => (setPlanAsk(null), void act('approve'))} />
    )}
    {readPr && <PrSheet d={pr} repos={repos} multi={multi} sub={title} onClose={() => setReadPr(false)} />}
    {changes && <Changes task={name} own={repos.find((r) => r.primary)?.name} onClose={() => setChanges(false)} round={reviewerSince(pr?.reviews ?? [], s.pr?.head_sha)} />}
    {flowLog && (
      // What Flow did (design.md section 37): Flow's own turns in the discussion, the fixes it made and their check, to
      // read. Not a chat: no box.
      <Sheet title={FLOW_LOG} sub={title} onClose={() => setFlowLog(false)} testid="flow-log" wide>
        <div className="flex min-h-0 flex-1 flex-col">
          <Chat task={name} session="discuss" bare only={flowsOwnTurn} links={refs} onLink={chatLink}
            closed="Flow’s own work on this change: the fixes it made and how their check went. To talk about them, use a chat."
            empty="Flow hasn’t made any changes of its own here yet." />
        </div>
      </Sheet>
    )}
    {readPlan && (
      <Sheet title="The plan" sub={title} onClose={() => setReadPlan(false)} testid="plan-sheet" wide>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 [overflow-wrap:anywhere]">
          {ticket && <TicketCard ticket={ticket} full className="mb-6 bg-surface px-4 py-3" />}
          <PlanPanel s={s} onAnswer={answer} answerAbove={false}
            decisions={record?.decisions.length ?? 0} onDecisions={visible.has('decisions') ? () => (setReadPlan(false), pick('decisions')) : undefined} />
        </div>
      </Sheet>
    )}
    </BrowserSplit>
    </CardNames>
  )
}

/** flow's `next.why` speaks to the terminal; the app hides the command names and the engine's IDs. */
/**
 * A note in the Next panel opens where its item is settled: the cursor goes to that row once its tab has drawn it (the
 * tab scrolls to it and marks it as it opens; a tab already open only gets the cursor and the scroll).
 */
function cursorTo(id: string, tries = 20) {
  const el = document.querySelector<HTMLElement>(`[data-entity="${CSS.escape(id)}"]`)
  if (!el) return void (tries > 0 && setTimeout(() => cursorTo(id, tries - 1), 50))
  el.scrollIntoView({ block: 'center' })
  el.focus({ preventScroll: true })
}

/**
 * The scenarios Prove it is rerunning, until that test run ends: it may take a poll or two to show up, so the run is
 * seen first and only then waited out. A run that ends failed says why, plainly.
 */
function useProving(s: TaskStatus | undefined, toast: Toast) {
  // `ids` null: a whole pass. `behaviour`: the row whose Prove it started it (its row alone spins). `queued`: it waits
  // its turn in the card's queue (shared/retest.ts), and is this row's run once it starts.
  const [state, setState] = useState<{ ids: string[] | null; behaviour: string | null; seen: boolean; at: number; queued?: boolean } | null>(null)
  const testing = Boolean(s && runs(s).some((r) => r.command === 'test'))
  const failed = s?.stages?.find((x) => x.name === 'test' && x.status === 'failed')
  const waits = state?.queued ? (state.ids ? retestState(s, state.ids) : fullState(s)) : null
  useEffect(() => {
    if (!state) return
    if (state.queued) {
      // Still waiting; started (the run going on reruns it), it is this row's run; neither, it was cancelled.
      if (waits === 'queued') return
      if (waits === 'testing') return setState({ ...state, queued: false, seen: true, at: Date.now() })
      if (Date.now() - state.at > 5_000) return setState(null)
      const t = setTimeout(() => setState((x) => (x === state ? null : x)), 5_000)
      return () => clearTimeout(t)
    }
    if (testing && !state.seen) return setState({ ...state, seen: true })
    if (!testing && state.seen) {
      setState(null)
      if (failed?.error && (!failed.finished || Date.parse(failed.finished) >= state.at)) toast(proveError(failed.error))
      return
    }
    // Never seen: the run was refused or ended between polls.
    if (!state.seen) {
      const t = setTimeout(() => setState(null), Math.max(0, state.at + 20_000 - Date.now()))
      return () => clearTimeout(t)
    }
  }, [state, testing, failed, toast, waits])
  const live = state && !state.queued ? state : null
  return {
    // The scenarios being rerun, every one for a whole pass (Decisions' Show it reads them).
    ids: live ? live.ids ?? ['*', ...(s?.test?.scenarios ?? []).map((x) => x.id)] : [],
    local: live ? { ids: live.ids, behaviour: live.behaviour } : null,
    start: (ids: string[] | null, behaviour: string | null) => setState({ ids, behaviour, seen: false, at: Date.now() }),
    /** What Test again answered: started, the run is this one; waiting, it becomes this one once it starts. */
    settle: (o: RetestOutcome | null) => setState((x) => (!x ? x : o === 'started' ? x : o === 'queued' ? { ...x, queued: true, at: Date.now() } : null)),
    stop: () => setState(null)
  }
}
