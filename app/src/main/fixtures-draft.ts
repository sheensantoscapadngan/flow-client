// The demo's stand-in for skills/draft-record (POST /api/tasks/<id>/record/draft): reads the person's turns of a
// demo conversation and proposes what they settled, answering as the engine does ({proposals, from_turn,
// conversation}) and keeping the engine's rule that a decision or finding quotes the person's own words. It only knows
// a few shapes of sentence: "let's …, because …", "make it …" (a change), "this is about X, not Y", and, on a review,
// "… is wrong / broken". Anything else settles nothing.
import type { StreamLine } from '../shared/types'
import type { DraftAsk } from '../shared/draft'
import { chatDraft } from './fixtures-chat'

interface Known {
  behaviours: { id: string; statement: string }[]
  /** The card's current decisions. */
  decisions: { id: string; question: string; chosen: string }[]
}

const SETTLES = /\b(let'?s|we'?ll|we will|go with|decided|agreed|make (?:it|them)|should|has to|must)\b/i
const WRONG = /\b(wrong|broken|bug|breaks|doesn'?t|does not|shouldn'?t|should not|missing)\b/i

function personTurns(lines: StreamLine[]): { turn: number; said: string }[] {
  const out: { turn: number; said: string }[] = []
  for (const l of lines) {
    const line = l as { type?: string; event?: string; text?: unknown }
    if (line.type === 'flow' && line.event === 'turn_start') out.push({ turn: out.length + 1, said: String(line.text ?? '').trim() })
  }
  return out
}

const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'that', 'this', 'with', 'are', 'was', 'its', 'app', 'from', 'when', 'what', 'who', 'all', 'can', 'not', 'gets', 'get'])
/** Its words, roughly stemmed ("emailed" is "email"), without the commonest. */
const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)).map((w) => w.replace(/(ing|ed|es|s)$/, '')))
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The behaviour sharing most words with `text`, when one shares any. */
function closest(known: Known, text: string): string | null {
  const w = words(text)
  let best: { id: string; n: number } | null = null
  for (const b of known.behaviours) {
    const n = [...words(b.statement)].filter((x) => w.has(x)).length
    if (n && (!best || n > best.n)) best = { id: b.id, n }
  }
  return best?.id ?? null
}

/** "Let's make links expire after 7 days, because …" as what was chosen and why. */
function decisionOf(said: string): { question: string; chosen: string; why: string } {
  const plain = said.replace(/^(ok(ay)?|yes|yeah|right|sure)[,.!]?\s+/i, '').replace(/^(let'?s|we'?ll|we will|go with)\s+/i, '')
  const [first, ...rest] = plain.split(/\s*(?:,\s*)?\bbecause\b\s*|\s*,\s*(?=(?:people|since|as|they)\b)/i)
  const chosen = cap(first.replace(/^make (?:the )?/i, '').replace(/[.!]+$/, '').trim())
  const why = rest.join(' ').replace(/^(since|as)\s+/i, '').replace(/[.!]+$/, '').trim()
  const link = /\blinks?\b/i.test(said) && /\bexpir/i.test(said)
  const who = /^(.+?)\s+gets\s+(.+)$/i.exec(chosen)
  const question = link ? 'How long a download link lasts' : who ? `Who gets ${who[2]}` : `What we settled: ${chosen.split(/\s+/).slice(0, 5).join(' ')}`
  return { question, chosen: link ? chosen.replace(/^(?:download )?links? (?:to )?/i, 'Links ') : chosen, why }
}

export function fixtureDraft(kind: string, lines: StreamLine[], known: Known, ask: DraftAsk): Record<string, unknown> {
  const turns = personTurns(lines)
  const fromTurn = turns.at(-1)?.turn ?? 0
  const conversation = turns.length ? `${ask.session.replace(/^thread:/, 'thread-').replace(/[^A-Za-z0-9._-]+/g, '-')}-demo` : null
  const answer = (proposals: Record<string, unknown>[]) => ({ proposals, from_turn: fromTurn, conversation })

  if (ask.item) {
    const about = closest(known, ask.item.observed) ?? known.behaviours[0]?.id
    if (!about) return answer([])
    const shows = ask.item.observed.replace(/^The app /, 'It ')
    return answer([{ id: 'p1', kind: 'evidence', about: [about], shows, source: ask.item.source, holds: true }])
  }

  if (ask.hint && ask.proposal?.kind === 'decision') {
    const p = { ...ask.proposal }
    const make = /\bmake it (.+?)[.!]?$/i.exec(ask.hint)
    const swap = /\babout (?:the )?(.+?),\s*not (?:the )?(.+?)[.!]?$/i.exec(ask.hint)
    if (make) p.chosen = /\d/.test(make[1]) && /\d+\s*\w+/.test(p.chosen) ? p.chosen.replace(/\d+\s*\w+/, make[1]) : cap(make[1])
    else if (swap) {
      const [, now, was] = swap
      const re = new RegExp(was.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
      p.question = re.test(p.question) ? p.question.replace(re, now) : `${p.question} (${now})`
      p.why = p.why.replace(re, now)
      p.about = [closest(known, now) ?? p.about[0]].filter((x): x is string => Boolean(x))
    } else p.chosen = cap(ask.hint.replace(/[.!]+$/, ''))
    const quote = ask.hint.trim()
    return answer([{ ...p, quote, from: { conversation: null, turn: null, quote } }])
  }

  const last = ask.said ? { turn: null, said: ask.said.trim() } : turns.at(-1)
  if (!last?.said) return answer([])
  if (kind === 'review' && WRONG.test(last.said))
    return answer([{ id: 'p1', kind: 'finding', title: cap(last.said.split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '')).slice(0, 90),
      detail: last.said, where: null, severity: 'medium', quote: last.said, turn: last.turn }])
  // The change's chat: a message that changes the approved plan, or something for the pull request (fixtures-chat.ts).
  const chat = ask.said ? null : chatDraft(kind, ask.session, last.said, last.turn)
  if (chat) return answer([chat])
  // A question settles nothing; nor does a turn with no word of settling it.
  if (!ask.said && (!SETTLES.test(last.said) || /\?\s*$/.test(last.said))) return answer([])
  const d = decisionOf(last.said)
  if (known.decisions.some((x) => x.chosen.toLowerCase() === d.chosen.toLowerCase())) return answer([])
  const about = closest(known, last.said)
  // A question already decided is proposed again only when the person changes their mind about it.
  const supersedes = known.decisions.find((x) => x.question === d.question)?.id ?? null
  if (supersedes && !/\b(instead|actually|change)\b/i.test(last.said)) return answer([])
  // Words said for Record a decision are not a turn: their proposal is kept apart from the last turn's, which may have
  // been answered already (flow keys a conversation's proposals by turn).
  const id = ask.said ? `said-${[...last.said].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}` : 'p1'
  return answer([{ id, kind: 'decision', ...d, alternatives: [], about: about ? [about] : [], settles: null, supersedes,
    quote: last.said, turn: last.turn, from: { conversation: last.turn ? conversation : null, turn: last.turn, quote: last.said } }])
}
