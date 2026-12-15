// What a row only read in the code shows the person (design.md section 19): never a bare claim. Three things, in this
// order of value: Flow shows it working in the app by itself (lib/flowautoshow.py; the row says "Flow is capturing
// this" meanwhile); a screenshot a test already took of the screen the row is on; and always the line of code that
// says it, under the row, with the words it shows marked, opening the code sheet on a click. A Words row's line is the
// one with its literal text ("placeholder=\"Search your notes\""), found in the change's diff; else the walkthrough's
// `path:line` reference for the row (the record's `code`).
import { changeFiles, type DiffFile, type PatchEntry } from './diff'
import type { CardRecord, Media, RecBehaviour, RecEvidence } from './record'

// ------------------------------------------------------------------------------------------------ the words it says

/** Quoted words in a sentence: "…", “…”, ‘…’ (at least two characters). */
const QUOTED = /"([^"\n]{2,})"|“([^”\n]{2,})”|‘([^’\n]{2,})’/g

/**
 * The words a row says the app shows, to look for in the code: a Words row's text ("Search your notes"), the text after
 * "Where: " in its title when it has no text of its own, and anything its title or text quotes.
 */
export function wordsOf(b: Pick<RecBehaviour, 'kind' | 'statement' | 'after'>): string[] {
  const out: string[] = []
  const add = (t: string | null | undefined) => {
    const w = (t ?? '').trim()
    if (w.length >= 2 && !out.includes(w)) out.push(w)
  }
  if (b.kind === 'copy') add(b.after ?? (b.statement.includes(': ') ? b.statement.slice(b.statement.indexOf(': ') + 2) : null))
  for (const text of [b.statement, b.after]) for (const m of (text ?? '').matchAll(QUOTED)) add(m[1] ?? m[2] ?? m[3])
  return out
}

/** What stands for a value in words as written: {term}, {{ term }}, ${term}, %s, <b>. */
const HOLE = /\{\{[^}]*\}\}|\$\{[^}]*\}|\{[^}]*\}|%[sd]|<[^>]*>/g

/** The fixed parts of some words, longest first: `Results for "{term}"` has `Results for "` and `"`. A part too short
 * to tell apart (fewer than three letters or digits) is not one. */
export function fragments(words: string): string[] {
  return words.split(HOLE).map((f) => f.replace(/^\s+|\s+$/g, '')).filter((f) => (f.match(/[\p{L}\p{N}]/gu) ?? []).length >= 3)
    .sort((a, b) => b.length - a.length)
}

/** A line as its words read: entities, escaped quotes and curly quotes made plain. */
export function plainLine(line: string): string {
  return line.replace(/&quot;|\\"|[“”]/g, '"').replace(/&#0?39;|&apos;|\\'|[‘’]/g, "'").replace(/&middot;/g, '·').replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

const plainWords = (s: string) => plainLine(s)

/** The words as the line writes them, to mark there: as they are, or with the entities and escapes plainLine undoes. */
function asWritten(line: string, words: string): string | null {
  const tries = [words, words.replace(/·/g, '&middot;'), words.replace(/"/g, '&quot;'), words.replace(/"/g, '\\"'),
    words.replace(/'/g, '&#39;'), words.replace(/'/g, "\\'"), words.replace(/&/g, '&amp;')]
  return tries.find((t) => line.includes(t)) ?? null
}

// ------------------------------------------------------------------------------------------------ where the code says it

export interface CodeLine {
  n: number
  text: string
  /** The line that says it. */
  hit: boolean
  /** Added by the change. */
  added: boolean
}

export interface CodeSpot {
  /** The linked repository the file is in; '' for the card's own. */
  repo: string
  path: string
  line: number
  /** The line that says it and one either side, as the change has them. */
  lines: CodeLine[]
  /** The words marked on the line that says it, as they are written there; null for a reference. */
  mark: string | null
}

/** Whether `frag` stands as its own words in `line`: as a string or an element's text, not inside a longer word. */
function bounded(line: string, at: number, len: number): boolean {
  const before = line[at - 1] ?? ''
  const after = line[at + len] ?? ''
  return !/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)
}

/** How well a line says the words: 0 when it does not. */
function score(line: string, frags: string[], added: boolean): { score: number; mark: string | null } {
  const plain = plainLine(line)
  const lower = plain.toLowerCase()
  let found = 0
  let best = 0
  let mark: string | null = null
  for (const [i, f] of frags.entries()) {
    const want = plainWords(f)
    let at = plain.indexOf(want)
    let exact = true
    if (at < 0) {
      at = lower.indexOf(want.toLowerCase())
      exact = false
    }
    if (at < 0 || !bounded(plain, at, want.length)) continue
    found++
    if (i === 0) {
      // The words as a whole string or an element's whole text (>Search<) count for more than the start of one.
      const opens = /["'`>]/.test(plain[at - 1] ?? '')
      const closes = /["'`<]/.test(plain[at + want.length] ?? '')
      best = (exact ? 2 : 1) + (opens && closes ? 3 : opens || closes ? 1 : 0)
      mark = asWritten(line, exact ? want : plain.slice(at, at + want.length))
    }
  }
  if (!found) return { score: 0, mark: null }
  return { score: best + found * 3 + (added ? 4 : 0), mark }
}

/**
 * The line of the change that says these words, with one line either side: the best of every added or unchanged line
 * of the diff (added lines, the exact case, the words standing as a string, and every fixed part of them on the line,
 * count for more). Null when no line says them.
 */
export function findWords(files: DiffFile[], words: string[]): CodeSpot | null {
  let top: { s: number; spot: CodeSpot } | null = null
  for (const w of words) {
    const frags = fragments(w)
    if (!frags.length) continue
    for (const f of files) {
      for (const h of f.hunks) {
        const shown = h.lines.filter((l) => l.kind !== 'del' && l.new != null)
        shown.forEach((l, i) => {
          const { score: s, mark } = score(l.text, frags, l.kind === 'add')
          if (!s || (top && top.s >= s)) return
          const near = shown.slice(Math.max(0, i - 1), i + 2)
          top = { s, spot: { repo: f.repo ?? '', path: f.path, line: l.new!, mark,
            lines: near.map((x) => ({ n: x.new!, text: x.text, hit: x === l, added: x.kind === 'add' })) } }
        })
      }
    }
  }
  return (top as { s: number; spot: CodeSpot } | null)?.spot ?? null
}

/** `path:line`, `path:start-end` or `repo:path:line`, as the record keeps them. */
export function parseRef(ref: string, repos: string[] = []): { repo: string; path: string; line: number; end: number | null } | null {
  const m = /^(?:([\w.-]+):)?([^:\s]+):(\d+)(?:-(\d+))?$/.exec(ref.trim().replace(/^`|`$/g, ''))
  if (!m) return null
  const repo = m[1] && repos.includes(m[1]) ? m[1] : ''
  const path = m[1] && !repo ? `${m[1]}:${m[2]}` : m[2]
  return { repo, path, line: Number(m[3]), end: m[4] ? Number(m[4]) : null }
}

/** The lines around a reference, from the change's diff where it has them; null where it does not. */
export function spotInDiff(files: DiffFile[], ref: { repo: string; path: string; line: number; end: number | null }): CodeSpot | null {
  const f = files.find((x) => x.path === ref.path && (x.repo ?? '') === ref.repo) ?? files.find((x) => x.path.endsWith('/' + ref.path) || ref.path.endsWith('/' + x.path))
  if (!f) return null
  for (const h of f.hunks) {
    const shown = h.lines.filter((l) => l.kind !== 'del' && l.new != null)
    const i = shown.findIndex((l) => l.new === ref.line)
    if (i < 0) continue
    const last = ref.end ?? ref.line
    const near = shown.slice(Math.max(0, i - 1), Math.max(i + 2, shown.findIndex((l) => l.new === last) + 1)).slice(0, 4)
    return { repo: f.repo ?? '', path: f.path, line: ref.line, mark: null,
      lines: near.map((x) => ({ n: x.new!, text: x.text, hit: x.new! >= ref.line && x.new! <= last, added: x.kind === 'add' })) }
  }
  return null
}

/** The lines around a reference, from the file as it is (GET …/file): the line and one either side. */
export function spotInFile(text: string, ref: { repo: string; path: string; line: number; end: number | null }, words: string[] = []): CodeSpot | null {
  const all = text.split('\n')
  if (ref.line < 1 || ref.line > all.length) return null
  const last = Math.min(ref.end ?? ref.line, ref.line + 2)
  const from = Math.max(1, ref.line - 1)
  const to = Math.min(all.length, last + 1)
  const frags = words.flatMap(fragments)
  const hitText = all.slice(ref.line - 1, last).join('\n')
  const mark = frags.find((f) => plainLine(hitText).includes(f)) ?? null
  return { repo: ref.repo, path: ref.path, line: ref.line, mark,
    lines: all.slice(from - 1, to).map((t, i) => ({ n: from + i, text: t, hit: from + i >= ref.line && from + i <= last, added: false })) }
}

/** What to look for, for a row: the words it and the facets shown under it say, and the code references they carry. */
export function codeTargets(b: RecBehaviour, record: Pick<CardRecord, 'behaviours'>): { words: string[]; refs: string[] } {
  const facets = (b.facets ?? []).map((id) => record.behaviours.find((x) => x.id === id)).filter((x): x is RecBehaviour => Boolean(x))
  const rows = [b, ...facets]
  return { words: [...new Set(rows.flatMap(wordsOf))], refs: [...new Set(rows.flatMap((x) => x.code ?? []))] }
}

/** The change's files, from `flow diff --json`. */
export const diffFiles = (entries: PatchEntry[]): DiffFile[] => changeFiles(entries)

// ------------------------------------------------------------------------------------------------ a screenshot of it

export interface ScreenShot {
  /** The test that took it. */
  e: RecEvidence
  images: Media[]
}

/** The screen a row is on: its own id for a screen, else the screen it names (the record's `screen`). */
export const screenOf = (b: Pick<RecBehaviour, 'id' | 'kind' | 'screen'>): string | null => b.screen ?? (b.kind === 'screens' ? b.id : null)

/**
 * A screenshot a test already took of the screen a row is on: a current test with screenshots that shows the screen,
 * or another row on it. Free proof that the screen is there; the row's own words are its code.
 */
export function screenShot(b: RecBehaviour, record: Pick<CardRecord, 'behaviours' | 'evidence'>): ScreenShot | null {
  const screen = screenOf(b)
  if (!screen) return null
  const on = new Set(record.behaviours.filter((x) => x.id === screen || screenOf(x) === screen).map((x) => x.id))
  const tests = record.evidence.filter((e) => e.kind === 'scenario' && e.fresh && e.proves.some((p) => on.has(p)) && e.media.some((m) => m.kind === 'image'))
  // A passing test's picture first: it shows the screen as it should be.
  const e = tests.find((x) => x.result === 'holds') ?? tests[0]
  return e ? { e, images: e.media.filter((m) => m.kind === 'image').slice(0, 2) } : null
}
