// Open the PR now (design.md section 24): on a built change with no PR yet, the person decides it is good enough while
// Flow's checks still run or wait on them. One line says what isn't done, then one click opens a normal PR; what still
// runs carries on and reports to the card, with one quiet line while it does. The engine says all of it (`pr_now` in a
// build card's status, API level 19); an older engine sends none, and nothing here offers anything. No I/O: unit tested.
import type { TaskStatus } from './types'

export const PR_NOW_LABEL = 'Open the PR now'

type Status = Pick<TaskStatus, 'pr_now' | 'pr' | 'task'>

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s)

/** The words of a list: "reviews", "reviews and tests", "reviews, tests and the walkthrough". */
const listed = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** Whether the person opened this card's PR with Open the PR now. */
export function openedEarly(s: Status): boolean {
  return Boolean(s.pr_now?.opened)
}

/** The one line of what isn't done yet, while Open the PR now is offered: "2 reviews still running · 1 checked finding
 * undecided · tests not run". Null when it is not offered (not built, a PR already open, nothing left, an older
 * engine), or while the PR is being opened. */
export function prNowLine(s: Status): string | null {
  const p = s.pr_now
  if (!p || p.opened || s.pr?.url || (s.task && s.task.kind === 'review')) return null
  const left = (p.left ?? []).filter((x) => typeof x === 'string' && x.trim())
  return left.length ? left.join(' · ') : null
}

/** While the PR is being opened and waits for a step changing the code: "A round of fixes is changing the code; the
 * pull request opens as soon as that ends." */
export function prNowWaiting(s: Status): string | null {
  const why = s.pr_now?.waiting
  return why && !s.pr_now?.opened ? `${cap(why)}; the pull request opens as soon as that ends.` : null
}

/** Once the PR is open, the one quiet line while what was still running goes on: "Reviews still running; what they
 * find shows here." Null when nothing runs any more. */
export function afterPrLine(s: Status): string | null {
  if (!openedEarly(s)) return null
  const running = (s.pr_now?.running ?? []).filter(Boolean)
  if (!running.length) return null
  const many = running.length > 1 || ['reviews', 'tests', 'fixes'].includes(running[0])
  return `${cap(listed(running))} still running; what ${many ? 'they find' : 'it finds'} shows here.`
}

/** The stages the PR was opened past: the one it was opened from (left before it ended) and any after it, up to In
 * review. Shown as skipped on the stepper, which only goes forward. */
export function passedOver(s: Status, stages: readonly { id: string }[]): string[] {
  const from = s.pr_now?.from
  if (!openedEarly(s) || !from) return []
  const ids = stages.map((x) => x.id)
  const i = ids.indexOf(from)
  const end = ids.indexOf('in_review')
  return i < 0 || end < 0 || i >= end ? [] : ids.slice(i, end)
}
