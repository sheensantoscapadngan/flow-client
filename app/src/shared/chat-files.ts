// A chat's own folder of files (design.md section 37): what its agent made for the person to look at (a page, a demo,
// a chart), kept in Flow's data outside every repository, and shown beside the chat. A card's chats keep theirs in the
// task folder (`chat-files/<id>/`, the Plan chat's and Flow's own discussion's `chat-files/main/`), a repository chat in its own folder
// (`.chats/<id>/files/`); lib/flowchats.py is the engine's side. This file names a chat by its key (the contract's,
// shared/pane-tabs.ts), finds the paths a reply names inside its folder, and picks the files a reply offers.
import type { ChatTurn } from './chat'
import { IMAGE, OPENABLE } from './pane-tabs'

/** Where a chat is: a card's (`card` is the card's key, with its machine for another machine's) or a repository's. */
export type ChatPlace = { kind: 'card'; card: string; id: string } | { kind: 'repo'; id: string }

const CARD_CHAT = /^(.+)\/chat:(main|c[1-9][0-9]{0,5})$/
// The engine names a repository chat rc-<8 hex digits>; the demo data's ids are shorter.
const REPO_CHAT = /^repo-chat:(rc-[0-9a-z]{1,32})$/

/** The key of the chat a session is on, or null for a conversation with no folder of files (a finding's thread,
 * setting up how a repo runs, Repair). The plan's and the discussion's conversations share the folder `main`. */
export function chatKey(task: string, session: string): string | null {
  if (session === 'repo') return REPO_CHAT.test(`repo-chat:${task}`) ? `repo-chat:${task}` : null
  if (!task) return null
  if (session === 'plan' || session === 'discuss') return `${task}/chat:main`
  const m = /^chat:(c[1-9][0-9]{0,5})$/.exec(session)
  return m ? `${task}/chat:${m[1]}` : null
}

export function parseChat(chat: string): ChatPlace | null {
  const repo = REPO_CHAT.exec(chat)
  if (repo) return { kind: 'repo', id: repo[1] }
  const card = CARD_CHAT.exec(chat)
  return card && !card[1].includes('/') ? { kind: 'card', card: card[1], id: card[2] } : null
}

/** The pane a chat opens things in: its card's for a card chat, its own (ChatPane) for a repository chat. */
export function paneKey(chat: string): string {
  const p = parseChat(chat)
  return p?.kind === 'card' ? p.card : chat
}

/** A path inside a chat's folder, as the engine takes it: relative, climbing nowhere. Null for anything else. */
export function cleanPath(rel: string): string | null {
  if (!rel || rel.startsWith('/') || /[\\\0]/.test(rel)) return null
  const parts = rel.split('/')
  return parts.some((p) => p === '' || p === '.' || p === '..') ? null : rel
}

/** The end of a chat folder's absolute path on whichever machine it is: `/<task>/chat-files/<id>/` for a card's chat
 * (the task folder is named after the card), `/.chats/<id>/files/` for a repository chat. */
function marker(place: ChatPlace): string {
  if (place.kind === 'repo') return `/.chats/${place.id}/files/`
  const name = place.card.slice(place.card.lastIndexOf(':') + 1)
  return `/${name}/chat-files/${place.id}/`
}

/**
 * Where `path`, as a reply names it, is in the chat's folder: an absolute path into the folder, or (`relative`) a
 * relative one, taken as the folder's. Null for anything else (a file in the repository, another chat's, a URL).
 */
export function inChatFolder(chat: string, path: string, relative = false): string | null {
  const place = parseChat(chat)
  if (!place) return null
  let p = path.trim()
  try {
    p = decodeURI(p)
  } catch {
    // a stray % is a character of the name
  }
  p = p.replace(/^file:\/\//, '')
  const at = p.lastIndexOf(marker(place))
  if (at >= 0 && p.startsWith('/')) return cleanPath(p.slice(at + marker(place).length))
  if (!relative || /^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith('/') || p.startsWith('~')) return null
  return cleanPath(p.replace(/^(\.\/)+/, ''))
}

/** A reply's Markdown names a file of its chat's folder by this address, which the reply's own Markdown renderer lets
 * through (it keeps only web addresses) and the chat's image and link components turn back into the file
 * (components/ChatFiles.tsx). `.invalid` is never a real host. */
export const CHAT_FILE_PREFIX = 'https://chat-file.invalid/'

/**
 * The reply as its renderer reads it: an image or a link whose target is in the chat's folder points at
 * CHAT_FILE_PREFIX + its path. An image's relative path is taken as the folder's; a link's is left alone (it is
 * likely a file of the repository). Code is left as it is.
 */
export function chatMarkdown(text: string, chat: string | null): string {
  if (!chat) return text
  const address = (path: string) => CHAT_FILE_PREFIX + path.split('/').map(encodeURIComponent).join('/')
  /** A path of the chat's folder named on its own reads as a short link with the file's name, as its chip does. */
  const short = (path: string) => `[${(path.split('/').pop() ?? path).replace(/[[\]\\]/g, '\\$&')}](${address(path)})`
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => {
      if (i % 2) {
        // Inline code that is nothing but a path of the chat's folder; fenced code stays as it is.
        const path = !part.startsWith('```') ? inChatFolder(chat, part.slice(1, -1)) : null
        return path && part.slice(1, -1).trim().startsWith('/') ? short(path) : part
      }
      return part
        .replace(/(!?)(\[[^\]\n]*\])\(\s*<?([^)\s>]+)>?((?:\s+"[^"\n]*")?)\s*\)/g, (all, bang: string, label: string, dest: string, title: string) => {
          const path = /^https?:/i.test(dest) ? null : inChatFolder(chat, dest, Boolean(bang))
          return path ? `${bang}${label}(${address(path)}${title})` : all
        })
        // A bare absolute path in the prose (not a link's target or label), less any sentence punctuation after it.
        .replace(/(^|[\s>])(\/[^\s()[\]<>`'"]+?)([.,;:!?]*)(?=$|[\s)])/gm, (all, lead: string, raw: string, tail: string) => {
          const path = inChatFolder(chat, raw)
          return path ? `${lead}${short(path)}${tail}` : all
        })
    })
    .join('')
}

/** The path in the chat's folder a CHAT_FILE_PREFIX address names, or null for any other address. */
export function chatFileOf(href: string): string | null {
  if (!href.startsWith(CHAT_FILE_PREFIX)) return null
  try {
    return cleanPath(href.slice(CHAT_FILE_PREFIX.length).split('/').map(decodeURIComponent).join('/'))
  } catch {
    return null
  }
}

/** What an image in a reply shows: a page on the web (asked for first, since loading it tells that server the reply
 * was read), a file in the chat's folder (its address is renderer/src/api.ts fileUrl's), or nothing it can show. */
export type ImageSource = { kind: 'web'; url: string } | { kind: 'file'; chat: string; path: string } | null

export function imageSource(chat: string | null, src: string): ImageSource {
  if (src.startsWith(CHAT_FILE_PREFIX) || !/^https?:\/\//i.test(src)) {
    const path = !chat ? null : src.startsWith(CHAT_FILE_PREFIX) ? chatFileOf(src) : inChatFolder(chat, src, true)
    return path ? { kind: 'file', chat: chat!, path } : null
  }
  return { kind: 'web', url: src }
}

/** The address a web image is fetched through, by the main process (the window itself loads nothing from the web). */
export function webImageUrl(url: string): string {
  return `flow-file://image/?${new URLSearchParams({ u: url })}`
}

export type FileKind = 'image' | 'page' | 'pdf' | 'markdown'

export interface ChatFile {
  /** Its path inside the chat's folder. */
  path: string
  name: string
  kind: FileKind
}

export function fileKind(path: string): FileKind {
  if (IMAGE.test(path)) return 'image'
  if (/\.pdf$/i.test(path)) return 'pdf'
  if (/\.(md|markdown)$/i.test(path)) return 'markdown'
  return 'page'
}

// An absolute path in prose: up to whitespace, a quote, a bracket or a backtick; trailing punctuation is the sentence's.
const PATHS = /(?:file:\/\/)?\/[^\s`'"<>()[\]{}]+/g

/**
 * The files a turn offers under its reply: what it wrote (an edit's or a new file's path) or named in its words, in
 * the chat's own folder and of a kind that opens (OPENABLE), each once, in the order they came.
 */
export function turnFiles(chat: string | null, t: ChatTurn): ChatFile[] {
  if (!chat || t.state === 'running') return []
  const seen = new Map<string, ChatFile>()
  const add = (raw: string) => {
    const path = inChatFolder(chat, raw.replace(/[.,;:!?]+$/, ''))
    if (!path || !OPENABLE.test(path) || seen.has(path)) return
    seen.set(path, { path, name: path.split('/').pop()!, kind: fileKind(path) })
  }
  for (const s of t.steps) {
    if (s.type === 'tool' && s.call.kind === 'edit' && s.call.status !== 'error') for (const d of s.call.diff ?? []) add(d.path)
    else if (s.type === 'text') for (const m of s.text.match(PATHS) ?? []) add(m)
  }
  return [...seen.values()]
}
