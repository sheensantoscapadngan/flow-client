// A review's second round on demo data (design.md section 29), laid over "Dark mode for the dashboard": you posted
// three comments in round 1; priya pushed two commits and replied on two threads. Before Review what changed, the card
// says so from what GitHub has (`followup.since`, each thread as it is now); after it, each comment has the round's
// verdict, what priya said and which commit touched it, and Claude's reply to keep, change or let be; the round's own
// review found one new thing, decided on the Findings tab in round 2 (Comment on it or Drop it, as `flow decide` with
// its round key). Post sends the replies (recorded on `globalThis.__flowRoundPosts`, the stand-in of
// GitHub) and any new comment. Its record has two decisions read in round 1; round 2's code breaks one of them, so that
// one is unread again and the other keeps its mark. The Changes view's "Since your last review" is fixtures-diff.ts'.
import type { RepliesPosted, RoundReply } from '../shared/rounds'
import type { CommitRef, Draft, FollowupPoint, TaskStatus } from '../shared/types'

export const ROUND_CARD = 'review-dark-mode'
/** The commit you reviewed in round 1, and the PR's head after priya's two commits. */
export const ROUND_REVIEWED = '5b3eb8c5cfdbcd7837317e004f7e34bea123cdc2'
const HEAD = 'bd453b74a7cf2e95a0861fbfef8a6b67b846dfae'
const COMMITS: CommitRef[] = [
  { sha: '9c1e2a7f40b3d5e6a8b9c0d1e2f3a4b5c6d7e8f9', subject: 'Return 0 for an empty list and show a dash' },
  { sha: HEAD, subject: 'Say why rounding is half even' }
]
const FIXED = 'Returns 0 now, and the dashboard shows a dash for a new account.'
const ANSWERED = 'Yes, on purpose: finance asked for banker’s rounding so the monthly totals match their ledger.'

/** A third commit priya pushes after round 2 is read (`__flowDemoPushedAgain`, set by a test). */
const PUSHED_AGAIN: CommitRef = { sha: 'e7f0c2d94b1a3c5e6f708192a3b4c5d6e7f80912', subject: 'Use the theme colour for the legend' }

declare global {
  // eslint-disable-next-line no-var
  var __flowRoundPosts: RoundReply[][] | undefined
  /** priya pushes again after round 2 is read: the new comment still goes up, on the commit its finding was found on. */
  // eslint-disable-next-line no-var
  var __flowDemoPushedAgain: boolean | undefined
}

interface State {
  replied: Map<string, { text: string; resolved: boolean }>
  /** The decision on the round's finding: kept as a comment, dropped, or none yet. */
  decision: 'comment' | 'drop' | null
  /** The words of the comment, when the person gave them (Comment on it sends Flow's suggested comment). */
  note: string | null
  /** The person's own note on the decision (Add a note). */
  said: string | null
  posted: boolean
}

/** The round's own finding, whole, as bin/flow round_findings gives it. */
export const ROUND_FINDING_KEY = 'round1:UX-7@3c9e1a'

export class DemoRounds {
  private state: State = { replied: new Map(), decision: null, note: null, said: null, posted: false }

  has(name: string) {
    return name === ROUND_CARD
  }

  /** The follow-up as flow status gives it, before the round (`after` false) and after it. */
  over(s: TaskStatus, after: boolean, number: number): TaskStatus {
    const thread = (n: number) => `https://github.com/acme/app/pull/${number}#discussion_r${n}`
    const reply = (body: string) => ({ author: 'priya', body, url: thread(101), created: '2026-12-13T10:20:00Z' })
    const body = (id: string) => s.comments?.posted.find((p) => p.ids.includes(id))?.body ?? ''
    const point = (id: string, file: string | null, line: number | null, url: string | null, more: Partial<FollowupPoint>): FollowupPoint =>
      ({ id, body: body(id), file, line, raised: 0, status: 'open', history: [], thread_url: url, link: null, replied: [], thread: null, ...more })
    const mine = (id: string) => {
      const r = this.state.replied.get(id)
      return r ? [{ round: 2, text: r.text, url: r.text ? thread(900) : null, resolved: r.resolved }] : []
    }
    const points: FollowupPoint[] = after ? [
      point('BUG-1', 'calc.js', 2, thread(100), { status: 'addressed', replied: mine('BUG-1'),
        history: [{ round: 1, status: 'addressed', what_changed: 'An empty list now gives 0, and the dashboard shows a dash for it.', reason: 'New accounts no longer see NaN.',
          replies: [reply(FIXED)], commits: [COMMITS[0]], reply: 'Thanks, the dash reads well.' }],
        thread: { resolved: Boolean(this.state.replied.get('BUG-1')?.resolved), outdated: true, comments: [reply(FIXED)], new: 0 } }),
      point('CDX-1', 'calc.js', 25, thread(200), { status: 'pushed-back', replied: mine('CDX-1'),
        history: [{ round: 1, status: 'pushed-back', what_changed: 'A comment above the rounding now says it is half even on purpose.', reason: 'Finance reconciles against half-even totals.',
          replies: [reply(ANSWERED)], commits: [COMMITS[1]], reply: 'Makes sense, thanks. Could the comment name the finance request, so the next reader knows where it comes from?' }],
        thread: { resolved: false, outdated: false, comments: [reply(ANSWERED)], new: 0 } }),
      point('IMP-1', null, null, null, { status: 'open', replied: mine('IMP-1'),
        history: [{ round: 1, status: 'open', reason: '`reports/monthly.js` and `export.js` still pass a precision.', replies: [], commits: [],
          reply: 'The monthly report and the export still call `average(xs, 2)`, so they gain two decimals. Could you update them too?' }] })
    ] : [
      point('BUG-1', 'calc.js', 2, thread(100), { thread: { resolved: false, outdated: true, comments: [reply(FIXED)], new: 1 } }),
      point('CDX-1', 'calc.js', 25, thread(200), { thread: { resolved: false, outdated: false, comments: [reply(ANSWERED)], new: 1 } }),
      point('IMP-1', null, null, null, {})
    ]
    // priya pushed again after the round (a test sets it): what the round read is now behind the PR's head.
    const again = after && Boolean(globalThis.__flowDemoPushedAgain)
    const out: TaskStatus = { ...s, followup: {
      rounds: after ? [{ n: 1, at: '2026-12-13T10:30:00', from: ROUND_REVIEWED, to: HEAD, needs: 2, commits: COMMITS, findings: 1 }] : [],
      points,
      author_pushed: !after || again,
      since: { from: after ? HEAD : ROUND_REVIEWED, round: after ? 1 : 0, commits: again ? [PUSHED_AGAIN] : after ? [] : COMMITS },
      findings: after ? [{ id: 'UX-7', key: ROUND_FINDING_KEY, review: 'review-ux', title: 'The chart legend turns unreadable on hover in dark mode',
        file: 'src/charts/legend.css', line: 14, severity: 'medium', kind: 'defect', question: 'looks',
        failure_scenario: 'In dark mode, hovering a legend item turns its label dark grey on the dark background, so the series name can’t be read.',
        context: 'The dashboard’s chart has a legend that names each line; pointing at a name picks out its line.',
        who: 'Everyone who uses the dashboard in dark mode, each time they point at the legend',
        trigger: 'Turn on dark mode and point at a name in the chart legend.',
        confirmation_verdict: 'valid', confirmation_reach: 'everyday', confirmation_reach_why: 'hovering the legend is how a series is picked out',
        confirmation_impact: 'minor', confirmation_evidence: 'legend.css:14 sets a fixed #333 on :hover, outside the theme tokens.',
        fix: 'Give the name under the pointer the theme’s text colour, as the axis labels have. The fixed colour is in `legend.css`.', round: 1,
        decision: this.state.decision, raised: this.state.decision === 'comment', point: this.state.decision ? 'D1' : null,
        ...(this.state.decision && this.state.said ? { said: this.state.said } : {}) }] : []
    } }
    const kept = after && this.state.decision === 'comment'
    if (kept && out.comments) {
      const draft: Draft = { n: out.comments.drafts.length + 1, ids: ['D1'], file: 'src/charts/legend.css', line: 14, posted: this.state.posted,
        body: 'In dark mode the hovered legend item turns dark grey on the dark background, so it can’t be read. Could it use the theme’s text colour, as the axis labels do?',
        url: this.state.posted ? `https://github.com/acme/app/pull/${number}#pullrequestreview-2` : null,
        // Found by round 2's review of HEAD: it goes up there, whatever priya pushed since (bin/flow draft_anchor).
        ...(this.state.posted ? {} : { commit: HEAD, behind: again }) }
      out.comments = { ...out.comments, drafts: [...out.comments.drafts, draft],
        posted: [...out.comments.posted, ...(this.state.posted ? [{ ids: ['D1'], file: draft.file, line: draft.line, body: draft.body, url: null, at: '2026-12-13T11:00:00', round: 2 }] : [])] }
    }
    if (after && this.state.decision)
      out.discuss = { points: [...(out.discuss?.points ?? []), { id: 'D1', decision: this.state.decision, status: 'recorded', finding: 'UX-7', round: 1, source: 'followup',
        file: 'src/charts/legend.css', line: 14, summary: 'The chart legend turns unreadable on hover in dark mode', note: this.state.note ?? undefined }] }
    // As bin/flow review_phase: the round's replies, then what is new to decide, then the new comment; then priya's turn.
    const replies = after && points.some((p) => p.history.at(-1)?.reply && !this.state.replied.has(p.id))
    out.phase = !after || again ? 'round' : replies ? 'round' : !this.state.decision ? 'triage' : kept && !this.state.posted ? 'round' : 'waiting_on_author'
    const n = out.next as { state?: string } | undefined
    if (n?.state === 'ready' || n?.state === 'needs_you') n.state = out.phase === 'waiting_on_author' ? 'ready' : 'needs_you'
    return out
  }

  /** As `flow followup --post-replies`: each reply recorded under its comment, the stand-in of GitHub keeps them. */
  postReplies(replies: RoundReply[]): RepliesPosted {
    ;(globalThis.__flowRoundPosts ??= []).push(replies)
    for (const r of replies) this.state.replied.set(r.id, { text: r.text, resolved: r.resolve })
    return { posted: replies.map((r) => ({ id: r.id, url: r.text ? `https://github.com/acme/app/pull/21#discussion_r9${r.id.length}` : null, resolved: r.resolve })), failed: null }
  }

  raise(id: string) {
    if (id !== 'UX-7' && id !== ROUND_FINDING_KEY) throw new Error(`round 1 found nothing with id ${id}`)
    this.state.decision = 'comment'
  }

  /** As `flow decide <round key> comment|drop|undecided`: the Findings tab's decision on the round's finding. */
  decide(key: string, decision: string, note?: string, said?: string) {
    if (key !== ROUND_FINDING_KEY) throw new Error(`no finding with key ${key} in this review's rounds`)
    if (this.state.posted) throw new Error(`your comment on ${key} is already on the pull request`)
    const was = this.state.decision
    // A note alone (Add a note) changes only the note on the decision already made, as bin/flow note_only.
    if (said !== undefined && note === undefined && was && was === (decision === 'drop' ? 'drop' : 'comment')) {
      this.state.said = said.trim() || null
      return
    }
    this.state.decision = decision === 'drop' ? 'drop' : decision === 'undecided' ? null : 'comment'
    this.state.note = this.state.decision ? note || null : null
    this.state.said = this.state.decision ? (said !== undefined ? said.trim() || null : was === this.state.decision ? this.state.said : null) : null
  }

  owns(key: string) {
    return key === ROUND_FINDING_KEY
  }

  /** The new comment posted with the review's Post. */
  postComments(): boolean {
    if (this.state.decision !== 'comment' || this.state.posted) return false
    this.state.posted = true
    return true
  }

  /** The card's record: two decisions you read in round 1. Round 2's code no longer follows the second. */
  record(after: boolean): Record<string, unknown> {
    const decision = (id: string, question: string, chosen: string, why: string, followed: string) => ({
      id, uid: `${ROUND_CARD}/${id}`, subject: id, question, settles: 'behaves', options: [], chosen, recommended: null, why, who: 'user',
      at: '2026-12-12T15:00:00', source: 'discuss', ref: { file: 'discuss-notes.md', anchor: id.split(':')[1] }, about: [], supersedes: null,
      superseded_by: null, conflicts: [], conflict_details: [], check: null, status: 'current', pending: false, expect: [],
      followed: { state: followed, why: followed === 'not_followed' ? 'Round 2’s commits draw the legend in a fixed grey again.' : null, refs: [], checked_at: '2026-12-13T10:30:00' }
    })
    return {
      behaviours: [], evidence: [],
      decisions: [
        decision('discuss:D8', 'Which theme does the dashboard open in?', 'The system’s setting, until the person picks one', 'People who set their Mac to dark expect it.', 'followed'),
        decision('discuss:D9', 'Do the charts follow the theme?', 'Yes: axis labels and the legend use the theme’s text colour', 'A fixed grey is unreadable on the dark background.', after ? 'not_followed' : 'followed')
      ]
    }
  }
}
