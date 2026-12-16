// A review that did not finish (design.md section 24), on demo data: FLOW_APP_DEMO_REVIEW_FAILED names the review cards
// (comma-separated) whose security and usability reviews failed the way they do on a machine that runs Flow as root
// with an older Flow: Claude refuses to start. The status carries the review_failed stop as bin/flow writes it, each
// failed review with its line, the plain explanation and its log (fixtures/review/task/logs/). Try again (`flow
// review`) runs a moment, then the two reviews finish and the stop goes.
import type { FailedReview, TaskStatus } from '../shared/types'

const LINE = '--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons'
const ROOT_SAYS = "Claude won't run as root, and Flow runs as root on that machine. Update Flow there: newer versions let Claude run on a server as root."
const FAILED = [
  ['review-security', 'security review'],
  ['review-usability', 'usability review']
] as const

export function failedCards(): Set<string> {
  return new Set((process.env.FLOW_APP_DEMO_REVIEW_FAILED ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

export class DemoFailed {
  private cards = failedCards()

  /** Whether this card's reviews still wait for Try again. */
  waiting(name: string): boolean {
    return this.cards.has(name)
  }

  /** Try again: the reviews ran again and finished. */
  retried(name: string) {
    this.cards.delete(name)
  }

  /** A review card's status as `flow status --json` gives it once those reviews failed. */
  over(name: string, s: TaskStatus): TaskStatus {
    if (!this.cards.has(name) || s.running?.length) return s
    const reviews: FailedReview[] = FAILED.map(([lane, label]) => ({
      lane, name: label, line: LINE, cause: 'root', says: ROOT_SAYS,
      log: `/home/tester/work/${name}/logs/${lane}-20261217-101500.log`
    }))
    const failed = new Set<string>(FAILED.map(([lane]) => lane))
    return {
      ...s,
      phase: 'needs_you',
      stages: (s.stages ?? []).map((st) => failed.has(st.name)
        ? { ...st, status: 'failed', findings: undefined, error: `${st.name} wrote no report; see /home/tester/work/${name}/logs/${st.name}-20261217-101500.log` }
        : st),
      needs_you: [{
        code: 'review_failed', title: '2 reviews did not finish', action: 'review', reviews,
        detail: reviews.map((r) => `${r.name}: ${ROOT_SAYS.replace(/\.$/, '')}`).join('; '),
        items: reviews.map((r) => ({ key: r.lane, label: r.name }))
      }, ...(s.needs_you ?? [])]
    } as TaskStatus
  }
}
