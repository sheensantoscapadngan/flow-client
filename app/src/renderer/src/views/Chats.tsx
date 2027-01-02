// Chat (design.md section 37): a place beside Build and Review for talking with Flow about a repository before
// there is anything to build. The list of chats on the left (title, repositories, when, and the change it started), as
// wide as the person drags it, or hidden from the page's header for more room; the open chat on the right, the same
// conversation as a card's. When the talk lands on something to build, Flow proposes it above the box ("Ready to
// build: …", Build this or Not yet), and Build this is always in the chat's header; Start building makes the card as
// New change does and opens it in Build. The chat stays, saying what it is building, for more talk. A chat that
// settles on several changes lists each as its own row there (components/ChatChanges.tsx); the person starts one, some
// or all of them, each its own card, and stays in the chat when they start several.
import { ArrowUpRight, ChevronDown, ChevronRight, FolderGit2, GitBranch, GitCommitVertical, Hammer, List, Plus } from 'lucide-react'
import { goToMachine, MachineChip } from '../components/Machines'
import { useCallback, useEffect, useRef, useState } from 'react'
import { aboutOf, chatChanges, chatLinks, chatOpen, chatRepoRequest, linkKey, MAX_CHAT_REPOS, PR_QUESTIONS, prChatEmpty, prLine, READ_NEWER, REPO_CHAT_EMPTY, repoChipLabel, repoLabel, sameBrief, turnProposal, type ChatBrief, type ChatLink, type ChatPr, type ChatRepo, type NewerCommits, type RepoChat } from '../../../shared/chats'
import { askedChanges, buildingParts, changeRows, goesOnSend, offeredAtTop, OLD_CHANGE, overlaid, turnChanges, type ChatChange, type ChatStart } from '../../../shared/chatchanges'
import { putAway, retryOf, setAside, settle, startChanges, useChangesOver } from '../chatChanges'
import { ChangeRows, type ChangeActs } from '../components/ChatChanges'
import type { StreamLine } from '../../../shared/types'
import { ChatBranchSheet } from '../components/ChatBranch'
import { couldnt } from '../../../shared/errors'
import { flow, timeAgo } from '../api'
import type { Attachment } from '../../../shared/chat'
import { Chat, sendTurn, useChatSession } from '../components/Chat'
import { LinkChip, PullIcon, usePull } from '../components/ChatPull'
import { openGithub } from '../components/PrChip'
import { BrowserSplit, BrowserToggle, usePaneLayout } from '../components/BrowserPane'
import { ChatPane } from '../components/ChatPane'
import { useChatOpened } from '../chat-open'
import { AddChatRepo, BuildSheet } from '../components/NewChat'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Column } from '../ui/column'
import { useHidden } from '../ui/stored'
import { sawChat, usedChat } from '../last-chat'
import { Confirm } from '../ui/confirm'
import { EmptyState, Skeleton } from '../ui/feedback'
import { MoreMenu } from '../ui/menu'
import { PageHeader } from '../ui/page'
import { keys } from '../os'

/** One change started from a chat, for the page that shows its card being made: its words, the chat's repositories
 * it covers (by key; none named: all), the first one's base, and the request that makes it. */
export interface BuildOne {
  title: string
  notes: string
  repos: string[]
  base?: string
  run: (onLine: (l: StreamLine) => void) => Promise<{ ok: boolean; error?: string; task?: string }>
}

export function Chats({ chats, refresh, openId, onOpen, onNew, onOpenCard, onBuild, toast }: {
  chats: RepoChat[] | undefined
  refresh: () => void
  /** The chat open now; none picks the newest open one. */
  openId: string | null
  onOpen: (id: string | null) => void
  onNew: () => void
  onOpenCard: (task: string) => void
  onBuild: (chat: RepoChat, one: BuildOne) => void
  toast: (t: string, tone?: 'error' | 'info') => void
}) {
  const open = (chats ?? []).filter((c) => !c.closed)
  const closed = (chats ?? []).filter((c) => c.closed)
  const current = chatOpen(chats, openId)
  const [showClosed, setShowClosed] = useState(Boolean(current?.closed))

  const [hidden, toggleList] = useHidden('flow.chats.hidden')
  const listed = !chats || chats.length > 0
  const header = (
    <PageHeader title="Chat" beside={listed && <ListToggle hidden={hidden} onClick={toggleList} />}>
      <Button variant="default" size="sm" onClick={onNew} title={`New chat (${keys('⌘N')})`} kbd="⌘N" data-testid="repo-chat-new"><Plus />New chat</Button>
    </PageHeader>
  )
  if (!chats) return (
    <div className="flex h-full min-h-0" data-testid="chats-page">
      {header}
      {!hidden && (
        <Column id="chats" label="Resize the list of chats" className="flex flex-col gap-2 border-r border-border p-3">
          <Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" />
        </Column>
      )}
    </div>
  )
  if (!chats.length) return (
    <div className="h-full" data-testid="chats-page">
      {header}
      <EmptyState title="No chats yet" line={REPO_CHAT_EMPTY} testid="chats-empty" className="mt-24 max-w-[380px]"
        action={<Button variant="default" onClick={onNew}><Plus />New chat</Button>} />
    </div>
  )
  return (
    <div className="flex h-full min-h-0" data-testid="chats-page">
      {header}
      {!hidden && (
      <Column id="chats" label="Resize the list of chats" className="flex flex-col border-r border-border" aria-label="Chats" data-testid="repo-chats">
        <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-2" data-testid="repo-chat-list">
          {open.map((c) => <ChatRow key={c.id} c={c} active={c.id === current?.id} onOpen={() => onOpen(c.id)} />)}
          {!open.length && <p className="m-0 px-2 py-3 text-[12px] text-muted">No open chats. Start one with New chat.</p>}
          {closed.length > 0 && (
            <>
              <button type="button" onClick={() => setShowClosed(!showClosed)} aria-expanded={showClosed} data-testid="repo-chat-closed"
                className="mt-2 flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-left text-[12px] text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5">
                {showClosed ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}Closed ({closed.length})
              </button>
              {showClosed && closed.map((c) => <ChatRow key={c.id} c={c} active={c.id === current?.id} onOpen={() => onOpen(c.id)} />)}
            </>
          )}
        </div>
      </Column>
      )}
      {current ? (
        <OpenChat key={current.id} chat={current} refresh={refresh} onOpenCard={onOpenCard} onBuild={(b) => onBuild(current, b)} toast={toast}
          onGone={() => onOpen(null)} />
      ) : (
        <EmptyState title="Pick a chat" line={hidden ? 'Open one from Show chats, or start a new one.' : 'Open one on the left, or start a new one.'} className="flex-1" testid="chats-none" />
      )}
    </div>
  )
}

/** Hides the list of chats, so the open one has the page, or shows it again: always in the page's header, in the same
 * place and in words, so a hidden list is never lost. ⌘K offers it too. */
function ListToggle({ hidden, onClick }: { hidden: boolean; onClick: () => void }) {
  const label = hidden ? 'Show the list of chats' : 'Hide the list of chats'
  return (
    <Button variant="ghost" size="sm" onClick={onClick} title={label} aria-expanded={!hidden} data-testid="chats-toggle" data-palette={label}>
      <List strokeWidth={1.75} />{hidden ? 'Show chats' : 'Hide chats'}
    </Button>
  )
}

/** A chat in the list: its title, repositories and last word, and the change it is building. */
export function ChatRow({ c, active, onOpen }: { c: RepoChat; active: boolean; onOpen: () => void }) {
  // The newest change it is building, and how many more.
  const building = buildingParts(c.cards)
  return (
    <button type="button" onClick={onOpen} aria-current={active ? 'true' : undefined} data-testid="repo-chat-row" data-id={c.id}
      className={cn('flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2 text-left outline-none transition-colors duration-150 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60',
        active && 'bg-hover', c.closed && 'opacity-70')}>
      <span className="flex min-w-0 items-center gap-1.5">
        {c.running && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-label="Working" />}
        <span className={cn('min-w-0 flex-1 truncate text-[13px] text-text', active && 'font-medium')} data-testid="repo-chat-title">{c.title}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
        {/* A chat on another machine says which, as a card's tile does; one whose machine didn't answer says that. */}
        {c.machine && <MachineChip machine={c.machine} testid="repo-chat-row-machine" />}
        {c.machine && c.offline && <span className="flex-none" data-testid="repo-chat-row-offline">not reachable</span>}
        {c.repos.length > 0 && <span className={cn('min-w-0 truncate', c.machine && '-ml-1')}>{c.machine && '· '}{c.repos.map(repoChipLabel).join(', ')}</span>}
        <span className={cn('flex-none', (c.repos.length > 0 || c.machine) && '-ml-1')} title={c.updated ?? c.created ?? undefined}>{(c.repos.length > 0 || c.machine) && '· '}{timeAgo(c.updated ?? c.created) || 'new'}</span>
      </span>
      {building && (
        <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted" data-testid="repo-chat-row-building">
          <Hammer className="size-3 flex-none" aria-hidden />
          {/* A long title gives way; how many more it started is always said in full. */}
          <span className="flex min-w-0 items-baseline">
            <span className="min-w-0 truncate" data-testid="repo-chat-row-newest">{building.building}</span>
            {building.more && <span className="flex-none whitespace-pre" data-testid="repo-chat-row-more">{building.more}</span>}
          </span>
        </span>
      )}
    </button>
  )
}

/** The header chip of a pull request the chat reads: it opens what to read; ↗ opens the pull request on GitHub. */
function PullChip({ r, pr: kept, onOpen }: { r: ChatRepo; pr: ChatPr; onOpen?: () => void }) {
  // Its title before the chat's code is here to say it.
  const { found } = usePull(kept.title ? null : kept.url)
  const pr = found?.pr ?? kept
  const name = `${repoLabel(r)} #${pr.number}`
  const body = (
    <>
      <PullIcon state={pr.state} className="size-3" />
      <span className="flex-none text-text">{name}</span>
      {pr.title && <span className="min-w-0 truncate" data-testid="repo-chat-pr-title">{pr.title}</span>}
    </>
  )
  const tip = [pr.title, prLine(pr)].filter(Boolean).join(' · ') || `Reading ${name} at its newest commit`
  const look = 'inline-flex h-full min-w-0 items-center gap-1 rounded-l-full pr-1 pl-1.5'
  return (
    <span className="inline-flex h-5 max-w-[420px] min-w-0 items-center rounded-full border border-border text-[11px] text-muted" data-testid="repo-chat-repo" data-branch="" data-pr={pr.number}>
      {onOpen ? (
        <button type="button" onClick={onOpen} title={`${tip}. Click to read something else.`} data-testid="repo-chat-pr"
          className={cn(look, 'cursor-pointer outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60')}>{body}</button>
      ) : <span className={look} title={tip} data-testid="repo-chat-pr">{body}</span>}
      <button type="button" onClick={() => openGithub(pr.url)} aria-label={`Open ${name} on GitHub`} title="Open on GitHub" data-testid="repo-chat-pr-github"
        className="inline-flex h-full flex-none cursor-pointer items-center rounded-r-full pr-1.5 pl-0.5 outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <ArrowUpRight className="size-3" aria-hidden />
      </button>
    </span>
  )
}

/** The chat's branches and pull requests with commits Flow has not read for an answer yet: asked when the chat opens,
 * when the window comes back to it, after each answer, and once a minute while it shows. */
function useNewer(chat: RepoChat, running: boolean): [NewerCommits[], () => void] {
  const [newer, setNewer] = useState<NewerCommits[]>([])
  const reads = chat.repos.map(repoChipLabel).join()
  const on = !running && !chat.closed && chat.turns > 0 && chat.repos.some((r) => r.branch || r.pr)
  useEffect(() => {
    setNewer([])
    if (!on) return
    let live = true
    const ask = () => {
      if (document.hidden) return
      void flow().repoChats.newer(chat.id).then((r) => live && r.ok && setNewer(r.value ?? [])).catch(() => {})
    }
    ask()
    const t = setInterval(ask, 60_000)
    window.addEventListener('focus', ask)
    return () => {
      live = false
      clearInterval(t)
      window.removeEventListener('focus', ask)
    }
  }, [chat.id, chat.turns, reads, on])
  return [newer, useCallback(() => setNewer([]), [])]
}

// The links pasted above each chat's box, kept while the person looks at another chat, as what they typed is.
const pastedLinks = new Map<string, ChatLink[]>()

/** The open chat: its header (title, repositories, what it is building, Build this) and the conversation. */
function OpenChat({ chat, refresh, onOpenCard, onBuild, toast, onGone }: {
  chat: RepoChat
  refresh: () => void
  onOpenCard: (task: string) => void
  onBuild: (one: BuildOne) => void
  toast: (t: string, tone?: 'error' | 'info') => void
  onGone: () => void
}) {
  const snap = useChatSession(chat.id, 'repo')
  // What a new chat in the window over other apps starts about (Overlay.tsx), and that its answers were read here.
  const about = JSON.stringify(aboutOf(chat))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => usedChat(chat), [chat.id, about])
  const answering = snap.running && !snap.answered
  useEffect(() => {
    const see = () => void (!answering && document.hasFocus() && sawChat(chat.id))
    see()
    window.addEventListener('focus', see)
    return () => window.removeEventListener('focus', see)
  }, [chat.id, answering])
  // An older Flow keeps one proposal and no list: what the latest turn proposed, from its stream at once, or as the
  // chat keeps it; Not yet sets it aside. A proposal already in the transcript when the chat opened is the chat's to
  // say (answered since, or built), not the stream's.
  const old = chat.changes === null
  const [aside, setAsideOld] = useState<ChatBrief[]>([])
  const [before, setBefore] = useState<ChatBrief | null | undefined>(undefined)
  useEffect(() => {
    if (before === undefined && snap.loaded && !snap.running) setBefore(turnProposal(snap.lines))
  }, [before, snap.loaded, snap.running, snap.lines])
  const live = before === undefined ? null : turnProposal(snap.lines)
  const proposal = old ? [sameBrief(live, before ?? null) ? null : live, chat.proposal].find((p) => p && !aside.some((x) => sameBrief(x, p))) ?? null : null
  // The chat's changes, as the chat says them (shared/chatchanges.ts), with this window's own clicks shown ahead of
  // its word (chatChanges.ts): the rows above the box are the ones that show now.
  const over = useChangesOver(chat.id)
  const list = overlaid(chatChanges(chat, proposal), over)
  const rows = changeRows(list)
  useEffect(() => {
    if (!old) settle(chat.id, chat.changes ?? [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat])
  // The sheet: the changes it starts; none given, Flow says what Build this at the top offers. `wait`: it was asked
  // for while Flow was answering, and Flow is asked once the answer has ended.
  const [sheet, setSheet] = useState<{ changes: ChatChange[] | null; wait?: boolean } | null>(null)
  const [addingRepo, setAddingRepo] = useState(false)
  // The repository whose branch is being picked from its chip.
  const [branchOf, setBranchOf] = useState<ChatRepo | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  // Its own pane (design.md sections 16 and 37): beside the chat once the chat opens something there (a file Flow made,
  // a link), resizable as a card's; the Browser toggle hides and shows it again.
  const key = `repo-chat:${chat.id}`
  const opened = useChatOpened(key) > 0
  const pane = usePaneLayout(key, opened)
  const [newer, readNewer] = useNewer(chat, snap.running)
  // Links pasted in the box: each joins the chat, read from its next answer on, with the message it is sent with.
  const [links, setLinksState] = useState<ChatLink[]>(() => pastedLinks.get(chat.id) ?? [])
  const setLinks = (change: (l: ChatLink[]) => ChatLink[]) => {
    const next = change(pastedLinks.get(chat.id) ?? [])
    if (next.length) pastedLinks.set(chat.id, next)
    else pastedLinks.delete(chat.id)
    setLinksState(next)
  }
  // A link taken back is text when it is pasted again.
  const refused = useRef(new Set<string>())
  const same = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase()
  const pasted = (text: string): boolean => {
    // A chat with no repository yet cannot say whether its Flow reads one: the chip's lookup does.
    if (!chat.prs && chat.repos.length) return false
    const found = chatLinks(text).filter((l) => !refused.current.has(linkKey(l))
      && !chat.repos.some((r) => same(r.github, l.repo) && (l.pr ? r.pr?.number === l.pr : r.branch === l.branch)))
    if (!found.length) return false
    const now = pastedLinks.get(chat.id) ?? []
    // The newest link of a repository is the one read.
    const next = [...now.filter((l) => !found.some((f) => same(f.repo, l.repo))), ...found.filter((l, i) => !found.slice(i + 1).some((f) => same(f.repo, l.repo)))]
    const repos = chat.repos.length + next.filter((l) => !chat.repos.some((r) => same(r.github, l.repo))).length
    if (repos > MAX_CHAT_REPOS) {
      toast(`A chat is about up to ${MAX_CHAT_REPOS} repositories. Start another chat for ${found.map((l) => l.repo).join(' and ')}.`)
      return false
    }
    setLinks(() => next)
    // A link on its own becomes the chip; one inside words stays in them too.
    return !/\s/.test(text.trim())
  }
  const addLinks = async (list: ChatLink[]): Promise<string | null> => {
    const r = await flow().repoChats.addRepos(chat.id, chatRepoRequest(list.map((l) => ({ path: null, github: l.repo, branch: l.branch, pr: l.pr }))))
    if (r.ok) return refresh(), null
    setLinks((now) => [...list, ...now])
    return couldnt(list.length === 1 ? `add ${list[0].repo}` : 'add those', r.error)
  }
  const send = (text: string, files: Attachment[] = []) => {
    const pasted = links
    usedChat(chat)
    setLinks(() => [])
    readNewer()
    if (text || files.length) {
      // The person's next message: with nothing left to start, the started rows leave (the links at the top stay).
      // A message Flow never took comes back to the box, and the rows with it.
      const gone = goesOnSend(rows)
      putAway(chat.id, gone)
      return void sendTurn(chat.id, 'repo', text, files, pasted.length ? { before: () => addLinks(pasted) } : {}).then((r) => r.ok || putAway(chat.id, gone, true))
    }
    void addLinks(pasted).then((why) => why && toast(why))
  }
  const pull = chat.repos.find((r) => r.pr)
  // A turn that ends: the list learns its title, its time, and what it proposes.
  const was = useRef(snap.running)
  useEffect(() => {
    if (was.current && !snap.running) refresh()
    was.current = snap.running
  }, [snap.running, refresh])

  // What an answer left of the list reaches the rows at once (the chat is read again), and "start 1 and 2" opens the
  // sheet with those changes filled in: only for an answer that arrives while this chat is on screen with no other
  // dialog open, never for one already in the conversation when the chat opened. Nothing starts until the click.
  const leftAt = useRef<string | null | undefined>(undefined)
  const dialog = Boolean(sheet || addingRepo || branchOf || deleting)
  useEffect(() => {
    if (!snap.loaded || old) return
    const left = turnChanges(snap.lines)
    const key = left?.key ?? null
    if (leftAt.current === undefined) return void (leftAt.current = key)
    if (key === leftAt.current) return
    leftAt.current = key
    if (!left) return
    refresh()
    const asked = askedChanges(left)
    if (asked.length && !dialog && !document.hidden && !document.querySelector('.overlay, [role="dialog"][aria-modal="true"]')) setSheet({ changes: asked })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.loaded, snap.lines, old])

  const notYet = async (c: ChatChange) => {
    // Gone at once; back if Flow could not set it aside.
    if (old) setAsideOld((a) => [...a, { title: c.title, notes: c.notes }])
    else setAside(chat.id, c.id)
    const r = await flow().repoChats.dismiss(chat.id, old ? undefined : c.id)
    if (!r.ok) {
      toast(couldnt('set it aside', r.error))
      if (!old) setAside(chat.id, c.id, true)
    }
    refresh()
  }
  // One request starts every picked change, and each row says Starting at once. One change opens its card in Build, as
  // it always has (`go`); several leave the person in the chat, each row linking to its card once the card exists.
  // A lone start that makes no card brings the person back here (App.tsx), where the row says why and offers Try
  // again; one whose change another window has started already opens that card.
  const begin = (start: ChatStart, go = false) => {
    const one = start.changes[0]
    // An older Flow's one proposal, and words written by hand, have no row to say Starting or a reason on: the card
    // is made as it always was, and why it was not is said here.
    const plain = old || one.id === OLD_CHANGE
    const run = async (onLine?: (l: StreamLine) => void) => {
      if (plain) {
        const r = await flow().repoChats.build(chat.id, start, (l) => onLine?.(l)).catch((e: unknown) => ({ ok: false as const, error: String((e as Error)?.message ?? e), task: undefined })).finally(refresh)
        if (!r.ok) toast(couldnt('create the change', r.error))
        return r
      }
      const r = await startChanges(chat.id, start, { refresh, toast, onLine })
      const had = start.changes.length === 1 ? r.already[one.id] : undefined
      return had ? { ok: true, task: had } : r
    }
    if (old && proposal) setAsideOld((a) => [...a, proposal])
    if (go && start.changes.length === 1) onBuild({ title: one.title, notes: one.notes, repos: one.repos ?? [], ...(start.base ? { base: start.base } : {}), run })
    else void run()
  }
  const acts: ChangeActs = {
    build: (changes) => setSheet({ changes }),
    notYet: (c) => void notYet(c),
    // What was sent, again: the sheet's own words and bases when the start never reached Flow; else Flow starts the
    // change from the bases it kept with it.
    retry: (c) => begin(retryOf(chat.id, c)),
    openCard: onOpenCard
  }
  // Build this at the top: the ready changes, else the waiting ones, else the ones set aside; else Flow is asked.
  // While Flow answers, what the chat settled may be about to change: the sheet opens at once, says that it is
  // written when the answer ends, and Flow is asked then (never a button that is off because Flow is busy).
  const atTop = () => {
    if (snap.running) return setSheet({ changes: null, wait: true })
    const offer = offeredAtTop(list)
    setSheet({ changes: offer.length ? offer : null })
  }
  const set = async (op: 'close' | 'reopen' | 'rename', title?: string) => {
    setBusy(true)
    const r = op === 'rename' ? await flow().repoChats.rename(chat.id, title ?? '') : op === 'close' ? await flow().repoChats.close(chat.id) : await flow().repoChats.reopen(chat.id)
    setBusy(false)
    if (!r.ok) toast(couldnt(`${op} the chat`, r.error))
    refresh()
  }
  const remove = async () => {
    setBusy(true)
    const r = await flow().repoChats.remove(chat.id)
    setBusy(false)
    setDeleting(false)
    if (!r.ok) return toast(couldnt('delete the chat', r.error))
    onGone()
    refresh()
  }

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={chat.title} data-testid="repo-chat" data-id={chat.id}>
      <div className="flex min-w-0 flex-none items-start gap-2 border-b border-border px-6 py-2.5" data-testid="repo-chat-head">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {renaming ? (
            <TitleInput value={chat.title} onDone={(t) => (setRenaming(false), t && t !== chat.title && void set('rename', t))} />
          ) : (
            <h2 className="m-0 min-w-0 cursor-text truncate text-[14px] font-medium text-text" onDoubleClick={() => setRenaming(true)}
              title={`${chat.title} · double-click to rename`} data-testid="repo-chat-heading">{chat.title}</h2>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {chat.machine && <MachineChip machine={chat.machine} onOpen={() => goToMachine(chat.machine!)} testid="repo-chat-machine" />}
            {chat.repos.map((r) => r.pr ? (
              <PullChip key={repoLabel(r)} r={r} pr={r.pr} onOpen={chat.closed ? undefined : () => setBranchOf(r)} />
            ) : chat.branches && !chat.closed ? (
              // The branch it reads is changed from here: the next answer reads the one picked (section 37).
              <button key={repoLabel(r)} type="button" onClick={() => setBranchOf(r)} data-testid="repo-chat-repo" data-branch={r.branch ?? ''}
                title={`${r.branch ? `Reading ${r.branch} of ${repoLabel(r)}, from Flow's own copy` : `Reading ${r.repo ?? repoLabel(r)} as it is checked out`}. Click to read another branch${chat.prs ? ' or a pull request' : ''}.`}
                className="inline-flex h-5 max-w-[280px] min-w-0 cursor-pointer items-center gap-1 rounded-full border border-border px-1.5 text-[11px] text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                <FolderGit2 className="size-3 flex-none" aria-hidden /><span className="truncate">{repoLabel(r)}</span>
                {r.branch && <><span className="flex-none" aria-hidden>·</span><GitBranch className="size-3 flex-none" aria-hidden /><span className="min-w-0 truncate text-text" data-testid="repo-chat-branch">{r.branch}</span></>}
              </button>
            ) : (
              <span key={repoLabel(r)} className="inline-flex h-5 max-w-[280px] min-w-0 items-center gap-1 rounded-full border border-border px-1.5 text-[11px] text-muted"
                title={r.repo ?? r.github ?? undefined} data-testid="repo-chat-repo" data-branch={r.branch ?? ''}>
                <FolderGit2 className="size-3 flex-none" aria-hidden /><span className="truncate">{repoChipLabel(r)}</span>
              </span>
            ))}
            {!chat.closed && chat.repos.length < 3 && (
              <button type="button" onClick={() => setAddingRepo(true)} data-testid="repo-chat-add-repo"
                title="Flow reads its code from its next answer on"
                className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-full border border-dashed border-border px-1.5 text-[11px] text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                <Plus className="size-3 flex-none" aria-hidden />{chat.repos.length ? 'Add' : 'Add a repository'}
              </button>
            )}
            {chat.cards.map((c) => (
              <button key={c.task} type="button" onClick={() => onOpenCard(c.task)} data-testid="chat-building" title="Open the change in Build"
                className="inline-flex h-5 max-w-[280px] min-w-0 cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium text-text outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
                <Hammer className="size-3 flex-none text-muted" aria-hidden /><span className="truncate">Building: {c.title}</span>
              </button>
            ))}
          </div>
          {/* Its machine didn't answer: what is shown is what the app last read of it, and it says so. */}
          {chat.machine && chat.offline && <p className="m-0 text-[12px] text-muted" data-testid="repo-chat-offline">Can’t reach {chat.machine} right now. This is the chat as it last was.</p>}
        </div>
        {opened && <BrowserToggle layout={pane.layout} onClick={pane.toggle} dot={null} />}
        {chat.closed ? (
          <Button variant="outline" size="sm" loading={busy} onClick={() => void set('reopen')} data-testid="repo-chat-reopen">Reopen</Button>
        ) : (
          <Button variant="outline" size="sm" onClick={atTop} data-testid="chat-build" title="Make a change from this chat">
            <Hammer />Build this
          </Button>
        )}
        <MoreMenu label="This chat" items={[
          { label: 'Rename', onSelect: () => setRenaming(true), testid: 'repo-chat-rename' },
          ...(chat.closed ? [] : [{ label: 'Close', onSelect: () => void set('close'), testid: 'repo-chat-close' }]),
          { label: 'Delete…', onSelect: () => setDeleting(true), testid: 'repo-chat-delete' }
        ]} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
      <BrowserSplit at={pane} pane={<ChatPane chat={key} />}>
      <div className="flex h-full min-h-0 flex-col">
      {/* A closed chat is put away, never locked: sending a message reopens it (bin/flow repo_chat_turn). */}
      <Chat task={chat.id} session="repo" bare autoFocus={!chat.turns && !chat.closed}
        empty={pull ? prChatEmpty(pull) : REPO_CHAT_EMPTY} suggestions={pull ? PR_QUESTIONS : []}
        onSend={send} onPasteText={pasted} sendable={links.length > 0}
        aboveComposer={<>
          {newer.length > 0 && !snap.running && (
            <div className="mb-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface px-3 py-2" data-testid="chat-newer">
              <GitCommitVertical className="size-3.5 flex-none text-muted" aria-hidden />
              <div className="min-w-0 flex-1 text-[13px] leading-5">
                <span className="font-medium text-text">{newer.map((n) => n.what).join(' and ')} {newer.length === 1 ? 'has' : 'have'} new commits.</span>{' '}
                <span className="text-muted">Flow reads them with your next message.</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => (readNewer(), void sendTurn(chat.id, 'repo', READ_NEWER))} data-testid="chat-read-newer">Read them now</Button>
            </div>
          )}
          {links.length > 0 && (
            <div className="mb-2 flex min-w-0 flex-col gap-1.5" data-testid="chat-links">
              {links.map((l) => <LinkChip key={linkKey(l)} link={l} onRemove={() => (refused.current.add(linkKey(l)), setLinks((now) => now.filter((x) => linkKey(x) !== linkKey(l))))} />)}
            </div>
          )}
          {chat.closed ? (
          <p className="m-0 mb-2 text-[12px] text-muted" data-testid="chat-closed">This chat is closed. Sending a message reopens it.</p>
        ) : <ChangeRows chat={chat.id} rows={rows} running={snap.running} acts={acts} />}
        </>} />
      </div>
      </BrowserSplit>
      </div>
      {sheet && (
        <BuildSheet chat={chat} changes={sheet.changes} waiting={Boolean(sheet.wait) && snap.running} onClose={() => setSheet(null)} onOpenCard={(task) => (setSheet(null), onOpenCard(task))}
          onStart={(start) => {
            setSheet(null)
            begin(start, true)
          }} />
      )}
      {addingRepo && (
        <AddChatRepo chat={chat} onClose={() => setAddingRepo(false)} onAdded={() => (setAddingRepo(false), refresh())} />
      )}
      {branchOf && (
        <ChatBranchSheet chat={chat} repo={branchOf} onClose={() => setBranchOf(null)} onSaved={() => (setBranchOf(null), refresh())} />
      )}
      {deleting && (
        <Confirm title="Delete this chat?" action="Delete" busy={busy} onConfirm={() => void remove()} onCancel={() => setDeleting(false)} testid="repo-chat-delete-confirm">
          Its conversation, and the files Flow made in it, are removed for good. {chat.cards.length ? 'The changes it started stay in Build.' : 'Close it instead to keep it under Closed.'}
        </Confirm>
      )}
    </section>
  )
}

function TitleInput({ value, onDone }: { value: string; onDone: (title: string | null) => void }) {
  const [draft, setDraft] = useState(value)
  const done = useRef(false)
  const finish = (t: string | null) => {
    if (done.current) return
    done.current = true
    onDone(t)
  }
  return (
    <input type="text" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} onFocus={(e) => e.currentTarget.select()} maxLength={120}
      aria-label="Chat name" data-testid="repo-chat-title-input" className="h-7 w-full max-w-[420px] rounded-md px-2 text-[14px]"
      onBlur={() => finish(draft.replace(/\s+/g, ' ').trim() || null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.preventDefault(), finish(draft.replace(/\s+/g, ' ').trim() || null))
        if (e.key === 'Escape') (e.preventDefault(), e.stopPropagation(), finish(null))
      }} />
  )
}
