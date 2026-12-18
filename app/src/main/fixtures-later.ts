// A finding after your review is up (design.md section 31), on demo data: FLOW_APP_DEMO_LATER names review cards whose
// first review is posted (waiting on the author) and where a case the person added afterwards fails. That failing test
// is a new finding of round 2, decidable at once without waiting for the author: the card is the person's turn again
// ("1 new finding since you posted"), Comment on it drafts it, and Post sends it as a new review on the PR (recorded on
// `globalThis.__flowLaterPosts`, the stand-in of GitHub). Laid over the review's "6-waiting" snapshot.
import type { Finding, TaskStatus } from '../shared/types'

declare global {
  // eslint-disable-next-line no-var
  var __flowLaterPosts: string[][] | undefined
}

/** The cards FLOW_APP_DEMO_LATER names (comma-separated). */
export function laterCards(): Set<string> {
  return new Set((process.env.FLOW_APP_DEMO_LATER ?? '').split(',').map((x) => x.trim()).filter(Boolean))
}

export const LATER_KEY = 'TEST-3@5d2c71'

const FINDING: Finding = {
  key: LATER_KEY, id: 'TEST-3', review: 'test', severity: 'high', kind: 'defect', scenario: 'H1', round: 2, question: 'behaves',
  title: 'A member whose name has an emoji is skipped on import',
  failure_scenario: 'Importing members.csv with “Zoë 🌱 Park” on row 4 ends with 41 of 42 imported, and no message says which row was left out.',
  context: 'Admins can add many members at once by importing a CSV file, one member on each row.',
  who: 'Any team with a member whose name has an emoji or a letter from outside Western European alphabets',
  trigger: 'Import a members file with an emoji in one name.',
  fix: 'Import every name as written, and say which rows were left out and why. `parseRows` should read the file as UTF-8.',
  // Seen failing by the test (observed); the title, cause and fix are the explain pass's reading (explained).
  file: 'src/members/import.ts', line: 57, confirmation_verdict: 'observed', verified: 'observed', explained: true, confirmation_reach: 'realistic',
  confirmation_reach_why: 'names with emoji are common in team directories',
  confirmation_evidence: 'Observed in the running app; see the test report.',
  scenarios: [{ id: 'H1', key: 'TEST-3@5d2c71', name: 'A name with an emoji is imported', did: 'imported members.csv with an emoji in a name on row 4',
    expected: 'all 42 members are imported', actual: '41 imported; row 4 is missing and nothing says so', note: '' }]
}

const BODY = 'Importing a CSV with an emoji in a name (row 4 of my test file) imports 41 of 42 members and says nothing about the one it skipped. Could `parseRows` read the file as UTF-8, and could the import list any row it leaves out with the reason?'

interface State {
  decision: 'comment' | 'drop' | null
  note: string | null
  /** The person's own note on the decision (Add a note). */
  said?: string | null
  drafted: boolean
  posted: boolean
}

export class DemoLater {
  private state = new Map<string, State>()

  has(name: string) {
    return laterCards().has(name)
  }

  private of(name: string): State {
    let st = this.state.get(name)
    if (!st) this.state.set(name, (st = { decision: null, note: null, drafted: false, posted: false }))
    return st
  }

  /** The waiting review with the failing case laid over, as flow status gives it once the test pass found it. */
  over(name: string, s: TaskStatus): TaskStatus {
    const st = this.of(name)
    const out: TaskStatus = structuredClone(s)
    const posted = out.comments?.posted ?? []
    if (out.findings) out.findings = { ...out.findings, open: [...out.findings.open.map((f) => ({ ...f, round: f.round ?? 1 })), FINDING] }
    if (out.triage) {
      const decided = st.decision ? [{ id: 'TEST-3', key: LATER_KEY, decision: st.decision, note: st.note ?? '', reason: st.note ?? '', file: FINDING.file ?? null, line: FINDING.line ?? null,
        ...(st.said ? { said: st.said } : {}) }] : []
      // A clear defect, in the defects' group as bin/flow lists it.
      const groups = out.triage.groups.map((g) => (g.name === 'defect' ? { ...g, keys: [LATER_KEY, ...g.keys] } : g))
      out.triage = { ...out.triage, groups, decisions: [...out.triage.decisions, ...decided], undecided: st.decision ? [] : [LATER_KEY], round: st.posted ? 3 : 2, complete: Boolean(st.decision) }
    }
    if (out.test) out.test = { ...out.test, scenarios: [...out.test.scenarios, { id: 'H1', name: 'A name with an emoji is imported', result: 'fail', added_by: 'you',
      did: 'imported members.csv with an emoji in a name on row 4', expected: 'all 42 members are imported', actual: '41 imported; row 4 is missing and nothing says so',
      screenshots: [], video: null } as never] }
    const kept = st.decision === 'comment'
    if (out.comments && kept) {
      const n = out.comments.drafts.length + 1
      out.comments = {
        ...out.comments,
        drafts: st.drafted ? [...out.comments.drafts, { n, ids: ['TEST-3'], file: FINDING.file ?? null, line: FINDING.line ?? null, body: BODY, posted: st.posted, url: null }] : out.comments.drafts,
        to_draft: st.drafted ? [] : ['TEST-3'],
        posted: st.posted ? [...posted, { ids: ['TEST-3'], file: FINDING.file ?? null, line: FINDING.line ?? null, body: BODY, url: null, at: '2026-12-13T09:00:00', round: 2 }] : posted
      }
    }
    // As bin/flow review_phase once your review is up: what is new to decide, then the comment it raised.
    out.phase = !st.decision ? 'triage' : kept && !st.posted ? 'comments' : 'waiting_on_author'
    const n = out.next as { state?: string } | undefined
    if (n?.state === 'ready' || n?.state === 'needs_you') n.state = out.phase === 'waiting_on_author' ? 'ready' : 'needs_you'
    return out
  }

  /** As `flow decide`: TEST-3 decided, or taken back while its comment is not up. */
  decide(name: string, key: string, decision: string, note?: string, said?: string): boolean {
    if (key !== LATER_KEY) return false
    const st = this.of(name)
    if (st.posted) throw new Error(`your comment on ${key} is already on the pull request`)
    // A note alone (Add a note) changes only the note on the decision already made, as bin/flow note_only.
    if (said !== undefined && note === undefined && st.decision && st.decision === (decision === 'drop' ? 'drop' : 'comment')) {
      st.said = said.trim() || null
      return true
    }
    if (said !== undefined || decision === 'undecided' || st.decision !== (decision === 'drop' ? 'drop' : 'comment')) st.said = said?.trim() || null
    st.decision = decision === 'undecided' ? null : decision === 'drop' ? 'drop' : 'comment'
    st.note = st.decision ? note || null : null
    st.drafted = false
    return true
  }

  /** As `flow comments --draft-only`: the comment written. */
  draft(name: string): boolean {
    const st = this.of(name)
    if (st.decision !== 'comment' || st.drafted) return false
    st.drafted = true
    return true
  }

  /** As `flow comments --yes`: the later comment goes up as a new review on the PR. */
  post(name: string): boolean {
    const st = this.of(name)
    if (st.decision !== 'comment' || !st.drafted || st.posted) return false
    st.posted = true
    ;(globalThis.__flowLaterPosts ??= []).push([BODY])
    return true
  }
}
