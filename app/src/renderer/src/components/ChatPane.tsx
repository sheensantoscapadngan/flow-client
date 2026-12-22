// A repository chat's own pane (design.md sections 16 and 37): the card's browser pane without an app, beside a chat
// that has no card yet. It holds the files Flow made in the chat (HTML, SVG, PDF, Markdown, in the locked-down files
// profile) and web pages the chat linked to or the person typed after "+" (the kept web profile), as tabs.
//
// `chat` is the chat's folder key, `repo-chat:<id>`; its bare id (`<id>`) is taken too.
//
// How it is asked to open something: `openInPane('repo-chat:<id>', target)` from BrowserPane.tsx, the same call a card
// uses, keyed by the chat's folder key instead of a card's name (the chat side's `openFromChat` makes it):
//   - a file: { kind: 'file', chat: 'repo-chat:<id>', path: 'pages/report.html', seen } (a file always goes to the pane
//     of the chat that made it, whatever the first argument says: pane-model.ts paneFor);
//   - a web address: { kind: 'url', url: 'https://example.com/docs' }.
// A path in an app or a stack page means nothing here and is dropped. A request made before the pane is on screen
// waits for it.
//
// Where it sits: in the chat's BrowserSplit, with `usePaneLayout('repo-chat:<id>')` for its layout, exactly as a card's
// BrowserPane does, so it resizes, fills the window and becomes a sheet below 1200 px as that one does. A request opens
// that layout (usePaneLayout listens for it). This pane shares the layout (usePaneMemory): Fill the window and × change
// it, and closing its last tab closes the pane. It renders nothing while it has no tab. Its tabs are kept while it is
// out of sight (useTabs), so hiding the pane and showing it again keeps them.
import { ChevronLeft, ChevronRight, Maximize2, Minimize2, RotateCw, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SHEET_BELOW } from '../../../shared/browser'
import { chatKey, fileName, fullAddress, routeTyped, suggest, targetKey, webName, type Suggestion } from '../../../shared/pane-model'
import { flow, READ_EACH_TIME } from '../api'
import { usePaneMemory, useOpenRequests } from './BrowserPane'
import { AddressField, IconButton, newWindowFrom, NewTabPage, Overflow, recentFiles, TabStrip, useTabs, WebTab, type StripTab } from './PaneTabs'

const sheet = () => window.innerWidth < SHEET_BELOW

export function ChatPane({ chat }: { chat: string }) {
  const key = chatKey(chat)
  const ops = useTabs(key)
  const { tabs, setTabs, active, setActive, tab, views, view, patch, close, load } = ops
  const pane = usePaneMemory(key)
  const asSheet = useSyncExternalStore((l) => (window.addEventListener('resize', l), () => window.removeEventListener('resize', l)), sheet)

  // openInPane for this chat: files and web addresses open at once; anything else is not this pane's.
  const [wanted, opened] = useOpenRequests(key)
  useEffect(() => {
    for (const w of wanted) {
      if (w.req.kind === 'file') ops.openFile(w.req.chat, w.req.path, w.req.seen ?? READ_EACH_TIME)
      else if (w.req.kind === 'url') {
        const r = routeTyped(w.req.url, { inApp: false, apps: [], pages: [] })
        if (r?.to === 'web') follow(r.url, null)
      }
      opened(w.n)
    }
  }, [wanted]) // eslint-disable-line react-hooks/exhaustive-deps

  const latest = useRef(ops)
  latest.current = ops
  useEffect(() => flow().app.onNewTab(({ from, url }) => void newWindowFrom(latest.current, from, url)), [])

  // Closing its last tab closes the pane; × closes the pane and its tabs.
  const hadTabs = useRef(tabs.length > 0)
  useEffect(() => {
    if (hadTabs.current && !tabs.length) pane.set({ layout: 'closed' })
    hadTabs.current = tabs.length > 0
  }, [tabs.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const shut = useCallback(() => {
    views.current.clear()
    setTabs([])
    setActive(null)
  }, [views, setTabs, setActive])

  // "+"
  const [draft, setDraft] = useState('')
  const [marked, setMarked] = useState(-1)
  const [focusAt, setFocusAt] = useState<number | null>(null)
  const items = tab?.kind === 'new' ? suggest(draft, { apps: [], pages: [], recent: recentFiles(), pane: key }) : []
  /** A web address: the tab that has it already, else in place in a new or web tab, else a tab of its own. */
  function follow(url: string, from: typeof tab) {
    const there = tabs.find((t) => t.kind === 'web' && !t.base && targetKey({ kind: 'url', url }) === targetKey({ kind: 'url', url: t.url }))
    if (there) {
      setActive(there.id)
      if (from?.kind === 'new') ops.settleNew(from.id, null)
    } else if (from?.kind === 'new') ops.settleNew(from.id, url)
    else if (from?.kind === 'web' && !from.base) load(from.id, url)
    else ops.openWeb(url)
  }
  const choose = (s: Suggestion) => {
    if (s.kind === 'go') return follow(s.url, tab)
    if (s.kind !== 'file') return
    const from = tab
    ops.openFile(s.chat, s.path, READ_EACH_TIME)
    if (from?.kind === 'new') ops.settleNew(from.id, null)
  }
  const go = (input: string) => {
    const r = routeTyped(input, { inApp: Boolean(tab?.base), apps: [], pages: [] })
    if (r?.to === 'web') return follow(r.url, tab)
    if (r?.to === 'here' && tab?.base) return load(tab.id, new URL(r.path, tab.base).toString())
    if (tab?.kind === 'new' && items[0]) choose(items[0])
  }
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (tab?.kind !== 'new' || !items.length) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setMarked((m) => (e.key === 'ArrowDown' ? Math.min(items.length - 1, m + 1) : Math.max(-1, m - 1)))
      return true
    }
    if (e.key === 'Enter' && marked >= 0 && items[marked]) {
      e.preventDefault()
      choose(items[marked])
      return true
    }
    return false
  }

  if (!tabs.length) return null
  const strip: StripTab[] = tabs.map((t) =>
    t.kind === 'file'
      ? { id: t.id, name: fileName(t.file?.path ?? ''), icon: 'file', closable: true }
      : t.kind === 'new'
        ? { id: t.id, name: 'New tab', icon: 'web', closable: true }
        : { id: t.id, name: webName(t.title, t.url), icon: 'web', favicon: t.favicon, closable: true })
  const showPage = tab != null && tab.kind !== 'new' && Boolean(tab.src)
  const address = !tab || tab.kind === 'new' ? '' : tab.kind === 'file' ? tab.file?.path ?? '' : fullAddress(tab.url)

  return (
    <div className="relative flex min-h-0 flex-1 flex-col border-l border-border bg-surface" data-testid="chat-pane" data-chat={key}>
      <TabStrip tabs={strip} active={active} onPick={setActive} onClose={close}
        onNew={() => (setDraft(''), setMarked(-1), ops.openNew(), setFocusAt(Date.now()))}
        onBrokenIcon={(id) => patch(id, { favicon: null })} />
      <div className="flex h-9 flex-none items-center gap-1 border-b border-border px-2" data-testid="browser-toolbar">
        <IconButton label="Back" disabled={!showPage || !tab?.back} onClick={() => view()?.goBack()}><ChevronLeft /></IconButton>
        <IconButton label="Forward" disabled={!showPage || !tab?.forward} onClick={() => view()?.goForward()}><ChevronRight /></IconButton>
        <IconButton label="Reload" disabled={!showPage} onClick={() => view()?.reload()}><RotateCw /></IconButton>
        <AddressField key={tab?.id ?? 0} path={address} outside={null} readOnly={!tab || tab.kind === 'file'} onGo={go}
          placeholder={tab?.kind === 'new' ? 'Type an address, or pick a file' : undefined}
          focus={tab?.kind === 'new' ? focusAt : null} onDraft={(v) => (setDraft(v), setMarked(-1))} onKey={onKey} />
        {showPage && <Overflow url={tab?.url ?? null} wc={tab?.wc ?? null} />}
        {!asSheet && (
          <IconButton label={pane.layout === 'full' ? 'Back beside the chat' : 'Fill the window'} testid="pane-expand"
            onClick={() => pane.set({ layout: pane.layout === 'full' ? 'split' : 'full' })}>
            {pane.layout === 'full' ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
        <IconButton label="Close the pane" testid="chat-pane-close" onClick={shut}><X /></IconButton>
      </div>
      <div className="relative min-h-0 flex-1 bg-bg">
        {tabs.map((t) => t.src && t.partition && (
          <WebTab key={t.id} tab={t} visible={t.id === active}
            onRef={(el) => (el ? views.current.set(t.id, el) : views.current.delete(t.id))} onPatch={(p) => patch(t.id, p)} />
        ))}
        {tab?.kind === 'new' && <NewTabPage items={items} marked={marked} onPick={choose} chat />}
        {tab?.failed && (
          <div className="absolute inset-0 flex items-start justify-center bg-bg px-4 pt-16">
            <div className="flex max-w-[340px] flex-col items-center gap-1.5 text-center">
              <div className="text-[13px] font-medium text-text">{tab.kind === 'file' ? 'This file didn’t open' : 'This page didn’t load'}</div>
              <div className="text-xs text-muted">{tab.failed}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
