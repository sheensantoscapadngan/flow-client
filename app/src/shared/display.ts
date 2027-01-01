// What people read never carries the engine's own names (the person, 2026-12-18: "T2 means nothing to me as a user …
// we really shouldn't be showing any sort of internal name"): finding keys (BUG-1, CDX-1@8bcf29), question, scenario,
// behaviour and point IDs (Q1:, T1, A1, RP1, DC2), decision subjects (plan:Q4, rec:1, review_fix_loop:F2), stage keys
// (plan_review), Flow's own files (plan.md, autofix/round-2/report.md), skill and model names, `flow` commands,
// environment variables and commit hashes. Every surface that shows engine text passes it through displayText(), and
// names a thing with nameOf() (never its ID); a chat reply, which the agent writes, goes through nameIds() after the
// chat names the ids the card knows; the e2e check (tests/e2e/engine-words.spec.mts) walks the demo's views
// and fails on any of ENGINE_PATTERNS in visible text.
//
// A sentence that names an id says the thing's name there (the person, 2027-01-01: "nobody knows about these codes"):
// a review writes "A6 covers only an empty cart" or "T8 and T9 miss it", and taking the ids out leaves "covers only an empty cart"
// and "and miss it". So every text of a card is shown with the card's names (`Names`, shared/chatrefs.ts cardNames):
// an id the card knows reads as that thing's short name in quotes, and one it does not know as what it is ("a test",
// "another finding"). A text gets its names in one of three ways (design.md section 57): given, as the card's views
// give them through useDisplay() (renderer/src/names.tsx; tests/unit/names-guard.test.ts keeps a view from taking
// these functions without them); in force, while something is built in one go from a status or a record
// (withNames); or the card on screen's (cardShown), for what a view builds from shared/ while it draws.
// tests/e2e/ids-in-sentences.spec.mts puts ids into every sentence of every card and reads them all back.

// The reviews' ID prefixes (each skill's "ID prefix is …", BUG for the bug review, CDX for Codex, PLAN for the plan
// review, TEST for a failing test explained, LNA, LNB… for the review lanes a person adds, design.md section 34). A
// ticket key (ENG-131) or a standard's name (UTF-8) is not one, and shows.
const PREFIX = String.raw`(?:BUG|CDX|CNV|CON|GATE|IMP|INT|LN[A-Z]{1,2}|MNT|MRG|PLAN|QUA|ROB|SEC|SIM|TEST|UX|WRT|XR)`
const FINDING = String.raw`${PREFIX}-\d+(?:@[0-9a-f]{4,})?`
// A decision's or an item's subject: its source and the ID in it ("rec:1", "review_fix_loop:F2", "raise:RP1").
// `plan:` has its own name below.
const SUBJECT = String.raw`(?:plan-review|review_fix_loop|followup|rec|note|risk|raise|test|codex|ci|obs|walkthrough|triage|deviation|merge|step|thread):[\w@-]+`
// Two-letter item IDs the skills give (risks RK1, points worth raising RP1, decisions DC1, criteria AC1, flows FW1,
// the shifts of The change SH1).
const TWO = String.raw`(?:AC|DC|FC|FS|FW|RK|RP|SH)\d+`
// One-letter item IDs (criteria A1, behaviours B4, findings F2, rounds R1, steps S2 …). Real names look the same (S3,
// a P1 incident), so displayText takes these out only where they are plainly a label: a bracket of IDs, or "F2: …".
const ONE = String.raw`(?!S3\b)(?:A|B|C|D|F|G|J|N|P|R|S|U|X)\d{1,3}`
// Flow's stage and source keys, as the engine spells them.
const STAGE = String.raw`(?:plan_review|review_fix_loop|merge-check|pr_now|ready_to_test|needs_you|fixes_pending|code_review|test_needs_you|high_findings|open_decisions|added_test_failed|review_failed|app_not_started|autofix(?!\/))`
// Flow's own files in a task folder.
const FLOW_FILE = String.raw`(?:(?:plan|findings|deviations|test-report|test-record|walkthrough|finish-report|discuss-notes|ui-feedback|progress|state|record|activity|triage|followup|implement-report)\.(?:md|json|jsonl)|autofix\/round-\d+\S*)`
// The skills' names, as a command line would give them.
const SKILL = String.raw`(?:walkthrough-doc|raise-pr|triage-findings|draft-record|draft-scenario|draft-build|plain-words|explain-failure|glance-pr|address-comments|check-decision|second-look|confirm-findings|implement-plan|plan-task|simplicity-gate|same-finding|same-meaning|summarise-chat|private-details|link-behaviours|stack-init|walk-review|discuss-change|ui-review|flow-repair|review-(?:plan|bugs|security|impact|robustness|conventions|maintainability|usability|integration|writing|cross-repo|merge))`
// Flow's commands, as text (a terminal shows them as code, which the check leaves out).
const COMMAND = String.raw`flow (?:plan|approve|run|review|finish|followup|record|triage|walk|doc|findings|pr|stack|doctor|fix|address|discuss|ui|comments|status|revise-plan|retest)`

/** The engine names that must not show, each with a name for the test's message. Real names that look like a
 * one-letter ID (an S3 bucket) are not flagged; the demo's invented text keeps clear of the rest. */
export const ENGINE_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'finding key', re: new RegExp(String.raw`\b${FINDING}\b`, 'g') },
  { name: 'question ID', re: /\bQ\d+:/g },
  { name: 'scenario ID', re: /\bT\d+\b/g },
  { name: 'plan: prefix', re: /\bplan:\S/g },
  { name: 'commit hash', re: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g },
  { name: 'item ID', re: new RegExp(String.raw`(?<!:)\b(?:${TWO}|${ONE}|Q\d+(?!:))\b`, 'g') },
  { name: 'decision subject', re: new RegExp(String.raw`\b${SUBJECT}`, 'g') },
  { name: 'stage key', re: new RegExp(String.raw`\b${STAGE}\b`, 'g') },
  { name: "Flow's own file", re: new RegExp(String.raw`\b${FLOW_FILE}`, 'g') },
  { name: 'skill name', re: new RegExp(String.raw`\b${SKILL}\b`, 'g') },
  { name: 'model name', re: /\b(?:claude|gpt|codex)-[a-z0-9.-]*\d[a-z0-9.-]*\b/g },
  { name: 'flow command', re: new RegExp(String.raw`\b${COMMAND}\b`, 'g') },
  { name: 'environment variable', re: /\bFLOW_[A-Z0-9_]+\b/g },
  // A GitHub review comment's id ("Answers review comment r1234567890."), as a discussion once wrote it from the link.
  { name: 'review comment id', re: /\br\d{6,}\b/g }
]

/** What a card calls each of its ids, for a sentence that names one: the id, and the thing's short name ("A6" →
 * "An empty cart shows a hint"). Built by shared/chatrefs.ts cardNames. */
export type Names = Readonly<Record<string, string>>

// The names in force while something is built from one card's status or record (withNames): displayText and the
// rest use them when they are given none. Undefined while nothing is being built.
let scoped: Names | null | undefined
// The card on screen (renderer/src/names.tsx useCardOnScreen; the window shows one card at a time): what is built under it
// with no names given and none in force, a row's line made while it draws or a message made on a click, reads with
// its names.
let shown: Names | null = null

/** Says which card is on screen, by its names, or that none is. */
export function cardShown(names: Names | null): void {
  shown = names
}

/** The names of the card on screen, or null. */
export const shownCard = (): Names | null => shown

/** The names a text is shown with: the ones given, the ones in force, or the ones of the card on screen. */
const inForce = (names: Names | null | undefined): Names | null => (names !== undefined ? names : scoped !== undefined ? scoped : shown)

/** Runs `build` with a card's names in force, for what is built in one go from its status or record (a list of rows,
 * its search entries). Not for anything that waits: the names are put back when `build` returns. */
export function withNames<T>(names: Names | null | undefined, build: () => T): T {
  const was = scoped
  scoped = names ?? null
  try {
    return build()
  } finally {
    scoped = was
  }
}

// What an id a chat reply still names is, in a plain noun, by its kind (nameIds): the first that fits.
const ID_NOUNS: [RegExp, string][] = [
  [new RegExp(String.raw`\bplan:Q\d+\b|\brec:\d+\b|\bDC\d+\b`, 'g'), 'a decision'],
  [new RegExp(String.raw`\brisk:RK\d+\b|\bRK\d+\b`, 'g'), 'a risk'],
  [new RegExp(String.raw`\braise:RP\d+\b|\bRP\d+\b`, 'g'), 'a point worth raising'],
  [new RegExp(String.raw`\b${FINDING}\b`, 'g'), 'another finding'],
  [/\bQ\d+\b:?/g, 'a question'],
  [/\b[TX]\d+\b/g, 'a test'],
  [/\bD\d+\b/g, 'an earlier point']
]

/**
 * A chat reply with every id Flow keeps for itself that is still in it made a plain noun by its kind, after the chat
 * named the ids the card knows (shared/chat.ts linkIds): "same problem as D2" reads "same problem as an earlier point",
 * "see BUG-1" "see another finding", "T3" "a test". The agent is told to name things by their titles (bin/flow
 * NO_IDS); this only makes sure no id shows when it does not. Code spans, code blocks and link targets are left alone.
 */
export function nameIds(text: string): string {
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([^)]*\))/)
    .map((part, i) => (i % 2 ? part : ID_NOUNS.reduce((t, [re, noun]) => t.replace(re, noun), part)))
    .join('')
}

/** The engine names in a text, for tests: `[{name, match}]`, empty when it is clean. */
export function engineWords(text: string): { name: string; match: string }[] {
  const out: { name: string; match: string }[] = []
  for (const { name, re } of ENGINE_PATTERNS) for (const m of text.matchAll(new RegExp(re.source, 'g'))) out.push({ name, match: m[0] })
  return out
}

/** Whether a whole text is only an internal name ("T2", "plan:Q4", "review_fix_loop", "plan.md"): never a name. */
export function isInternalName(text: string | null | undefined): boolean {
  const t = (text ?? '').trim()
  if (!t) return false
  return ENGINE_PATTERNS.some(({ re }) => new RegExp(String.raw`^(?:${re.source})$`).test(t)) || /^[A-Z]{1,3}\d{1,3}$/.test(t) || /^[a-z]+(?:[_:][\w@-]+)+$/.test(t)
}

/**
 * A thing's name for people: its own name or title, as written (the surface shows it through displayText or
 * plainText as before), else `what`, a plain phrase for what it is ("A test", "This finding"). Never its ID: a name
 * that is only one (the engine's fallback), or nothing but IDs, is no name.
 */
export function nameOf(name: string | null | undefined, what: string): string {
  if (isInternalName(name) || !displayText(name)) return what
  return name!.trim()
}

const KEY = String.raw`(?:${FINDING}|Q\d+|T\d+|plan:[\w-]+|${SUBJECT}|${TWO})`
// A bracket of IDs, or a label, may hold a one-letter ID too: "(F2, R1)", "F2: the total is wrong".
const LABEL_KEY = String.raw`(?:${KEY}|${ONE})`
// What may sit between IDs in a bracket, and goes with them: "(T2 to T6)", "(see BUG-2)", "(BUG-1, CDX-1 and T3)".
const LINK = String.raw`(?:\s|[,;/&\u2013\u2014-]|\b(?:[Tt]o|[Ss]ee|[Aa]nd|[Oo]r|[Aa]lso)\b)*`

/**
 * Engine text for people: IDs taken out and the sentence mended. "problem for BUG-1." becomes "problem.", "Q1: round
 * half up" becomes "round half up", "(BUG-1, CDX-1)" goes, "BUG-1@8bcf29" goes. Code spans are left alone.
 */
export function displayText(text: string | null | undefined, names?: Names | null): string {
  if (!text) return ''
  const known = inForce(names)
  // Code spans are set aside whole and put back after, so the text around them is cleaned as one sentence.
  const spans: string[] = []
  const held = text.replace(/`[^`\n]*`/g, (m) => `\u0000${spans.push(m) - 1}\u0000`)
  const labelled = labels(held, known)
  return rest(known ? named(labelled, known) : labelled)
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)])
}

// What an id the card does not know is, by its kind, in a sentence of the card's: as nameIds has them, and a
// behaviour's (A4, B2), which only counts as one on a card that has behaviours named that way (an A4 page is not one).
const CARD_NOUNS: [RegExp, string][] = [
  [new RegExp(String.raw`\bplan:Q\d+\b|\brec:\d+\b|\bDC\d+\b`, 'g'), 'a decision'],
  [new RegExp(String.raw`\brisk:RK\d+\b|\bRK\d+\b`, 'g'), 'a risk'],
  [new RegExp(String.raw`\braise:RP\d+\b|\bRP\d+\b`, 'g'), 'a point worth raising'],
  [new RegExp(String.raw`\b${FINDING}\b`, 'g'), 'another finding'],
  [/\bQ\d+\b/g, 'a question'],
  [/\bT\d+\b/g, 'a test']
]
const LETTER_NOUNS: Record<string, string> = { A: 'a behavior', B: 'a behavior', D: 'an earlier point', X: 'a test' }

// What a thing is, by its id, said before its name: "the test “An empty file is refused”".
const ID_KINDS: [RegExp, string][] = [
  [/^(?:test:)?[TX]\d+$/, 'the test'], [/^[AB]\d+$/, 'the behavior'], [/^(?:plan:)?Q\d+$/, 'the question'],
  [new RegExp(`^${FINDING}$`), 'the finding'], [/^D\d+$|^(?:raise:)?RP\d+$/, 'the point'], [/^(?:risk:)?RK\d+$/, 'the risk'],
  [/^DC\d+$|^rec:\d+$/, 'the decision']
]
// The sentence already says what it is: "the test T8", "behaviors A6 and A7":
// the first of a list, or a later one of it ("behaviors A6, A7 and A18")
const KIND_SAID = /\b(?:tests?|scenarios?|behaviou?rs?|criteri(?:on|a)|rules?|questions?|findings?|points?|risks?|decisions?)\s+(?:[A-Z]{1,5}-?\d+(?:@[0-9a-f]{4,40})?(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+))*$/i
// A letter and a number that is a real name where it stands, never one of the card's ids: "cell A1", "A4 paper", the
// range "A1:B2".
const REAL_BEFORE = /\b(?:cells?|columns?|rows?|range|size|paper|sheet|format|page|road|level|tier|grade|class|series|model)\s+$/i
const REAL_AFTER = /^(?:\s+(?:paper|size|sheets?|cells?|format|road|page)\b|:[A-Z]{1,2}\d)/
const realName = (all: string, at: number, length: number) => REAL_BEFORE.test(all.slice(0, at)) || REAL_AFTER.test(all.slice(at + length))
// Where a sentence starts: the words put there take a capital.
const SENTENCE_START = /(?:^|[.!?]["'\u201d\u2019)]*\s+|\n\s*)$/

/**
 * A card's sentence with its ids said in words: one the card knows as what it is and its short name in quotes ("A6
 * covers only an empty cart" reads "The behavior “An empty cart shows a hint” covers only an empty cart"), one it
 * does not know as what it is ("T97 misses it" reads "A test misses it"). Labels and brackets of ids are gone by now (labels()); code spans are
 * set aside.
 */
function named(s: string, known: Names): string {
  // No capital and number, no subject with a number: nothing in it is an id.
  if (!/[A-Z]-?\d|:\d/.test(s)) return s
  const { pattern, letters } = idsOf(known)
  const starts = (all: string, at: number, words: string) => (SENTENCE_START.test(all.slice(0, at)) ? words[0].toUpperCase() + words.slice(1) : words)
  let out = s
  if (pattern) {
    out = out.replace(pattern, (m: string, id: string, at: number, all: string) => {
      if (/^[A-Z]\d+$/.test(id) && realName(all, at, m.length)) return m
      const name = `\u201c${known[id].replace(/[.\s]+$/, '')}\u201d`
      const kind = ID_KINDS.find(([re]) => re.test(id))?.[1]
      return kind && !KIND_SAID.test(all.slice(0, at)) ? `${starts(all, at, kind)} ${name}` : name
    })
  }
  // One the card does not know, where the sentence already says what it is ("the test T97 fails"): the id goes.
  const noun = (words: string) => (_m: string, at: number, all: string) => (KIND_SAID.test(all.slice(0, at)) ? '' : starts(all, at, words))
  for (const [re, words] of CARD_NOUNS) out = out.replace(re, noun(words))
  for (const [re, words] of letters) out = out.replace(re, (m: string, at: number, all: string) => (realName(all, at, m.length) ? m : noun(words)(m, at, all)))
  return out
}

// What naming needs of a card's names, worked out once for each: every text of the card is named with them.
const IDS = new WeakMap<Names, { pattern: RegExp | null; letters: [RegExp, string][] }>()
function idsOf(known: Names) {
  const kept = IDS.get(known)
  if (kept) return kept
  const ids = Object.keys(known).filter((k) => known[k] && /^(?:[a-z][a-z_-]*:)?[A-Z]{1,5}-?\d+$/.test(k))
  const made = {
    // The card's own ids, the longest first, with the version a finding's may carry ("BUG-1@8bcf29").
    pattern: ids.length
      ? new RegExp(`(?<![\\w/\u201c-])(${ids.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})(?:@[0-9a-f]{4,40})?(?![\\w-])`, 'g')
      : null,
    // A one-letter id the card does not know counts as one only on a card that names things with that letter.
    letters: Object.entries(LETTER_NOUNS).filter(([letter]) => ids.some((k) => new RegExp(`^${letter}\\d+$`).test(k)))
      .map(([letter, words]): [RegExp, string] => [new RegExp(String.raw`(?<![\w/\u201c-])${letter}\d{1,3}\b(?![\w-])`, 'g'), words])
  }
  IDS.set(known, made)
  return made
}

/** The ids that only label something, taken out with their marks: a bracket of ids, "Q1: …", "F2 · …". */
function labels(s: string, known: Names | null): string {
  return s
    // A review comment's GitHub id: the sentence that only names it ("Answers review comment r1234567890."), else the id
    // and the word before it ("(comment r1234567890)"). The lib's flowrecord.py without_comment_ids, for older records.
    .replace(/\s*\b(?:Answers|Addresses|For|Re:?) (?:a |the )?(?:review )?comment r\d{6,}\b\.?/gi, '')
    .replace(/\s*\(?\b(?:review )?(?:comment )?r\d{6,}\b\)?/g, '')
    // "(BUG-1)", "[BUG-1, CDX-1]", "(T2 to T6)", "(see BUG-2)": the whole bracket, when only IDs and the words that
    // join them are in it, and the space before it
    .replace(new RegExp(String.raw`\s*[([]${LINK}${LABEL_KEY}(?:${LINK}${LABEL_KEY})*${LINK}[)\]]`, 'g'), '')
    // "**T1:** text", "**A2**: text": an id in emphasis of its own is a label, whatever its mark
    .replace(new RegExp(String.raw`(\*\*|__)\s*${LABEL_KEY}\s*[:.]?\s*\1\s*[:.]?\s*`, 'g'), '')
    // "Q1: answer", "T1. name", "T2 · waiting" at the start of the text or a line; and "T1 name", which with the
    // card's names is a label only before the thing's own name ("T8 needs a coupon" is a sentence about it)
    .replace(new RegExp(String.raw`(^|\n)\s*(${KEY})((?:[:.]|\s+[·\u2013\u2014-])?)\s+`, 'g'), (m: string, pre: string, id: string, mark: string, at: number, all: string) => {
      if (mark || !known) return pre
      const name = known[id.split('@')[0]]
      if (!name) return m
      const after = all.slice(at + m.length).toLowerCase()
      return after.startsWith(name.replace(/[.\s\u2026]+$/, '').toLowerCase()) ? pre : m
    })
    // "F2: the total is wrong", "R1 · Keep it": a one-letter ID only with its label's mark
    .replace(new RegExp(String.raw`(^|\n)\s*${ONE}(?::|\s+[·\u2013\u2014-])\s+`, 'g'), '$1')
    // "… is required". Q2: inline …": a label that starts the next sentence, so no "".:" is left behind
    .replace(new RegExp(String.raw`([.!?]["'\u201d\u2019)]*)\s+${KEY}:\s+`, 'g'), '$1 ')
}

/** The ids still in a sentence taken out, and the sentence mended. */
function rest(s: string): string {
  return s
    // "for BUG-1", "on BUG-1@8bcf29", "for BUG-1, CDX-2": the IDs and the little word before them
    .replace(new RegExp(String.raw`\s+(?:for|on|in|of|from|about|see)\s+${KEY}(?:${LINK}${KEY})*\b`, 'gi'), '')
    // what is left: the bare ID
    .replace(new RegExp(String.raw`\s*\b${KEY}\b`, 'g'), ' ')
    // a commit hash
    .replace(/\s*\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, '')
    .replace(/\s+([.,;:!?)])/g, '$1')
    // a bracket an ID started: "(T2 is decided)" → "(is decided)"
    .replace(/([([])\s+/g, '$1')
    // punctuation the IDs leave behind: "decided: ," or "a, ." 
    .replace(/[,;:](?:\s*[,;:])*\s*(?=[.!?]|\s*$)/g, '')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    // a bracket an ID ended: "(still says so, T7)" → "(still says so)"
    .replace(/[,;:]\s*\)/g, ')')
    // emphasis an ID leaves empty: "**T1:** text" → "text"
    .replace(/(\*\*|__)[\s:.,;]*\1\s*/g, '')
}

/**
 * Engine text where code cannot show as code: a title, a chip, a tooltip, a one-line sentence. IDs
 * out as displayText takes them, and a code span keeps its words without its backticks: "`GenericResourceNameSchema`
 * is unchanged" reads "GenericResourceNameSchema is unchanged". Rows show the code as code (RowText).
 */
export function plainText(text: string | null | undefined, names?: Names | null): string {
  return noTicks(displayText(text, names))
}

// Flow's own files and commands, as the engine's terminal lines name them, in the words the app uses.
const FILE_WORDS: [RegExp, string][] = [
  [/\b(?:the )?plan\.md\b/g, 'the plan'], [/\b(?:the )?findings\.md\b/g, 'the findings'],
  [/\b(?:the )?deviations\.md\b/g, 'what the build changed from the plan'], [/\b(?:the )?test-report\.md\b/g, 'the test report'], [/\b(?:the )?test-record\.json\b/g, 'the test record'],
  [/\b(?:the )?finish-report\.md\b/g, 'the final check'], [/\b(?:the )?walkthrough\.md\b/g, 'the walkthrough'],
  [/\b(?:the )?(?:progress|state)\.json\b/g, 'its progress']
]

/**
 * A line the engine wrote for its terminal, for the app: IDs out, a `flow …` command said as the step it is ("run
 * `flow approve` first" → "run approve first"; "(`flow finish`)" goes), Flow's own files in words ("plan.md is not
 * complete" → "The plan is not complete"), no backticks, first letter up.
 */
export function engineLine(text: string | null | undefined, names?: Names | null): string {
  const held = (text ?? '')
    .replace(/\s*\(`flow [^`]+`\)/g, '')
    .replace(/`flow ([\w-]+)[^`]*`/g, '$1')
    // an ID in a code span is still an ID: "`rec:1`"
    .replace(/`([^`\n]+)`/g, (m, inner: string) => (isInternalName(inner) ? inner : m))
  let t = displayText(held, names)
  for (const [re, words] of FILE_WORDS) t = t.replace(re, words)
  return sentenceCase(noTicks(t).replace(/\s{2,}/g, ' ').trim())
}

/** A code span's words without its backticks, for a title people wrote (a PR's): nothing else is taken out. */
export function noTicks(text: string): string {
  return text.replace(/`([^`\n]*)`/g, '$1')
}

/** A row's text in pieces, code spans apart, for a renderer to show as code: [{text, code}]. */
export function codeSpans(text: string | null | undefined, names?: Names | null): { text: string; code: boolean }[] {
  return displayText(text, names).split(/(`[^`\n]+`)/).filter(Boolean).map((t) => (/^`[^`]+`$/.test(t) ? { text: t.slice(1, -1), code: true } : { text: t, code: false }))
}

/** The first letter up, unless the text starts with code (`average()`, a path): "off by one" → "Off by one". */
export function sentenceCase(text: string): string {
  if (!text || /^[^\s]*[()/.`_]/.test(text.split(/\s/)[0] ?? '')) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A title to show: IDs out, sentence case. */
export function displayTitle(text: string | null | undefined, names?: Names | null): string {
  return sentenceCase(displayText(text, names))
}

/**
 * A plan answer as the card sends it to the engine, "Q1: Round half up (for “How should totals round?”)", read back
 * for the chat bubble: the question it answers and the answer, without the ID. Anything else is not one.
 */
export function answerMessage(text: string): { question: string | null; answer: string } | null {
  const m = /^Q\d+:\s+([\s\S]+?)(?:\s+\(for “([\s\S]+)”\))?$/.exec(text.trim())
  return m ? { question: m[2] ?? null, answer: m[1] } : null
}

/**
 * A card's title as a name, never the whole request: Flow writes a short one when the card is made;
 * a card from before that, or a title that is the request, shows its first sentence, cut to eight words. The request
 * itself stays in the card's body.
 */
export function cardTitle(title: string | null | undefined, words = 8): string {
  const t = noTicks(title ?? '').trim()
  if (t.length <= 60 && !t.includes('\n')) return t
  const first = t.split('\n')[0].split(/(?<=[.!?])\s/)[0].replace(/[.!?:;,]+$/, '').trim()
  const w = first.split(/\s+/)
  return w.length > words ? `${w.slice(0, words).join(' ').replace(/[,;:(“"']+$/, '')}…` : first
}

// ------------------------------------------------------------------------------------------------ a plain reason

// What a reason never shows the person: code (a file path, a constant, a function, camelCase or snake_case names) and
// the machinery under the app (the dev server, its bundler and proxy, ports, status codes, Flow's own slot and
// commands, timeouts, requests).
const CODE_WORD = /`|\b[\w.-]+\/[\w./-]+|\b\w+\.(?:tsx?|jsx?|mjs|py|go|rb|rs|java|json|ya?ml|sql|css|html|sh|md)\b|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b[a-z]+[A-Z]\w*\b|\b[a-z]+_[a-z_]+\b|\w\(\)/
const INFRA_WORD = /\b(?:vite|webpack|esbuild|turbopack|nginx|dev[- ]?server|hmr|cold[- ]compil\w*|compil(?:e|ed|es|ing)|bundl(?:e|ed|er|ing)|[45]\d\ds|(?:http|status|error) [45]\d\d|[45]\d\d (?:errors?|responses?)|timed? ?out|timeouts?|econn\w*|port \d+|localhost|docker|containers?|kubectl|(?:the|its|this) slot(?:'s|’s)?|slot(?:'s|’s)|playwright|headless|stack trace|stderr|stdout|flow (?:stack|test))\b/i
const REQUEST = /\b(?:GET|POST|PUT|PATCH|DELETE)\b/
// A clause that only says that Flow couldn't: the line it goes in says what is asked instead.
const ONLY_COULDNT = /^(?:flow|it|the test)\b[^,]*\b(?:can['’]?t|cannot|couldn['’]?t|could not|had no way|has no way|wasn['’]?t able)\b[^,]*$/i

/**
 * Why something could not be done, in one plain sentence for a line people read (a row, a banner): the first sentence
 * of the note with no code and no machinery in it, its asides in brackets dropped; else the first such clause of one
 * ("…, and the dev server was cold-compiling (nginx 504s)" keeps what comes before the dev server). Null when nothing
 * plain is left. The note itself stays whole behind Details.
 */
export function plainReason(note: string | null | undefined, names?: Names | null): string | null {
  if (!note) return null
  const text = displayText(note, names)
    .replace(/`[^`\n]*`/g, '`')
    .replace(/\s*\([^()]+\)/g, '')
    .replace(/\s*(?:…|\.\.\.)\s*/g, '. ')
  const plain = (s: string) => !CODE_WORD.test(s) && !INFRA_WORD.test(s) && !REQUEST.test(s) && !ONLY_COULDNT.test(s)
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length
  const finish = (s: string) => `${s.trim().replace(/[\s,;:.]+$/, '').replace(/^[a-z]/, (c) => c.toUpperCase())}.`
  for (const sentence of text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean)) {
    const body = sentence.replace(/[.!?]+$/, '')
    if (plain(body) && words(body) >= 3 && words(body) <= 30) return finish(body)
    const clauses = body.split(/\s*(?:;|:|\s[—–]\s|,\s*(?:and|but|so|because|since|while|which)\s)\s*/i)
    const kept = clauses.find((c) => plain(c) && words(c) >= 3)
    if (kept) return finish(kept)
  }
  return null
}
