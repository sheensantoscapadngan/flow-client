// The browser pane's tabs (design.md section 16): the one strip of tabs with "+" at its end, the new tab's suggestions,
// a tab's webview, the address field, and what a card's pane (BrowserPane.tsx) and a repository chat's (ChatPane.tsx)
// share. The decisions (what a typed address opens, what "+" offers, the mail count) are shared/pane-model.ts's.
import {
  AppWindow, Check, Copy, ExternalLink, FileText, FolderGit2, Globe, Mail, MonitorPlay, MoreHorizontal, MousePointer2, Plus, SquareTerminal, Wrench, X
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { fitPath } from '../../../shared/browser'
import { FILES_PARTITION, WEB_PARTITION } from '../../../shared/pane-tabs'
import {
  afterClose, fileName, fileOf, mailBadge, readRecent, rememberFile, seenMail, targetKey, unseenMail, type RecentFile, type Suggestion,
  type TabIcon
} from '../../../shared/pane-model'
import type { StackPage } from '../../../shared/pane-tabs'
import type { ReplayAsk } from '../../../shared/replay'
import { faviconUrl, fileUrl, flow, READ_EACH_TIME } from '../api'
import { Dot, type Tone } from '../ui/badge'
import { cn } from '../ui/cn'
import { useEscape } from '../ui/escape'
import { useFloat } from '../ui/float'

// ------------------------------------------------------------------------------------------------ tabs

export type WebviewEl = HTMLElement & {
  reload(): void
  goBack(): void
  goForward(): void
  canGoBack(): boolean
  canGoForward(): boolean
  loadURL(url: string): Promise<void>
  getURL(): string
  getTitle(): string
  getWebContentsId(): number
  executeJavaScript(code: string): Promise<unknown>
}

/** One tab of a pane. The app's and the pages' tabs are the pane's own and always there while the stack runs; the
 * rest open and close. `live` is Flow's browser, streamed, while a card's chat drives it (no webview of its own). */
export interface Tab {
  id: number
  kind: 'app' | 'page' | 'file' | 'web' | 'new' | 'live' | 'replay'
  /** app: the repository's (undefined: the card's one app). */
  repo?: string
  /** page: its StackPage id. */
  page?: string
  /** file: the chat's folder key, the path in it, and the version of it the tab shows (PaneTarget `seen`). */
  file?: { chat: string; path: string; seen: string | null }
  /** replay: the test it plays and how to tell its replay from an earlier one (shared/replay.ts ReplayAsk), and
   * whether the person took it over here (final: it stays theirs). */
  replay?: ReplayAsk & { taken: boolean }
  /** The webview's session; null until the main process says (an app's, a page's). */
  partition: string | null
  /** The address its paths are shown against (an app's or a page's, or the page that opened it); null shows the full
   * address (a web tab) or the file's path. */
  base: string | null
  /** What the webview loads first; null while there is nothing to load yet. */
  src: string | null
  url: string
  title: string
  favicon: string | null
  back: boolean
  forward: boolean
  wc: number | null
  failed: string | null
  /** A URL to load. The tab loads it once its webview is ready; loadURL before dom-ready throws and is lost. */
  next?: { url: string; n: number }
}

let tabIds = 1
let loads = 0

export function makeTab(kind: Tab['kind'], patch: Partial<Tab> = {}): Tab {
  return { id: tabIds++, kind, partition: null, base: null, src: null, url: patch.src ?? '', title: '', favicon: null, back: false, forward: false, wc: null, failed: null, ...patch }
}

/** A tab's key, so asking for the same thing again switches to it. */
export function tabKey(t: Tab): string | null {
  if (t.kind === 'app') return `app:${t.repo ?? ''}`
  if (t.kind === 'live') return targetKey({ kind: 'live' })
  if (t.kind === 'replay') return 'replay'
  if (t.kind === 'page') return `page:${t.page}`
  if (t.kind === 'file' && t.file) return targetKey({ kind: 'file', ...t.file })
  if (t.kind === 'web' && !t.base && t.url) return targetKey({ kind: 'url', url: t.url })
  return null
}

// The files and pages a pane opened, kept while it is out of sight (closed, or another card or chat shown), so they
// are there when it comes back. The app's and the stack's own tabs come back from the stack.
const kept = new Map<string, { tabs: Tab[]; active: number | null }>()
// A replay's tab too: the replay goes on, or is the person's, while the pane is out of sight.
const keepable = (t: Tab) => t.kind === 'file' || t.kind === 'replay' || (t.kind === 'web' && Boolean(t.src))

/** A pane's tabs and the one shown, with the ways to open, switch, load and close them; `pane` keeps the ones it
 * opened while it is out of sight. */
export function useTabs(pane: string) {
  const [tabs, setTabs] = useState<Tab[]>(() => kept.get(pane)?.tabs ?? [])
  const [active, setActive] = useState<number | null>(() => kept.get(pane)?.active ?? null)
  // Another pane in the same place (another card or chat): its own tabs.
  const [shownFor, setShownFor] = useState(pane)
  if (shownFor !== pane) {
    setShownFor(pane)
    setTabs(kept.get(pane)?.tabs ?? [])
    setActive(kept.get(pane)?.active ?? null)
  }
  useEffect(() => {
    if (shownFor !== pane) return
    const own = tabs.filter(keepable).map((t) => ({ ...t, src: t.url || t.src, wc: null, back: false, forward: false, failed: null, next: undefined, favicon: null }))
    kept.set(pane, { tabs: own, active: own.some((t) => t.id === active) ? active : null })
  }, [pane, shownFor, tabs, active])
  const views = useRef(new Map<number, WebviewEl>())
  const now = useRef({ tabs, active })
  now.current = { tabs, active }
  // The tabs shown, latest first: closing the shown tab goes back to the one before it.
  const shown = useRef<number[]>([])
  useEffect(() => {
    if (active != null) shown.current = [active, ...shown.current.filter((id) => id !== active)].slice(0, 30)
  }, [active])

  const patch = useCallback((id: number, p: Partial<Tab>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t))), [])
  const close = useCallback((id: number) => {
    views.current.delete(id)
    const { tabs: ts, active: a } = now.current
    setActive(afterClose(ts, id, a, shown.current))
    setTabs(ts.filter((t) => t.id !== id))
  }, [])
  /** Shows the tab with this key, or opens `make()` after the others. */
  const show = useCallback((key: string, make: () => Tab): number => {
    const found = now.current.tabs.find((t) => tabKey(t) === key)
    if (found) {
      setActive(found.id)
      return found.id
    }
    const t = make()
    setTabs((ts) => [...ts, t])
    setActive(t.id)
    return t.id
  }, [])
  /** A chat's file, by the version its chat knows (`seen`), or READ_EACH_TIME (a recent file, a page's link). */
  const openFile = useCallback((chat: string, path: string, seen: string | null) => {
    rememberRecent(chat, path)
    const src = fileUrl({ chat }, path, seen)
    const id = show(targetKey({ kind: 'file', chat, path }), () => makeTab('file', { file: { chat, path, seen }, partition: FILES_PARTITION, src, title: fileName(path) }))
    // Its tab was open on a version the file has since been written over: it shows the file as it is now.
    const open = now.current.tabs.find((t) => t.id === id)?.file
    if (open && seen && open.seen !== seen) patch(id, { file: { chat, path, seen }, next: { url: src, n: ++loads } })
    return id
  }, [show, patch])
  /** A web address in its own tab: the kept web profile, unless it opened from a page of the stack's (its session). */
  const openWeb = useCallback((url: string, from?: { partition: string | null; base: string | null }) => {
    if (from?.base && from.partition) return show(`link:${tabIds}`, () => makeTab('web', { partition: from.partition, base: from.base, src: url }))
    return show(targetKey({ kind: 'url', url }), () => makeTab('web', { partition: WEB_PARTITION, src: url }))
  }, [show])
  /** "+": a new tab, its address focused. A new tab already open is shown instead of a second. */
  const openNew = useCallback(() => {
    const blank = now.current.tabs.find((t) => t.kind === 'new')
    if (blank) return (setActive(blank.id), blank.id)
    const t = makeTab('new')
    setTabs((ts) => [...ts, t])
    setActive(t.id)
    return t.id
  }, [])
  /** Turns the new tab into what it opened: a web tab in place, or closes it when it switched to a tab of its own. */
  const settleNew = useCallback((id: number, url: string | null) => {
    if (url) return patch(id, { kind: 'web', partition: WEB_PARTITION, src: url, url })
    // What it opened is shown already: the new tab just goes.
    views.current.delete(id)
    setTabs((ts) => ts.filter((t) => t.id !== id))
  }, [patch])
  const load = useCallback((id: number | null, url: string) => id != null && patch(id, { next: { url, n: ++loads } }), [patch])
  const tab = tabs.find((t) => t.id === active) ?? null
  const view = () => (active != null ? views.current.get(active) ?? null : null)
  return { tabs, setTabs, active, setActive, tab, views, view, patch, close, show, openFile, openWeb, openNew, settleNew, load }
}

/** A new-window link from one of this pane's tabs: a chat's file as a file tab, a web address as a web tab (from a
 * stack's page, in that page's session, its paths shown against it). Returns false when the tab is not this pane's. */
export function newWindowFrom(ops: ReturnType<typeof useTabs>, from: number, url: string, page?: (url: string) => boolean): boolean {
  const opener = ops.tabs.find((t) => t.wc === from)
  if (!opener) return false
  const file = fileOf(url)
  if (file) ops.openFile(file.chat, file.path, READ_EACH_TIME)
  else if (page?.(url)) return true
  else ops.openWeb(url, opener.kind === 'file' ? undefined : { partition: opener.partition, base: opener.base })
  return true
}

// ------------------------------------------------------------------------------------------------ recent files, mail

const RECENT_KEY = 'flow.pane.recent'

function rememberRecent(chat: string, path: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(rememberFile(readRecent(localStorage.getItem(RECENT_KEY)), { chat, path }, Date.now())))
  } catch {
    // storage off: "+" just suggests fewer files
  }
}

/** The chat files opened lately, read when "+" opens. */
export function recentFiles(): RecentFile[] {
  try {
    return readRecent(localStorage.getItem(RECENT_KEY))
  } catch {
    return []
  }
}

const seenKey = (pane: string, page: string) => `flow.pane.mail.${pane}.${page}`

/** How many emails each mail page holds that the person has not looked at: all of it is seen while its tab shows. */
export function useUnseenMail(pane: string, pages: StackPage[], looking: string | null): Record<string, number> {
  const [seen, setSeen] = useState<Record<string, number>>({})
  const mail = pages.filter((p) => p.kind === 'mail')
  const sig = mail.map((p) => `${p.id}:${p.count ?? 0}`).join(',')
  useEffect(() => {
    const next: Record<string, number> = {}
    for (const p of mail) {
      let was = 0
      try {
        was = Number(localStorage.getItem(seenKey(pane, p.id)) ?? 0) || 0
      } catch {
        was = seen[p.id] ?? 0
      }
      const now = seenMail(p.count, was, looking === p.id)
      next[p.id] = now
      if (now !== was) {
        try {
          localStorage.setItem(seenKey(pane, p.id), String(now))
        } catch {
          // storage off: the count is kept for this window only
        }
      }
    }
    setSeen(next)
  }, [pane, sig, looking]) // eslint-disable-line react-hooks/exhaustive-deps
  return Object.fromEntries(mail.map((p) => [p.id, unseenMail(p.count, seen[p.id] ?? p.count ?? 0)]))
}

// ------------------------------------------------------------------------------------------------ the strip

/** A tab as the strip draws it. */
export interface StripTab {
  id: number
  name: string
  icon: TabIcon
  favicon?: string | null
  /** The mail tab's count of new mail. */
  count?: number
  closable: boolean
  /** An app tab of a card across repositories: how that app is. */
  state?: { tone: Tone; word: string; pulse: boolean }
  /** Its repository rather than a web app of one (a card across repositories). */
  repoIcon?: boolean
  terminal?: boolean
}

const ICONS: Record<TabIcon, typeof AppWindow> = { app: AppWindow, mail: Mail, tool: Wrench, file: FileText, web: Globe, live: MousePointer2, replay: MonitorPlay }

export function TabGlyph({ icon, favicon, repo, terminal, onBroken }: { icon: TabIcon; favicon?: string | null; repo?: boolean; terminal?: boolean; onBroken?: () => void }) {
  if (favicon) return <img src={favicon} alt="" className="size-3.5 flex-none" onError={onBroken} />
  const Icon = terminal ? SquareTerminal : repo ? FolderGit2 : ICONS[icon]
  return <Icon className="size-3.5 flex-none" strokeWidth={1.75} aria-hidden />
}

/** The pane's one strip: the app first, the stack's pages by name, then files and pages opened, and "+" at its end. */
export function TabStrip({ tabs, active, onPick, onClose, onNew, newLabel = 'New tab', onBrokenIcon }: {
  tabs: StripTab[]
  active: number | null
  onPick: (id: number) => void
  onClose: (id: number) => void
  onNew: () => void
  /** What "+" opens. */
  newLabel?: string
  onBrokenIcon?: (id: number) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  // The shown tab stays in sight when the strip scrolls sideways.
  useEffect(() => {
    strip.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.length])
  return (
    <div className="flex h-[34px] flex-none items-center gap-1 border-b border-border bg-surface-2 pr-1.5 pl-1.5" data-testid="pane-tabs">
      <div ref={strip} className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label="Tabs">
        {tabs.map((t) => {
          const on = t.id === active
          const badge = t.count ? mailBadge(t.count) : null
          return (
            <div key={t.id} role="tab" aria-selected={on} tabIndex={on ? 0 : -1} title={t.state ? `${t.name} · ${t.state.word}` : t.name}
              onClick={() => onPick(t.id)}
              onAuxClick={(e) => e.button === 1 && t.closable && onClose(t.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), onPick(t.id))
                const at = tabs.findIndex((x) => x.id === t.id)
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  const next = tabs[(at + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
                  onPick(next.id)
                  requestAnimationFrame(() => strip.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus())
                }
              }}
              className={cn('group flex h-[26px] max-w-[190px] min-w-0 flex-none cursor-default items-center gap-1.5 rounded-md pr-1 pl-2 text-xs outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/60',
                on ? 'bg-surface text-text shadow-[0_0_0_1px_var(--color-border)]' : 'text-muted hover:bg-hover hover:text-text', !t.closable && 'pr-2')}
              data-testid="pane-tab" data-kind={t.icon} data-name={t.name}>
              <TabGlyph icon={t.icon} favicon={t.favicon} repo={t.repoIcon} terminal={t.terminal} onBroken={() => onBrokenIcon?.(t.id)} />
              <span className="min-w-0 truncate">{t.name}</span>
              {badge && (
                <span className="flex-none rounded-full bg-hover px-1.5 text-[10px] leading-4 font-medium tabular-nums text-muted"
                  aria-label={`${t.count} new`} data-testid="mail-count">{badge}</span>
              )}
              {t.state && <Dot tone={t.state.tone} pulse={t.state.pulse} label={t.state.word} />}
              {t.closable && (
                <button type="button" aria-label={`Close ${t.name}`} title="Close tab" tabIndex={-1}
                  onClick={(e) => (e.stopPropagation(), onClose(t.id))}
                  className={cn('inline-flex size-4 flex-none items-center justify-center rounded text-faint outline-none hover:bg-hover hover:text-text [&_svg]:size-3',
                    on ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100')} data-testid="close-tab">
                  <X />
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button type="button" onClick={onNew} aria-label={newLabel} title={newLabel}
        className="inline-flex size-6 flex-none items-center justify-center rounded-md text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"
        data-testid="pane-new-tab">
        <Plus strokeWidth={1.75} />
      </button>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ "+"

/** A new tab's page: what it can open, the stack's pages first, then the chat files opened lately. The address bar
 * above filters it; ↑ and ↓ move through it and Enter opens the one marked. */
export function NewTabPage({ items, marked, onPick, chat }: { items: Suggestion[]; marked: number; onPick: (s: Suggestion) => void; chat?: boolean }) {
  const go = items.filter((s) => s.kind === 'go')
  const pages = items.filter((s) => s.kind === 'app' || s.kind === 'page')
  const files = items.filter((s) => s.kind === 'file')
  const terminal = items.filter((s) => s.kind === 'terminal')
  const row = (s: Suggestion) => {
    const i = items.indexOf(s)
    const name = s.kind === 'go' ? s.url : s.name
    const icon: TabIcon = s.kind === 'go' || s.kind === 'terminal' ? 'web' : s.kind === 'app' ? 'app' : s.kind === 'page' ? s.icon : 'file'
    return (
      <button key={`${s.kind}-${name}-${i}`} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(s)}
        className={cn('flex h-8 w-full min-w-0 cursor-default items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-text outline-none [&_svg]:text-muted',
          i === marked ? 'bg-hover' : 'hover:bg-hover')}
        data-testid="pane-suggestion" data-kind={s.kind} data-marked={i === marked || undefined}>
        <TabGlyph icon={icon} terminal={s.kind === 'terminal'} />
        <span className="min-w-0 flex-1 truncate">{s.kind === 'go' ? <>Open <span className="font-mono text-xs">{s.url}</span></> : name}</span>
        {s.kind === 'terminal' && <span className="flex-none text-[11px] text-faint">In this change’s folder</span>}
        {s.kind === 'file' && s.path !== s.name && <span className="min-w-0 max-w-[45%] truncate font-mono text-[11px] text-faint">{s.path}</span>}
      </button>
    )
  }
  return (
    <div className="absolute inset-0 overflow-y-auto bg-bg px-4 pt-10" data-testid="new-tab-page">
      <div className="mx-auto flex w-full max-w-[460px] flex-col gap-4">
        {go.length > 0 && <div className="flex flex-col">{go.map(row)}</div>}
        {pages.length > 0 && <Group title={chat ? 'Pages' : 'This change'}>{pages.map(row)}</Group>}
        {files.length > 0 && <Group title="Recent files">{files.map(row)}</Group>}
        {!items.some((s) => s.kind !== 'terminal') && (
          <p className="m-0 px-2.5 text-center text-xs text-muted" data-testid="new-tab-empty">
            Type an address, like example.com. {chat ? 'Files Flow makes in this chat show here too.' : 'Pages of this change and files Flow makes in its chats show here too.'}
          </p>
        )}
        {terminal.length > 0 && <Group title="Terminal">{terminal.map(row)}</Group>}
      </div>
    </div>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="px-2.5 pb-1 text-[11px] font-medium text-faint">{title}</div>
      {children}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the toolbar

export function IconButton({ label, onClick, disabled, children, small, testid }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode; small?: boolean; testid?: string }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} data-testid={testid}
      className={cn('inline-flex flex-none items-center justify-center rounded-md text-muted outline-none transition-colors duration-150 ease-out hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40 [&_svg]:size-3.5',
        small ? 'size-5' : 'size-7')}>
      {children}
    </button>
  )
}

/** The address, in mono; click selects it, Enter goes there. An app's page shows its path only (a page outside the
 * app its host first); a web tab its full address. A new tab's is empty and focused, and says what it takes. */
export function AddressField({ path, outside, readOnly, onGo, placeholder, focus, onDraft, onKey }: {
  path: string
  outside: string | null
  readOnly: boolean
  onGo: (v: string) => void
  placeholder?: string
  /** Focus the field whenever this changes (a new tab). */
  focus?: number | null
  /** What is typed, as it is typed (the new tab's suggestions). */
  onDraft?: (v: string) => void
  /** A key the field does not handle itself: true when the caller did. */
  onKey?: (e: React.KeyboardEvent<HTMLInputElement>) => boolean
}) {
  // What the person typed, until Enter, Escape or leaving the field; otherwise the field shows the page's path. Focus
  // only widens the text: a focus event can arrive late in a window without focus, so it must not reset anything.
  const [draft, setDraftState] = useState<string | null>(null)
  const setDraft = (v: string | null) => (setDraftState(v), onDraft?.(v ?? ''))
  const [focused, setFocused] = useState(false)
  // Unfocused, the path is fitted to the field's width, keeping the end that names the page (a real app's paths carry
  // ids and queries: /organizations/<uuid>/projects?type=…).
  const field = useRef<HTMLInputElement>(null)
  const [fits, setFits] = useState(80)
  useEffect(() => {
    const el = field.current
    if (!el) return
    const ro = new ResizeObserver(() => setFits(Math.max(12, Math.floor(el.clientWidth / charWidth(el)))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    if (focus == null || readOnly) return
    const el = field.current
    if (!el) return
    setDraftState(null)
    el.focus()
    requestAnimationFrame(() => el.select())
  }, [focus]) // eslint-disable-line react-hooks/exhaustive-deps
  const shown = draft ?? (focused ? path : fitPath(path, fits))
  return (
    <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-surface-2 px-2.5 focus-within:ring-2 focus-within:ring-ring/60">
      {outside && !focused && draft == null && <span className="flex-none truncate text-xs text-muted" data-testid="address-outside">{outside}</span>}
      <input ref={field} value={shown} readOnly={readOnly} spellCheck={false} aria-label="Address" title={shown === path ? undefined : path}
        placeholder={placeholder} autoComplete="off"
        onFocus={(e) => {
          if (readOnly) return
          setFocused(true)
          requestAnimationFrame(() => e.target.select())
        }}
        onBlur={() => (setFocused(false), setDraftState(null))}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (onKey?.(e)) return
          if (e.key === 'Enter') {
            onGo(draft ?? path)
            setDraft(null)
            ;(e.target as HTMLInputElement).blur()
          } else if (e.key === 'Escape') {
            // The address's own Esc: the draft goes, and nothing else closes.
            e.preventDefault()
            setDraft(null)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        className="min-w-0 flex-1 bg-transparent font-mono text-xs text-text outline-none placeholder:font-sans placeholder:text-faint read-only:text-muted" data-testid="address" />
    </div>
  )
}

let mono: number | null = null
/** One character's width in the address field's monospace font. */
function charWidth(el: HTMLElement): number {
  if (mono) return mono
  // Measured in the page (a canvas doesn't know the system's ui-monospace).
  const probe = document.createElement('span')
  const css = getComputedStyle(el)
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre', fontFamily: css.fontFamily, fontSize: css.fontSize, fontWeight: css.fontWeight, letterSpacing: css.letterSpacing })
  probe.textContent = '0'.repeat(20)
  document.body.appendChild(probe)
  const w = probe.getBoundingClientRect().width / 20
  probe.remove()
  if (w > 0) mono = w
  return w || 7.2
}

/** ⋯: Copy link and Open in browser for a web page, and Developer tools. A chat's file has no link to copy. */
export function Overflow({ url, wc }: { url: string | null; wc: number | null }) {
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const float = useFloat(open, { width: 192, from: 'end' })
  const box = float.field.ref
  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', close)
    return () => window.removeEventListener('mousedown', close)
  }, [open])
  useEscape(() => setOpen(false), open)
  const web = url != null && /^https?:\/\//.test(url)
  const item = 'flex h-8 w-full cursor-default items-center gap-2 rounded-md px-2 text-left text-[13px] text-text outline-none hover:bg-hover focus-visible:bg-hover [&_svg]:size-3.5 [&_svg]:text-muted'
  return (
    <div {...float.field} className="flex-none">
      <IconButton label="More" onClick={() => setOpen(!open)}><MoreHorizontal /></IconButton>
      {open && (
        <div {...float.list} role="menu" className="rounded-xl border border-border-strong bg-surface p-1 shadow-lg" data-testid="browser-menu">
          {web && (
            <>
              <button role="menuitem" className={item} onClick={() => {
                void flow().app.copy(url)
                setCopied(true)
                setTimeout(() => (setCopied(false), setOpen(false)), 700)
              }}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : 'Copy link'}</button>
              <button role="menuitem" className={item} onClick={() => (void flow().app.external(url), setOpen(false))}><ExternalLink />Open in browser</button>
            </>
          )}
          <button role="menuitem" className={item} onClick={() => (wc != null && void flow().app.devtools(wc), setOpen(false))}><SquareTerminal />Developer tools</button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ a tab's page

/** One tab's webview, in the tab's own session. Hidden tabs stay loaded. A chat's file loads with no preload in the
 * files profile, which the main process locks down (preview.ts). */
export function WebTab({ tab, visible, onRef, onPatch }: { tab: Tab; visible: boolean; onRef: (el: WebviewEl | null) => void; onPatch: (p: Partial<Tab>) => void }) {
  const ref = useRef<WebviewEl | null>(null)
  const patch = useRef(onPatch)
  patch.current = onPatch
  const attached = useRef(false)
  const loaded = useRef(0)
  const next = useRef(tab.next)
  next.current = tab.next
  const loadNext = () => {
    const el = ref.current
    const n = next.current
    if (!el || !attached.current || !n || loaded.current === n.n) return
    loaded.current = n.n
    el.loadURL(n.url).catch(() => {}) // superseded by a newer load (ERR_ABORTED); did-fail-load reports real failures
  }
  useEffect(loadNext, [tab.next]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current
    if (!el) return
    onRef(el)
    const nav = () => patch.current({ url: el.getURL(), back: el.canGoBack(), forward: el.canGoForward(), failed: null })
    const ready = () => {
      attached.current = true
      patch.current({ wc: el.getWebContentsId(), title: el.getTitle() })
      nav()
      loadNext()
    }
    const title = (e: Event) => patch.current({ title: (e as Event & { title: string }).title })
    const favicon = (e: Event) => {
      const u = (e as Event & { favicons: string[] }).favicons?.[0]
      patch.current({ favicon: u && /^https?:/.test(u) ? faviconUrl(el.getWebContentsId(), u) : null })
    }
    const fail = (e: Event) => {
      const ev = e as Event & { errorCode: number; isMainFrame: boolean }
      // -3 is an aborted load (a redirect, a new navigation), not a failure.
      if (ev.isMainFrame && ev.errorCode !== -3) patch.current({ failed: tab.kind === 'file' ? 'Flow could not open this file. It may have been moved or deleted.' : tab.kind === 'web' && !tab.base ? 'It did not answer. Check the address, or try again.' : 'It did not answer. It may be restarting.' })
    }
    el.addEventListener('dom-ready', ready)
    el.addEventListener('did-navigate', nav)
    el.addEventListener('did-navigate-in-page', nav)
    el.addEventListener('page-title-updated', title)
    el.addEventListener('page-favicon-updated', favicon)
    el.addEventListener('did-fail-load', fail)
    return () => {
      el.removeEventListener('dom-ready', ready)
      el.removeEventListener('did-navigate', nav)
      el.removeEventListener('did-navigate-in-page', nav)
      el.removeEventListener('page-title-updated', title)
      el.removeEventListener('page-favicon-updated', favicon)
      el.removeEventListener('did-fail-load', fail)
      onRef(null)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // A webview must not be display:none (it stops painting and loses its size); a hidden tab moves out of sight. Only
  // the web pages of a stack, and typed addresses, may open popups (a sign-in); a chat's file never does, and has
  // Chromium's PDF viewer (plugins).
  return (
    <webview ref={ref as never} src={tab.src ?? 'about:blank'} partition={tab.partition ?? undefined}
      {...(tab.kind === 'file' ? { plugins: 'true' as never } : { allowpopups: 'true' as never })} data-testid="browser-view" data-kind={tab.kind}
      className={cn('absolute inset-0 h-full w-full', !visible && 'invisible')} />
  )
}
