// Review comments for the fixture source (design.md section 21): review comments on a finished card's PR, in the
// engine's shapes (GET /api/tasks/<id>/address and its decisions, redrafts, push backs and post). Flow's read of each
// is a suggestion: nothing is decided, made or posted until the person chooses. FLOW_APP_DEMO_REVIEWERS: unset, no PR
// has comments (every other demo is unchanged); "1", the PR of "Show reports in the viewer's timezone" has four
// threads from two reviewers and a bot; "signed-out", the same, with gh signed out, so a push cannot go; "rounds", the
// same in a second round (design.md section 29): you answered lead's settings question, lead wrote back, and sam's
// review was left on an earlier commit, so View changes offers "Since sam's review"; "made", the same as an earlier
// Flow left it when it still acted alone: it made the two exports' fix, which waits on you to keep or take out ("Fix
// already made"); "decided", the same with a fifth thread from sam that restates a finding you dropped on the card,
// whose proposal is that decision (design.md "Answered once"). Posting records each call on
// `globalThis.__flowAddressPosts`, which the e2e spec reads: the stand-in of GitHub.
import { toAddress, toPosted, type AddressDecision, type AddressView } from '../shared/address'

const CARD = 'report-timezones'
const PR = 'https://github.com/acme/app/pull/42'
/** The commit sam reviewed, before the change's last push (the "rounds" mode). */
export const SAM_REVIEWED = '3f9d0c4be1a27e58d6c3b0a9f1e2d4c5b6a7e8f9'
const YOU = 'demo-person'
/** Round 2 of lead's settings question: your answer in round 1, then lead's reply. */
const ROUND_TWO = [
  { author: YOU, body: 'Kept it as is: the rest of the app uses the browser\'s timezone, and a setting for it is a bigger change than this one.' },
  { author: 'lead', body: 'Fair enough. Can you say so in the PR description, so the setting is picked up as a follow-up?' }
]
const ROUND_TWO_PROPOSAL = { action: 'reply' as const, about: 'Where a report\'s timezone comes from', change: '',
  reply: 'Added to the description: a per-person timezone setting is a follow-up, not part of this change.',
  brief: 'lead accepted the answer and asked for it to be written down; the description is the place, and no code changes.', same_as: null }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** The threads an earlier Flow fixed by itself, in the "made" mode. */
const MADE = ['PRRT_kwDOa9101-59101', 'PRRT_kwDOa9102-59102']

interface Proposal {
  action: 'fix' | 'reply' | 'skip'
  about: string
  change: string
  reply: string
  brief: string
  same_as: string | null
  right?: boolean | null
  evidence?: string
  push_back?: { reason: string; holds: boolean; objection: string | null } | null
}

interface DemoThread {
  key: string
  path: string
  line: number
  who: string
  said: string
  hunk: string
  proposal: Proposal
}

const THREADS: DemoThread[] = [
  { key: 'PRRT_kwDOa9101-59101', path: 'src/reports/format.ts', line: 42, who: 'lead',
    said: 'A report run at 11pm in Sydney shows the next day in the CSV. Can the export use the viewer\'s timezone too, like the page does?',
    hunk: '@@ -38,6 +38,9 @@ export function formatRow(row: Row, tz: string) {\n-  const day = row.at.toISOString().slice(0, 10)\n+  const day = formatDay(row.at, tz)\n   return [day, row.total]',
    proposal: { action: 'fix', about: 'The dates in a report\'s CSV export, for viewers ahead of UTC',
      change: 'The CSV export writes each date in the viewer\'s timezone, as the report page shows it.',
      reply: 'Done. The CSV export now writes dates in the viewer\'s timezone, the same as the page.',
      brief: 'The page formats with the viewer\'s timezone; the export still slices the UTC ISO string at src/reports/format.ts:42.', same_as: null,
      right: true, evidence: 'format.ts:42 slices the UTC date, so a row at 11pm in Sydney lands on the next day.' } },
  { key: 'PRRT_kwDOa9102-59102', path: 'src/reports/pdf.ts', line: 17, who: 'sam',
    said: 'Same problem in the PDF export, I think.',
    hunk: '@@ -15,4 +15,4 @@ export function pdfRows(rows: Row[]) {\n   return rows.map((r) => [r.at.toISOString().slice(0, 10), r.total])',
    proposal: { action: 'fix', about: 'The dates in a report\'s PDF export, for viewers ahead of UTC', change: 'The PDF export uses the viewer\'s timezone too.',
      reply: 'Done. The PDF export uses the viewer\'s timezone too.', brief: 'The same slice, at src/reports/pdf.ts:17.', same_as: 'PRRT_kwDOa9101-59101',
      right: true, evidence: 'pdf.ts:17 slices the UTC date the same way.' } },
  { key: 'PRRT_kwDOa9103-59103', path: 'src/reports/settings.ts', line: 12, who: 'lead',
    said: 'Why not let people pick a timezone in their settings instead of using the browser\'s?',
    hunk: '@@ -10,3 +10,4 @@\n+export const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone',
    proposal: { action: 'reply', about: 'Where a report\'s timezone comes from', change: '',
      reply: 'Kept it as is: the rest of the app uses the browser\'s timezone, and a setting for it is a bigger change than this one.',
      brief: 'Every other date in the app goes through viewerZone(); a per-person setting would need a migration and a settings screen.', same_as: null,
      right: null, evidence: 'Every other date goes through viewerZone() (settings.ts:12); a setting would need a migration and a settings screen.' } },
  { key: 'PRRT_kwDOa9104-59104', path: 'src/reports/Header.tsx', line: 8, who: 'lint-bot',
    said: 'nit: prefer `const` over `let` here.',
    hunk: '@@ -6,3 +6,3 @@\n-  let title = props.title\n+  let title = props.title ?? \'Report\'',
    proposal: { action: 'skip', about: 'How one line of the report header is written', change: '', reply: '',
      brief: 'A style nit from a bot on a line the change did not otherwise touch; the repository\'s lint does not flag it.', same_as: null,
      right: true, evidence: 'Header.tsx:8 never reassigns `title`, but the repository\'s lint does not ask for const.' } }
]

/** The "decided" mode's fifth thread: sam restates a finding you dropped on the card, its code as it was then, so its
 *  proposal is your decision (written by Flow, no draft) and it needs nobody. */
const DECIDED_READ = 'Archived accounts still appear in the export list'
const DECIDED_THREAD: DemoThread = {
  key: 'PRRT_kwDOa9105-59105', path: 'src/reports/list.ts', line: 23, who: 'sam',
  said: 'Archived accounts still show up in the export list here. Was that on purpose?',
  hunk: '@@ -20,4 +20,4 @@ export function exportable(accounts: Account[]) {\n   return accounts.filter((a) => a.reports > 0)',
  proposal: { action: 'reply', about: DECIDED_READ, change: '',
    reply: 'We decided to leave this as it is: admins still export the reports of archived accounts.',
    brief: `You dropped this before, as “${DECIDED_READ}”, and the code here is as it was then.`, same_as: null }
}
const DECIDED = { key: 'BUG-3@4f2a9c', choice: 'drop', note: 'Admins still export the reports of archived accounts', read: DECIDED_READ, tier: 'carried' }

type Decision = { decision: 'fix' | 'reply' | 'skip'; note: string; status?: 'decided' | 'applied' | 'pushed_back'; reply: string }

declare global {
  // eslint-disable-next-line no-var
  var __flowAddressPosts: { replies: { key: string; text: string }[]; push: boolean }[] | undefined
  // eslint-disable-next-line no-var
  var __flowFixes: { name: string; message: string; noNext: boolean }[] | undefined
}

export class DemoAddress {
  mode = process.env.FLOW_APP_DEMO_REVIEWERS ?? ''
  private threads: DemoThread[] = this.mode === 'decided' ? [...THREADS, DECIDED_THREAD] : THREADS
  private decisions = new Map<string, Decision>()
  private proposals = new Map<string, Proposal>(this.threads.map((t) => [t.key, { ...(this.rounds && t.key === 'PRRT_kwDOa9103-59103' ? ROUND_TWO_PROPOSAL : t.proposal) }]))
  private posted = new Set<string>()
  private pushed = false
  /** Fixes an earlier Flow made by itself ("made"), waiting on you to keep or take out; their replies as it drafted them. */
  private made = new Map<string, string>(this.mode === 'made' ? MADE.map((k) => [k, this.threads.find((t) => t.key === k)!.proposal.reply]) : [])
  constructor(private speed: number) {}

  private get rounds() {
    return this.mode === 'rounds'
  }

  /** The card whose PR has the comments. */
  has(name: string) {
    return Boolean(this.mode) && name === CARD
  }

  /** The PR's reviews, with the commit sam's was left on in a second round. */
  reviews<T extends { login: string }>(reviews: T[]): (T & { commit?: string })[] {
    return this.rounds ? reviews.map((r) => (r.login === 'sam' ? { ...r, commit: SAM_REVIEWED } : r)) : reviews
  }

  /** What the inbox's `mine` says of the PR: threads whose last word is the reviewer's. */
  mine(): { url: string; key: string; waiting: number; changes_requested: boolean }[] {
    const waiting = this.threads.filter((t) => !this.posted.has(t.key) && this.decisions.get(t.key)?.decision !== 'skip').length
    return this.mode && waiting ? [{ url: PR, key: 'acme/app#42', waiting, changes_requested: false }] : []
  }

  view(): AddressView {
    const live = this.threads.filter((t) => !this.posted.has(t.key))
    const waiting = live.filter((t) => this.decisions.get(t.key)?.reply && this.decisions.get(t.key)?.decision !== 'skip').map((t) => t.key)
    const unmade = live.filter((t) => this.decisions.get(t.key)?.decision === 'fix' && this.decisions.get(t.key)?.status !== 'applied').length
    const fixed = this.threads.filter((t) => this.decisions.get(t.key)?.status === 'applied' || this.made.has(t.key))
    const said = (t: DemoThread) => {
      const d = this.decisions.get(t.key)
      return { author: t.who, path: t.path, line: t.line, said: t.said.split('\n')[0], about: this.proposals.get(t.key)?.about ?? null,
        decision: d?.decision ?? null, status: d?.status ?? null }
    }
    return toAddress({
      pr: { number: 42, url: PR },
      threads: live.map((t) => {
        const d = this.decisions.get(t.key)
        return { key: t.key, id: t.key.replace(/-\d+$/, ''), url: `${PR}#discussion_r${t.key.slice(-4)}`, path: t.path, line: t.line,
          outdated: false, diff_hunk: t.hunk, comments: [{ author: t.who, body: t.said, url: `${PR}#discussion_r${t.key.slice(-4)}`, created: '2026-12-12T09:00:00Z' },
            ...(this.rounds && t.key === 'PRRT_kwDOa9103-59103' ? ROUND_TWO.map((c, i) => ({ ...c, url: `${PR}#discussion_r${t.key.slice(-4)}${i + 1}`, created: `2026-12-13T0${i + 9}:00:00Z` })) : [])],
          proposal: this.proposals.get(t.key), decision: d ? { decision: d.decision, note: d.note, status: d.status ?? 'decided' } : null,
          made: !d && this.made.has(t.key), reply: d?.reply || (!d && this.made.get(t.key)) || null, posted: false,
          decided: t === DECIDED_THREAD && !d ? DECIDED : null }
      }),
      answered: this.threads.filter((t) => this.posted.has(t.key)).map((t) => ({ key: t.key, url: `${PR}#discussion_r${t.key.slice(-4)}`,
        text: this.decisions.get(t.key)?.reply ?? '', by: 'flow', ...said(t) })),
      waiting, problems: [], held: unmade ? `Waiting for ${unmade} fix${unmade === 1 ? '' : 'es'} to be made` : null,
      push: waiting.length ? {
        files: this.pushed ? [] : [...new Set(fixed.map((t) => t.path))], commits: 0,
        needs: this.mode === 'signed-out' ? [{ problem: 'gh is not signed in to GitHub.', fix: 'gh auth login' }] : []
      } : null,
      preparing: false
    })
  }

  /** Takes a fix an earlier Flow made out of the code (the stand-in only forgets it): the thread waits on you. As the
   *  engine, nothing else can be taken back this way. */
  async undo(key: string) {
    await sleep(400 / this.speed)
    if (!this.made.has(key)) throw new Error(`No fix Flow made by itself on ${key}, so there is nothing to take out`)
    this.made.delete(key)
    return this.view()
  }

  async decide(key: string, body: AddressDecision) {
    await sleep(200 / this.speed)
    if (!this.threads.some((t) => t.key === key) || this.posted.has(key)) throw new Error(`No unresolved thread ${key} is waiting on you.`)
    if (body.action !== 'skip' && !body.reply?.trim()) throw new Error(`A ${body.action} needs its reply.`)
    if (body.push_back && body.action !== 'reply') throw new Error('A push back is a reply.')
    this.made.delete(key)
    this.decisions.set(key, { decision: body.action, note: body.note ?? 'decided in the app', reply: body.action === 'skip' ? '' : body.reply!.trim(),
      status: body.action === 'fix' ? (body.applied ? 'applied' : 'decided') : body.push_back ? 'pushed_back' : 'decided' })
    return this.view()
  }

  /** The stand-in of a push back: the reply in the person's words, and their reason checked against the code. It holds
   *  unless Flow's read found the reviewer right, and then what the code says otherwise is its evidence. */
  async pushBack(key: string, reason: string) {
    await sleep(500 / this.speed)
    const p = this.proposals.get(key)
    if (!p) throw new Error(`No unresolved thread ${key} is waiting on you.`)
    const said = reason.trim().replace(/[.!]+$/, '')
    const holds = p.right !== true
    this.proposals.set(key, { ...p, action: 'reply', change: '', reply: `Kept it as is: ${said.charAt(0).toLowerCase()}${said.slice(1)}.`,
      push_back: { reason: reason.trim(), holds, objection: holds ? null : p.evidence ?? null } })
    return this.view()
  }

  /** The stand-in of brief mode with a correction: "make it a reply …" turns a fix into a reply; anything else is
   *  said in the reply, after its first sentence. */
  async redraft(key: string, hint: string) {
    await sleep(500 / this.speed)
    const p = this.proposals.get(key)
    if (!p) throw new Error(`No unresolved thread ${key} is waiting on you.`)
    const said = hint.trim().replace(/[.!]+$/, '')
    const cap = said.charAt(0).toUpperCase() + said.slice(1)
    if (/\breply\b/i.test(said) && p.action !== 'reply') this.proposals.set(key, { ...p, action: 'reply', change: '', reply: `Kept it as is: ${said.replace(/^.*?\breply\b[,:]?\s*/i, '') || 'it is intentional'}.` })
    else this.proposals.set(key, { ...p, reply: `${p.reply.split(/(?<=[.!?])\s/)[0]} ${cap}.` })
    return this.view()
  }

  async post(replies: { key: string; text: string }[], push: boolean) {
    const v = this.view()
    if (v.held) throw new Error(`Not posting: ${v.held}.`)
    if (push && v.push?.needs.length) throw new Error(`Not posting: ${v.push.needs.map((n) => `${n.problem} Run: ${n.fix}`).join(' ')}`)
    for (const r of replies) {
      const d = this.decisions.get(r.key)
      if (!d || d.reply !== r.text.trim()) throw new Error(`the reply to ${r.key} changed since you read it; read it again before posting`)
    }
    await sleep(600 / this.speed)
    ;(globalThis.__flowAddressPosts ??= []).push({ replies, push })
    if (push) this.pushed = true
    for (const r of replies) this.posted.add(r.key)
    return toPosted({ posted: replies.map((r) => ({ key: r.key, url: `${PR}#discussion_r9${r.key.slice(-3)}` })), failed: null, stale: [] })
  }
}
