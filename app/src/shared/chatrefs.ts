// The ids a card's chat knows, each with the panel it opens and the thing's name (design.md section 12). Flow is told
// never to name its own ids to the person (bin/flow NO_IDS); when a reply still says "A4" or "Q2", the chat shows the
// behaviour's or the decision's name there instead, with its whole words in the tooltip (shared/chat.ts linkIds). An
// id the card does not know becomes a plain noun by its kind ("an earlier point", shared/display.ts nameIds).
import { isFlowId, type ChatRef } from './chat'
import { displayText, plainText, withNames, type Names } from './display'
import { cardRefs } from './logic'
import { behaviourName, behaviourTitle, shortName, type CardRecord } from './record'
import type { TaskStatus } from './types'

// An id as a reply names it: A4, Q2, T1, DC3, PLAN-4, D3 (a discussion point), RK1 (a risk), and a record id's own part
// after its source ("plan:Q2", "test:T1"), each only when it is shaped like an id (chat.ts isFlowId): the own part of
// "raise:1" is a bare number, which a reply's prose uses for anything.
const own = (id: string) => id.slice(id.lastIndexOf(':') + 1)

/** A question's, a scenario's or a finding's name: its first words, without the question mark. */
const nameOf = (words: string) => shortName(words, 8).replace(/\?$/, '')

/**
 * The ids a card's chat links, by the panel each opens (logic.ts cardRefs), with the name of each the card can name:
 * the plan's questions and review findings, its scenarios and the test pass's, the findings, the discussion's points,
 * the record's behaviours, decisions and evidence, and the walkthrough's risks and points worth raising (`choices`).
 */
export function chatRefs(s: TaskStatus | null | undefined, record?: Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'> | null,
  choices: { id: string; title: string }[] = []): Record<string, ChatRef> {
  // Names are made from the card's own words with no names in force: a name never holds another name.
  return withNames(null, () => refsOf(s, record, choices))
}

function refsOf(s: TaskStatus | null | undefined, record: Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'> | null | undefined,
  choices: { id: string; title: string }[]): Record<string, ChatRef> {
  const panels = s ? cardRefs(s) : {}
  const refs: Record<string, ChatRef> = {}
  for (const [id, panel] of Object.entries(panels)) if (isFlowId(id)) refs[id] = { panel }
  const named = (id: string | null | undefined, panel: string, words: string | null | undefined, name?: string) => {
    if (!id || !isFlowId(id) || refs[id]?.name) return
    const title = displayText(words ?? '').trim()
    const shown = (name ?? (title ? nameOf(title) : '')).trim()
    const at = panels[id] ?? refs[id]?.panel ?? panel
    refs[id] = shown ? { panel: at, name: shown, title: title || shown } : { panel: at }
  }
  for (const q of s?.plan?.open_decisions ?? []) named(q.id, 'decisions', q.question)
  for (const f of s?.plan?.review?.findings ?? []) named(f.id, 'decisions', f.title || f.problem)
  for (const t of [...(s?.plan?.scenarios ?? []), ...(s?.test?.scenarios ?? [])]) named(t.id, 'tests', t.name)
  for (const f of s?.findings?.open ?? []) if (f.key) named(f.key.split('@')[0], 'decisions', f.title)
  for (const d of s?.decisions ?? []) if (/^[A-Z]+-\d+@/.test(d.subject)) named(d.subject.split('@')[0], 'decisions', d.question)
  // The discussion's points (D3), by the finding each decides, else their own words.
  const findingTitle = (key?: string) => key ? (s?.findings?.open ?? []).find((f) => f.key.split('@')[0] === key.split('@')[0])?.title
    ?? (s?.decisions ?? []).find((d) => d.subject.split('@')[0] === key.split('@')[0])?.question : undefined
  for (const p of s?.discuss?.points ?? []) named(p.id, 'decisions', findingTitle(p.finding) ?? p.summary ?? p.note)
  // The walkthrough's risks and points worth raising (RK1, RP2), by their titles.
  for (const c of choices) {
    named(c.id, 'decisions', c.title)
    named(own(c.id), 'decisions', c.title)
  }
  for (const b of record?.behaviours ?? []) named(b.id, 'behaviour', behaviourTitle(b), behaviourName(b))
  for (const d of record?.decisions ?? []) {
    // A record's own numbering (rec:1) is named nowhere: only one whose own part is an id (plan:Q2).
    if (!isFlowId(own(d.id))) continue
    named(d.id, 'decisions', d.title)
    named(own(d.id), 'decisions', d.title)
  }
  for (const e of record?.evidence ?? []) {
    if (!isFlowId(own(e.id))) continue
    // A test is Behaviour's All N tests Flow ran's (`tests`); any other proof, the rows it proves.
    const panel = e.id.startsWith('test:') ? 'tests' : 'behaviour'
    named(e.id, panel, e.title)
    named(own(e.id), panel, e.title)
  }
  return refs
}

// A status's own names, made once for each status the app holds (what is built from a status alone asks for them).
const NAMES = new WeakMap<object, Names>()

/**
 * What a card calls each of its ids, for the sentences that name one (shared/display.ts displayText): every id the
 * card's chat knows with a name (chatRefs), and the plan's behaviours by their own words. A text of the card shown
 * with these reads "“An empty cart shows a hint” covers only an empty cart" where a review wrote "A6 covers only an empty cart".
 */
export function cardNames(s: TaskStatus | null | undefined, record?: Pick<CardRecord, 'behaviours' | 'decisions' | 'evidence'> | null,
  choices: { id: string; title: string }[] = []): Names {
  const memo = s && !record && !choices.length ? NAMES.get(s) : undefined
  if (memo) return memo
  const names: Record<string, string> = {}
  const refs = chatRefs(s, record, choices)
  for (const [id, ref] of Object.entries(refs)) if (ref.name) names[id] = ref.name
  withNames(null, () => {
    // The behaviours as the status has them, for what is built before there is a record of the card to read.
    const said = (v: unknown) => (typeof v === 'string' ? v : '')
    const raw = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]).filter((x) => x && typeof x === 'object') : [])
    for (const b of raw((s as { record?: { behaviours?: unknown } } | null | undefined)?.record?.behaviours)) {
      const id = said(b.id)
      if (isFlowId(id) && !names[id]) names[id] = plainText(said(b.short)) || shortName(displayText(said(b.statement)))
    }
    for (const c of raw((s?.plan as { criteria?: unknown } | null | undefined)?.criteria)) {
      const id = said(c.id)
      if (isFlowId(id) && !names[id]) names[id] = shortName(displayText(said(c.text)))
    }
    for (const id of Object.keys(names)) if (!names[id]) delete names[id]
  })
  if (s && !record && !choices.length) NAMES.set(s, names)
  return names
}
