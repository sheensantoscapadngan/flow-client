// Find and search (design.md section 44): the words a card holds, wherever they are on it, and the words of every card
// from ⌘K. One matching rule for both, and for the engine's route (lib/flowsearch.py): the query's words as typed, in
// that order, any case, any run of spaces; a match shows as a short snippet around it. A card's words are the ones its
// views show (displayText, nameIds), never its raw ids, so what is found is what the person reads there.
import { answerText, toChat, type ChatTurn } from './chat'
import { personsTurn } from './chats'
import { cardNames } from './chatrefs'
import { displayText, nameIds, plainText, withNames } from './display'
import { toPrDetails } from './github'
import { aboutCode } from './built'
import { behaviourTitle, isProcess, type CardRecord } from './record'
import { itemLines, itemTitle, pageEntity, pageItems, pageOf, shiftLines, type Page } from './page'
import type { StreamLine, TaskStatus } from './types'

/** The tabs a match can be on: a card's own (a review's Behaviour is its `read` tab, its Decisions its Findings). */
export type FindTab = 'behaviour' | 'decisions' | 'built' | 'conversation'

/** Where a match is on a card: its tab, and in it the row (`entity`, a `data-entity`), a chapter of How it's built,
 * or a chat and the turn in it (counted from 0, as the chat shows its turns). Nothing more: the whole tab. */
export interface FindPlace {
  tab: FindTab
  entity?: string | null
  chapter?: string | null
  chat?: string | null
  turn?: number | null
}

/** One piece of a card that can be found: a row, a chapter, a turn of a chat. `text` is its words as shown, on one
 * line; `group` the heading its results go under (the tab, or the chat). */
export interface FindDoc {
  key: string
  group: string
  place: FindPlace
  /** What it is, in a few words: a row's title, "You" or "Flow" in a chat. */
  label: string
  text: string
  /** `text` lower-cased, for matching. */
  low: string
}

export interface Snippet {
  before: string
  match: string
  after: string
}

export interface FindHit {
  doc: FindDoc
  /** Where the match starts in the doc's text. */
  at: number
  snippet: Snippet
}

/** The query as matched: its words in order, single spaces, lower-cased. Empty when there is nothing to find. */
export function normalQuery(q: string): string {
  return q.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Markdown as it reads: links, emphasis, code marks, headings and list marks gone, on one line. */
export function readText(md: string | null | undefined): string {
  if (!md) return ''
  return md
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](?=\S)([^*_\n]+?)[*_](?=[\s.,;:!?)]|$)/g, '$1$2')
    .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)/gm, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The words around a match: up to `radius` characters each side, cut at a word, with … where the text goes on. */
export function snippet(text: string, at: number, length: number, radius = 48): Snippet {
  let start = Math.max(0, at - radius)
  if (start > 0) {
    const space = text.indexOf(' ', start)
    start = space >= 0 && space < at ? space + 1 : start
  }
  let end = Math.min(text.length, at + length + radius)
  if (end < text.length) {
    const space = text.lastIndexOf(' ', end)
    end = space > at + length ? space : end
  }
  return {
    before: (start > 0 ? '…' : '') + text.slice(start, at),
    match: text.slice(at, at + length),
    after: text.slice(at + length, end) + (end < text.length ? '…' : '')
  }
}

/** A doc from its words: each part read as shown (markdown out), joined as one line. Null when there are no words. */
export function findDoc(key: string, group: string, place: FindPlace, label: string, parts: (string | null | undefined)[]): FindDoc | null {
  const text = [...new Set(parts.map((p) => readText(p)).filter(Boolean))].join(' · ')
  return text ? { key, group, place, label: readText(label) || text.slice(0, 60), text, low: text.toLowerCase() } : null
}

/** Every doc with the query in it, in the docs' order, each once at its first match; at most `limit`. */
export function findIn(docs: readonly FindDoc[], query: string, limit = 300): FindHit[] {
  const q = normalQuery(query)
  if (!q) return []
  const out: FindHit[] = []
  for (const doc of docs) {
    const at = doc.low.indexOf(q)
    if (at < 0) continue
    out.push({ doc, at, snippet: snippet(doc.text, at, q.length) })
    if (out.length >= limit) break
  }
  return out
}

/** The hits under their headings, in the order they come. */
export function groupHits<T extends { group: string }>(hits: readonly T[]): { group: string; hits: T[] }[] {
  const out: { group: string; hits: T[] }[] = []
  for (const h of hits) {
    const last = out.find((g) => g.group === h.group)
    if (last) last.hits.push(h)
    else out.push({ group: h.group, hits: [h] })
  }
  return out
}

/** Two places are the same spot: the same tab and the same row, chapter or chat (a chat's turn is a detail). */
export function samePlace(a: FindPlace, b: FindPlace): boolean {
  return a.tab === b.tab && (a.entity ?? null) === (b.entity ?? null) && (a.chapter ?? null) === (b.chapter ?? null) && (a.chat ?? null) === (b.chat ?? null)
}

// ------------------------------------------------------------------------------------------------ a card's words

/** The headings of a card's tabs, as its tab row names them. */
export function tabWords(kind: 'build' | 'review'): Record<Exclude<FindTab, 'conversation'>, string> {
  return { behaviour: 'Behavior', decisions: kind === 'review' ? 'Findings' : 'Decisions', built: 'How it’s built' }
}

/** A chat's heading in the results: "Chat · <its title>", a closed one saying so. */
export const chatGroup = (title: string, closed: boolean) => `Chat · ${title}${closed ? ' (closed)' : ''}`

/** A chat as the find bar reads it: its turns' words once loaded (null until they are). */
export interface FindChat {
  id: string
  title: string
  closed: boolean
  /** Each turn as the chat shows it: what the person said, and the answer. */
  turns: { you: string; flow: string }[] | null
}

/** A chat's turns as its view shows them (Earlier discussion: only what the person typed). */
export function chatTurns(lines: readonly StreamLine[], onlyPersons = false): { you: string; flow: string }[] {
  const turns: ChatTurn[] = toChat(lines)
  return (onlyPersons ? turns.filter(personsTurn) : turns).map((t) => ({ you: t.user?.text ?? '', flow: answerText(t) }))
}

/** How it's built as its tab shows it: the choices made while building, its lead, and the walkthrough's chapters. */
export interface FindBuilt {
  choices: { id: string; choice: string; instead?: string | null; why?: string | null; precedent?: { text?: string | null } | null }[]
  intro?: string | null
  chapters: { id: string; title: string; md: string }[]
}

/** The risks and points worth raising a card asks about (ToDecide). */
export interface FindChoice {
  id: string
  title: string
  detail?: string | null
  askLine?: string | null
  when?: string | null
}

export interface CardFindInput {
  kind: 'build' | 'review'
  s: TaskStatus
  record: CardRecord | null
  built?: FindBuilt | null
  choices?: FindChoice[]
  chats?: FindChat[]
}

type O = Record<string, unknown>
const obj = (v: unknown): O => (v && typeof v === 'object' && !Array.isArray(v) ? (v as O) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/**
 * Every piece of a card that can be found, tab by tab in the card's order (Behaviour, Decisions, How it's built), then
 * each chat: behaviours with their before and after, the proof under them and the tests; decisions with their answers
 * and why, findings, risks and points worth raising, the PR's comments; the choices made while building and the
 * walkthrough's chapters; and every turn of every chat, closed ones and Earlier discussion included. Each as the
 * card's views say it: with the card's names (shared/display.ts withNames).
 */
export function cardDocs(input: CardFindInput): FindDoc[] {
  return withNames(cardNames(input.s, input.record, input.choices ?? []), () => docsOf(input))
}

function docsOf(input: CardFindInput): FindDoc[] {
  const { kind, s, record } = input
  const tabs = tabWords(kind)
  const docs: FindDoc[] = []
  const add = (d: FindDoc | null) => void (d && docs.push(d))
  const seen = new Set<string>()
  const once = (key: string) => (seen.has(key) ? false : (seen.add(key), true))

  // Behaviour: the evidence page's items, every word its pane shows of each (pageDocs), when the record has the page;
  // else each row with its before and now, why it is not proven, and the proof under it; then the tests.
  const page = pageOf(s)
  if (page) docs.push(...pageDocs(page, tabs.behaviour))
  for (const b of page ? [] : record?.behaviours ?? []) {
    if (b.origin === 'threatened' || b.status === 'dropped' || !once(`b:${b.id}`)) continue
    add(findDoc(`b:${b.id}`, tabs.behaviour, { tab: 'behaviour', entity: b.id }, b.short || behaviourTitle(b),
      [plainText(b.where), plainText(b.statement), plainText(b.situation), plainText(b.before), plainText(b.after), plainText(b.whyNot?.text)]))
  }
  for (const e of page ? [] : record?.evidence ?? []) {
    if (!e.proves.length || !once(`e:${e.id}`)) continue
    add(findDoc(`e:${e.id}`, tabs.behaviour, { tab: 'behaviour', entity: e.id }, plainText(e.title),
      [plainText(e.title), plainText(e.sawPlain), plainText(e.observed), plainText(e.expected), plainText(e.why)]))
  }
  for (const t of page ? [] : s.test?.scenarios ?? []) {
    add(findDoc(`t:${t.id}`, tabs.behaviour, { tab: 'behaviour', entity: `test:${t.id}` }, plainText(t.name) || 'A test',
      [plainText(t.name), plainText(t.did), plainText(t.expected), plainText(t.seen), plainText(t.why), plainText(t.note)]))
  }

  // Decisions: the open and the decided, each with its answer and why (one about the code, decided, is on How it's
  // built, as the tabs split them: shared/readmarks.ts); the findings, the risks and points worth raising; the comments
  // on the PR.
  for (const d of record?.decisions ?? []) {
    if (d.superseded_by || !once(`d:${d.id}`)) continue
    const tab = isProcess(d) || !aboutCode(d) || d.chosen === null ? 'decisions' : 'built'
    add(findDoc(`d:${d.id}`, tabs[tab], { tab, entity: d.id }, plainText(d.title),
      [plainText(d.title), plainText(d.chosen), plainText(d.why), ...d.options.map((o) => plainText(o)), plainText(d.recommended), plainText(d.when),
        ...(d.outcomes ?? []).map((o) => plainText(o.then)), plainText(d.from?.quote), plainText(d.precedent), plainText(d.followed?.why), plainText(d.followed?.instead)]))
  }
  const findings = obj(s.findings)
  for (const f of [...arr(findings.open), ...arr(findings.carried)].map(obj)) {
    const key = str(f.key)
    if (!key || !once(`f:${key}`)) continue
    add(findDoc(`f:${key}`, tabs.decisions, { tab: 'decisions', entity: key }, plainText(str(f.title)),
      ['title', 'context', 'failure_scenario', 'problem', 'consequence', 'who', 'trigger', 'fix', 'deferred_reason'].map((k) => plainText(str(f[k])))))
  }
  for (const c of input.choices ?? []) {
    if (!once(`c:${c.id}`)) continue
    add(findDoc(`c:${c.id}`, tabs.decisions, { tab: 'decisions', entity: c.id }, plainText(c.title),
      [plainText(c.title), plainText(c.detail), plainText(c.askLine), plainText(c.when)]))
  }
  toPrDetails(s.pr)?.comments?.latest.forEach((c, i) => {
    add(findDoc(`pr:${i}`, tabs.decisions, { tab: 'decisions' }, c.login ? `Comment by ${c.login}` : 'Comment on the pull request', [c.body]))
  })

  // How it's built: the choices made while building, its lead, and the walkthrough's chapters.
  const built = input.built
  for (const c of built?.choices ?? []) {
    if (seen.has(`d:${c.id}`)) continue
    add(findDoc(`bc:${c.id}`, tabs.built, { tab: 'built', entity: c.id }, plainText(c.choice),
      [plainText(c.choice), plainText(c.instead), plainText(c.why), plainText(c.precedent?.text)]))
  }
  if (built?.intro) add(findDoc('built:intro', tabs.built, { tab: 'built' }, 'How it works', [displayText(built.intro)]))
  for (const ch of built?.chapters ?? []) add(findDoc(`ch:${ch.id}`, tabs.built, { tab: 'built', chapter: ch.id }, plainText(ch.title), [displayText(ch.md)]))

  // Every chat, turn by turn.
  for (const chat of input.chats ?? []) {
    const group = chatGroup(chat.title, chat.closed)
    ;(chat.turns ?? []).forEach((t, i) => {
      const place = { tab: 'conversation' as const, chat: chat.id, turn: i }
      add(findDoc(`chat:${chat.id}:${i}:you`, group, place, 'You', [nameIds(t.you)]))
      add(findDoc(`chat:${chat.id}:${i}:flow`, group, place, 'Flow', [nameIds(t.flow)]))
    })
  }
  return docs
}

/**
 * The Behaviour page's words (0.5.0): The change (else its headline), then each item in the page's order (seen working, doesn't work,
 * never seen running, the checks on existing behaviour) with everything its detail shows: what was seen and expected,
 * each check, and what the change says of it. Going to one opens its detail (`page:<key>`, EvidencePage.tsx).
 */
export function pageDocs(page: Page, group: string): FindDoc[] {
  // The change leads where it is; the headline only stands in for it on a page with no shifts.
  const docs = page.change.length ? [findDoc('page:change', group, { tab: 'behaviour' }, 'The change', page.change.flatMap(shiftLines).map((l) => displayText(l)))]
    : page.headline ? [findDoc('page:headline', group, { tab: 'behaviour' }, 'What the change does', [displayText(page.headline)])] : []
  for (const it of pageItems(page)) {
    const title = displayText(itemTitle(it))
    docs.push(findDoc(`p:${it.key}`, group, { tab: 'behaviour', entity: pageEntity(it.key) }, title, [title, ...itemLines(page, it)]))
  }
  return docs.filter((d): d is FindDoc => d !== null)
}

// ------------------------------------------------------------------------------------------------ every card (⌘K)

/** A match inside a card, as GET /api/search answers (lib/flowsearch.py): the card, where on it, and the snippet. */
export interface CardSearchHit {
  card: string
  title: string
  kind: 'build' | 'review'
  place: FindPlace
  /** The chat's title, for a match in a chat. */
  chat: string | null
  label: string
  snippet: Snippet
}

export interface CardSearch {
  hits: CardSearchHit[]
  /** There were more than the route gives. */
  more: boolean
}

const TABS = new Set<FindTab>(['behaviour', 'decisions', 'built', 'conversation'])

/** GET /api/search's answer, read tolerantly; null for anything else (an engine without the route answers null). */
export function toCardSearch(v: unknown): CardSearch | null {
  const o = obj(v)
  if (!Array.isArray(o.hits)) return null
  const hits = o.hits.map(obj).flatMap((h): CardSearchHit[] => {
    const p = obj(h.place)
    const sn = obj(h.snippet)
    const tab = str(p.tab) as FindTab
    if (!str(h.card) || !TABS.has(tab) || !str(sn.match)) return []
    const opt = (k: string) => (typeof p[k] === 'string' && p[k] ? (p[k] as string) : null)
    return [{
      card: str(h.card), title: str(h.title) || str(h.card), kind: h.kind === 'review' ? 'review' : 'build',
      place: { tab, entity: opt('entity'), chapter: opt('chapter'), chat: opt('chat'), turn: typeof p.turn === 'number' ? p.turn : null },
      chat: str(h.chat) || null, label: str(h.label),
      snippet: { before: str(sn.before), match: str(sn.match), after: str(sn.after) }
    }]
  })
  return { hits, more: Boolean(o.more) }
}

/** Where a match is, in the card's own words: "Decisions", "Findings", "How it’s built", "Chat · <title>". */
export function whereWords(kind: 'build' | 'review', place: FindPlace, chat: string | null): string {
  if (place.tab === 'conversation') return chat ? `Chat · ${chat}` : 'Chat'
  return tabWords(kind)[place.tab]
}

/** A snippet as shown: each part through displayText, so no id the engine keeps reaches the person. */
export function shownSnippet(s: Snippet): Snippet {
  const keepSpace = (t: string, from: string) => (/^\s/.test(from) ? ' ' : '') + t + (/\s$/.test(from) ? ' ' : '')
  return { before: keepSpace(displayText(s.before), s.before), match: s.match, after: keepSpace(displayText(s.after), s.after) }
}

/** Several homes' answers as one: their hits in order (this Mac's first), at most `limit`. */
export function mergeSearch(answers: (CardSearch | null)[], limit = 50): CardSearch | null {
  const got = answers.filter((a): a is CardSearch => Boolean(a))
  if (!got.length) return null
  const hits = got.flatMap((a) => a.hits)
  return { hits: hits.slice(0, limit), more: got.some((a) => a.more) || hits.length > limit }
}

/** Every card's docs, for an engine that answers from them (the demo data): its hits as the route gives them. */
export function searchCards(cards: { card: string; title: string; kind: 'build' | 'review'; docs: FindDoc[]; chats: Record<string, string> }[],
  query: string, limit = 50): CardSearch {
  const hits: CardSearchHit[] = []
  let more = false
  for (const c of cards) {
    for (const h of findIn(c.docs, query)) {
      if (hits.length >= limit) {
        more = true
        break
      }
      hits.push({ card: c.card, title: c.title, kind: c.kind, place: h.doc.place, chat: h.doc.place.chat ? c.chats[h.doc.place.chat] ?? null : null,
        label: h.doc.label, snippet: h.snippet })
    }
  }
  return { hits, more }
}
