// What a chat's agent made for the person, shown in its reply (design.md section 37): the reply's images inline, its
// links opening beside the chat, and the files the turn wrote or named as chips under the reply. Images open in the
// media viewer; anything else opens as a tab in the pane (chat-open.ts). The chat's folder is served by the main
// process (main/chat-files.ts).
import { AppWindow, FileText, Image as ImageIcon, NotebookText } from 'lucide-react'
import { createContext, useContext, useState, type MouseEvent } from 'react'
import { chatFileOf, imageSource, webImageUrl, type ChatFile, type FileKind } from '../../../shared/chat-files'
import { IMAGE } from '../../../shared/pane-tabs'
import { fileUrl, flow, READ_EACH_TIME } from '../api'
import { openFromChat } from '../chat-open'
import { keys, mod } from '../os'
import type { Zoomed } from './Media'

export interface ChatFilesValue {
  /** The chat's key (shared/chat-files.ts chatKey): its folder, and the pane its things open in. */
  chat: string
  /** Opens a picture in the media viewer. */
  view: (z: Zoomed) => void
  /** Which version of each file its turns know (shared/chat-files.ts fileStamps). */
  stamps: ReadonlyMap<string, string>
  /** Opens a file in Flow's own window, for a chat with no pane beside it: the small window over other apps
   * (views/Overlay.tsx), where a web page opens in the browser. */
  away?: (file: string) => void
}

/** The chat a reply belongs to; none (a finding's thread) shows links and images as it always did. */
export const ChatFilesContext = createContext<ChatFilesValue | null>(null)

const IN_BROWSER = `${keys('⌘')}-click to open it in your browser`

/** A file of the chat's folder, by the version its turns know, the same wherever it shows (its reply, its chip, the
 * viewer, its tab): a file written again under its name is a new address, read again, and one left alone keeps its
 * address and what the window kept of it. One no turn wrote or named is read each time. */
export function chatFileSeen(ctx: ChatFilesValue | null, path: string): string | null {
  return ctx?.stamps.get(path) ?? READ_EACH_TIME
}

/**
 * A link in a reply: a web page opens as a tab beside the chat (⌘-click, Ctrl-click on Linux, in the browser); a
 * file of the chat's folder opens as its tab, or in the viewer when it is a picture. Without a chat, or with no pane
 * beside it, a web page opens in the browser.
 */
export function useChatLink(): ((href: string, e: MouseEvent) => boolean) | null {
  const ctx = useContext(ChatFilesContext)
  if (!ctx) return null
  return (href, e) => {
    const path = chatFileOf(href)
    if (path) {
      if (IMAGE.test(path)) ctx.view({ src: fileUrl({ chat: ctx.chat }, path, chatFileSeen(ctx, path)), caption: path.split('/').pop() })
      else openFile(ctx, path)
      return true
    }
    if (!/^https?:\/\//i.test(href)) return false
    if (ctx.away || mod(e)) void flow().openExternal(href)
    else openFromChat(ctx.chat, { kind: 'url', url: href })
    return true
  }
}

/** A file of the chat's folder: beside the chat, or in Flow's own window when nothing is beside it. */
function openFile(ctx: ChatFilesValue, path: string) {
  if (ctx.away) ctx.away(path)
  else openFromChat(ctx.chat, { kind: 'file', chat: ctx.chat, path, seen: chatFileSeen(ctx, path) })
}

/** A link's hover text in a chat: where a click opens it. */
export function chatLinkTitle(ctx: ChatFilesValue | null, href: string): string | undefined {
  const file = chatFileOf(href)
  if (file) return ctx?.away && !IMAGE.test(file) ? 'Opens in Flow' : 'Opens beside the chat'
  if (!/^https?:\/\//i.test(href)) return undefined
  return ctx?.away ? href : `${href}\nOpens beside the chat. ${IN_BROWSER}.`
}

/**
 * An image in a reply. A file of the chat's folder shows at once; one from the web waits for a click (loading it
 * would tell that server the reply was read), then comes through the app. A click on a shown image opens the viewer.
 * One that cannot be shown is its words.
 */
export function ChatImage({ src = '', alt = '' }: { src?: string; alt?: string }) {
  const ctx = useContext(ChatFilesContext)
  const [asked, setAsked] = useState(false)
  // The address that could not be shown: a file written again later is a new one, tried again.
  const [failed, setFailed] = useState<string | null>(null)
  const source = imageSource(ctx?.chat ?? null, src)
  const url = !source ? null : source.kind === 'web' ? webImageUrl(source.url) : fileUrl({ chat: source.chat }, source.path, chatFileSeen(ctx, source.path))
  if (!source || !url || failed === url)
    return <span className="text-muted" data-testid="chat-image-missing">{alt || src.split('/').pop()}</span>
  if (source.kind === 'web' && !asked) {
    let host = source.url
    try {
      host = new URL(source.url).host
    } catch {
      // shown as written
    }
    return (
      <button type="button" className="chip inline-flex items-center gap-1.5" onClick={() => setAsked(true)} title={source.url} data-testid="chat-image-ask">
        <ImageIcon className="size-3.5 text-muted" aria-hidden />
        {alt ? `Show “${alt}” from ${host}` : `Show the image from ${host}`}
      </button>
    )
  }
  const open = () => ctx?.view({ src: url, caption: alt || undefined })
  // The picture itself is the button: in a block of its own, so its max width is the reply's (a button around it would
  // shrink to fit and leave it no width).
  return (
    <span className="my-1 block">
      <img src={url} alt={alt} title={alt || undefined} role="button" tabIndex={0} draggable={false} data-testid="chat-image"
        className="block max-h-[360px] max-w-full cursor-zoom-in rounded-lg border border-border bg-surface-2 object-contain outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        onClick={open} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), open())} onError={() => setFailed(url)} />
    </span>
  )
}

const ICON: Record<FileKind, typeof FileText> = { image: ImageIcon, page: AppWindow, pdf: FileText, markdown: NotebookText }

/** The files a turn made, under its reply: a picture opens in the viewer (paging through the turn's pictures), anything
 * else as a tab beside the chat. */
export function FileChips({ files }: { files: ChatFile[] }) {
  const ctx = useContext(ChatFilesContext)
  if (!ctx || !files.length) return null
  const src = (f: ChatFile) => fileUrl({ chat: ctx.chat }, f.path, chatFileSeen(ctx, f.path))
  const images = files.filter((f) => f.kind === 'image').map((f) => ({ src: src(f), caption: f.name }))
  const open = (f: ChatFile) =>
    f.kind === 'image' ? ctx.view({ src: src(f), caption: f.name, items: images })
      : openFile(ctx, f.path)
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="file-chips">
      {files.map((f) => {
        const Icon = ICON[f.kind]
        return (
          <button key={f.path} type="button" onClick={() => open(f)} title={f.kind === 'image' ? `View ${f.path}` : `Open ${f.path} ${ctx.away ? 'in Flow' : 'beside the chat'}`}
            className="inline-flex h-8 max-w-[240px] cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-2.5 text-[12px] text-text outline-none transition-colors duration-150 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60"
            data-testid="file-chip" data-path={f.path} data-kind={f.kind}>
            <Icon className="size-3.5 shrink-0 text-muted" aria-hidden />
            <span className="truncate">{f.name}</span>
          </button>
        )
      })}
    </div>
  )
}
