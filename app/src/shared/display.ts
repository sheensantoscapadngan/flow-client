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
    .replace(/(?<!\s)\s*\b(?:Answers|Addresses|For|Re:?) (?:a |the )?(?:review )?comment r\d{6,}\b\.?/gi, '')
    .replace(/(?<!\s)\s*\(?\b(?:review )?(?:comment )?r\d{6,}\b\)?/g, '')
    // "(BUG-1)", "[BUG-1, CDX-1]", "(T2 to T6)", "(see BUG-2)": the whole bracket, when only IDs and the words that
    // join them are in it, and the space before it
    .replace(new RegExp(String.raw`(?<!\s)\s*[([]${LINK}${LABEL_KEY}(?:${LINK}${LABEL_KEY})*${LINK}[)\]]`, 'g'), '')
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
    .replace(new RegExp(String.raw`(?<!\s)\s+(?:for|on|in|of|from|about|see)\s+${KEY}(?:${LINK}${KEY})*\b`, 'gi'), '')
    // what is left: the bare ID
    .replace(new RegExp(String.raw`(?<!\s)\s*\b${KEY}\b`, 'g'), ' ')
    // a commit hash
    .replace(/(?<!\s)\s*\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, '')
    .replace(/(?<!\s)\s+([.,;:!?)])/g, '$1')
    // a bracket an ID started: "(T2 is decided)" → "(is decided)"
    .replace(/([([])\s+/g, '$1')
    // punctuation the IDs leave behind: "decided: ," or "a, ." 
    .replace(/[,;:](?:\s*[,;:])*\s*(?=[.!?]|$)/g, '')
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

// ------------------------------------------------------------------------------------------------ Flow's own words

// Nothing the app shows a person names a path into Flow's own folders, a file of Flow's by its file name, or a `flow`
// command (design.md section 57): the engine writes its lines for a terminal, where those are what to open and type,
// and the app has a button for each. flowWords is the one place that takes them out; every other wording of engine
// text (engineLine, the errors of shared/errors.ts, plainStop, noPaths, the browser pane's plainError, plainReason)
// is built on it, and tests/unit/flow-words-guard.test.ts walks the engine's messages through all of them. What is
// the person's own stays as they know it: their repository's paths and files, and their app's routes.

// One segment of a path: it never ends on the sentence's own full stop or comma.
const SEG = String.raw`[\w.@%+=,-]*[\w@%+=-]`
// Where a path starts: not inside a word, a URL ("https://example.com/orders/42") or a relative path ("src/cart.ts").
const AT = String.raw`(?<![\w.:/~@\\-])`
// The segments after the first, with a line number when there is one. "Application Support", where the app keeps
// its own copy of Flow, is the one folder taken with its space.
const TAIL = String.raw`(?:\/(?:Application Support|${SEG}))+\/?(?::\d+(?::\d+)?)?`
// A path on this machine: under the home folder or one of a machine's own top folders, or to a log file wherever it
// is. Anything else that starts with a slash is not one: "/orders/42", "/api/v1/orders" and "/healthz/ready" are an
// app's routes, and stay in every wording. This is the one definition; what takes a path out or says it in words
// (a pointer, noMachinePaths, pathWords) goes by it.
const MACHINE = String.raw`${AT}(?:(?:~|\/(?:Users|home|private|tmp|var|opt|Volumes|root|Library|Applications|etc|usr|mnt|srv))${TAIL}|(?:\/${SEG})+\/[\w.@%+=,-]*\.log\b)`
// In a pointer the path may have spaces in it ("/Users/tester/My Projects/shop/logs/run-1.log"): the words after a
// space go with it while a slash still follows them. Anywhere else a path ends at a space.
const POINTED_PATH = String.raw`${MACHINE}(?:(?: ${SEG})+${TAIL})*`

// Flow's reviews, as their stages and reports are named ("review-security"); a lane the person added is "lane-…".
const REVIEWS = String.raw`(?:plan|bugs|security|impact|robustness|conventions|maintainability|usability|integration|writing|cross-repo|merge|lane-[a-z0-9-]+)`

/**
 * A file of Flow's: its file name, and the words for it. By `where` it is worded: a name only Flow has, alone and at
 * the end of a path on this machine (the default); `alone`, a name said alone as ever ("plan.md is not complete"),
 * which at the end of a path is Flow's only under Flow's folders, since a repository has such files too; `flow`, a
 * name anyone has (config.json, a log), only at the end of a path under Flow's folders.
 */
type FlowFile = { name: string; words: string | ((name: string) => string); where?: 'alone' | 'flow' }
const review = (name: string) => {
  const lane = name.replace(/^review-/, '').replace(/[@.].*$/, '')
  return lane === 'merge' ? 'the merge check' : `the ${lane.replace(/^lane-/, '').replace(/-/g, ' ')} review`
}
const FLOW_FILES: FlowFile[] = [
  // a card's folder
  { name: String.raw`plan-review(?:-[0-9a-f]{4,40})?\.md`, words: 'the plan review' },
  { name: String.raw`plan\.md`, words: 'the plan', where: 'alone' },
  { name: String.raw`findings\.md`, words: 'the findings' },
  { name: String.raw`deviations\.md`, words: 'what the build changed from the plan' },
  { name: String.raw`test-report\.(?:md|html)`, words: 'the test report' },
  { name: String.raw`test-record\.json`, words: 'the test record' },
  { name: String.raw`before-report\.md`, words: 'the report on how it was before' },
  { name: String.raw`finish-report\.md`, words: 'the final check' },
  { name: String.raw`autofix-report\.md`, words: 'the review fixes report' },
  { name: String.raw`autofix\/round-\d+\/report\.md`, words: 'the review fixes report' },
  { name: String.raw`implement-report\.md`, words: 'the build report' },
  { name: String.raw`walkthrough\.md`, words: 'the walkthrough' },
  { name: String.raw`(?:progress|state)\.json`, words: 'its progress', where: 'alone' },
  { name: String.raw`pr\.md`, words: 'the pull request description' },
  { name: String.raw`triage-notes\.md`, words: 'the notes on the findings' },
  { name: String.raw`discuss-notes\.md`, words: 'the notes from the discussion' },
  { name: String.raw`ui-feedback\.md`, words: 'the notes on the screens' },
  { name: String.raw`review-${REVIEWS}(?:@[\w.-]+)?\.md`, words: review },
  // Flow's settings and this machine's
  { name: String.raw`machine\.json`, words: 'this machine’s settings' },
  { name: String.raw`STACK\.md`, words: 'the notes on how the app runs' },
  { name: String.raw`config(?:\.example)?\.json`, words: 'Flow’s settings', where: 'flow' },
  { name: String.raw`repo\.json`, words: 'the repository’s settings', where: 'flow' },
  { name: String.raw`stack\.json`, words: 'how the app runs', where: 'flow' },
  { name: String.raw`hosts\.json`, words: 'Flow’s list of machines', where: 'flow' },
  { name: String.raw`\.fix-backups`, words: 'Flow’s backups', where: 'flow' },
  { name: String.raw`install\.sh`, words: 'the install script', where: 'flow' },
  { name: String.raw`report\.md`, words: 'the report', where: 'flow' },
  { name: String.raw`home\.log`, words: 'Flow’s log', where: 'flow' },
  { name: String.raw`browser\.log`, words: 'the browser’s log', where: 'flow' },
  { name: String.raw`[\w.@%+=,-]+\.log`, words: 'its log', where: 'flow' }
]
const wordsOf = (f: FlowFile, name: string) => (typeof f.words === 'function' ? f.words(name) : f.words)
// The names said alone, and the word before one: "this plan.md" reads "this plan", "its plan.md" "its plan",
// "plan.md" alone "the plan". Never the tail of a path ("docs/plan.md" is the repository's own).
const ALONE = FLOW_FILES.filter((f) => f.where !== 'flow')
const ANY_ALONE = ALONE.map((f) => f.name).join('|')
const DET = String.raw`(?:\b([Tt]he|[Tt]his|[Tt]hat|[Ii]ts|[Tt]heir|[Yy]our|[Oo]ur|[Aa]n?) )?`
const FILE_ALONE = ALONE.map((f) => ({ f, re: new RegExp(String.raw`(?<![\w/.@~-])${DET}(${f.name})(?![\w-]|\.\w|\/)`, 'g') }))
const FILE_AT_END = FLOW_FILES.map((f) => ({ f, end: new RegExp(String.raw`(?:^|\/)(${f.name})$`) }))
const HAS_FILE = /\.(?:md|json|html)\b/

// Flow's own folders, in words; and the copy of Flow the app runs.
const FLOW_DIRS: [RegExp, string][] = [
  [/\/\.config\/flow(?:\/|$)/, 'Flow’s settings'],
  [/\/\.(?:cache|local\/state)\/flow(?:\/|$)/, 'Flow’s own files']
]
const ENGINE = /\/engine\/[0-9a-f]{6,40}\/bin\/flow$/

// "see", and what it may say before the path: "see /a/b", "see the log at /a/b", "see its report in /a/b".
const SEE = String.raw`see(?: (?:the|its|their))?(?: full)?(?: (?:logs?|report|output|details))?(?: (?:at|in|under))?:?`
const SEE_NAMED = String.raw`see (?:the|its|their)(?: full)? (?:logs?|report|output|details)(?: (?:at|in|under))?:?`
const POINTED = String.raw`\`?${POINTED_PATH}\`?(?: for (?:the )?(?:details|more|why|the rest))?`
// The start of a run of spaces, so a long run is looked at once and not from each of its spaces.
const GAP = String.raw`(?<![ \t])[ \t]*`
// A pointer to a path on this machine, which goes whole, whatever the file is: it is where to look from a terminal,
// and the app has its own button for a log and a report.
const POINTERS: [RegExp, string][] = [
  // brackets of its own: "(see /a/b/x.log)", "(log: /a/b/x.log)", and a file of Flow's by name, "(see STACK.md)"
  [new RegExp(String.raw`${GAP}\((?:${SEE}|(?:the |its )?(?:logs?|details)(?: (?:is|are))?(?: (?:at|in))?:?)[ \t]+${POINTED}\)`, 'gi'), ''],
  [new RegExp(String.raw`${GAP}\(see[ \t]+\`?(?:${ANY_ALONE})\`?\)`, 'g'), ''],
  // a sentence of its own: "… try again. See /a/b/x.log."
  [new RegExp(String.raw`(^|[.!?\u2026]["')\u201d]*[ \t]+|\n[ \t]*)${SEE}[ \t]+${POINTED}[ \t]*(?:[.!?]+(?=\s|$)|$)`, 'gi'), '$1'],
  // the end of a clause: "; see /a/b/x.log", ", see …", ": see …"
  [new RegExp(String.raw`${GAP}(?:[;,:]|(?<=[ \t])[-\u2013\u2014])[ \t]*${SEE}[ \t]+${POINTED}`, 'gi'), ''],
  // with no mark, only where it names what is there: "see the log at /a/b/x.log"
  [new RegExp(String.raw`(?:${GAP}\b(?:and|or|then|so|please)\b)*${GAP}\b${SEE_NAMED}[ \t]+${POINTED}`, 'gi'), '']
]
const PATH_RE = new RegExp(MACHINE, 'g')
const PATH_NAMED = new RegExp(`${DET}(${MACHINE})`, 'g')
const ONLY_OURS = new RegExp(String.raw`^(?:${MACHINE}|${ANY_ALONE})$`)

/** Words after the word that stood before the name: "this plan.md" is "this plan", "the plan.md" "the plan"; words
 * that say whose it is ("Flow’s settings") stand alone. */
function afterWord(det: string | undefined, words: string): string {
  if (!det) return words
  if (/^(?:the|an?)$/i.test(det)) return /^[A-Z]/.test(det) && /^[a-z]/.test(words) ? words[0].toUpperCase() + words.slice(1) : words
  const noun = /^(?:the|its) (.+)$/.exec(words)
  return noun ? `${det} ${noun[1]}` : words
}

/** A path on this machine in words when it is Flow's: the copy of Flow the app runs, a file of Flow's, a folder of
 * Flow's own. Null for any other (the person's repository, their worktree), which stays as written. */
function pathWords(path: string): string | null {
  const bare = path.replace(/:\d+(?::\d+)?$/, '').replace(/\/$/, '')
  if (ENGINE.test(bare)) return 'Flow'
  const own = FLOW_DIRS.find(([re]) => re.test(bare))
  for (const { f, end } of FILE_AT_END) {
    const m = (own || !f.where) && end.exec(bare)
    if (m) return wordsOf(f, m[1])
  }
  return own ? own[1] : null
}

/** Paths and file names in words, with no pointer taken out: the step flowWords runs on a sentence and on what a
 * code span holds. */
function filesInWords(s: string): string {
  let t = s.includes('/') ? s.replace(PATH_NAMED, (m, det: string | undefined, path: string) => {
    const words = pathWords(path)
    return words == null ? m : afterWord(det, words)
  }) : s
  if (!HAS_FILE.test(t)) return t
  for (const { f, re } of FILE_ALONE) t = t.replace(re, (_m, det: string | undefined, name: string) => afterWord(det, wordsOf(f, name)))
  return t
}

// The engine's lines that name a command with no code marks, each whole, in the app's words. Only these exact ones:
// "flow" is a word people use ("the flow of the page").
const SAID: [RegExp, string][] = [
  [/\bflow stack could not start a slot\. If every slot is in use, free one or take one over yourself with `flow stack up[^`]*`, then rerun\.?/g,
    'Flow could not start the app. If other cards’ apps are running, stop one, then try again.'],
  [/\bflow stack could not start a slot\b/g, 'Flow could not start the app'],
  [/\bflow stack reset failed\b/g, 'Flow could not reset the app’s data'],
  [/\b(?:Flow did not start: )?flow home did not start\b/g, 'Flow did not start'],
  [/\bflow doctor did not answer\b/g, 'Flow’s check of this machine did not answer'],
  [/\bthere is no task in (?:~|\/)\S*[\w-]/g, 'this card’s folder is no longer there'],
  [/^flow ([\w-]+)(?: [^:\n]*)? (failed|printed no JSON): /, 'Flow $1 failed: '],
  [/,? or approve anyway with `flow approve[^`\n]*`/g, ''],
  [/\bconnect it with `flow connections connect[^`\n]*`/g, 'connect it in Settings']
]

/**
 * Engine or process text with what is Flow's own said in words, for any place the app shows it, also in the middle
 * of a sentence (nothing is capitalised, nothing else is cut): a pointer to a path on this machine goes whole ("the
 * plan review failed; see /Users/tester/work/shop-coupons/logs/plan-review-20270101-101500.log" reads "the plan
 * review failed"), a path to one of Flow's files or into Flow's own folders is said in words
 * ("~/.config/flow/machine.json" reads "this machine’s settings"), a file only Flow has named alone too ("this
 * plan.md" reads "this plan"), and a `flow …` command in code marks is the step it is ("run `flow approve` first"
 * reads "run approve first"; "(`flow finish`)" goes). What is the person's stays as written: their paths
 * ("/Users/tester/src/shop/src/cart.ts", "src/cart.ts:12"), their files ("config.json", "docs/plan.md") and their
 * app's routes ("/orders/42").
 */
export function flowWords(text: string | null | undefined): string {
  if (!text) return ''
  let t = text
  for (const [re, words] of SAID) t = t.replace(re, words)
  t = t
    // a bracket that starts on a command is what to type in a terminal: "(`flow revise-plan`, or …)"
    .replace(/(?<![ \t])[ \t]*\(`flow [^`\n]+`[^()\n]*\)/g, '')
    .replace(/`flow ([\w-]+)[^`\n]*`/g, '$1')
  if (t.includes('/') || t.includes('(see')) for (const [re, words] of POINTERS) t = t.replace(re, words)
  // a code span that is one of Flow's paths or files loses its marks, and is worded with the sentence
  t = filesInWords(t.replace(/`([^`\n]+)`/g, (m, inner: string) => {
    const said = filesInWords(inner)
    return said === inner ? m : ONLY_OURS.test(inner) ? inner : `\`${said}\``
  }))
  return t === text ? text : tidied(t)
}

/** What taking something out leaves behind, mended: "( )", " .", ": .", "..", a mark at the end. */
function tidied(t: string): string {
  return t
    .replace(/\([ \t]*\)/g, '')
    .replace(/(?<![ \t])[ \t]+([.,;:!?)])/g, '$1')
    .replace(/([([])[ \t]+/g, '$1')
    .replace(/([,;:])(?:[ \t]+[,;:])+/g, '$1')
    .replace(/[,;:][ \t]*(?=[.!?](?:\s|$))/g, '')
    .replace(/(?<!\.)\.\.(?!\.)/g, '.')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/(?<![ \t])[ \t]+$/, '')
    .replace(/[,;:]$/, '')
    .replace(/(?<![ \t])[ \t]+$/, '')
    .replace(/^[ \t]+/, '')
    // nothing but marks is nothing
    .replace(/^[\s.,;:!?()-]+$/, '')
}

/** What is left of a text with every path on this machine out of it, for a line that never shows one (a progress
 * row, the browser pane's reason): Flow's own in words first (flowWords), then the rest gone. An app's routes stay:
 * "GET /orders/42 returns 404". */
export function noMachinePaths(text: string | null | undefined): string {
  const said = flowWords(text)
  const t = said.replace(PATH_RE, '')
  return (t === said ? t : t.replace(/(?<![ \t])[ \t]+([.,;:!?)])/g, '$1').replace(/[ \t]{2,}/g, ' ')).trim()
}

/**
 * A line the engine wrote for its terminal, for the middle of a sentence of the app's: Flow's own paths, files and
 * commands in words (flowWords), IDs out as displayText takes them, no backticks. Nothing is capitalised.
 */
export function engineClause(text: string | null | undefined, names?: Names | null): string {
  // an ID in a code span is still an ID: "`rec:1`"
  const held = flowWords(text).replace(/`([^`\n]+)`/g, (m, inner: string) => (isInternalName(inner) ? inner : m))
  return noTicks(displayText(held, names)).replace(/\s{2,}/g, ' ').trim()
}

/**
 * A line the engine wrote for its terminal, for the app: IDs out, a `flow …` command said as the step it is ("run
 * `flow approve` first" → "run approve first"; "(`flow finish`)" goes), Flow's own files in words ("plan.md is not
 * complete" → "The plan is not complete"), no path into Flow's folders, no backticks, first letter up.
 */
export function engineLine(text: string | null | undefined, names?: Names | null): string {
  return sentenceCase(engineClause(text, names))
}

/**
 * Why something stopped, as the engine or a program said it, where a sentence of the app's carries on with it
 * ("Cleanup stopped: …", "It ended with: …"): its first line with anything in it as engineClause says it, without a
 * process's number, short, and with no mark at its end (the sentence ends itself). The first letter stays as written.
 */
export function engineReason(text: string | null | undefined, names?: Names | null): string {
  const line = (text ?? '').split('\n').find((l) => l.trim()) ?? ''
  const t = engineClause(line.replace(/(?<!\s)\s*\(pid \d+\)/g, ''), names).replace(/(?<![.:;,\s])[.:;,\s]+$/, '')
  return t.length > 200 ? `${t.slice(0, 197).trimEnd()}…` : t
}

/** What a program's output ended on: its last line with anything in it, without the "flow: " the engine starts its
 * own errors with. For a line that says why a command stopped, from the end of what it printed. */
export const lastSaid = (output: string | null | undefined): string =>
  ((output ?? '').split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '').replace(/^flow: /, '')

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
  const text = displayText(flowWords(note), names)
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
