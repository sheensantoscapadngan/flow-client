// A chat's own files, served to the pane's locked-down profile (FILES_PARTITION) on flow-file://<chat>/<path>
// (design.md section 37). The bytes come from the chat's machine (its flow home answers only from that chat's folder,
// lib/flowhome.py chat_file); this file gives each the right type, renders Markdown as a page in Flow's look, and keeps
// what a page can reach to its own folder and a few libraries' CDNs.
import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'
import type { Session } from 'electron'
import { cleanPath, parseChat, type ChatPlace } from '../shared/chat-files'
import { chatOfHost, FILES_SCHEME, IMAGE } from '../shared/pane-tabs'

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', svg: 'image/svg+xml', pdf: 'application/pdf',
  md: 'text/html; charset=utf-8', markdown: 'text/html; charset=utf-8',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json', map: 'application/json', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  xml: 'application/xml', wasm: 'application/wasm', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg'
}

/** A file's type by its name (Markdown is served as the page it renders to); anything unknown is bytes to save. */
export function mimeOf(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  return MIME[ext] ?? 'application/octet-stream'
}

/** Where a generated page's libraries may come from: the CDNs a page made for learning or a demo uses. */
export const CDNS = ['https://cdn.jsdelivr.net', 'https://unpkg.com', 'https://cdnjs.cloudflare.com', 'https://esm.sh',
  'https://fonts.googleapis.com', 'https://fonts.gstatic.com']

/**
 * A page from a chat's folder: its own folder ('self', which is that chat alone: each chat is its own origin) and the
 * CDNs, and nothing else. It may run inline scripts, eval (some charting and templating libraries need it), workers
 * and its own frames; it cannot send anything anywhere but those (no fetch, image, form or socket to any other
 * address), so it never reaches Flow, the card's app, another chat's files or the person's own files.
 */
export const PAGE_CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: ${CDNS.join(' ')}`,
  `style-src 'self' 'unsafe-inline' ${CDNS.join(' ')}`,
  `font-src 'self' data: ${CDNS.join(' ')}`,
  `img-src 'self' data: blob: ${CDNS.join(' ')}`,
  "media-src 'self' data: blob:",
  `connect-src 'self' ${CDNS.join(' ')}`,
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ')

/** Markdown rendered here runs nothing: its pictures from its folder, its styles inline. */
export const MARKDOWN_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'self'; form-action 'none'"

export interface ChatFileRequest {
  chat: string
  place: ChatPlace
  path: string
  /** The version the address names (renderer/src/api.ts fileUrl `seen`), or null for one read each time. */
  seen: string | null
}

/** The chat and the path inside its folder a flow-file address names, or null when it names none. */
export function chatFileRequest(url: string): ChatFileRequest | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== `${FILES_SCHEME}:`) return null
  const chat = chatOfHost(u.hostname)
  const place = chat ? parseChat(chat) : null
  if (!chat || !place) return null
  let path: string | null
  try {
    path = cleanPath(u.pathname.slice(1).split('/').map(decodeURIComponent).join('/'))
  } catch {
    return null
  }
  return path ? { chat, place, path, seen: u.searchParams.get('seen') || null } : null
}

/** What serves a chat's file: the DataSource's chatFile (the card's own machine for a card's chat). */
export interface ChatFiles {
  chatFile?(name: string, chat: string, path: string, range: string | null): Promise<Response>
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })

/**
 * The response for a chat's file. `images`: only pictures (the app's own window shows a reply's images inline and
 * nothing else of the folder).
 */
export async function chatFileResponse(files: ChatFiles, req: ChatFileRequest, range: string | null, opts: { images?: boolean; dark?: boolean } = {}): Promise<Response> {
  if (opts.images && !IMAGE.test(req.path)) return notFound()
  if (!files.chatFile) return notFound()
  const { place, path } = req
  const r = await files.chatFile(place.kind === 'card' ? place.card : place.id, place.kind === 'card' ? place.id : 'repo', path, range).catch(() => null)
  if (!r?.ok) {
    void r?.body?.cancel().catch(() => {})
    return notFound()
  }
  // An address that names a version is that version for good: the window keeps it. One without is read each time.
  const headers = new Headers({ 'Content-Type': mimeOf(path), 'X-Content-Type-Options': 'nosniff',
    'Cache-Control': req.seen ? 'private, max-age=31536000, immutable' : 'no-store' })
  if (/\.(md|markdown)$/i.test(path)) {
    headers.set('Content-Security-Policy', MARKDOWN_CSP)
    return new Response(markdownPage(await r.text(), path.split('/').pop()!), { headers })
  }
  // A PDF opens in Chromium's own viewer, which a policy on its response would stop.
  if (/^(text\/html|image\/svg)/.test(mimeOf(path))) headers.set('Content-Security-Policy', PAGE_CSP)
  if (opts.images) headers.set('Access-Control-Allow-Origin', '*')
  for (const h of ['Content-Range', 'Accept-Ranges', 'Content-Length']) {
    const v = r.headers.get(h)
    if (v) headers.set(h, v)
  }
  return new Response(r.body, { status: r.status, headers })
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** A Markdown file as a page in Flow's look, light and dark as the system is. Raw HTML in it shows as text, and a
 * link to a script (javascript:) goes nowhere (micromark's defaults). */
export function markdownPage(md: string, title: string): string {
  const body = micromark(md, { extensions: [gfm()], htmlExtensions: [gfmHtml()] })
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>
:root { color-scheme: light dark; --bg: #ffffff; --text: #0a0a0a; --muted: #737373; --border: rgb(0 0 0 / 8%); --surface-2: #f5f5f5; --link: #2563eb; }
@media (prefers-color-scheme: dark) { :root { --bg: #0a0a0a; --text: #f0f0f0; --muted: #acacac; --border: #ffffff12; --surface-2: #262626; --link: #60a5fa; } }
html { background: var(--bg); }
body { margin: 0 auto; max-width: 760px; padding: 32px 24px 64px; color: var(--text); background: var(--bg);
  font: 14px/1.65 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
h1, h2, h3, h4 { line-height: 1.3; font-weight: 600; margin: 1.6em 0 .5em; }
h1 { font-size: 22px; margin-top: 0; } h2 { font-size: 17px; } h3 { font-size: 15px; } h4 { font-size: 14px; }
p, ul, ol, table, pre, blockquote { margin: 0 0 1em; }
ul, ol { padding-left: 1.4em; } li { margin: .25em 0; }
a { color: var(--link); text-decoration: none; } a:hover { text-decoration: underline; }
code { font: 12.5px/1.5 'SF Mono', ui-monospace, Menlo, monospace; background: var(--surface-2); border-radius: 4px; padding: .1em .35em; }
pre { background: var(--surface-2); border-radius: 10px; padding: 12px 14px; overflow-x: auto; }
pre code { background: none; padding: 0; }
blockquote { border-left: 3px solid var(--border); padding-left: 12px; color: var(--muted); }
table { border-collapse: collapse; display: block; overflow-x: auto; }
th, td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; vertical-align: top; }
th { background: var(--surface-2); font-weight: 600; }
hr { border: 0; border-top: 1px solid var(--border); margin: 2em 0; }
img { max-width: 100%; border-radius: 8px; }
input[type=checkbox] { margin: 0 .4em 0 0; }
</style></head><body>${body}</body></html>`
}

// Loopback and private addresses: the card's app, Flow's own service, the router. No file page reaches them.
const PRIVATE_HOST = /^(localhost|.*\.localhost|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[(::1?|f[cd][0-9a-f]*:.*|fe80:.*)\])$/i

/** Whether the files profile refuses a request outright, whatever a page's policy says: any address on this machine
 * or the local network, a file of this machine, and Flow's own other files (only chats' addresses are served there). */
export function refusedInFiles(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return true
  }
  // Chromium's PDF viewer is its own extension.
  if (['data:', 'blob:', 'about:', 'chrome-extension:', 'chrome:'].includes(u.protocol)) return false
  if (u.protocol === `${FILES_SCHEME}:`) return !chatOfHost(u.hostname)
  if (!['https:', 'http:', 'wss:', 'ws:'].includes(u.protocol)) return true
  return PRIVATE_HOST.test(u.hostname)
}

/**
 * The files profile: flow-file serves chats' files there and nothing else; a request to this machine or the local
 * network is refused; no page gets the camera, the microphone, notifications or anything else it asks for.
 */
export function lockDownFiles(ses: Session, files: () => Promise<ChatFiles>) {
  ses.protocol.handle(FILES_SCHEME, async (req) => {
    const r = chatFileRequest(req.url)
    return r ? chatFileResponse(await files(), r, req.headers.get('range')) : notFound()
  })
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: refusedInFiles(details.url) }))
  ses.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'fullscreen'))
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen')
}
