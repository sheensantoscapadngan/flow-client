// Chat (design.md section 37): a place beside Build and Review for talking with Flow about a repository before
// there is anything to build. The list of chats on the left (title, repositories, when, and the change it started);
// the open chat on the right, the same conversation as a card's. When the talk lands on something to build, Flow
// proposes it above the box ("Ready to build: …", Build this or Not yet), and Build this is always in the chat's
// header; Start building makes the card as New change does and opens it in Build. The chat stays, saying what it is
// building, for more talk.
import { ChevronDown, ChevronRight, FolderGit2, GitBranch, Hammer, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { REPO_CHAT_EMPTY, repoChipLabel, repoLabel, sameBrief, turnProposal, type ChatBrief, type ChatRepo, type RepoChat } from '../../../shared/chats'
import { ChatBranchSheet } from '../components/ChatBranch'
import { couldnt } from '../../../shared/errors'
import { flow, timeAgo } from '../api'
import { Chat, useChatSession } from '../components/Chat'
import { BrowserSplit, BrowserToggle, usePaneLayout } from '../components/BrowserPane'
import { ChatPane } from '../components/ChatPane'
import { useChatOpened } from '../chat-open'
import { AddChatRepo, BuildSheet } from '../components/NewChat'
import { ProposalIcon } from '../components/record/RecordDecision'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Confirm } from '../ui/confirm'
import { EmptyState, Skeleton } from '../ui/feedback'
import { MoreMenu } from '../ui/menu'
import { PageHeader } from '../ui/page'
import { keys } from '../os'

export type BuildBody = { title: string; notes: string; base?: string }

export function Chats({ chats, refresh, openId, onOpen, onNew, onOpenCard, onBuild, toast }: {
  chats: RepoChat[] | undefined
  refresh: () => void
  /** The chat open now; none picks the newest open one. */
  openId: string | null
  onOpen: (id: string | null) => void
  onNew: () => void
  onOpenCard: (task: string) => void
  onBuild: (chat: RepoChat, body: BuildBody) => void
  toast: (t: string) => void
}) {
  const open = (chats ?? []).filter((c) => !c.closed)
  const closed = (chats ?? []).filter((c) => c.closed)
  const current = (chats ?? []).find((c) => c.id === openId) ?? (openId ? null : open[0] ?? null)
  const [showClosed, setShowClosed] = useState(Boolean(current?.closed))

  const header = (
    <PageHeader title="Chat">
      <Button variant="default" size="sm" onClick={onNew} title={`New chat (${keys('⌘N')})`} kbd="⌘N" data-testid="repo-chat-new"><Plus />New chat</Button>
    </PageHeader>
  )
  if (!chats) return (
    <div className="flex h-full min-h-0" data-testid="chats-page">
      {header}
      <div className="flex w-[260px] flex-none flex-col gap-2 border-r border-border p-3">
        <Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" />
      </div>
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
      <aside className="flex w-[clamp(220px,26%,280px)] flex-none flex-col border-r border-border" aria-label="Chats">
        <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-2" data-testid="repo-chat-list">
          {open.map((c) => <Row key={c.id} c={c} active={c.id === current?.id} onOpen={() => onOpen(c.id)} />)}
          {!open.length && <p className="m-0 px-2 py-3 text-[12px] text-muted">No open chats. Start one with New chat.</p>}
          {closed.length > 0 && (
            <>
              <button type="button" onClick={() => setShowClosed(!showClosed)} aria-expanded={showClosed} data-testid="repo-chat-closed"
                className="mt-2 flex h-7 cursor-pointer items-center gap-1 rounded-md px-2 text-left text-[12px] text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5">
                {showClosed ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}Closed ({closed.length})
              </button>
              {showClosed && closed.map((c) => <Row key={c.id} c={c} active={c.id === current?.id} onOpen={() => onOpen(c.id)} />)}
            </>
          )}
        </div>
      </aside>
      {current ? (
        <OpenChat key={current.id} chat={current} refresh={refresh} onOpenCard={onOpenCard} onBuild={(b) => onBuild(current, b)} toast={toast}
          onGone={() => onOpen(null)} />
      ) : (
        <EmptyState title="Pick a chat" line="Open one on the left, or start a new one." className="flex-1" testid="chats-none" />
      )}
    </div>
  )
}

/** A chat in the list: its title, repositories and last word, and the change it is building. */
function Row({ c, active, onOpen }: { c: RepoChat; active: boolean; onOpen: () => void }) {
  const building = c.cards[c.cards.length - 1]
  return (
    <button type="button" onClick={onOpen} aria-current={active ? 'true' : undefined} data-testid="repo-chat-row" data-id={c.id}
      className={cn('flex w-full min-w-0 cursor-pointer flex-col gap-1 rounded-md px-2.5 py-2 text-left outline-none transition-colors duration-150 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60',
        active && 'bg-hover', c.closed && 'opacity-70')}>
      <span className="flex min-w-0 items-center gap-1.5">
        {c.running && <span className="size-1.5 flex-none animate-pulse rounded-full bg-running" aria-label="Working" />}
        <span className={cn('min-w-0 flex-1 truncate text-[13px] text-text', active && 'font-medium')} data-testid="repo-chat-title">{c.title}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
        <span className="min-w-0 truncate">{c.repos.map(repoChipLabel).join(', ')}</span>
        <span className="-ml-1 flex-none" title={c.updated ?? c.created ?? undefined}>· {timeAgo(c.updated ?? c.created) || 'new'}</span>
      </span>
      {building && (
        <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted" data-testid="repo-chat-row-building">
          <Hammer className="size-3 flex-none" aria-hidden /><span className="truncate">Building: {building.title}</span>
        </span>
      )}
    </button>
  )
}

/** The open chat: its header (title, repositories, what it is building, Build this) and the conversation. */
function OpenChat({ chat, refresh, onOpenCard, onBuild, toast, onGone }: {
  chat: RepoChat
  refresh: () => void
  onOpenCard: (task: string) => void
  onBuild: (body: BuildBody) => void
  toast: (t: string) => void
  onGone: () => void
}) {
  const snap = useChatSession(chat.id, 'repo')
  // What the latest turn proposed, from its stream at once, or as the chat keeps it; Not yet sets it aside. A proposal
  // already in the transcript when the chat opened is the chat's to say (answered since, or built), not the stream's.
  const [aside, setAside] = useState<ChatBrief[]>([])
  const [before, setBefore] = useState<ChatBrief | null | undefined>(undefined)
  useEffect(() => {
    if (before === undefined && snap.loaded && !snap.running) setBefore(turnProposal(snap.lines))
  }, [before, snap.loaded, snap.running, snap.lines])
  const live = before === undefined ? null : turnProposal(snap.lines)
  const proposal = [sameBrief(live, before ?? null) ? null : live, chat.proposal].find((p) => p && !aside.some((x) => sameBrief(x, p))) ?? null
  const [sheet, setSheet] = useState<{ brief: ChatBrief | null } | null>(null)
  const [addingRepo, setAddingRepo] = useState(false)
  // The repository whose branch is being picked from its chip.
  const [branchOf, setBranchOf] = useState<ChatRepo | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  // Its own pane (design.md sections 16 and 37): beside the chat once the chat opens something there (a file Flow made,
  // a link), resizable as a card's; the Browser toggle hides and shows it again.
  const key = `repo-chat:${chat.id}`
  const pane = usePaneLayout(key)
  const opened = useChatOpened(key) > 0
  // A turn that ends: the list learns its title, its time, and what it proposes.
  const was = useRef(snap.running)
  useEffect(() => {
    if (was.current && !snap.running) refresh()
    was.current = snap.running
  }, [snap.running, refresh])

  const notYet = async (p: ChatBrief) => {
    setAside((a) => [...a, p])
    const r = await flow().repoChats.dismiss(chat.id)
    if (!r.ok) toast(couldnt('set it aside', r.error))
    refresh()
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
            {chat.repos.map((r) => chat.branches && !chat.closed ? (
              // The branch it reads is changed from here: the next answer reads the one picked (section 37).
              <button key={repoLabel(r)} type="button" onClick={() => setBranchOf(r)} data-testid="repo-chat-repo" data-branch={r.branch ?? ''}
                title={`${r.branch ? `Reading ${r.branch} of ${repoLabel(r)}, from Flow's own copy` : `Reading ${r.repo ?? repoLabel(r)} as it is checked out`}. Click to read another branch.`}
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
        </div>
        {opened && <BrowserToggle layout={pane.layout} onClick={pane.toggle} dot={null} />}
        {chat.closed ? (
          <Button variant="outline" size="sm" loading={busy} onClick={() => void set('reopen')} data-testid="repo-chat-reopen">Reopen</Button>
        ) : (
          <Button variant="outline" size="sm" disabled={snap.running} onClick={() => setSheet({ brief: proposal })} data-testid="chat-build"
            title={snap.running ? 'Wait for Flow to finish its answer' : 'Make a change from this chat'}>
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
      <BrowserSplit layout={opened ? pane.layout : 'closed'} ratio={pane.ratio} onLayout={pane.set} pane={<ChatPane chat={key} />}>
      <div className="flex h-full min-h-0 flex-col">
      {/* A closed chat is put away, never locked: sending a message reopens it (bin/flow repo_chat_turn). */}
      <Chat task={chat.id} session="repo" bare autoFocus={!chat.turns && !chat.closed}
        empty={REPO_CHAT_EMPTY}
        aboveComposer={chat.closed ? (
          <p className="m-0 mb-2 text-[12px] text-muted" data-testid="chat-closed">This chat is closed. Sending a message reopens it.</p>
        ) : proposal && !snap.running ? (
          <div className="mb-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-[10px] border border-border bg-surface px-3 py-2.5" data-testid="chat-ready">
            <ProposalIcon className="size-3.5 flex-none text-muted" aria-hidden />
            <div className="min-w-0 flex-1 text-[13px] leading-5">
              <span className="text-muted">Ready to build: </span>
              <span className="font-medium text-text" data-testid="chat-ready-title">{proposal.title}</span>
            </div>
            <div className="flex flex-none items-center gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => void notYet(proposal)} data-testid="chat-not-yet">Not yet</Button>
              <Button variant="default" size="sm" onClick={() => setSheet({ brief: proposal })} data-testid="chat-ready-build"><Hammer />Build this</Button>
            </div>
          </div>
        ) : undefined} />
      </div>
      </BrowserSplit>
      </div>
      {sheet && (
        <BuildSheet chat={chat} brief={sheet.brief} onClose={() => setSheet(null)}
          onStart={(body) => {
            if (proposal) setAside((a) => [...a, proposal])
            setSheet(null)
            onBuild(body)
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
