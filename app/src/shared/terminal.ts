// Terminals inside the app (design.md, "Terminals"): what the window and the main process agree on, kept free of Node,
// Electron and React so it is unit-tested. The terminals themselves live in the main process (main/terminals.ts), one
// lib/flowpty.py each; the window only shows them (components/Terminal.tsx).

import { linkTarget } from './browser'
import { repoLabel, type RepoChat } from './chats'
import { validHost } from './link'
import { toCardRepos } from './multi'
import type { Repo } from './repos'

/** Where a terminal opens. The window names a card (the main process finds its folder and machine), the home folder,
 * one of the repositories the app knows, another machine Flow has (its home folder there), or a test of a card to
 * replay (the card's Flow says what that runs, and where); never a folder or a command line of its own. */
export type TermWhere = { kind: 'card'; card: string } | { kind: 'home' } | { kind: 'repo'; repo: string } | { kind: 'machine'; machine: string }
  | { kind: 'replay'; card: string; scenario: string }

export type TermState = 'starting' | 'running' | 'ended' | 'failed'

/** One terminal, as the window shows it. */
export interface TermInfo {
  id: string
  /** The pane it belongs to: the card's key, HOME_PANE for the terminals outside any card, or a card's replay
   * (replayPane), which is the browser pane's replay tab and in no panel. */
  pane: string
  /** Its number in the pane: "Terminal" is 1, then "Terminal 2". */
  n: number
  /** Where it runs, for its tooltip and an ended line: the folder (with ~ for the home folder). */
  folder: string
  /** The machine it runs on, for a card on another machine and for one opened on a machine; null on this computer. */
  machine: string | null
  /** The repository it was opened for, as the window named it (its checkout); null for a card's and the home folder's. */
  repo: string | null
  /** That repository's name when it is not on this computer, so the terminal opened in the home folder instead. */
  missing: string | null
  state: TermState
  /** How the shell ended (state ended). */
  code: number | null
  /** Why it did not start or the connection ended, in plain words (state failed). */
  error: string | null
  /** What ssh said, for a Details disclosure. */
  details: string | null
  /** What its program asked its keys to be (termkeys.ts): 0 until one asks. */
  keys: number
}

/** The pane of the terminals opened outside any card (the bottom panel). */
export const HOME_PANE = 'terminals'

const REPLAY_PANE = 'replay:'
/** The pane of a card's replay: one terminal at a time (design.md section 41). */
export const replayPane = (card: string): string => `${REPLAY_PANE}${card}`
/** The card a pane's terminals belong to; null outside any card. */
export const cardOfPane = (pane: string): string | null =>
  pane === HOME_PANE ? null : pane.startsWith(REPLAY_PANE) ? pane.slice(REPLAY_PANE.length) : pane

/** How much of each terminal's output the main process keeps for a window that comes back (a reload, another card). */
export const SCROLLBACK_BYTES = 512 * 1024

/** The tab's name: "Terminal", then "Terminal 2", "Terminal 3". */
export function termTitle(n: number): string {
  return n <= 1 ? 'Terminal' : `Terminal ${n}`
}

/** The number for a new terminal in a pane: one after the highest open, so a name is never reused while it shows. */
export function nextNumber(taken: number[]): number {
  return taken.length ? Math.max(...taken) + 1 : 1
}

/** What the list of machines calls this computer (shared/machines.ts MachineEntry.id): never another machine. */
const THIS_ID = 'local'

/** A request from the window, read strictly: anything else is refused. */
export function toWhere(v: unknown): TermWhere | null {
  if (!v || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (r.kind === 'home') return { kind: 'home' }
  if (r.kind === 'card' && typeof r.card === 'string' && r.card.trim() && r.card.length <= 300) return { kind: 'card', card: r.card }
  if (r.kind === 'repo' && typeof r.repo === 'string' && r.repo.trim() && r.repo.length <= 1000) return { kind: 'repo', repo: r.repo }
  // A machine by the name ssh knows it by; the main process opens it only when it is one of Flow's machines.
  if (r.kind === 'machine' && validHost(r.machine) && r.machine !== THIS_ID) return { kind: 'machine', machine: r.machine }
  if (r.kind === 'replay' && typeof r.card === 'string' && r.card.trim() && r.card.length <= 300 && typeof r.scenario === 'string' && /^[THX]\d+$/.test(r.scenario))
    return { kind: 'replay', card: r.card, scenario: r.scenario }
  return null
}

/** The pane a terminal opened at `where` belongs to. */
export function paneOfWhere(where: TermWhere): string {
  return where.kind === 'card' ? where.card : where.kind === 'replay' ? replayPane(where.card) : HOME_PANE
}

/** The page a terminal is asked for from, and what "a terminal here" means on it. */
export interface TermHere {
  /** Tells one card or chat from another, and every other page (Build, Review, Chat's list, Machines, Settings) apart
   * from both: a panel hidden and shown again on the same one comes back exactly as it was. */
  page: string
  /** Where a new terminal opens. */
  start: TermWhere
  /** The open chat's repositories that are on this computer, in the chat's order; none on any other page. */
  repos: { path: string; name: string }[]
  /** The names of the open chat's repositories that are not on this computer (Flow gets one with the chat's first
   * message). */
  away: string[]
  /** The machine whose page this is, when it is not this computer: a terminal here is one on it. */
  machine?: { id: string; name: string } | null
}

/** A card: its own folder, on its own machine. */
export function onCard(card: string): TermHere {
  return { page: `card:${card}`, start: { kind: 'card', card }, repos: [], away: [] }
}

/** Everywhere else. In an open chat a terminal opens in the chat's first repository that is on this computer; in a
 * chat with none of them here, and on every page about nothing in particular, in the home folder. */
export function outsideCards(chat?: Pick<RepoChat, 'id' | 'repos' | 'machine'> | null): TermHere {
  // A chat on another machine: its repositories are folders there, so a terminal here is one on that machine.
  if (chat?.machine) return { ...onMachine({ id: chat.machine, name: chat.machine }), page: `chat:${chat.id}` }
  const repos = (chat?.repos ?? []).flatMap((r) => (r.repo ? [{ path: r.repo, name: repoLabel(r) }] : []))
  return {
    page: chat ? `chat:${chat.id}` : '',
    start: repos.length ? { kind: 'repo', repo: repos[0].path } : { kind: 'home' },
    repos,
    away: (chat?.repos ?? []).filter((r) => !r.repo).map(repoLabel)
  }
}

/** Another machine's page (Machines): a terminal there is one on that machine, in its home folder. */
export function onMachine(m: { id: string; name: string }): TermHere {
  return { page: `machine:${m.id}`, start: { kind: 'machine', machine: m.id }, repos: [], away: [], machine: { id: m.id, name: m.name } }
}

/**
 * What showing a panel shows: one of its terminals, or a new one. With none it opens one here. With some, it comes
 * back as the person left it (`was`: the one that was up, and the page it was hidden on). The one exception is a page
 * about one place, asked from elsewhere: a chat about a repository, or another machine's page. The terminal is then in
 * that repository, or on that machine: the latest one already there or a new one beside the others, since a shell
 * somewhere else is not what the button offered.
 */
export function termToShow(list: (Pick<TermInfo, 'id' | 'repo'> & { machine?: string | null })[], here: TermHere,
  was: { up: string | null; page: string | null }): { show: string } | { open: TermWhere } {
  if (!list.length) return { open: here.start }
  const up = list.find((t) => t.id === was.up) ?? list[list.length - 1]
  const at = here.machine?.id ?? null
  const inPlace = (t: (typeof list)[number]) => (at ? t.machine === at : here.repos.some((r) => r.path === t.repo))
  if ((!here.repos.length && !at) || was.page === here.page || inPlace(up)) return { show: up.id }
  const there = [...list].reverse().find(inPlace)
  return there ? { show: there.id } : { open: here.start }
}

/** What the terminal button and ⌘K say on a card. */
export function cardLabel(shown: boolean, kind: 'build' | 'review'): string {
  const what = kind === 'review' ? 'review' : 'change'
  return shown ? `Hide this ${what}’s terminals` : `Terminal in this ${what}’s folder`
}

/** What they say everywhere else: what a click does now (`next`, termToShow's answer). */
export function outsideLabel(shown: boolean, next: ReturnType<typeof termToShow>, here: TermHere): string {
  if (shown) return 'Hide the terminals'
  return 'show' in next ? 'Show the terminals' : `Terminal ${placeWords(here)}`
}

/** What a panel's "+" says it opens. */
export function anotherLabel(here: TermHere): string {
  return here.start.kind === 'card' ? 'New terminal' : `New terminal ${placeWords(here)}`
}

const placeWords = (here: TermHere) =>
  here.machine ? `on ${here.machine.name}` : here.repos.length ? `in ${here.repos[0].name}’s folder` : 'in your home folder'

/** A terminal's tab: "Terminal 2", and in the panel outside cards, where shells on several computers sit side by
 * side, the machine of one that is not on this computer ("Terminal 2 · build-box"). A card's are all on its machine. */
export function tabName(t: Pick<TermInfo, 'n' | 'pane' | 'machine'>): string {
  return t.pane === HOME_PANE && t.machine ? `${termTitle(t.n)} · ${t.machine}` : termTitle(t.n)
}

/** A machine Flow has, as the panel's "+▾" offers it: its name, and whether it answered when last asked. */
export interface TermMachine {
  id: string
  name: string
  reachable: boolean
}

/** The machines a terminal can be opened on besides this computer, in the list's order. */
export function otherMachines(list: { id: string; name: string; host?: string | null; this: boolean; reachable: boolean }[] | null | undefined): TermMachine[] {
  return (list ?? []).filter((m) => !m.this && validHost(m.id) && m.id !== THIS_ID).map((m) => ({ id: m.id, name: m.name || m.host || m.id, reachable: m.reachable }))
}

/** The checkouts the chats are about: Flow knows them whether or not New card's list has them. */
export function chatCheckouts(chats: Pick<RepoChat, 'repos'>[] | null | undefined): Pick<Repo, 'key' | 'name' | 'path'>[] {
  return (chats ?? []).flatMap((c) => c.repos).filter((r) => r.repo).map((r) => ({ key: r.github ?? r.repo!, name: repoLabel(r), path: r.repo }))
}

/** A folder for showing: the home folder as ~. */
export function tildePath(path: string, home: string): string {
  if (!home) return path
  const h = home.replace(/\/+$/, '')
  return path === h ? '~' : path.startsWith(h + '/') ? `~${path.slice(h.length)}` : path
}

/** The line a terminal shows once its shell is gone, in plain words. */
export function endedLine(t: Pick<TermInfo, 'state' | 'code' | 'machine' | 'error'>): string {
  if (t.state === 'failed') return t.error ?? 'This terminal didn’t start.'
  if (t.machine && t.code === 255) return `The connection to ${t.machine} ended.`
  if (t.code == null || t.code === 0) return 'The shell ended.'
  return `The shell ended with exit code ${t.code}.`
}

/** The question before closing a terminal that is running something besides its shell. */
export function closeQuestion(title: string, program: string | null): string {
  return `${program ? program : 'A program'} is still running in ${title}. Close it anyway?`
}

/** The window's copy of a terminal just opened, from the open call's answer: unless its `term-state` (newer: it
 * started, or failed, at once) came first, which stays. Answers what the window has for it. */
export function keepOpened(known: Map<string, TermInfo>, opened: TermInfo): { info: TermInfo; changed: boolean } {
  const had = known.get(opened.id)
  if (had) return { info: had, changed: false }
  known.set(opened.id, opened)
  return { info: opened, changed: true }
}

/** A terminal list from the main process, read tolerantly. */
export function toTermInfos(v: unknown): TermInfo[] {
  if (!Array.isArray(v)) return []
  return v.filter((t): t is TermInfo => Boolean(t) && typeof t === 'object' && typeof (t as TermInfo).id === 'string' && typeof (t as TermInfo).pane === 'string')
}

// ------------------------------------------------------------------------------------------------ links

/** What a click on a link in a terminal does: the page opens in the card's browser pane or in the person's browser, or
 * nothing opens and `why` says so. */
export type TermLink = { to: 'pane' | 'browser'; url: string } | { to: 'none'; why: string }

/** Where a link was clicked. */
export interface TermLinkAt {
  /** In a card's terminal (its browser pane is beside it); false in the terminals outside any card. */
  card: boolean
  /** The card's own repositories' pages (ownPages). */
  own: string[]
  /** With ⌘ held (Ctrl on Linux). */
  mod: boolean
}

/** A repository's page as an address under it names it: `https://example.com/acme/shop`. */
function repoPage(url: string): string | null {
  try {
    const u = new URL(url)
    const [owner, name] = u.pathname.split('/').filter(Boolean)
    return owner && name ? `${u.origin}/${owner}/${name}`.toLowerCase() : null
  } catch {
    return null
  }
}

/** The pages of a card's own repositories, from its status: each pull request's repository, and each repository it
 * names on GitHub. A link under one of them is the card's own PR or repository. */
export function ownPages(card: { pr?: { url?: string | null } | null; repos?: unknown } | null | undefined): string[] {
  if (!card) return []
  const repos = toCardRepos(card.repos)
  const pages = [card.pr?.url, ...repos.map((r) => r.prInfo?.url ?? r.pr?.url), ...repos.map((r) => r.github && `https://github.com/${r.github}`)]
  return [...new Set(pages.map((p) => (p ? repoPage(p) : null)).filter((p): p is string => p !== null))]
}

/** Why a link that is not a web page stays closed, in the app's words. */
function notWeb(url: string): string {
  let scheme = ''
  try {
    scheme = new URL(url).protocol.slice(0, 24)
  } catch {
    // not an address at all
  }
  const only = 'Flow opens only web links (http and https) from a terminal'
  return scheme ? `${only}, not “${scheme}” links.` : `${only}, and this isn’t one.`
}

/**
 * Where a link in a terminal goes, marked (OSC 8) or plain text alike. What may open at all is the app's one rule for
 * links (linkTarget, read as for someone else's code: a terminal shows what any program printed): a web page opens,
 * anything else does not and says why. A web page opens in the card's browser pane, beside the terminal, as a link in
 * a chat does; in the person's browser when it is the card's own PR or repository (their sign-in is there), when ⌘ is
 * held, and in the terminals outside any card, which have no pane.
 */
export function termLink(url: string, at: TermLinkAt): TermLink {
  if (linkTarget(url, 'review') !== 'pane') return { to: 'none', why: notWeb(url) }
  const page = repoPage(url)
  if (!at.card || at.mod || (page !== null && at.own.includes(page))) return { to: 'browser', url }
  return { to: 'pane', url }
}

/** What the pointer over a link is told a click does; `modClick` is "⌘-click" as this computer writes it. */
export function linkHint(link: TermLink, modClick: string): string {
  if (link.to === 'none') return link.why
  return link.to === 'pane' ? `Opens beside the card. ${modClick} to open it in your browser.` : 'Opens in your browser.'
}

/** What a click on a link that does not open says, where it was clicked. */
export function refusedLine(why: string): string {
  return `Not opened. ${why}`
}

// ------------------------------------------------------------------------------------------------ the look

/** The app's CSS tokens a terminal's colours come from (styles.css). */
export interface TermTokens {
  bg: string
  text: string
  muted: string
  selection: string
  dark: boolean
}

/** xterm's theme from the app's tokens: its background and text, and an ANSI palette that reads on it in light and
 * dark (the light one darker, so yellow and cyan are not lost on white). */
export function termTheme(t: TermTokens) {
  const ansi = t.dark
    ? { black: '#3f3f46', red: '#f87171', green: '#4ade80', yellow: '#facc15', blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: '#d4d4d8',
        brightBlack: '#71717a', brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde047', brightBlue: '#93c5fd', brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#fafafa' }
    : { black: '#18181b', red: '#b91c1c', green: '#15803d', yellow: '#a16207', blue: '#1d4ed8', magenta: '#7e22ce', cyan: '#0e7490', white: '#71717a',
        brightBlack: '#52525b', brightRed: '#dc2626', brightGreen: '#16a34a', brightYellow: '#ca8a04', brightBlue: '#2563eb', brightMagenta: '#9333ea', brightCyan: '#0891b2', brightWhite: '#a1a1aa' }
  return { background: t.bg, foreground: t.text, cursor: t.text, cursorAccent: t.bg, selectionBackground: t.selection, scrollbarSliderBackground: t.muted, ...ansi }
}
