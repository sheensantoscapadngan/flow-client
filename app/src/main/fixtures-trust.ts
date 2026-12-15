// Someone else's PR whose author Flow does not trust (lib/flowtrust.py), on demo data: FLOW_APP_DEMO_UNTRUSTED names
// the review cards (comma-separated) whose author is not a member of the repository. Until Run their code, such a card
// says why in `run_code`, its test pass is skipped as `untrusted_author` with the stop that offers Run their code, and
// it has no slot; after it, the card reads as it always did, `run_code.by` "you". Every other review reads as a
// member's PR.
import type { TaskStatus } from '../shared/types'

export const UNTRUSTED = 'untrusted_author'

export function untrustedCards(): Set<string> {
  return new Set((process.env.FLOW_APP_DEMO_UNTRUSTED ?? '').split(',').map((s) => s.trim()).filter(Boolean))
}

export class DemoTrust {
  private cards = untrustedCards()
  private allowed = new Set<string>()

  /** Whether this card waits for Run their code. */
  waiting(name: string): boolean {
    return this.cards.has(name) && !this.allowed.has(name)
  }

  /** Run their code (`flow review --run-code`): false when there was nothing to allow. */
  allow(name: string): boolean {
    if (!this.waiting(name)) return false
    this.allowed.add(name)
    return true
  }

  /** A review card's status as `flow status --json` gives it under the rule. */
  over(name: string, author: string, s: TaskStatus): TaskStatus {
    if (!this.cards.has(name)) return { ...s, run_code: { allowed: true, by: 'member', authors: [], why: null } }
    if (this.allowed.has(name)) return { ...s, run_code: { allowed: true, by: 'you', authors: [author], why: null } }
    const why = `${author} isn't a member of this repository, so Flow hasn't run their code.`
    return {
      ...s,
      slot: null,
      run_code: { allowed: false, by: null, authors: [author], why },
      test: { status: 'done', skipped: why, skipped_code: UNTRUSTED, failed: [], report: null, scenarios: [], suite_only: false },
      needs_you: [...(s.needs_you ?? []).filter((n) => n.code !== 'no_stack' && n.code !== 'app_not_started'), {
        code: UNTRUSTED, title: why, blocks: false, action: 'run-code', action_label: 'Run their code',
        detail: "Flow reviewed the code without running it. Run their code to test it end to end; Flow then also tests the author's later pushes by itself."
      }]
    }
  }
}
