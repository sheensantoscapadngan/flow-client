// What a reply recommends the person answer (design.md section 19, "Suggested in the chat"). When Flow recommends how
// to answer an item the person decides with buttons (a finding, a risk, a point worth raising, an open decision, a plan
// review finding), its reply ends with one line per answer it recommends (bin/flow choose_rule):
//
//   Choose: Drop · an empty name never reaches this form                 (a thread about the item)
//   Choose for “Big exports time out”: Fix it · admins hit it every week (a chat about several items)
//
// The chat shows each line under the reply as that answer's button, the reason filled in, recorded in one click
// (components/SuggestedChoice.tsx); a line that names no item the card asks about, or no button the item has, stays in
// the reply as written. Pure: no React, no I/O.
import { choiceLikeness } from './behaviour'

/** One Choose line of a reply: the button it names, the reason, the item's title (a chat about several), and the line
 * as written (what the chat leaves out of the reply once it shows the button). */
export interface ChooseLine {
  option: string
  reason: string
  about: string | null
  line: string
}

// The engine reads the same lines (bin/flow CHOOSE_LINE): "Choose" (or "Choose for “title”"), a colon, the button, a
// middle dot, the reason; markdown and quotes around the parts are let through.
const CHOOSE = /^[ \t>*_`-]*choose(?:[ \t]+for[ \t]+["“”'‘’]+(.+?)["“”'‘’]+)?[*_`]*[ \t]*:[*_`]*[ \t]*(.+?)[ \t]*[·•][ \t]*(.+?)[ \t*_`]*$/gim
/** The most a reply recommends (bin/flow CHOOSE_MAX): its first choice and one other it would accept. */
export const CHOOSE_MAX = 2
const clean = (s: string | undefined) => (s ?? '').trim().replace(/^["“”'‘’*_`]+|["“”'‘’*_`]+$/g, '').replace(/\s+/g, ' ').trim()

/** The Choose lines of a reply, the last CHOOSE_MAX, outside code blocks. */
export function chooseLines(text: string): ChooseLine[] {
  const out: ChooseLine[] = []
  const prose = text.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, ' '))
  for (const m of prose.matchAll(CHOOSE)) {
    const option = clean(m[2]).slice(0, 60)
    const reason = clean(m[3]).slice(0, 300)
    if (option && reason) out.push({ option, reason, about: clean(m[1]) || null, line: text.slice(m.index!, m.index! + m[0].length) })
  }
  return out.slice(-CHOOSE_MAX)
}

/** An item the person decides with buttons, as a chat's Choose lines are matched to it. */
export interface ChoiceTarget {
  /** What the host records it under: a finding's key, a choice's id, a decision's id. */
  key: string
  /** Its title as the app shows it: a titled line names it so. */
  title: string
  /** Its buttons, as the app labels them. */
  options: string[]
  /** The answer it has now (a button's label, or the answer in words); null while it is open. */
  decided: string | null
}

const norm = (s: string) => s.toLowerCase().replace(/["“”'‘’.*_`!]/g, '').replace(/\s+/g, ' ').trim()

/** Which of an item's buttons a line names: the same words, else the only one starting with the same word ("Drop" for
 * "Drop it"); null when none, or more than one, fits. */
export function matchOption(word: string, options: string[]): string | null {
  const w = norm(word)
  const exact = options.find((o) => norm(o) === w)
  if (exact) return exact
  const first = w.split(' ')[0]
  const alike = options.filter((o) => norm(o).split(' ')[0] === first)
  return alike.length === 1 ? alike[0] : null
}

/** How alike a titled line's item must be to the item's title, and by how much more than the next, to be that item. */
export const TITLE_LIKENESS = 0.71

/**
 * The item and button a line is about: in a thread (`own`), the thread's item; with a title, the one item whose title
 * is clearly the closest (at least TITLE_LIKENESS, and alone at the top); null when no item or no button fits, so the
 * line stays in the reply as written.
 */
export function resolveLine(line: ChooseLine, targets: ChoiceTarget[], own: string | null = null): { target: ChoiceTarget; option: string } | null {
  let target: ChoiceTarget | null = null
  if (line.about) {
    const scored = targets.map((t) => ({ t, s: norm(t.title) === norm(line.about!) ? 1 : choiceLikeness(line.about!, t.title) })).sort((a, b) => b.s - a.s)
    const [best, next] = scored
    target = best && best.s >= TITLE_LIKENESS && (!next || next.s < best.s) ? best.t : null
  } else if (own !== null) {
    target = targets.find((t) => t.key === own) ?? null
  }
  const option = target ? matchOption(line.option, target.options) : null
  return target && option ? { target, option } : null
}

/** The reply without the lines the chat shows as buttons, and without the blank lines they leave at its end. */
export function withoutLines(text: string, lines: Pick<ChooseLine, 'line'>[]): string {
  let out = text
  for (const l of lines) out = out.replace(l.line, '')
  return out.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '')
}
