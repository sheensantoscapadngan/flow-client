// Words are the app's (design.md "Words are the app's"): the engine says why something waits, what runs, why a
// request is not needed any more or why it failed as a reason code and its fields ({code, fields}, the codes listed in
// lib/flowreasons.json), and the app writes the sentence. The engine's own free text is never shown when a code is
// there (errors.ts apiError prefers reasonLine). A code the app does not know says "Flow couldn't do that. Try again."
import REASON_FILE from '../../../lib/flowreasons.json'
import { CANT_REPLAY } from './replay'

export type ReasonCode = keyof typeof REASON_FILE

/** A reason as the API sends it. */
export interface Reason {
  code: string
  fields?: Record<string, unknown>
}

/** The fields a waiting reason carries: what it waits behind (a running code, or {code}), and roughly how long. */
type Fields = Record<string, unknown>

export const UNKNOWN_REASON = 'Flow couldn’t do that. Try again.'

/** What runs, as the noun a sentence names it by ("the review's test pass"), and as its own line on the card
 * ("Testing the review's code"). Every `running.*` code in lib/flowreasons.json has both (reasons.test.ts). */
const RUNNING: Record<string, [what: string, line: string]> = {
  'running.review.context': ['getting the review ready', 'Getting the review ready'],
  'running.review.reviews': ['the review', 'Reviewing the pull request'],
  'running.review.test': ['the review’s test pass', 'Testing the pull request'],
  'running.review.writeup': ['writing up the review', 'Writing up the review'],
  'running.review.before': ['the look at the old app', 'Seeing the app before the pull request'],
  'running.review': ['the review', 'Reviewing the pull request'],
  'running.followup': ['the review of the new commits', 'Checking the new commits'],
  'running.run.implement': ['the build', 'Writing the code'],
  'running.run.reviews': ['the reviews of the change', 'Reviewing the change'],
  'running.run.fixes': ['fixing what the reviews found', 'Fixing what the reviews found'],
  'running.run.test': ['the build’s test pass', 'Testing the change'],
  'running.run.writeup': ['writing up the change', 'Writing up the change'],
  'running.run.before': ['the look at the old app', 'Seeing the app before the change'],
  'running.run.early': ['the first tests', 'Running the first tests'],
  'running.run': ['the build', 'Building the change'],
  'running.approve': ['the build', 'Starting the build'],
  'running.plan': ['Flow’s reply on the plan', 'Answering on the plan'],
  'running.revise_plan': ['revising the plan', 'Revising the plan'],
  'running.test': ['the test pass', 'Testing it'],
  'running.before': ['the look at the old app', 'Seeing the app before the change'],
  'running.setup': ['setting up the test Flow couldn’t finish', 'Setting up the test Flow couldn’t finish'],
  'running.thread': ['Flow’s reply in the thread', 'Answering in the thread'],
  'running.address.session': ['a session on the review comments', 'A session on the review comments'],
  'running.address': ['a session on the review comments', 'A session on the review comments'],
  'running.address_prepare': ['drafting the replies', 'Drafting the replies'],
  'running.fixes.check': ['the check of the fixes', 'Checking the fixes'],
  'running.chat': ['Flow’s reply', 'Answering in the chat'],
  'running.discuss': ['Flow’s reply', 'Answering in the chat'],
  'running.doc': ['writing the walkthrough', 'Writing the walkthrough'],
  'running.walk': ['the walk through the change', 'Walking through the change'],
  'running.triage': ['going through the findings', 'Going through the findings'],
  'running.comments': ['drafting the review comments', 'Drafting your comments'],
  'running.ui': ['the look at the screens', 'Looking at the screens'],
  'running.update_base': ['bringing in the base branch', 'Bringing in the base branch'],
  'running.finish': ['finishing the change', 'Running the final checks'],
  'running.pr': ['opening the pull request', 'Opening the pull request'],
  'running.replay': ['the replay', 'Replaying a test'],
  'running.repair': ['Fix it with Flow', 'Fixing it with Flow'],
  'running.stack_init': ['setting up how the app runs', 'Setting up how the app runs'],
  'running.merge_check': ['the check of the merge', 'Checking the merge'],
  'running.post': ['posting to the pull request', 'Posting to the pull request'],
  'running.change': ['recording the change', 'Recording the change'],
  'running.other': ['Flow’s work on this card', 'Working on this card']
}

const capital = (s: string) => s.replace(/^./, (c) => c.toUpperCase())

/** A running code from a field: the code itself, or {code}. */
const codeOf = (v: unknown): string | null =>
  typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null

/** What runs, as a noun ("the review's test pass"); Flow's work on the card for a code the app does not know. */
export const runningWhat = (code: unknown): string => RUNNING[codeOf(code) ?? '']?.[0] ?? RUNNING['running.other'][0]

/** " (about 6 min)", " (under a minute)", or nothing without a time. */
export function etaWords(eta: unknown): string {
  if (typeof eta !== 'number' || !Number.isFinite(eta) || eta <= 0) return ''
  const m = Math.round(eta / 60)
  return m < 1 ? ' (under a minute)' : ` (about ${m} min)`
}

/** A place in a machine's line (design.md section 55): "next in line", "2nd in line"; nothing when it is not known. */
export function placeWords(n: unknown): string {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) return ''
  if (n === 1) return 'next in line'
  const tens = n % 100
  const end = tens >= 11 && tens <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'
  return `${n}${end} in line`
}

/** Work that waits for one of its machine's turns: "Waiting its turn, 2nd in line". It waits behind no one piece of
 * work, so it names none and gives no time. */
export const turnLine = (n: unknown): string => ['Waiting its turn', placeWords(n)].filter(Boolean).join(', ')

/** A saved request's line: what it waits for, how long, in the resource's own words. */
const waits = (verb: string) => (f: Fields) => `Saved: ${verb} when ${runningWhat(f.what)} ${f.res === 'conversation' || verb === 'sends' ? 'ends' : 'finishes'}${etaWords(f.eta_s)}.`

/** The sentence for each code. Running codes read as the card's line for that work. */
const WORDS: Record<string, (f: Fields) => string> = {
  ...Object.fromEntries(Object.entries(RUNNING).map(([code, [, line]]) => [code, () => line])),
  'wait.code': waits('starts'),
  'wait.app': waits('starts'),
  'wait.browser': waits('starts'),
  'wait.profile': waits('starts'),
  'wait.conversation': waits('sends'),
  'wait.post': waits('posts'),
  'wait.walkthrough': waits('starts'),
  'wait.merge_check': waits('starts'),
  'wait.entry': waits('starts'),
  'wait.turn': (f) => `${turnLine(f.n)}.`,
  // A post's own waits (lib/flowintent.py post.replies): the step its click does first, then the post.
  'wait.fixes': (f) => `Making the ${Number(f.n) > 1 ? `${Number(f.n)} fixes` : 'fix'} first, then posting.`,
  'wait.check': () => 'Checking your edits, then posting.',
  // Every slot of the app's stack is in use (bin/flow slot_room): the app starts once one is free.
  'wait.slot': () => 'Waiting for a free slot to start the app.',
  'not_needed.test_ran': () => 'Not needed any more: the test pass already ran it.',
  'not_needed.not_waiting': () => 'Not needed any more: the test no longer waits on you.',
  'not_needed.fixed_already': () => 'Not needed any more: it was already fixed.',
  'not_needed.posted_already': () => 'Not needed any more: it was already posted.',
  'not_needed.pr_open': () => 'Not needed any more: the pull request is already open.',
  'not_needed.running': (f) => `Already running: ${runningWhat(f.what)}.`,
  'not_needed.saved': (f) => `Already saved: it starts when ${runningWhat(f.what)} finishes.`,
  'not_needed.not_due': () => 'Not needed any more: nothing is left to do.',
  // Asked, never refused (design.md section 25 and 36): the app asks these itself first; from another client, the words.
  'ask.plan_unapproved': () => 'The plan has changes you haven’t approved. Approve the plan first, or go on with what’s built anyway.',
  // The plan review asks something before the build (bin/flow plan_review_asks): its rows on Decisions take the answers.
  'ask.plan_answers': (f) => `The plan review asks you ${Number(f.n) === 1 ? 'one thing' : Number(f.n) > 1 ? `${Number(f.n)} things` : 'something'} first. Answer on Decisions, and the build follows.`,
  // What a step waits for from the person before it does anything (bin/flow `ask.*`): said as the reason, never kept
  // as an attempt that failed.
  'ask.plan_questions': (f) => `The plan still asks you ${Number(f.n) === 1 ? 'one thing' : Number(f.n) > 1 ? `${Number(f.n)} things` : 'something'}. Answer on Decisions first.`,
  'ask.findings_first': (f) => `${Number(f.n) === 1 ? 'One serious finding still needs' : Number(f.n) > 1 ? `${Number(f.n)} serious findings still need` : 'Serious findings still need'} your decision first.`,
  'ask.fixes_first': (f) => `${Number(f.n) === 1 ? 'One fix you decided on isn’t' : Number(f.n) > 1 ? `${Number(f.n)} fixes you decided on aren’t` : 'Fixes you decided on aren’t'} made yet. Make the fixes first.`,
  'ask.edits_unreviewed': () => 'Edits to the code haven’t been reviewed yet. End the conversation that made them, and Flow reviews them first.',
  'ask.uncommitted': (f) => `${typeof f.repo === 'string' && f.repo ? f.repo : 'The repository'} has uncommitted edits Flow hasn’t seen. Commit them or undo them, then update again.`,
  'ask.update_waiting': () => 'The last update from the base branch is waiting for you. Push it or undo it first.',
  'failed.untrusted_code': () => 'Flow runs this pull request’s code only once you choose Run their code.',
  'failed.worktree_gone': () => 'The change’s folder is gone. Reopen the card first.',
  // What a thread or a decision is about went from the card's list (a later pass worded it anew or replaced it).
  'failed.gone': () => 'It isn’t on this card any more: the list changed since. Try again from the list as it is now.',
  'failed.too_many': () => 'Too many requests are already waiting on this card.',
  'failed.nothing_to_undo': () => 'There is nothing to undo.',
  'failed.nothing_to_check': () => 'No code changed, so there is nothing to check.',
  'failed.check_unsettled': () => 'The check of your edits didn’t come back clean, so nothing was posted. See what it found in the chat, then post again.',
  // The check that keeps private details out of what Flow posts could not run (bin/flow private_checked): nothing
  // went to GitHub, and the draft is as it was.
  'failed.private_check': () => 'The check for private details couldn’t run, so nothing was posted. Your draft is kept. Try again.',
  'failed.unknown_kind': () => 'This copy of Flow doesn’t know that action. Update Flow, then try again.',
  'failed.bad_request': () => UNKNOWN_REASON,
  'failed.cancelled': () => 'Cancelled.',
  'failed.stopped': () => 'Stopped.',
  // A push the git host refused (bin/flow push_for_pr): why, in the app's words, never git's own.
  'failed.push_refused': (f) => pushRefused(f),
  // A pull request's review comments GitHub did not give (bin/flow fetch_threads): why, never gh's own words.
  'failed.threads_unread': (f) => threadsUnread(f),
  // A chat's repository, branch or pull request that GitHub did not give (bin/flow repo_chat_unread).
  'failed.repo_unread': (f) => repoUnread(f),
  'failed.engine': () => UNKNOWN_REASON,
  // A Cancel on a queued change Flow refused (lib/flowmachines.py Queue.cancel): why, and what to do instead.
  'failed.queue_started': () => 'It already started, so it can’t be cancelled from the queue. Stop it or delete it from its card on the Build board.',
  'failed.queue_gone': () => 'It isn’t in the queue any more, so there is nothing to cancel.',
  // The app's own, for a request the main process could not get to Flow (the outbox gave up).
  'failed.offline': () => 'Couldn’t reach Flow. Try again.',
  // Why a test can't be replayed (shared/replay.ts, which also says what the person can do about it): a Replay the
  // engine refused says the same sentence the test shows.
  ...Object.fromEntries(Object.entries(CANT_REPLAY).map(([code, c]) => [code, () => c.say]))
}

/** Why a push was refused, as the person can act on it: a sign-in to renew (an organization's single sign-on asking
 * to re-authorize), an account that may not push there, a push turned down, or something else. */
function pushRefused(f: Fields): string {
  const github = f.forge === 'github'
  const host = github ? 'GitHub' : 'The git host'
  switch (f.why) {
    case 'signin':
      return github ? 'GitHub refused the push: sign in to GitHub again for this repository’s organization, then try again.'
        : 'The git host refused the push: sign in to it again, then try again.'
    case 'permission':
      return `${host} refused the push: your account can’t push to this repository. Ask for access, then try again.`
    case 'rejected':
      return `${host} turned the push down: the branch there has changes this one doesn’t, or a rule there refused it.`
    default:
      return `The branch couldn’t be pushed to ${github ? 'GitHub' : 'its remote'}. Try again; if it keeps failing, push it from a terminal to see why.`
  }
}

/** Why a pull request's review comments could not be read from GitHub, as the person can act on it. */
function threadsUnread(f: Fields): string {
  switch (f.why) {
    case 'signin':
      return 'GitHub wouldn’t show the review comments: sign in to GitHub again, then try again.'
    case 'limit':
      return 'GitHub is limiting requests just now, so the review comments couldn’t be read. Try again in a few minutes.'
    case 'network':
      return 'GitHub couldn’t be reached to read the review comments. Try again.'
    default:
      return 'The review comments couldn’t be read from GitHub just now. Try again.'
  }
}

/** Why a chat's repository, or the branch or pull request it reads, could not be read from GitHub, and what to do. */
function repoUnread(f: Fields): string {
  const repo = typeof f.repo === 'string' && f.repo ? f.repo : 'the repository'
  const pr = Number(f.pr) > 0 ? `${repo} #${Number(f.pr)}` : null
  switch (f.why) {
    case 'no_pr':
      return pr ? `${repo} has no pull request #${Number(f.pr)}. Check the link.` : `GitHub has nothing there in ${repo}. Check the link.`
    case 'no_branch':
      return `${typeof f.branch === 'string' ? f.branch : 'The branch'} is gone from ${repo}. Pick another branch, at the top of the chat.`
    case 'no_access':
      return `GitHub shows your account no repository ${repo}. Check the link, or ask for access to it, then try again.`
    case 'signin':
      return `GitHub didn’t show ${pr ?? repo}: you’re not signed in to GitHub on this computer. Sign in under Settings, then try again.`
    case 'sso':
      return `${repo.split('/')[0]} asks you to sign in with its own sign-on first. Sign in to GitHub again under Settings and allow it for ${repo.split('/')[0]}, then try again.`
    case 'network':
      return `GitHub can’t be reached, so Flow couldn’t read ${pr ?? repo}. Check your connection, then try again.`
    default:
      return `Flow couldn’t read ${pr ?? repo} from GitHub just now. Try again.`
  }
}

/** Every code the app has words for (reasons.test.ts checks them against lib/flowreasons.json). */
export const KNOWN_REASONS: readonly string[] = Object.keys(WORDS)

/** The app's sentence for a reason; an unknown code says Flow couldn't do it. */
export function reasonLine(r: Reason | string | null | undefined): string {
  const code = typeof r === 'string' ? r : r?.code
  const say = code ? WORDS[code] : undefined
  if (!say) {
    if (code) console.warn(`flow: no words for reason ${code}`)
    return UNKNOWN_REASON
  }
  return say(typeof r === 'object' && r?.fields ? r.fields : {})
}

/** A saved request's line from its `waits` ({res, what, eta_s}): "Saved: starts when the review's test pass finishes
 * (about 6 min)." */
export function waitLine(w: { res?: string; what?: unknown; eta_s?: unknown; n?: unknown } | null | undefined, verb?: string): string {
  const res = String(w?.res ?? '').split(':')[0]
  const code = `wait.${res.replace(/-/g, '_')}`
  // A request that is not a start says its own verb ("posts when Flow's reply finishes").
  const words = verb && WAITS_FOR.has(code) ? waits(verb) : WORDS[code] ?? WORDS['wait.entry']
  return words({ what: w?.what, eta_s: w?.eta_s, res, n: w?.n })
}

/** The waits that name what runs ahead (waits()): a request's own verb may replace theirs. */
const WAITS_FOR = new Set(['wait.code', 'wait.app', 'wait.browser', 'wait.profile', 'wait.post', 'wait.walkthrough', 'wait.merge_check', 'wait.entry'])

// What a piece of work waits for, where the noun above does not read before "to finish": the rest of "Waiting for …".
const FINISHING: Record<string, string> = {
  'running.review.context': 'the review’s setup to finish',
  'running.review.writeup': 'the review’s write-up to finish',
  'running.run.fixes': 'edits to finish',
  'running.run.writeup': 'the change’s write-up to finish',
  'running.revise_plan': 'the plan to be revised',
  'running.setup': 'a test to be set up',
  'running.address_prepare': 'the replies to be drafted',
  'running.doc': 'the walkthrough to be written',
  'running.triage': 'you to go through the findings',
  'running.comments': 'the review comments to be drafted',
  'running.update_base': 'the base branch to be brought in',
  'running.finish': 'the final checks to finish',
  'running.pr': 'the pull request to open',
  'running.stack_init': 'the app’s setup to finish',
  'running.post': 'the post to the pull request to finish',
  'running.change': 'the change to be recorded'
}
// Work that changes the code when something waits for the code behind it: what the person knows it as is edits.
const EDITING = new Set(['running.chat', 'running.discuss', 'running.thread', 'running.address', 'running.address.session', 'running.run.fixes'])

/** What work that has started waits its turn for, from its `waits` ({res, what, eta_s}): "Waiting for edits to finish
 * (about 4 min)". It has no step and no clock meanwhile (shared/running.ts waitOf). */
export function waitingLine(w: { res?: string; what?: unknown; eta_s?: unknown; n?: unknown } | null | undefined): string {
  if (w?.res === 'turn') return turnLine(w.n)
  // Every slot of the app's stack is in use (bin/flow slot_room): it waits behind no one piece of work.
  if (w?.res === 'slot') return 'Waiting for a free slot to start the app'
  const code = codeOf(w?.what) ?? ''
  const what = w?.res === 'code' && EDITING.has(code) ? FINISHING['running.run.fixes'] : FINISHING[code] ?? `${runningWhat(code)} to finish`
  return `Waiting for ${what}${etaWords(w?.eta_s)}`
}

/** A running entry's line ("Writing up the review"), from its `what`. */
export const entryLine = (e: { what?: unknown } | null | undefined): string =>
  capital(RUNNING[codeOf(e?.what) ?? '']?.[1] ?? RUNNING['running.other'][1])

/** Whether a reason is one the engine sends (in lib/flowreasons.json). */
export const isReason = (code: unknown): code is ReasonCode => typeof code === 'string' && code in REASON_FILE
