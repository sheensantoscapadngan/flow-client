// Before and after, side by side, with what differs marked to the word (a contract's request or response, a command's
// line, a row's before and now). A change at the end of a long line was hidden behind a sideways scroll: the boxes now
// wrap, the words that differ are marked, and a condition written as a comment at a line's end ("# only with --force")
// is a line of its own, so it is read rather than scrolled to.
import { lineDiff } from './behaviour'

/** A run of text, marked when it differs from the other side. */
export interface Seg {
  text: string
  on: boolean
}

/** One line of a side: its words, and the comment at its end on a line of its own, each marked where it differs. */
export interface DiffLine {
  /** The whole line is new (after) or gone (before): nothing on the other side pairs with it. */
  whole: boolean
  /** Any part of it differs. */
  changed: boolean
  code: Seg[]
  comment: Seg[] | null
}

/** Too long to compare word by word (a minified line, a blob): the line is marked whole. */
const MAX_TOKENS = 600

const tokens = (s: string): string[] => s.match(/\s+|[^\s]+/g) ?? []

/**
 * The words of `a` and `b`, each marked where it is not in the other (a longest common subsequence over words; the
 * spaces between them go with the words around them). Equal lines come back unmarked; a line with no words in common
 * is marked whole.
 */
export function wordDiff(a: string, b: string): { a: Seg[]; b: Seg[] } {
  if (a === b) return { a: a ? [{ text: a, on: false }] : [], b: b ? [{ text: b, on: false }] : [] }
  const x = tokens(a)
  const y = tokens(b)
  if (x.length > MAX_TOKENS || y.length > MAX_TOKENS) return { a: a ? [{ text: a, on: true }] : [], b: b ? [{ text: b, on: true }] : [] }
  const L: number[][] = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const keepA = new Set<number>()
  const keepB = new Set<number>()
  for (let i = 0, j = 0; i < x.length && j < y.length; ) {
    if (x[i] === y[j]) (keepA.add(i++), keepB.add(j++))
    else if (L[i + 1][j] >= L[i][j + 1]) i++
    else j++
  }
  return { a: segs(x, keepA), b: segs(y, keepB) }
}

/** A sentence said so differently that marking what changed would mark nearly all of it: less than a third of the longer
 * one's words are in both, in their order. Before and after are then read as they are. */
export function reworded(a: string, b: string): boolean {
  const kept = (s: Seg[]) => s.filter((g) => !g.on).reduce((n, g) => n + (g.text.match(/\S+/g)?.length ?? 0), 0)
  const d = wordDiff(a, b)
  const [longest, side] = tokens(a).length >= tokens(b).length ? [a, d.a] : [b, d.b]
  return kept(side) * 3 < (longest.match(/\S+/g)?.length ?? 0)
}

/** Tokens as runs: spaces take the mark of the words around them, so a changed phrase is one mark, not one per word. */
function segs(t: string[], keep: Set<number>): Seg[] {
  const on = t.map((tok, i) => !keep.has(i) && /\S/.test(tok))
  // A space between two marked words is marked; any other space is not.
  const marked = t.map((tok, i) => on[i] || (!/\S/.test(tok) && i > 0 && i < t.length - 1 && on[i - 1] && on[i + 1]))
  const out: Seg[] = []
  t.forEach((tok, i) => {
    const last = out[out.length - 1]
    if (last && last.on === marked[i]) last.text += tok
    else out.push({ text: tok, on: marked[i] })
  })
  return out
}

/**
 * A line's comment at its end, outside quotes: `  # only when --force is set`, `  // admins only`. The comment
 * marker needs a space before it and after it, so a URL's `#fragment`, `//host` or a `#42` in a string is never one.
 */
export function splitComment(line: string): { code: string; comment: string | null } {
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if (i > 0 && /\s/.test(line[i - 1]) && (c === '#' || line.startsWith('//', i))) {
      const mark = c === '#' ? 1 : 2
      const rest = line.slice(i + mark)
      if (/^\s+\S/.test(rest) && line.slice(0, i).trim()) return { code: line.slice(0, i).trimEnd(), comment: line.slice(i).trim() }
    }
  }
  return { code: line, comment: null }
}

const asLine = (text: string, on: boolean): DiffLine => {
  const { code, comment } = splitComment(text)
  return { whole: on, changed: on, code: code ? [{ text: code, on }] : [], comment: comment ? [{ text: comment, on }] : null }
}

function paired(a: string, b: string): [DiffLine, DiffLine] {
  const x = splitComment(a)
  const y = splitComment(b)
  const code = wordDiff(x.code, y.code)
  const comment = wordDiff(x.comment ?? '', y.comment ?? '')
  const changed = (s: Seg[]) => s.some((g) => g.on)
  return [
    { whole: false, changed: changed(code.a) || changed(comment.a), code: code.a, comment: x.comment ? comment.a : null },
    { whole: false, changed: changed(code.b) || changed(comment.b), code: code.b, comment: y.comment ? comment.b : null }
  ]
}

/**
 * Before and after as the boxes draw them: every line of each, its comment on a line of its own, and what differs
 * marked to the word. Lines are matched as the line diff matches them (shared/behaviour.ts lineDiff); within each block
 * of changed lines, the first gone line pairs with the first new one and so on, and those pairs are compared word by
 * word. A line with no partner is marked whole.
 */
export function beforeAfter(before: string, after: string): { before: DiffLine[]; after: DiffLine[] } {
  const d = lineDiff(before, after)
  const outA: DiffLine[] = []
  const outB: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < d.before.length || j < d.after.length) {
    if (i < d.before.length && j < d.after.length && !d.before[i].gone && !d.after[j].added) {
      outA.push(asLine(d.before[i++].text, false))
      outB.push(asLine(d.after[j++].text, false))
      continue
    }
    const gone: string[] = []
    const added: string[] = []
    while (i < d.before.length && d.before[i].gone) gone.push(d.before[i++].text)
    while (j < d.after.length && d.after[j].added) added.push(d.after[j++].text)
    // A side that ran out while the other still has kept lines (cannot happen with an LCS, but never loop).
    if (!gone.length && !added.length) {
      if (i < d.before.length) outA.push(asLine(d.before[i++].text, false))
      if (j < d.after.length) outB.push(asLine(d.after[j++].text, false))
      continue
    }
    const n = Math.min(gone.length, added.length)
    for (let k = 0; k < n; k++) {
      const [a, b] = paired(gone[k], added[k])
      outA.push(a)
      outB.push(b)
    }
    for (const t of gone.slice(n)) outA.push(asLine(t, true))
    for (const t of added.slice(n)) outB.push(asLine(t, true))
  }
  return { before: outA, after: outB }
}
