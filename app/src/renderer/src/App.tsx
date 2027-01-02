// The app shell: a quiet sidebar (Build, Review, Chat; Machines and Settings at the foot) and the page. Navigation is plain state; there are no routes.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TabId } from '../../shared/logic'
import { withAsked } from '../../shared/stages'
import { whatNeedsYou } from '../../shared/needsyou'
import type { NoticePlace } from '../../shared/notice'
import { prefetchPicks } from './picks'
import { useAskedCards } from './intent'
import { hasFolder } from '../../shared/done'
import type { CardRequest, DoctorItem, MachineInfo, StreamLine, TaskSummary } from '../../shared/types'
import { chatOpen, type RepoChat } from '../../shared/chats'
import type { CardRepoRequest } from '../../shared/multi'
import { flow, READ_EACH_TIME, usePoll, useRepeat } from './api'
import { openFromChat } from './chat-open'
import { chatKey } from '../../shared/chat-files'
import { useBoardPush } from './push'
import { SAFETY_POLL_MS } from '../../shared/feed'
import { NewCard, NewCardProgress, prefillNewCard } from './components/NewCard'
import { NewReview } from './components/NewReview'
import { NewChat } from './components/NewChat'
import { Chats, type BuildOne } from './views/Chats'
import { repoKey } from '../../shared/chatchanges'
import { Palette } from './components/Palette'
import { TerminalPanel, togglePanel, TopTerminalButton, useOutsidePanel, usePanelShown } from './components/Terminal'
import { cardLabel, HOME_PANE, onCard, onMachine, otherMachines, outsideCards } from '../../shared/terminal'
import { FindBar } from './components/FindBar'
import { closeFind, findOnCard, openFind, useFind } from './find'
import type { CardSearchHit } from '../../shared/search'
import { Board, type BoardKind, type BoardOffline } from './views/Board'
import { Card, type CardNav } from './views/Card'
import { Machine, shownChecks } from './views/Machine'
import { ReviewCard, type ReviewShow } from './views/ReviewCard'
import { AskDock } from './components/AskDock'
import { askDock, useDocked } from './components/ask-dock'
import type { AskPlace } from '../../shared/askdock'
import { Settings, useSettingsEverywhere } from './views/Settings'
import { useSettingsHeld } from './settings-data'
import { laneRepos } from '../../shared/lanes'
import { setSettingsOpener } from './views/settings-open'
import { PendingMade, setNewCardOpener } from './views/newcard-open'
import { rememberMachines, setMachineOpener, useMachines, useMachinesFollowLink } from './components/Machines'
import { attention, cardEngine, localStatus, remoteStatus } from '../../shared/fleet'
import { SignInBanner } from './components/SignInAgain'
import { useUpdate } from './components/Update'
import { NoticeBar } from './components/NoticeBar'
import { InboxPreviewPage, useInbox } from './components/Inbox'
import type { InboxPr } from '../../shared/inbox'
import { publishInbox } from './components/address/mine'
import { Check, CircleAlert, GitPullRequest, Hammer, MessagesSquare, PanelLeft, RefreshCw, Search, Server, Settings as SettingsIcon, X } from 'lucide-react'
import { plainError } from '../../shared/errors'
import { appName, onlyStopped } from '../../shared/setup'
import { furthest } from '../../shared/progress'
import { runsNow, underWayCount } from '../../shared/running'
import type { ReactNode } from 'react'
import { Button } from './ui/button'
import { cn } from './ui/cn'
import { Column } from './ui/column'
import { useHidden } from './ui/stored'
import { Page, PageHeader, TopBarSlot } from './ui/page'
import { keys as keyLabel, mod, OS, otherMod, THIS_MACHINE, thisMachine } from './os'

type Nav =
  | { view: 'board'; kind: BoardKind }
  | ({ view: 'card' } & CardNav)
  /** `show`: a tab, or View changes (a minimized conversation's chip), also when the review is open already. */
  | { view: 'review'; name: string; show?: ReviewShow }
  /** The Machines page, or one machine's (`id`: "local" for this Mac). */
  | { view: 'machine'; id?: string }
  /** One setup for every machine (design.md section 34): Models and Review lanes. */
  | { view: 'settings' }
  /** A card being made: by New change, or by Build this from a chat (`run`). */
  | { view: 'new'; req: CardRequest; title: string; run?: (onLine: (l: StreamLine) => void) => Promise<{ ok: boolean; error?: string; task?: string }>
    /** Runs once the card exists (Start a new card: the change leaves the card it came from). */
    made?: (() => void) | null
    /** The chat it was started from: a start that makes no card goes back to it. */
    chat?: string }
  /** Chat (design.md section 37): the chats about a repository, one of them open. */
  | { view: 'chats'; id?: string | null }
  | { view: 'inbox'; pr: InboxPr }

/** Where the app opens, until someone goes elsewhere. */
const OPENS_ON: Nav = { view: 'board', kind: 'build' }

export function App() {
  const [nav, setNav] = useState<Nav>(OPENS_ON)
  // Catching up after the Mac woke (main/catchup.ts): a quiet line in the sidebar while it does.
  const [catchingUp, setCatchingUp] = useState(false)
  useEffect(() => flow().onCatchingUp(setCatchingUp), [])
  // New change opens with the repository used last and its base already there (picks.ts).
  useEffect(() => void prefetchPicks(), [])
  const [creating, setCreating] = useState<BoardKind | 'chat' | null>(null)
  // What Start a new card does once the card New change starts exists (newcard-open.ts).
  const pendingMade = useMemo(() => new PendingMade(), [])
  // The waiting PR New review opens on, from the empty Review board.
  const [reviewPr, setReviewPr] = useState<string | undefined>()
  const [machine, setMachine] = useState<MachineInfo>()
  // Every machine (design.md section 13): the Machines page, a card's head says where it runs and opens that machine.
  const [machines] = useMachines()
  useMachinesFollowLink()
  // The boards are pushed (design.md section 46): a `board` line reads the cards again at once. While this Mac's feed
  // is healthy and the boards show no other machine, their poll is only a safety net; otherwise it goes on as before.
  const boardNow = useRef<() => void>(() => {})
  const boardFed = useBoardPush(() => boardNow.current())
  const boardPushed = boardFed && machines !== undefined && !machines.some((m) => !m.this)
  const [listed, refreshTasks, tasksError, tasksNow] = usePoll(() => flow().tasks(), boardPushed ? SAFETY_POLL_MS : 2000, [machine?.source])
  boardNow.current = tasksNow
  // Each card as Flow last said, with the work its own clicks asked for since (design.md "Clicks answer at once"): the
  // tiles and the sidebar's counts move with the click, in the same frame as the card's page.
  const asking = useAskedCards()
  const tasks = useMemo(() => listed?.map((t) => withAsked(t, asking.get(t.name))), [listed, asking])
  // Chat (design.md section 37): the chats about a repository, asked often while the page is open and now and then
  // otherwise (the sidebar, ⌘K). Null from a Flow without Chat: it is not offered.
  const onChats = nav.view === 'chats'
  const [chatList, refreshChats] = usePoll(() => flow().repoChats.list(), onChats ? 2500 : 20_000, [machine?.source, onChats])
  // A chat just started shows before the list has it.
  const [madeChat, setMadeChat] = useState<RepoChat | null>(null)
  const repoChats = chatList === null ? null : chatList && madeChat && !chatList.some((c) => c.id === madeChat.id) ? [madeChat, ...chatList] : chatList
  const chatsOffered = Array.isArray(repoChats)
  const [toastText, setToastText] = useState<{ text: string; tone: 'error' | 'info'; action?: { label: string; run: () => void } } | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [topBar, setTopBar] = useState<HTMLElement | null>(null)
  useEffect(() => rememberMachines(tasks), [tasks])
  useEffect(() => {
    setMachineOpener((id) => setNav({ view: 'machine', id }))
    setSettingsOpener(() => setNav({ view: 'settings' }))
    // Start a new card from a change of direction (design.md section 25): New change, its box holding those words. The
    // change leaves this card (`made`) only once the new card exists; New change closed without starting keeps it here.
    setNewCardOpener((text, made) => (pendingMade.set(made), prefillNewCard(text), setReviewPr(undefined), setCreating('build')))
    return () => (setMachineOpener(null), setSettingsOpener(null), setNewCardOpener(null))
  }, [])

  const [setupDone, setSetupDone] = useState(true)
  // Setup runs from the app (not for demo data, nor with FLOW_APP_SETUP=0): This Mac is then the setup checklist until done.
  const [setupAuto, setSetupAuto] = useState(false)
  // This build was replaced on disk while it runs (a new package): offer the restart into the new one.
  const [updated, setUpdated] = useState(false)
  useEffect(() => {
    flow().updated.state().then(setUpdated, () => {})
    return flow().updated.on(setUpdated)
  }, [])

  // A newer version downloaded from GitHub Releases (main/autoupdate.ts): the same bar offers Restart into it.
  const update = useUpdate()

  // Containers installed but stopped (Docker not running at launch): this Mac is set up; the boards show with a line
  // that starts them, never "This Mac isn't set up yet" (2026-12-14).
  const [stoppedApp, setStoppedApp] = useState<'OrbStack' | 'Docker' | null>(null)
  // This Mac's doctor as setup last read it (each board visit), for the banner of sign-ins that end (SignInAgain.tsx).
  const [setupDoctor, setSetupDoctor] = useState<DoctorItem[] | null>(null)
  // `fresh`: the Mac checked now (a board visit), not doctor's answer from the last half minute (main/doctor.ts).
  const checkSetup = useCallback(async (fresh = false) => {
    const s = await flow().setup.state(fresh)
    setSetupDoctor(s.probe.doctor)
    const stopped = onlyStopped(s)
    setSetupDone(s.done || Boolean(stopped))
    setStoppedApp(stopped)
    return { s, stopped }
  }, [])
  useEffect(() => {
    flow().machine().then(setMachine).catch(() => {})
    // The app opens on setup while something flow needs is missing (not when demo data was chosen on purpose). The check
    // takes a few seconds: someone who went somewhere meanwhile stays there.
    void (async () => {
      if (!(await flow().setup.auto())) return
      setSetupAuto(true)
      const { s, stopped } = await checkSetup()
      if (!s.done && !stopped) setNav((n) => (n === OPENS_ON ? { view: 'machine', id: 'local' } : n))
    })().catch(() => {})
  }, [checkSetup])
  // Asked again, not kept from launch: on each visit to a board (checked then), and every 8 s while something is
  // missing or stopped, so a Docker started anywhere (or a step done on This Mac) shows soon.
  const onBoard = nav.view === 'board'
  const settled = setupDone && !stoppedApp
  useEffect(() => {
    if (setupAuto && onBoard) void checkSetup(true).catch(() => {})
  }, [setupAuto, onBoard, checkSetup])
  // Settled, it is asked again every few minutes, so a sign-in that ends shows its banner without leaving the board.
  // Never two at once (useRepeat); between visits the main process answers from doctor's last half minute.
  useRepeat(() => checkSetup(), settled ? 5 * 60_000 : 8000, [checkSetup], { on: setupAuto && onBoard, immediate: false })
  const [starting, setStarting] = useState<string | null>(null)
  const startContainers = async () => {
    setStarting('Starting…')
    const r = await flow().setup.run('containers', {}, () => {}).catch((e) => ({ ok: false, error: String(e?.message ?? e) }))
    setStarting(null)
    if (!r.ok) toast(`Couldn't start ${appName(stoppedApp ?? 'Docker')}: ${r.error ?? 'it did not start'}`)
    await checkSetup().catch(() => {})
  }

  // A toast is one sentence: an error stays until dismissed; a note goes by itself.
  const toast = useCallback((t: string, tone: 'error' | 'info' = 'error', action?: { label: string; run: () => void }) => {
    setToastText({ text: tone === 'error' ? plainError(t) : t, tone, action })
    clearTimeout(toastTimer.current)
    // A note with a link stays long enough to reach it.
    if (tone === 'info') toastTimer.current = setTimeout(() => setToastText(null), action ? 8000 : 4000)
  }, [])

  // The board's connection: a failing poll first says it is reconnecting (the main process starts flow home again);
  // when it keeps failing, that Flow stopped, with Retry.
  const [downSince, setDownSince] = useState<number | null>(null)
  const [now, setNow] = useState(0)
  useEffect(() => {
    if (!tasksError) return setDownSince(null)
    setDownSince((d) => d ?? Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [tasksError])
  const offline: BoardOffline = machine?.source === 'none' ? { state: 'stopped', why: machine.note ?? null }
    : downSince ? { state: now - downSince > 8000 ? 'stopped' : 'reconnecting', why: tasksError } : null
  const retry = async () => {
    setDownSince(Date.now())
    setMachine(await flow().reconnect().catch(() => machine))
    refreshTasks()
  }

  // Every PR on GitHub waiting on your review (design.md section 6), read by this Mac's Flow: shown once, however many
  // machines the boards merge.
  const inbox = useInbox(setupDone && machine?.source !== 'none')
  // Every linked machine on This Mac's Models and Review lanes, without opening Settings (design.md section 34).
  useSettingsEverywhere(setupDone && Boolean(machine) && machine?.source !== 'none' && machine?.source !== 'fixtures')
  // This Mac's Settings, read once Flow answers and held for the session: Settings shows them at once on every open.
  const laneRepoList = useMemo(() => laneRepos(tasks ?? []), [tasks])
  useSettingsHeld(setupDone && Boolean(machine) && machine?.source !== 'none', laneRepoList)
  // The same inbox says which of your own PRs have reviewers waiting on you (design.md section 21): a card reads it.
  useEffect(() => publishInbox(inbox.inbox, inbox.refresh), [inbox.inbox, inbox.refresh])
  // The cards with work under way, for the sidebar's working mark, counted as their tiles say Running (shared/running.ts
  // underWay); the Dock's bar is the furthest along of the progress of those that run now (runsNow).
  const working = (kind: BoardKind) => underWayCount(tasks, kind)
  useEffect(() => {
    const show = () => flow().dockProgress(furthest((tasks ?? []).filter(runsNow).map((t) => t.working)))
    show()
    const t = setInterval(show, 10_000)
    return () => clearInterval(t)
  }, [tasks])
  // Each board counts the cards that need you, and Review the PRs waiting for you too: the one computation behind the
  // app icon's number and the notifications as well (shared/needsyou.ts).
  const needs = useMemo(() => whatNeedsYou(tasks, inbox.inbox), [tasks, inbox.inbox])
  // Setup not finished: the boards say so instead of showing anything that looks like work.
  const notSetUp = !setupDone
  const section: BoardKind | 'machine' | 'settings' | 'chat' =
    nav.view === 'chats' ? 'chat' : nav.view === 'settings' ? 'settings' : nav.view === 'machine' ? 'machine' : nav.view === 'review' || nav.view === 'inbox' || (nav.view === 'board' && nav.kind === 'review') ? 'review' : 'build'
  // Build this (design.md section 37): the card is made as New change makes it, from the chat, and opens in Build.
  const buildFromChat = (chat: RepoChat, one: BuildOne) => {
    const repos: CardRepoRequest[] = chat.repos.filter((r) => !one.repos.length || one.repos.includes(repoKey(r))).map((r) => (r.repo ? { repo: r.repo } : { github: r.github ?? r.name }))
    const req: CardRequest = { ...(repos.length > 1 ? { repos } : repos[0] ?? {}), ...(one.base ? { base: one.base } : {}), description: one.notes || one.title }
    setNav({ view: 'new', req, title: one.title, run: one.run, chat: chat.id })
  }
  const open = (t: TaskSummary, tab?: TabId) => setNav(t.kind === 'review' ? { view: 'review', name: t.name } : { view: 'card', name: t.name, ...(tab ? { tab } : {}) })
  // A minimized conversation's chip (design.md section 19): its page and tab, where its Ask host takes it.
  const goTo = useCallback((p: AskPlace, told = false) => setNav(p.view === 'machine' ? { view: 'machine', ...(p.name ? { id: p.name } : {}) }
    : p.view === 'review' ? { view: 'review', name: p.name, show: p.part === 'changes' ? { changes: true } : p.part ? {} : { tab: p.tab } }
    : { view: 'card', name: p.name, ...(p.tab && !p.part ? { tab: p.tab } : {}), told }), [])
  // Somewhere else meanwhile: a conversation that waited for its page opens nowhere.
  useEffect(() => askDock.left(nav.view === 'card' || nav.view === 'review' ? { view: nav.view, name: nav.name }
    : nav.view === 'machine' ? { view: 'machine', name: nav.id ?? null } : null), [nav])
  // The dock of minimized conversations sits under the page, which makes room for it; the toast goes above it.
  const docked = useDocked().length > 0
  // Merged and cleaned up: the change leaves the board, which it goes back to, and the toast keeps the way to its PR.
  // Deleted from its ⋯: back to its board, which no longer has it (a review's PR is in the inbox again).
  const deleted = (kind: BoardKind) => () => {
    setNav({ view: 'board', kind })
    refreshTasks()
    if (kind === 'review') inbox.refresh()
  }
  const merged = (kind: BoardKind) => (pr: string | null) => {
    setNav({ view: 'board', kind })
    refreshTasks()
    toast('Merged and cleaned up', 'info', pr ? { label: 'Open the pull request', run: () => void flow().openGithub(pr) } : undefined)
  }

  // How many machines need the person (not set up, not reachable, something to fix): red when one has something to
  // fix. Only a required check counts for this Mac: an optional one is for its own page.
  const needsLook = attention([
    ...(machine ? [localStatus(shownChecks(machine), setupDone, machines?.find((m) => m.this))] : []),
    ...(machines ?? []).filter((m) => !m.this).map(remoteStatus)
  ])

  // The sidebar can be hidden for more room (⌘\, as in other Mac apps that have one); a card that needs the person
  // still shows, as an amber dot on the button that brings it back. Kept across restarts, as its width is.
  const [sidebarHidden, toggleSidebar] = useHidden('flow.sidebar.hidden')
  const sidebarNeeds = needs.total
  // What this window shows, for the main process: what is in front of the person is not told (design.md "Notifications").
  const chatHere = nav.view === 'chats' ? chatOpen(repoChats, nav.id)?.id ?? null : null
  useEffect(() => flow().notices.inFront(nav.view === 'card' || nav.view === 'review' ? { at: 'card', name: nav.name }
    : nav.view === 'inbox' ? { at: 'pr', key: nav.pr.key } : nav.view === 'chats' ? { at: 'chat', id: chatHere }
    : nav.view === 'board' ? { at: 'board', kind: nav.kind } : { at: 'other' }), [nav, chatHere])
  // A click on a notification: the card (on to where its Next panel's button goes, while it still needs them), the PR,
  // the chat or the board it is about, and for a reply the very conversation it is in: a thread where it was asked,
  // opened as from its chip on the dock, or left as it is when it is open already. A window made for it asks as it opens.
  const [prWanted, setPrWanted] = useState<string | null>(null)
  useEffect(() => {
    const go = (p: NoticePlace) => {
      setPalette(false)
      if (p.at === 'board' || p.at === 'pr') setNav({ view: 'board', kind: p.at === 'pr' ? 'review' : p.kind })
      if (p.at === 'pr') setPrWanted(p.key)
      if (p.at === 'chat') {
        setNav({ view: 'chats', id: p.id })
        const chat = chatKey(p.id, 'repo')
        if (chat && p.file) openFromChat(chat, { kind: 'file', chat, path: p.file, seen: READ_EACH_TIME })
      }
      if (p.at === 'card') setNav(p.kind === 'review' ? { view: 'review', name: p.name, show: p.go ? { next: true } : {} } : { view: 'card', name: p.name, ...(p.go ? { next: true } : p.tab ? { tab: p.tab, told: true } : {}) })
      if (p.at !== 'reply') return
      if (!p.asked) return setNav(p.kind === 'review' ? { view: 'review', name: p.name, show: { tab: 'conversation', chat: p.session } } : { view: 'card', name: p.name, tab: 'conversation', chat: p.session, told: true })
      if (askDock.showing(p.asked.ask.key)) return
      askDock.show(p.asked)
      goTo(p.asked.place, true)
    }
    const take = () => void flow().notices.place().then((p) => p && go(p), () => {})
    take()
    return flow().notices.onPlace(take)
  }, [])
  // The PR's preview once this window's inbox has it (a hidden one is behind, a new one has none yet), or its card when
  // it has one by now; not there after a moment, or the person went elsewhere: the board stays.
  useEffect(() => {
    if (!prWanted) return
    const t = setTimeout(() => setPrWanted(null), 10_000)
    return () => clearTimeout(t)
  }, [prWanted])
  useEffect(() => {
    if (!prWanted || nav.view !== 'board') return
    const pr = inbox.inbox?.prs.find((x) => x.key === prWanted)
    if (!pr) return
    setPrWanted(null)
    setNav(pr.card ? { view: 'review', name: pr.card } : { view: 'inbox', pr })
  }, [prWanted, inbox.inbox, nav])

  // ⌘K go to anything, ⌘N a new change (or review), ⌘1 / ⌘2 the boards, ⌘, Settings (as in any Mac app).
  // Opened by ⌘K and by the sidebar's Search (or its icon in the top bar while the sidebar is hidden), alike.
  const [palette, setPalette] = useState(false)
  const openPalette = useCallback(() => setPalette(true), [])
  const closePalette = useCallback(() => setPalette(false), [])
  const keys = useRef({ nav, creating, chats: chatsOffered, palette })
  keys.current = { nav, creating, chats: chatsOffered, palette }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!mod(e) || e.altKey || otherMod(e) || keys.current.creating) return
      const n = keys.current.nav
      if (['n', '1', '2', '3', ',', '\\', 'f'].includes(e.key)) setPalette(false)
      if (e.key === '\\') {
        e.preventDefault()
        toggleSidebar()
      } else if (e.key === 'f' && !e.shiftKey) {
        // ⌘F (design.md section 44): on a card, the whole card; anywhere else, the page.
        e.preventDefault()
        openFind()
      } else if (e.key === 'k') {
        e.preventDefault()
        if (keys.current.palette) closePalette()
        else openPalette()
      } else if (e.key === 'n') {
        e.preventDefault()
        setReviewPr(undefined)
        setCreating(n.view === 'chats' ? 'chat' : n.view === 'review' || n.view === 'inbox' || (n.view === 'board' && n.kind === 'review') ? 'review' : 'build')
      } else if (e.key === '1' || e.key === '2') {
        e.preventDefault()
        setNav({ view: 'board', kind: e.key === '1' ? 'build' : 'review' })
      } else if (e.key === '3' && keys.current.chats) {
        e.preventDefault()
        setNav({ view: 'chats' })
      } else if (e.key === ',') {
        e.preventDefault()
        setNav({ view: 'settings' })
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [toggleSidebar, openPalette, closePalette])
  // The same shortcuts, and the pane's ⌘T and ⌘B, while the page in the pane has the keyboard: main hands them over
  // (shared/shortcuts.ts) and they are pressed here, so every listener above and in the cards gets them as usual.
  useEffect(() => flow().app.onShortcut?.((k) =>
    void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, metaKey: OS === 'mac', ctrlKey: OS !== 'mac', bubbles: true, cancelable: true }))), [])
  // Terminals (design.md, "Terminals"): one panel at the foot of the page, the card's own on a card and the one of the
  // terminals outside cards on every other page; the page's terminal button, Ctrl+` (on a Mac too, as in other
  // developer tools) and ⌘K all show and hide that one. Hiding ends nothing. A finished card whose folder is gone has no
  // terminals of its own any more, so its page is like any other here.
  const cardHere = nav.view === 'card' || nav.view === 'review' ? nav.name : null
  const cardTask = cardHere ? (tasks ?? []).find((t) => t.name === cardHere) : undefined
  const termCard = cardHere && !(cardTask && !hasFolder(cardTask)) ? cardHere : null
  const termPane = termCard ?? HOME_PANE
  // Another machine's page: a terminal there is one on that machine (its home folder), as a chat's is in its repository.
  const termMachines = useMemo(() => otherMachines(machines), [machines])
  const machineHere = nav.view === 'machine' ? termMachines.find((m) => m.id === nav.id) : undefined
  const termHere = termCard ? onCard(termCard) : machineHere ? onMachine(machineHere) : outsideCards(nav.view === 'chats' ? chatOpen(repoChats, nav.id) : null)
  const termShown = usePanelShown(termPane)
  const outside = useOutsidePanel(termHere)
  const toggleTerminals = useRef(() => {})
  toggleTerminals.current = () => togglePanel(termPane, termHere)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.type !== 'keydown' || !e.ctrlKey || e.metaKey || e.altKey || e.code !== 'Backquote') return
      e.preventDefault()
      toggleTerminals.current()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  // ⌘F's bar (design.md section 44), over the page's top right. Another page closes it, unless ⌘K opened that card
  // at a match.
  const find = useFind()
  const navKey = nav.view === 'card' || nav.view === 'review' ? `${nav.view}:${nav.name}` : nav.view === 'board' ? `board:${nav.kind}` : nav.view
  const navWas = useRef(navKey)
  useEffect(() => {
    if (navWas.current === navKey) return
    navWas.current = navKey
    if (find.open && !find.want) closeFind()
  }, [navKey, find.open, find.want])
  // Search inside the cards (⌘K's "In cards") where this Mac's Flow has it (shared/fleet.ts NEEDS_API).
  const searchCards = cardEngine(null, machines).has('searchCards')
  const openAt = (h: CardSearchHit, query: string) => {
    const t = (tasks ?? []).find((x) => x.name === h.card)
    if (!t) return
    open(t)
    findOnCard({ task: h.card, query, place: h.place })
  }

  return (
    <div className="shell flex h-full">
      {!sidebarHidden && (
      <Column id="sidebar" label="Resize the sidebar" className="sidebar flex flex-col border-r border-border bg-sidebar px-2 pb-2 [-webkit-app-region:drag]" data-testid="sidebar">
        {/* The traffic lights sit in this strip (hiddenInset); the toggle that hides the sidebar at its end. */}
        <div className="flex h-10 flex-none items-center justify-end">
          <SidebarToggle hidden={false} onClick={toggleSidebar} />
        </div>
        <div className="pt-2 [-webkit-app-region:no-drag]">
          <SearchTrigger onClick={openPalette} />
        </div>
        <nav className="flex flex-col gap-px pt-2 [-webkit-app-region:no-drag]">
          <NavRow icon={<Hammer />} label="Build" active={section === 'build'} count={needs.build} onClick={() => setNav({ view: 'board', kind: 'build' })} testid="nav-build"
            trail={<WorkingMark n={working('build')} />} />
          <NavRow icon={<GitPullRequest />} label="Review" active={section === 'review'} count={needs.review} onClick={() => setNav({ view: 'board', kind: 'review' })} testid="nav-review"
            trail={<WorkingMark n={working('review')} />} />
          {/* After the boards, so ⌘1 ⌘2 ⌘3 read top to bottom: talk an idea through here, then it becomes a change in Build. */}
          {chatsOffered && (
            <NavRow icon={<MessagesSquare />} label="Chat" active={section === 'chat'} onClick={() => setNav({ view: 'chats' })} testid="nav-chat"
              trail={<WorkingMark n={(repoChats ?? []).filter((c) => c.running).length} what="chat" />} />
          )}
        </nav>
        <div className="flex-1" />
        {/* After the Mac wakes, the cards sit as they were until every machine has been asked: said, quietly. */}
        {catchingUp && (
          <div className="flex items-center gap-1.5 px-2 pb-2 text-[11px] text-muted [-webkit-app-region:no-drag]" role="status" data-testid="catching-up">
            <span aria-hidden className="size-1.5 flex-none animate-pulse rounded-full bg-running" />Catching up after sleep…
          </div>
        )}
        {machine?.source === 'fixtures' && (
          <div className="px-2 pb-2 text-[11px] text-muted [-webkit-app-region:no-drag]" data-testid="source-note">Demo data. Nothing here runs.</div>
        )}
        <div className="flex flex-col gap-px [-webkit-app-region:no-drag]">
          <NavRow icon={<Server />} label="Machines" active={section === 'machine'} onClick={() => setNav({ view: 'machine' })} testid="nav-machine"
            trail={needsLook && (
              <span className="flex flex-none items-center gap-1 text-[11px] text-muted tabular-nums" data-testid="machine-attention"
                title={`${needsLook.count} machine${needsLook.count === 1 ? ' needs' : 's need'} a look`}>
                <span className={`size-1.5 rounded-full ${needsLook.tone === 'failed' ? 'bg-failed' : 'bg-needs'}`} data-testid="machine-dot" aria-hidden />
                {needsLook.count}
              </span>
            )} />
          <NavRow icon={<SettingsIcon />} label="Settings" active={section === 'settings'} onClick={() => setNav({ view: 'settings' })} testid="nav-settings" />
        </div>
      </Column>
      )}
      <main className="main relative flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
        <div className={cn('flex h-10 flex-none items-center border-b border-border [-webkit-app-region:drag]', sidebarHidden && (OS === 'mac' ? 'pl-[78px]' : 'pl-2'))}>
          {/* Hidden, the sidebar comes back from the top bar's start, past the traffic lights on a Mac. */}
          {sidebarHidden && <SidebarToggle hidden needs={sidebarNeeds} onClick={toggleSidebar} />}
          {sidebarHidden && <SearchTrigger compact onClick={openPalette} />}
          <div className={cn('flex h-full min-w-0 flex-1 items-center gap-2 pl-4', termCard ? 'pr-4' : 'pr-1.5')} ref={setTopBar} data-testid="top-bar" />
          {/* On every page that isn't a card, at the bar's very end, after the page's own actions: always the same spot,
              whatever the page has there, and there before the page has loaded. A card has its own beside Try it. */}
          {!termCard && <div className="flex flex-none items-center pr-4 [-webkit-app-region:no-drag]"><TopTerminalButton here={termHere} /></div>}
        </div>
        {updated || update?.phase === 'ready' ? (
          <div className="flex flex-none items-center gap-3 border-b border-border px-4 py-1.5 text-[12px]" role="status" data-testid="update-bar">
            <RefreshCw className="size-3.5 text-muted" />
            <span className="flex-1">{updated ? 'Flow was updated. Restart to use the new version.' : 'A new version of Flow is ready.'}</span>
            <Button variant="default" size="sm" onClick={() => void (updated ? flow().updated.restart() : flow().update.restart())}
              data-testid="update-restart">Restart</Button>
          </div>
        ) : (
          // There before the bar is, so its words are announced as it comes and as they change.
          <div className="flex-none" role="status"><NoticeBar /></div>
        )}
        <TopBarSlot.Provider value={topBar}>
        <div className="relative flex min-h-0 flex-1 flex-col">
        {find.open && (
          <div className="pointer-events-none absolute inset-x-0 top-2 z-40 flex justify-end px-4">
            <FindBar card={cardHere} />
          </div>
        )}
        <div className="content relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto" data-find-root>
          {nav.view === 'board' && notSetUp && (
            <Page narrow>
              <PageHeader title={nav.kind === 'build' ? 'Build' : 'Review'} />
              <div className="flex flex-col items-start gap-3 rounded-lg border border-border bg-surface p-4" data-testid="board-not-set-up">
                <div className="text-[13px] font-medium">{THIS_MACHINE} isn't set up yet</div>
                <Button variant="default" onClick={() => setNav({ view: 'machine', id: 'local' })}>Set up {thisMachine}</Button>
              </div>
            </Page>
          )}
          {nav.view === 'board' && !notSetUp && stoppedApp && (
            <div className="flex items-center gap-3 px-6 pt-4" data-testid="containers-stopped">
              <div className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg border border-border bg-surface px-4 py-2.5 text-[13px]">
                <span className="size-1.5 flex-none rounded-full bg-needs" aria-hidden />
                <span className="min-w-0 flex-1">{appName(stoppedApp)} isn't running, so changes can't run their app or tests until it is.</span>
                <Button variant="outline" size="sm" loading={Boolean(starting)} onClick={() => void startContainers()} data-testid="start-containers">
                  Start {appName(stoppedApp)}
                </Button>
              </div>
            </div>
          )}
          {nav.view === 'board' && !notSetUp && (
            <SignInBanner thisMac={setupDoctor ?? machine?.doctor} here={setupAuto} onMachines={() => setNav({ view: 'machine' })}
              onSignedIn={() => void checkSetup().catch(() => {})} />
          )}
          {nav.view === 'board' && !notSetUp && (
            <Board key={nav.kind} kind={nav.kind} tasks={tasks} offline={offline} onRetry={() => void retry()}
              onOpen={open} onNew={(pr) => (setReviewPr(pr), setCreating(nav.kind))}
              inbox={nav.kind === 'review' ? inbox : undefined} reviewers={nav.kind === 'build' ? inbox.inbox : undefined} onPreview={(pr) => setNav({ view: 'inbox', pr })} />
          )}
          {nav.view === 'inbox' && (
            <InboxPreviewPage key={nav.pr.key} pr={inbox.inbox?.prs.find((p) => p.key === nav.pr.key) ?? nav.pr}
              onBack={() => setNav({ view: 'board', kind: 'review' })}
              onStarted={() => (inbox.refresh(), setNav({ view: 'board', kind: 'review' }))}
              onOpenCard={(name) => (refreshTasks(), setNav({ view: 'review', name }))}
              onHidden={() => {
                inbox.refresh()
                setNav({ view: 'board', kind: 'review' })
                toast('Hidden. It comes back if your review is asked again.', 'info')
              }} />
          )}
          {nav.view === 'card' && <Card key={nav.name} nav={nav} onBack={() => setNav({ view: 'board', kind: 'build' })} onMerged={merged('build')} onDeleted={deleted('build')} toast={toast} />}
          {nav.view === 'review' && <ReviewCard key={nav.name} name={nav.name} show={nav.show} onBack={() => setNav({ view: 'board', kind: 'review' })} onDeleted={deleted('review')} toast={toast} />}
          {nav.view === 'machine' && (
            <Machine key={nav.id ?? 'list'} id={nav.id} info={machine} setup={setupAuto} setupDone={setupDone} onChange={setMachine} tasks={tasks}
              onOpenMachine={(id) => setNav({ view: 'machine', ...(id ? { id } : {}) })} onOpenCard={(t) => open(t)}
              onSetupDone={async () => {
                setSetupDone(true)
                setMachine(await flow().reconnect())
                refreshTasks()
                setNav({ view: 'board', kind: 'build' })
              }}
            />
          )}
          {nav.view === 'settings' && <Settings tasks={tasks} />}
          {nav.view === 'chats' && (
            <Chats chats={repoChats ?? undefined} refresh={refreshChats} openId={nav.id ?? null} toast={toast}
              onOpen={(id) => setNav({ view: 'chats', id })}
              onNew={() => setCreating('chat')}
              onOpenCard={(name) => setNav({ view: 'card', name, tab: 'conversation' })}
              onBuild={buildFromChat} />
          )}
          {nav.view === 'new' && (
            <NewCardProgress
              req={nav.req}
              title={nav.title}
              run={nav.run}
              onMade={nav.made ?? undefined}
              onReady={(name) => (refreshTasks(), nav.run && refreshChats(), setNav({ view: 'card', name, tab: 'conversation' }))}
              // A start from a chat that made no card: back in the chat, where its row says why and offers Try again.
              onFailed={nav.chat ? () => (refreshChats(), setNav({ view: 'chats', id: nav.chat })) : undefined}
              onBack={() => setNav({ view: 'board', kind: 'build' })}
            />
          )}
        </div>
        </div>
        </TopBarSlot.Provider>
        {/* The page's terminals dock at its foot, below a card's page and its browser pane (Terminal.tsx). */}
        {termShown && <TerminalPanel key={termPane} pane={termPane} here={termHere} machines={termMachines} toast={toast} />}
        {/* The conversations minimized on any page, along the window's foot: the page above makes room (AskDock.tsx). */}
        <AskDock cards={tasks} machines={machines} onGo={goTo}
          here={nav.view === 'card' || nav.view === 'review' ? { view: nav.view, name: nav.name } : nav.view === 'machine' ? { view: 'machine', name: nav.id ?? null } : null} />
        {toastText?.text.trim() && (
          <div className={cn('toast absolute right-4 z-30 flex w-[360px] max-w-[calc(100%-32px)] items-start gap-2.5 rounded-lg border border-border-strong bg-surface-raised py-2.5 pr-2 pl-3 text-[13px] leading-snug text-text shadow-[var(--shadow-raised)]',
            docked ? 'bottom-15' : 'bottom-4')}
            role={toastText.tone === 'error' ? 'alert' : 'status'} data-testid="toast" data-tone={toastText.tone}>
            {toastText.tone === 'error' ? <CircleAlert className="mt-px size-4 flex-none text-failed" aria-hidden /> : <Check className="mt-px size-4 flex-none text-ready" aria-hidden />}
            <span className="min-w-0 flex-1">
              {toastText.text}
              {toastText.action && (
                <>
                  <span className="text-faint"> · </span>
                  <button type="button" onClick={() => (toastText.action!.run(), setToastText(null))} data-testid="toast-action"
                    className="cursor-pointer rounded-sm font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
                    {toastText.action.label}
                  </button>
                </>
              )}
            </span>
            <button type="button" aria-label="Dismiss" onClick={() => setToastText(null)}
              className="-my-0.5 inline-flex size-5 flex-none cursor-pointer items-center justify-center rounded text-faint hover:bg-hover hover:text-text [&_svg]:size-3.5">
              <X />
            </button>
          </div>
        )}
      </main>
      {palette && (
        <Palette tasks={tasks} chats={repoChats} onClose={closePalette} onOpen={open} onOpenChat={(id) => setNav({ view: 'chats', id })}
          onOpenAt={searchCards ? openAt : undefined}
          sidebar={{ hidden: sidebarHidden, toggle: toggleSidebar }}
          // The page's terminal button, listed once, in its own words.
          terminal={{ label: termCard ? cardLabel(termShown, nav.view === 'review' ? 'review' : 'build') : outside.label, run: () => toggleTerminals.current() }}
          onGo={(to) => {
            if (to === 'new-card' || to === 'new-review') return (setReviewPr(undefined), setCreating(to === 'new-card' ? 'build' : 'review'))
            if (to === 'new-chat') return setCreating('chat')
            setNav(to === 'build' || to === 'review' ? { view: 'board', kind: to } : to === 'chat' ? { view: 'chats' } : to === 'settings' ? { view: 'settings' } : { view: 'machine' })
          }} />
      )}
      {creating === 'build' && (
        <NewCard
          onClose={() => (pendingMade.set(null), setCreating(null))}
          onStart={(req, title) => {
            setCreating(null)
            setNav({ view: 'new', req, title, made: pendingMade.take() })
          }}
        />
      )}
      {creating === 'chat' && (
        <NewChat onClose={() => setCreating(null)}
          onStarted={(c) => {
            setCreating(null)
            setMadeChat(c)
            refreshChats()
            setNav({ view: 'chats', id: c.id })
          }} />
      )}
      {creating === 'review' && (
        <NewReview initial={reviewPr}
          onClose={() => setCreating(null)}
          onSignIn={() => {
            setCreating(null)
            setNav({ view: 'machine', id: 'local' })
          }}
          onStarted={(name) => {
            setCreating(null)
            refreshTasks()
            setNav({ view: 'review', name })
          }}
          onPlaced={() => {
            setCreating(null)
            inbox.refresh()
            setNav({ view: 'board', kind: 'review' })
          }}
        />
      )}
    </div>
  )
}

/**
 * Hides the sidebar (in its top strip) or shows it again (at the top bar's start). Hidden, an amber dot says a card or
 * review needs the person, so nothing waiting is hidden with it.
 */
function SidebarToggle({ hidden, needs = 0, onClick }: { hidden: boolean; needs?: number; onClick: () => void }) {
  const label = hidden ? 'Show the sidebar' : 'Hide the sidebar'
  return (
    <button type="button" onClick={onClick} aria-label={label} title={`${label} (${keyLabel('⌘\\')})${hidden && needs ? ` · ${needs} need${needs === 1 ? 's' : ''} you` : ''}`}
      data-testid={hidden ? 'sidebar-show' : 'sidebar-hide'}
      className="relative inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-md text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [-webkit-app-region:no-drag] [&_svg]:size-4">
      <PanelLeft />
      {hidden && needs > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-needs" data-testid="sidebar-needs" aria-hidden />}
    </button>
  )
}

/**
 * ⌘K, on screen: a quiet search field at the top of the sidebar (a button, not an input) that opens the palette, its
 * shortcut on the right; with the sidebar hidden, just its icon in the top bar, beside the button that shows the sidebar.
 */
function SearchTrigger({ compact = false, onClick }: { compact?: boolean; onClick: () => void }) {
  const shortcut = keyLabel('⌘K')
  return (
    <button type="button" onClick={onClick} aria-label={`Search (${shortcut})`} data-testid="palette-open"
      title={`Find a page, a change, a review or something to do (${shortcut})`}
      className={cn('flex flex-none cursor-pointer items-center rounded-md text-muted outline-none transition-colors duration-150 ease-out hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [-webkit-app-region:no-drag] [&_svg]:size-4 [&_svg]:flex-none',
        compact ? 'size-7 justify-center hover:bg-hover'
          : 'h-8 w-full gap-2 border border-border bg-surface px-2 text-left text-[13px] hover:border-border-strong')}>
      <Search />
      {!compact && (
        <>
          <span className="min-w-0 flex-1 truncate">Search</span>
          <kbd className="flex-none font-sans text-[11px] text-faint">{shortcut}</kbd>
        </>
      )}
    </button>
  )
}

/** How many cards are working now: a small pulsing mark and its count beside a board's row in the sidebar. */
function WorkingMark({ n, what = 'card' }: { n: number; what?: string }) {
  if (!n) return null
  return (
    <span className="flex flex-none items-center gap-1 text-[11px] text-muted tabular-nums" title={`${n} ${what}${n === 1 ? '' : 's'} working`} data-testid="nav-working">
      <span className="size-1.5 animate-pulse rounded-full bg-running" aria-hidden />{n}
    </span>
  )
}

/** A sidebar row: icon, label, and on the right a small count of cards that need you (or another mark). */
function NavRow({ icon, label, active, count, trail, onClick, testid }: {
  icon: ReactNode; label: string; active: boolean; count?: number; trail?: ReactNode; onClick: () => void; testid: string
}) {
  return (
    <button
      className={cn(
        'nav flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:outline-2 focus-visible:outline-ring [&_svg]:size-4 [&_svg]:flex-none',
        active && 'active bg-hover font-medium text-text'
      )}
      onClick={onClick} data-testid={testid} aria-current={active ? 'page' : undefined}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="count text-[11px] font-medium text-needs tabular-nums" title={`${count} need${count === 1 ? 's' : ''} you`}>{count}</span> : null}
      {trail}
    </button>
  )
}
