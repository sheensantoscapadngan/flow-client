// What people read never carries the engine's own IDs: finding keys (BUG-1,
// CDX-1@8bcf29), question and scenario IDs (Q1:, T1), `plan:` prefixes and commit hashes. Every surface that shows
// engine text passes it through displayText(); the e2e check (tests/e2e/engine-words.spec.mts) walks the main screens
// and fails on any of ENGINE_PATTERNS in visible text.

// The reviews' ID prefixes (each skill's "ID prefix is …", BUG for the bug review, CDX for Codex, PLAN for the plan
// review, LNA, LNB… for the review lanes a person adds, design.md section 34). A ticket key (ENG-131) or a standard's name (UTF-8) is not one, and shows.
const PREFIX = String.raw`(?:BUG|CDX|CON|IMP|INT|LN[A-Z]{1,2}|MRG|PLAN|QUA|ROB|SEC|SIM|UX|WRT|XR)`
const FINDING = String.raw`${PREFIX}-\d+(?:@[0-9a-f]{4,})?`

/** The engine IDs that must not show, each with a name for the test's message. */
export const ENGINE_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'finding key', re: new RegExp(String.raw`\b${FINDING}\b`, 'g') },
  { name: 'question ID', re: /\bQ\d+:/g },
  { name: 'scenario ID', re: /\bT\d+\b/g },
  { name: 'plan: prefix', re: /\bplan:\S/g },
  { name: 'commit hash', re: /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g }
]

/** The engine IDs in a text, for tests: `[{name, match}]`, empty when it is clean. */
export function engineWords(text: string): { name: string; match: string }[] {
  const out: { name: string; match: string }[] = []
  for (const { name, re } of ENGINE_PATTERNS) for (const m of text.matchAll(new RegExp(re.source, 'g'))) out.push({ name, match: m[0] })
  return out
}

const KEY = String.raw`(?:${FINDING}|Q\d+|T\d+|plan:[\w-]+)`
// What may sit between IDs in a bracket, and goes with them: "(T2 to T6)", "(see BUG-2)", "(BUG-1, CDX-1 and T3)".
const LINK = String.raw`(?:\s|[,;/&\u2013\u2014-]|\b(?:[Tt]o|[Ss]ee|[Aa]nd|[Oo]r|[Aa]lso)\b)*`

/**
 * Engine text for people: IDs taken out and the sentence mended. "problem for BUG-1." becomes "problem.", "Q1: round
 * half up" becomes "round half up", "(BUG-1, CDX-1)" goes, "BUG-1@8bcf29" goes. Code spans are left alone.
 */
export function displayText(text: string | null | undefined): string {
  if (!text) return ''
  // Code spans are set aside whole and put back after, so the text around them is cleaned as one sentence.
  const spans: string[] = []
  const held = text.replace(/`[^`\n]*`/g, (m) => `\u0000${spans.push(m) - 1}\u0000`)
  return clean(held)
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)])
}

function clean(s: string): string {
  return s
    // "(BUG-1)", "[BUG-1, CDX-1]", "(T2 to T6)", "(see BUG-2)": the whole bracket, when only IDs and the words that
    // join them are in it, and the space before it
    .replace(new RegExp(String.raw`\s*[([]${LINK}${KEY}(?:${LINK}${KEY})*${LINK}[)\]]`, 'g'), '')
    // "Q1: answer", "T1 name", "T1. name" at the start of the text or a line
    .replace(new RegExp(String.raw`(^|\n)\s*${KEY}[:.]?\s+`, 'g'), '$1')
    // "… is required". Q2: inline …": a label that starts the next sentence, so no "".:" is left behind
    .replace(new RegExp(String.raw`([.!?]["'\u201d\u2019)]*)\s+${KEY}:\s+`, 'g'), '$1 ')
    // "for BUG-1", "on BUG-1@8bcf29": the ID and the little word before it
    .replace(new RegExp(String.raw`\s+(?:for|on|in|of|from|about|see)\s+${KEY}\b`, 'gi'), '')
    // what is left: the bare ID
    .replace(new RegExp(String.raw`\s*\b${KEY}\b`, 'g'), ' ')
    // a commit hash
    .replace(/\s*\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g, '')
    .replace(/\s+([.,;:!?)])/g, '$1')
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
export function plainText(text: string | null | undefined): string {
  return noTicks(displayText(text))
}

/** A code span's words without its backticks, for a title people wrote (a PR's): nothing else is taken out. */
export function noTicks(text: string): string {
  return text.replace(/`([^`\n]*)`/g, '$1')
}

/** A row's text in pieces, code spans apart, for a renderer to show as code: [{text, code}]. */
export function codeSpans(text: string | null | undefined): { text: string; code: boolean }[] {
  return displayText(text).split(/(`[^`\n]+`)/).filter(Boolean).map((t) => (/^`[^`]+`$/.test(t) ? { text: t.slice(1, -1), code: true } : { text: t, code: false }))
}

/** The first letter up, unless the text starts with code (`average()`, a path): "off by one" → "Off by one". */
export function sentenceCase(text: string): string {
  if (!text || /^[^\s]*[()/.`_]/.test(text.split(/\s/)[0] ?? '')) return text
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** A title to show: IDs out, sentence case. */
export function displayTitle(text: string | null | undefined): string {
  return sentenceCase(displayText(text))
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
export function plainReason(note: string | null | undefined): string | null {
  if (!note) return null
  const text = displayText(note)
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
