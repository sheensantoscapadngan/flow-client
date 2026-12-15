// A review's second round on demo data (design.md section 29), laid over "Dark mode for the dashboard": you posted
// three comments in round 1; priya pushed two commits and replied on two threads. Before Review what changed, the card
// says so from what GitHub has (`followup.since`, each thread as it is now); after it, each comment has the round's
// verdict, what priya said and which commit touched it, and Claude's reply to keep, change or let be; the round's own
// review found one new thing. Post sends the replies (recorded on `globalThis.__flowRoundPosts`, the stand-in of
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

declare global {
  // eslint-disable-next-line no-var
  var __flowRoundPosts: RoundReply[][] | undefined
}

interface State {
  replied: Map<string, { text: string; resolved: boolean }>
  raised: boolean
  posted: boolean
}

export class DemoRounds {
  private state: State = { replied: new Map(), raised: false, posted: false }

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
    const out: TaskStatus = { ...s, followup: {
      rounds: after ? [{ n: 1, at: '2026-12-13T10:30:00', from: ROUND_REVIEWED, to: HEAD, needs: 2, commits: COMMITS, findings: 1 }] : [],
      points,
      author_pushed: !after,
      since: { from: after ? HEAD : ROUND_REVIEWED, round: after ? 1 : 0, commits: after ? [] : COMMITS },
      findings: after ? [{ id: 'UX-7', key: 'UX-7@r1', title: 'The chart legend turns unreadable on hover in dark mode', file: 'src/charts/legend.css', line: 14,
        severity: 'medium', fix: 'Use the theme’s text colour for the hovered legend item, as the axis labels do.', round: 1, raised: this.state.raised }] : []
    } }
    if (after && this.state.raised && out.comments) {
      const draft: Draft = { n: out.comments.drafts.length + 1, ids: ['D1'], file: 'src/charts/legend.css', line: 14, posted: this.state.posted,
        body: 'In dark mode the hovered legend item turns dark grey on the dark background, so it can’t be read. Could it use the theme’s text colour, as the axis labels do?', url: null }
      out.comments = { ...out.comments, drafts: [...out.comments.drafts, draft] }
      out.discuss = { points: [{ id: 'D1', decision: 'comment', status: 'recorded', finding: 'UX-7', round: 1, file: 'src/charts/legend.css', line: 14, summary: 'The chart legend turns unreadable on hover in dark mode' }] }
    }
    return out
  }

  /** As `flow followup --post-replies`: each reply recorded under its comment, the stand-in of GitHub keeps them. */
  postReplies(replies: RoundReply[]): RepliesPosted {
    ;(globalThis.__flowRoundPosts ??= []).push(replies)
    for (const r of replies) this.state.replied.set(r.id, { text: r.text, resolved: r.resolve })
    return { posted: replies.map((r) => ({ id: r.id, url: r.text ? `https://github.com/acme/app/pull/21#discussion_r9${r.id.length}` : null, resolved: r.resolve })), failed: null }
  }

  raise(id: string) {
    if (id !== 'UX-7') throw new Error(`round 1 found nothing with id ${id}`)
    this.state.raised = true
  }

  /** The new comment posted with the review's Post. */
  postComments(): boolean {
    if (!this.state.raised || this.state.posted) return false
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
