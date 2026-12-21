// Review comments for the fixture source (design.md section 21): review comments on a finished card's PR, in the
// engine's shapes (GET /api/tasks/<id>/address and its decisions, redrafts, push backs and post). Flow's read of each
// is a suggestion: nothing is decided, made or posted until the person chooses. FLOW_APP_DEMO_REVIEWERS: unset, no PR
// has comments (every other demo is unchanged); "1", the PR of "Show reports in the viewer's timezone" has four
// threads from two reviewers and a bot; "signed-out", the same, with gh signed out, so a push cannot go; "rounds", the
// same in a second round (design.md section 29): you answered lead's settings question, lead wrote back, and sam's
// review was left on an earlier commit, so View changes offers "Since sam's review"; "made", the same as an earlier
// Flow left it when it still acted alone: it made the two exports' fix, which waits on you to keep or take out ("Fix
// already made"); "decided", the same with a fifth thread from sam that restates a finding you dropped on the card,
// whose proposal is that decision (design.md "Answered once"); "linked", the same card across two repositories (design.md
// section 20): the app's PR and the api's, whose PR has two threads from rio of its own. Posting records each call on
// `globalThis.__flowAddressPosts` (one per PR the call posted to, the replies that went up), which the e2e spec reads: the stand-in of GitHub;
// a key on `globalThis.__flowAddressRefuse` is a reply GitHub refuses.
import { toAddress, toPosted, type AddressDecision, type AddressView } from '../shared/address'
import type { CardIntent, IntentAnswer, IntentBody, Waits } from '../shared/intent'
import type { TaskStatus } from '../shared/types'

const CARD = 'report-timezones'
const PR = 'https://github.com/acme/app/pull/42'
/** The linked repository's PR, in the "linked" mode. */
const API = 'api'
const API_PR = 'https://github.com/acme/api/pull/18'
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
  /** The linked repository whose PR it is on; none for the card's own. */
  repo?: string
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

/** The "linked" mode's threads on the api's PR. */
const API_THREADS: DemoThread[] = [
  { key: 'PRRT_kwDOa9106-59106', repo: API, path: 'handlers/reports.go', line: 31, who: 'rio',
    said: 'The CSV endpoint still writes dates in UTC. The page converts them, the download doesn\'t.',
    hunk: '@@ -29,4 +29,5 @@ func ReportCSV(w http.ResponseWriter, r *http.Request) {\n-\tday := row.At.UTC().Format("2006-01-02")\n+\tday := row.At.UTC().Format(time.DateOnly)',
    proposal: { action: 'fix', about: 'The dates in the API\'s CSV download, for viewers ahead of UTC',
      change: 'The CSV endpoint writes each date in the zone the request names, as the page does.',
      reply: 'Done. The CSV endpoint now writes dates in the viewer\'s timezone.',
      brief: 'The endpoint formats in UTC at handlers/reports.go:31; the app now sends the viewer\'s zone.', same_as: null,
      right: true, evidence: 'api:reports.go:31 formats in UTC whatever the request asks.' } },
  { key: 'PRRT_kwDOa9107-59107', repo: API, path: 'handlers/reports.go', line: 58, who: 'rio',
    said: 'Should the zone be a query parameter rather than a header?',
    hunk: '@@ -56,3 +56,4 @@\n+\tzone := r.Header.Get("X-Timezone")',
    proposal: { action: 'reply', about: 'How the API is told the viewer\'s timezone', change: '',
      reply: 'A header keeps the report URLs the same for everyone, so they still cache; the zone only changes how dates are written.',
      brief: 'Report URLs are cached by path and query; a header leaves the cache key alone.', same_as: null,
      right: null, evidence: 'The cache keys on the URL (api:cache.go:20), so a query parameter would split it per zone.' } }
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
  var __flowAddressPosts: { replies: { key: string; text: string }[]; push: boolean; pr?: string }[] | undefined
  // eslint-disable-next-line no-var
  var __flowFixes: { name: string; message: string; noNext: boolean }[] | undefined
  // eslint-disable-next-line no-var
  var __flowAddressRefuse: string[] | undefined
}

export class DemoAddress {
  mode = process.env.FLOW_APP_DEMO_REVIEWERS ?? ''
  private threads: DemoThread[] = this.mode === 'decided' ? [...THREADS, DECIDED_THREAD] : this.mode === 'linked' ? [...THREADS, ...API_THREADS] : THREADS
  private decisions = new Map<string, Decision>()
  private proposals = new Map<string, Proposal>(this.threads.map((t) => [t.key, { ...(this.rounds && t.key === 'PRRT_kwDOa9103-59103' ? ROUND_TWO_PROPOSAL : t.proposal) }]))
  private posted = new Set<string>()
  private pushed = false
  /** Fixes an earlier Flow made by itself ("made"), waiting on you to keep or take out; their replies as it drafted them. */
  private made = new Map<string, string>(this.mode === 'made' ? MADE.map((k) => [k, this.threads.find((t) => t.key === k)!.proposal.reply]) : [])
  /** A Post clicked while a fix its replies describe is not made yet, as the card's owner keeps it (lib/flowintent.py
   *  post.replies, wait.fixes): saved until each is made, then posted; listed failed when the post fails. */
  private saved: CardIntent | null = null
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

  /** The card's repositories as status gives them (`repos`), in the "linked" mode only: the app's and the api's, each
   *  with its PR. */
  repos(s: TaskStatus): Partial<TaskStatus> {
    if (this.mode !== 'linked') return {}
    const at = (repo: string) => `/Users/demo/src/${repo}-worktrees/${CARD}`
    return { repos: [
      { name: 'app', repo: 'acme/app', worktree: s.task?.worktree ?? at('app'), branch: CARD, base: 'main', primary: true, pr: s.pr },
      { name: API, repo: 'acme/api', worktree: at(API), branch: CARD, base: 'main', primary: false,
        pr: { url: API_PR, number: 18, title: 'Reports: dates in the viewer\'s timezone', state: 'open', source: 'github' } }
    ] }
  }

  /** What the inbox's `mine` says of each PR: threads whose last word is the reviewer's. */
  mine(): { url: string; key: string; waiting: number; changes_requested: boolean }[] {
    const waiting = (repo?: string) => this.threads.filter((t) => t.repo === repo && !this.posted.has(t.key) && this.decisions.get(t.key)?.decision !== 'skip').length
    const out = [{ url: PR, key: 'acme/app#42', waiting: waiting(), changes_requested: false },
      { url: API_PR, key: 'acme/api#18', waiting: waiting(API), changes_requested: false }]
    return this.mode ? out.filter((m) => m.waiting) : []
  }

  /** A thread's PR. */
  private prOf = (t: DemoThread) => (t.repo ? API_PR : PR)

  view(): AddressView {
    const live = this.threads.filter((t) => !this.posted.has(t.key))
    const waiting = live.filter((t) => this.decisions.get(t.key)?.reply && this.decisions.get(t.key)?.decision !== 'skip').map((t) => t.key)
    const unmade = live.filter((t) => this.decisions.get(t.key)?.decision === 'fix' && this.decisions.get(t.key)?.status !== 'applied').length
    const fixed = this.threads.filter((t) => this.decisions.get(t.key)?.status === 'applied' || this.made.has(t.key))
    const said = (t: DemoThread) => {
      const d = this.decisions.get(t.key)
      return { author: t.who, repo: t.repo ?? null, path: t.path, line: t.line, said: t.said.split('\n')[0], about: this.proposals.get(t.key)?.about ?? null,
        decision: d?.decision ?? null, status: d?.status ?? null }
    }
    return toAddress({
      pr: { number: 42, url: PR },
      prs: [{ name: 'app', primary: true, url: PR, error: null }, ...(this.mode === 'linked' ? [{ name: API, primary: false, url: API_PR, error: null }] : [])],
      threads: live.map((t) => {
        const d = this.decisions.get(t.key)
        return { key: t.key, id: t.key.replace(/-\d+$/, ''), url: `${this.prOf(t)}#discussion_r${t.key.slice(-4)}`, repo: t.repo ?? null, path: t.path, line: t.line,
          outdated: false, diff_hunk: t.hunk, comments: [{ author: t.who, body: t.said, url: `${this.prOf(t)}#discussion_r${t.key.slice(-4)}`, created: '2026-12-12T09:00:00Z' },
            ...(this.rounds && t.key === 'PRRT_kwDOa9103-59103' ? ROUND_TWO.map((c, i) => ({ ...c, url: `${PR}#discussion_r${t.key.slice(-4)}${i + 1}`, created: `2026-12-13T0${i + 9}:00:00Z` })) : [])],
          proposal: this.proposals.get(t.key), decision: d ? { decision: d.decision, note: d.note, status: d.status ?? 'decided' } : null,
          made: !d && this.made.has(t.key), reply: d?.reply || (!d && this.made.get(t.key)) || null, posted: false,
          decided: t === DECIDED_THREAD && !d ? DECIDED : null }
      }),
      answered: this.threads.filter((t) => this.posted.has(t.key)).map((t) => ({ key: t.key, url: `${this.prOf(t)}#discussion_r${t.key.slice(-4)}`,
        text: this.decisions.get(t.key)?.reply ?? '', by: 'flow', ...said(t) })),
      waiting, problems: [], held: unmade ? `Waiting for ${unmade} fix${unmade === 1 ? '' : 'es'} to be made` : null,
      push: waiting.length ? {
        files: this.pushed ? [] : [...new Set(fixed.map((t) => (t.repo ? `${t.repo}:${t.path}` : t.path)))], commits: 0,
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
    // The last fix a waiting Post needs is made: it goes now.
    this.release()
    return this.view()
  }

  /** The fixes these replies describe that are not made yet. */
  private unmade(replies: { key: string }[]) {
    return replies.filter((r) => this.decisions.get(r.key)?.decision === 'fix' && this.decisions.get(r.key)?.status !== 'applied').length
  }

  /** Post replies as the card's owner takes it: saved while a fix its replies describe is not made yet (the click makes
   *  it first), a second Post joining the one that waits (the later reply winning, by thread); null when nothing holds
   *  it: it posts at once, by its call (main/intents.ts). */
  intent(name: string, body: IntentBody): IntentAnswer | null {
    if (!this.has(name) || body.kind !== 'post.replies') return null
    const replies = (body.args.replies ?? []) as { key: string; text: string }[]
    const waiting = this.saved?.state === 'saved' ? this.saved : null
    const all = waiting ? [...new Map([...(waiting.args!.replies as typeof replies), ...replies].map((r) => [r.key, r])).values()] : replies
    const n = this.unmade(all)
    if (!n) return null
    const waits: Waits = { res: 'fixes', behind: null, what: null, n }
    if (waiting) {
      waiting.args = { replies: all, push: Boolean(waiting.args!.push) || Boolean(body.args.push) }
      waiting.waits = waits
      return { id: waiting.id, state: 'saved', waits, merged: true }
    }
    this.saved = { id: body.id, kind: body.kind, args: { ...body.args, replies }, by: 'you', from: 'app', created: new Date().toISOString(), state: 'saved', waits }
    return { id: body.id, state: 'saved', waits }
  }

  /** Takes back the waiting Post; null for any other request. */
  cancel(name: string, id: string): IntentAnswer | null {
    if (!this.has(name) || this.saved?.id !== id) return null
    const was = this.saved.state
    if (was === 'saved' || was === 'failed') this.saved = null
    return { id, state: was === 'saved' ? 'cancelled' : 'done' }
  }

  /** The waiting Post goes once nothing it describes is left to make: listed running, then gone once up. */
  private release() {
    const i = this.saved
    const replies = (i?.args?.replies ?? []) as { key: string; text: string }[]
    if (!i || i.state !== 'saved' || this.unmade(replies)) return
    i.state = 'running'
    i.waits = null
    i.entry = `r-${i.id}`
    void this.post(replies, Boolean(i.args?.push)).then(() => {
      if (this.saved === i) this.saved = null
    }, (e: unknown) => {
      i.state = 'failed'
      i.entry = null
      i.reason = { code: 'failed.engine', fields: { error: String((e as Error)?.message ?? e) } }
    })
  }

  /** The card's status with the waiting Post as its owner lists it: the request, and its work while it posts. */
  over(name: string, s: TaskStatus): TaskStatus {
    const i = this.saved
    if (!this.has(name) || !i) return s
    const entries = i.state === 'running'
      ? [...(s.entries ?? []), { id: i.entry!, intent: i.id, by: 'you', what: { code: 'running.post' }, where: { kind: 'service' as const } }] : s.entries
    return { ...s, ...(entries ? { entries } : {}), intents: [...(s.intents ?? []).filter((x) => x.id !== i.id), { ...i }] }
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
    // As bin/flow post_wait: only a fix these replies describe holds them (a Post clicked before is saved, above).
    const unmade = this.unmade(replies)
    if (unmade) throw new Error(`Not posting: waiting for ${unmade === 1 ? 'the fix' : `${unmade} fixes`} to be made.`)
    if (push && v.push?.needs.length) throw new Error(`Not posting: ${v.push.needs.map((n) => `${n.problem} Run: ${n.fix}`).join(' ')}`)
    for (const r of replies) {
      const d = this.decisions.get(r.key)
      if (!d || d.reply !== r.text.trim()) throw new Error(`the reply to ${r.key} changed since you read it; read it again before posting`)
    }
    await sleep(600 / this.speed)
    if (push) this.pushed = true
    // As bin/flow confirmed_replies: each PR's replies go on their own, and a reply GitHub refuses stops only its PR's.
    const prs = [{ name: 'app', repo: undefined as string | undefined, url: PR }, { name: API, repo: API, url: API_PR }].map((pr) => {
      const mine = replies.filter((r) => this.threads.find((t) => t.key === r.key)?.repo === pr.repo)
      const posted: { key: string; url: string }[] = []
      let failed: { key: string; error: string } | null = null
      for (const r of mine) {
        if (globalThis.__flowAddressRefuse?.includes(r.key)) {
          failed = { key: r.key, error: 'GitHub did not take it: the thread was resolved.' }
          break
        }
        this.posted.add(r.key)
        posted.push({ key: r.key, url: `${pr.url}#discussion_r9${r.key.slice(-3)}` })
      }
      const up = mine.filter((r) => this.posted.has(r.key))
      if (up.length) (globalThis.__flowAddressPosts ??= []).push({ replies: up, push, ...(this.mode === 'linked' ? { pr: pr.url } : {}) })
      return { name: pr.name, primary: !pr.repo, url: pr.url, posted, failed, stale: [], n: mine.length }
    }).filter((p) => p.n)
    return toPosted({ posted: prs.flatMap((p) => p.posted), failed: prs.find((p) => p.failed)?.failed ?? null, stale: [], prs })
  }
}
