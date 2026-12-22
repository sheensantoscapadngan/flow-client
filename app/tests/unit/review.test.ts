// Review cards' logic on the captured stand-in review (fixtures/review, shaped per design.md section 6), and the PR
// helpers of section 7.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { summarize } from '../../src/shared/logic'
import { reviewNextView } from '@shared/stages'
import { withPending } from '@shared/intent'
import {
  defaultReviewTab,
  fillBlobLinks,
  toCommentsPosted,
  togetherReady,
  draftPostable,
  keepPicked,
  draftAnchorLine,
  draftPictures,
  picturesNotPosted,
  postPickedAsk,
  postPickedLabel,
  allKeys,
  autoReviewSoon,
  codeLink,
  isGithubUrl,
  prRef,
  reviewColumnOf,
  commentsFree,
  drafting,
  draftsDueKey,
  redraftWhy,
  reviewPrimary,
  reviewStrip,
  reviewStripDetail,
  reviewSecondary,
  reviewTabNow,
  reviewView,
  triageCounts,
  triageLeft,
  pointCounts
} from '../../src/shared/review'
import type { TaskStatus, TriageDecision } from '@shared/types'

const snap = (n: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'review', 'status', `${n}.json`), 'utf8'))

describe('the PR', () => {
  it('opens GitHub pages only', () => {
    expect(isGithubUrl('https://github.com/acme/app/pull/7')).toBe(true)
    for (const bad of ['http://github.com/acme/app/pull/7', 'https://github.com.evil.example/x', 'https://evil.example/https://github.com/',
      'javascript:alert(1)', 'https://github.com/a b', 7, null])
      expect(isGithubUrl(bad)).toBe(false)
  })
  it('makes a chip from what flow says, reading the number from the URL when flow gives none', () => {
    expect(prRef({ url: 'https://github.com/acme/app/pull/42', title: 'fix(calc)' })).toEqual({
      url: 'https://github.com/acme/app/pull/42', number: 42, title: 'fix(calc)', state: null })
    expect(prRef({ url: 'https://github.com/acme/app/pull/7', title: 'x', number: 7, state: 'merged' })?.state).toBe('merged')
    expect(prRef({ url: null, title: null })).toBeNull()
    expect(prRef({ url: 'https://gitlab.com/a/b/-/merge_requests/1', title: null })).toBeNull()
  })
  it('links to the PR\'s code at file:line when flow gives no link, at the head flow saw', () => {
    const pr = snap('3-triage').pr!
    expect(codeLink(pr, 'src/calc.js', 2)).toBe(`https://github.com/acme/app/blob/${pr.head_sha}/src/calc.js#L2`)
    expect(codeLink({ url: 'https://github.com/acme/app/pull/9', title: null }, 'a b.js', null)).toBe(
      'https://github.com/acme/app/blob/refs/pull/9/head/a%20b.js')
    expect(codeLink(pr, null, 2)).toBeNull()
  })
})

describe('review board and card', () => {
  it('puts each phase in its column and summarizes a review for the board', () => {
    expect(reviewColumnOf('comments')).toBe('comments')
    const s = snap('3-triage')
    expect(reviewColumnOf('needs_you', reviewView(s))).toBe('triage')
    expect(summarize(s)).toMatchObject({ kind: 'review', phase: 'triage', title: 'Fix average', pr: { number: 7, state: 'open' } })
  })
  it('walks the strip and the one button through every captured phase', () => {
    const steps = ['1-reviewing', '2-ready-to-read', '3-triage', '4-to-draft', '5-comments', '6-waiting', '7-author-pushed', '8-followup']
    const seen = steps.map((n) => {
      const s = snap(n)
      const v = reviewView(s)
      return [v.stage, reviewPrimary(s, v).label, reviewStrip(v).find((x) => x.status === 'running')?.label]
    })
    // The action itself, or none: while flow reviews (Stop sits beside it), going through findings, while waiting on the author.
    expect(seen).toEqual([
      ['reviewing', '', 'Review'],
      ['ready_to_read', 'Go through findings', 'Read'],
      ['triage', '', 'Findings'],
      // Flow drafts by itself (ReviewCard); this is for when that did not finish.
      ['comments', 'Draft again', 'Comments'],
      // Never a post: each comment goes up from its own Post on Comments, where this leads.
      ['comments', 'Read them', 'Comments'],
      ['waiting_on_author', '', 'Waiting'],
      // flow says "reviewing" here (its review stages went stale when the head moved); nothing runs, so the app
      // reads the author's push and the finished round instead.
      ['round', 'Review what changed', 'Round 1'],
      ['waiting_on_author', '', 'Waiting']
    ])
    const first = snap('1-reviewing')
    expect(reviewSecondary(first, reviewView(first))).toMatchObject({ label: 'Stop' })
    // Round N shows once there is one.
    expect(reviewStrip(reviewView(snap('3-triage'))).map((x) => x.label)).toEqual(['Review', 'Read', 'Findings', 'Comments', 'Waiting'])
    expect(reviewStrip(reviewView(snap('8-followup'))).at(-1)).toMatchObject({ label: 'Round 1' })
    expect(reviewStripDetail(reviewStrip(reviewView(snap('3-triage'))))).toBe('Findings · 7 to decide')
  })
  it('leads to the drafts still to post, never posting them all', () => {
    const s = snap('5-comments')
    const v = reviewView(s)
    expect(reviewPrimary(s, v)).toEqual({ kind: 'tab', label: 'Read them', tab: 'comments' })
    expect(reviewNextView(s, v)).toMatchObject({ says: '3 drafted comments to look at.', primary: { kind: 'tab', tab: 'comments' }, secondary: null })
    // One left: it says so.
    const one = { ...s, comments: { ...s.comments!, drafts: s.comments!.drafts.map((d, i) => ({ ...d, posted: i > 0 })) } }
    expect(reviewPrimary(one, reviewView(one)).label).toBe('Read it')
  })
  it('drafts what triage raised, and later only the drafts whose decision changed; posting waits for them', () => {
    const before = reviewView(snap('4-to-draft'))
    expect(draftsDueKey(before)).toBe('BUG-1 CDX-1 IMP-1')
    const s = snap('5-comments')
    expect(draftsDueKey(reviewView(s))).toBe('')
    s.comments!.drafts[1].stale = true
    const v = reviewView(s)
    expect(draftsDueKey(v)).toBe('#2')
    expect(reviewPrimary(s, v).label).toBe('Draft again')
    // Drafting, as against posting: the same command, told apart by its progress or by what is due.
    const running = { ...s, running: [{ lock: 'run', command: 'comments', pid: 1 }] }
    expect(drafting(running, reviewView(running))).toBe(true)
    const posting = { ...snap('5-comments'), running: [{ lock: 'run', command: 'comments', pid: 1 }] }
    expect(drafting(posting, reviewView(posting))).toBe(false)
    const draftWorking = { command: 'draft-comments', phase: 'draft', step: 1, of: 1, label: 'Write a comment for each finding raised', state: 'running' }
    expect(drafting({ ...posting, working: draftWorking }, reviewView(posting))).toBe(true)
    // Its own line, beside a test pass's: running says drafting; how the last drafting ended does not.
    expect(drafting({ ...posting, drafting: draftWorking }, reviewView(posting))).toBe(true)
    expect(drafting({ ...posting, drafting: { ...draftWorking, state: 'done' } }, reviewView(posting))).toBe(false)
  })
  it('says it is drafting from the moment the drafting is asked for, never that it did not finish while it starts', () => {
    // The last finding decided: the drafts are due and nothing is asked yet (the card asks before it paints this).
    const due: TaskStatus = { ...snap('4-to-draft'), next: { action: 'comments', state: 'needs_you' } as TaskStatus['next'] }
    expect(drafting(due, reviewView(due))).toBe(false)
    // Each moment between asking and the drafting command holding the card, as the engine says them (its own `next`
    // still says needs_you until the command holds its lock): the click's own entry, the place the card's owner keeps
    // while the command starts, and a request saved behind another `flow comments`.
    const asked = withPending(due, 'start.draft-comments', 'c-1')
    const starting: TaskStatus = { ...due, entries: [{ id: 'r-c-1', what: { code: 'running.comments' }, intent: 'c-1', reserve: true, by: 'you' }],
      intents: [{ id: 'c-1', kind: 'start.draft-comments', state: 'running', by: 'you' }] }
    const saved: TaskStatus = { ...due, intents: [{ id: 'c-1', kind: 'start.draft-comments', state: 'saved', by: 'you',
      waits: { res: 'conversation:comments', what: { code: 'running.comments' } } }] }
    for (const s of [asked, starting, saved]) {
      const v = reviewView(s)
      expect(drafting(s, v)).toBe(true)
      expect(reviewPrimary(s, v)).toEqual({ kind: 'wait', label: '' })
      expect(reviewNextView(s, v)).toMatchObject({ state: 'running', says: 'Drafting your comments. Nothing needed from you.', primary: null })
    }
    // Beside a test pass, the same: both are said going.
    const testing: TaskStatus = { ...asked, running: [{ lock: '.lock', command: 'test', pid: 1 }], next: { action: 'comments', state: 'running' } as TaskStatus['next'] }
    expect(reviewNextView(testing, reviewView(testing))).toMatchObject({ state: 'running', says: 'Testing, and drafting your comments. Nothing needed from you.', primary: null })
    // A drafting that ended without the drafts (it stopped, or its request failed) is what Draft again is for.
    const ended: TaskStatus = { ...due, intents: [{ id: 'c-1', kind: 'start.draft-comments', state: 'failed', by: 'you', reason: { code: 'failed.engine' } }],
      drafting: { command: 'draft-comments', phase: 'draft', step: 1, of: 1, label: 'Write a comment for each finding raised', state: 'failed' } }
    expect(drafting(ended, reviewView(ended))).toBe(false)
    expect(reviewNextView(ended, reviewView(ended))).toMatchObject({ state: 'needs_you', says: "Flow didn't finish drafting your comments.", primary: { kind: 'action', action: 'draft', label: 'Draft again' } })
    // Posting asked for is not drafting.
    const post = withPending(snap('5-comments'), 'start.post-comments', 'c-2')
    expect(drafting(post, reviewView(post))).toBe(false)
  })
  it('says what a request still starting does: posting is posting, never the review', () => {
    // The engine says the card runs once its owner holds the request (bin/flow task_asked); no command holds it yet.
    const s: TaskStatus = { ...snap('5-comments'), next: { action: 'comments', state: 'running' } as TaskStatus['next'],
      entries: [{ id: 'r-c-2', what: { code: 'running.post' }, intent: 'c-2', reserve: true, by: 'you' }] }
    expect(reviewNextView(s, reviewView(s)).says).toMatch(/^Posting to the pull request\./)
  })
  it('drafts again a draft whose finding the person said more about, once per new turn, and says why', () => {
    const s = snap('5-comments')
    s.comments!.drafts[1] = { ...s.comments!.drafts[1], stale: true, stale_reason: 'conversation', stale_key: 'a1' }
    const v = reviewView(s)
    expect(draftsDueKey(v)).toBe('#2:a1')
    expect(redraftWhy(v)).toBe('conversation')
    // Another turn in the same thread after a failed redraft: a new key, so Flow drafts it again by itself.
    s.comments!.drafts[1].stale_key = 'b2'
    expect(draftsDueKey(reviewView(s))).toBe('#2:b2')
    s.comments!.drafts[0] = { ...s.comments!.drafts[0], stale: true, stale_reason: 'decision', stale_key: 'c3' }
    expect(redraftWhy(reviewView(s))).toBe('both')
    // An older engine says no reason: its decision changed.
    const old = snap('5-comments')
    old.comments!.drafts[1].stale = true
    expect(redraftWhy(reviewView(old))).toBe('decision')
  })
  it('drafts and posts the comments while a test pass runs: they are text only (issue: Comments empty during testing)', () => {
    const testing = (s: TaskStatus, ...more: string[]): TaskStatus => ({
      ...s, next: { ...(s.next as object), state: 'running' } as TaskStatus['next'],
      running: [{ lock: '.lock', command: 'test', pid: 1 }, ...more.map((command, i) => ({ lock: `.lock-${command}`, command, pid: i + 2 }))],
      working: { command: 'test', phase: 'test', step: 2, of: 2, label: 'Try each scenario', state: 'running' }
    })
    // Every finding decided while the tests run: the drafts are due at once, and Draft again stays offered if they stop.
    const due = testing(snap('4-to-draft'))
    expect(commentsFree(due)).toBe(true)
    expect(reviewView(due).stage).toBe('comments')
    expect(reviewPrimary(due, reviewView(due)).label).toBe('Draft again')
    // Drafting beside the tests: nothing to click, and the panel says both are going.
    const writing = testing(snap('4-to-draft'), 'comments')
    expect(commentsFree(writing)).toBe(false)
    expect(drafting(writing, reviewView(writing))).toBe(true)
    expect(reviewNextView(writing, reviewView(writing), { canStop: true })).toMatchObject({
      state: 'running', says: 'Testing, and drafting your comments. Nothing needed from you.', primary: null })
    // Drafted: the drafts to look at (each posted from its own Post), while the tests still run; Stop stays beside it.
    const drafted = testing(snap('5-comments'))
    const v = reviewView(drafted)
    expect(reviewPrimary(drafted, v).label).toBe('Read them')
    expect(reviewNextView(drafted, v, { canStop: true })).toMatchObject({
      state: 'running', says: 'Testing. 3 drafted comments to look at.',
      primary: { kind: 'tab', tab: 'comments', label: 'Read them' }, secondary: { kind: 'stop' } })
    expect(reviewNextView(drafted, v, { canStop: true }).working).toMatchObject({ command: 'test' })
    // The review itself or a follow-up round running never holds them: each goes up on the commit it was found on.
    for (const command of ['review', 'followup']) {
      const busy = { ...drafted, running: [{ lock: '.lock', command, pid: 1 }] }
      expect(commentsFree(busy)).toBe(true)
    }
  })
  it('stays where it is, on the same tab, while one of the card\'s chats answers', () => {
    for (const n of ['2-ready-to-read', '3-triage', '5-comments', '6-waiting', '7-author-pushed', '8-followup']) {
      const s = snap(n)
      const chatting = { ...s, running: [{ lock: 'chat-c2', command: 'chat', pid: 9 }] }
      const [was, now] = [reviewView(s), reviewView(chatting)]
      expect([n, now.stage, defaultReviewTab(now)]).toEqual([n, was.stage, defaultReviewTab(was)])
    }
  })
  it('opens on Comments once something is to post or up: what goes to GitHub and the threads are one tab', () => {
    for (const n of ['5-comments', '6-waiting', '7-author-pushed', '8-followup']) expect([n, defaultReviewTab(reviewView(snap(n)))]).toEqual([n, 'comments'])
    expect(defaultReviewTab(reviewView(snap('3-triage')))).toBe('decisions')
  })
  it('sends a tab that moved to where it is now: Conversation is part of Comments, triage is Findings, Evidence and Pull request are Behaviour', () => {
    expect(reviewTabNow('followup')).toBe('comments')
    expect(reviewTabNow('triage')).toBe('decisions')
    expect(reviewTabNow('evidence')).toBe('read')
    expect(reviewTabNow('pr')).toBe('read')
    for (const t of ['read', 'decisions', 'comments', 'conversation'] as const) expect(reviewTabNow(t)).toBe(t)
  })
  it('offers to review again when the reviews went stale before anything was posted', () => {
    const s = snap('2-ready-to-read')
    const stale = { ...s, phase: 'reviewing' as const, running: [] }
    const v = reviewView(stale)
    expect([v.stage, reviewPrimary(stale, v).label]).toEqual(['reviewing', 'Review again'])
  })
})

describe('findings', () => {
  const v = reviewView(snap('3-triage'))
  it("keeps flow's groups", () => {
    expect(v.groups.judgment.map((k) => k.split('@')[0])).toEqual(['BUG-1', 'CDX-1'])
    expect(v.findings.get(v.groups.judgment[0])).toMatchObject({ likelihood: 'everyday', impact: 'moderate' })
  })
  it('counts decided, being discussed and not opened', () => {
    const cdx = v.groups.judgment[1]
    expect(triageCounts(v)).toEqual({ total: 8, decided: 1, discussing: 0, notOpened: 7 })
    expect(triageCounts(v, new Set([cdx, v.groups.judgment[0]]))).toEqual({ total: 8, decided: 1, discussing: 1, notOpened: 6 })
  })
  it("has flow's count of findings, and the strip says Findings", () => {
    expect(triageLeft(v).findings).toBe(8)
    const all = { ...v, decisions: new Map([...v.decisions, ...allKeys(v).map((k): [string, TriageDecision] => [k, { key: k, decision: 'drop' } as TriageDecision])]) } as typeof v
    expect(triageLeft(all).left).toBe(0)
    expect(reviewStripDetail(reviewStrip(all))).toBe('Findings')
  })
})

describe('follow-up', () => {
  it('reads each comment\'s status and its history per round', () => {
    const v = reviewView(snap('8-followup'))
    expect(pointCounts(v.followup.points)).toEqual({ partly: 1, open: 2 })
    expect(v.followup.points[0].history[0]).toMatchObject({ round: 1, status: 'partly' })
    expect(reviewView(snap('7-author-pushed')).followup.author_pushed).toBe(true)
  })

  it('leaves the round to Flow while it checks the push by itself, and the button stays a quiet second one', () => {
    const pushed = snap('7-author-pushed')
    const mine = reviewNextView(pushed, reviewView(pushed))
    expect(mine.state).toBe('needs_you')
    expect(mine.primary).toMatchObject({ action: 'followup' })
    for (const state of ['waiting', 'held', 'due']) {
      const s = { ...pushed, followup: { ...pushed.followup!, auto: { state, command: 'followup' } } }
      expect(autoReviewSoon(reviewView(s).followup)).toBe(true)
      const next = reviewNextView(s, reviewView(s))
      expect(next.state).toBe('ready')
      expect(next.primary).toBeNull()
      expect(next.secondary).toMatchObject({ label: 'Review what changed', action: 'followup' })
      expect(next.says).toBe(mine.says)
      expect(next.says).not.toMatch(/min|quiet|by itself/)
    }
    // Tried already for this push, or from an older engine: the person's, as before.
    const tried = { ...pushed, followup: { ...pushed.followup!, auto: { state: 'tried' } } }
    expect(autoReviewSoon(reviewView(tried).followup)).toBe(false)
    expect(reviewNextView(tried, reviewView(tried)).state).toBe('needs_you')
  })
})

describe('a follow-up round testing the new commits', () => {
  // The round's test pass, rerunning only what the author's new commits could affect (bin/flow retest_scope).
  const round = (detail: Record<string, unknown> | null, phase = 'test'): TaskStatus => {
    const s = snap('5-comments')
    return {
      ...s, next: { ...(s.next as object), state: 'running' } as TaskStatus['next'],
      running: [{ lock: '.lock-doc', command: 'followup', pid: 1 }],
      working: { command: 'followup', phase, step: phase === 'test' ? 2 : 1, of: 2, label: 'Try it end to end', state: 'running', detail }
    }
  }
  const says = (s: TaskStatus) => reviewNextView(s, reviewView(s), { canStop: true }).says
  const items = (states: string[]) => states.map((state, i) => ({ id: `T${i + 1}`, state }))
  it('says how many of all the scenarios it reruns, and how far it is', () => {
    expect(says(round({ unit: 'scenarios', now: 'trying', listed: true, items: items(['pass', 'pass', 'fail', 'pass', 'trying', 'waiting']), retest: { of: 59, rerun: 6 } })))
      .toMatch(/^Retesting 6 of 59 scenarios the new commits could affect, 4 done\. /)
  })
  it('says it is choosing before it has, and why every one runs when the change is broad', () => {
    expect(says(round({ unit: 'scenarios', now: 'setup', listed: false, items: [], retest: { of: 59, rerun: null } })))
      .toMatch(/^Working out which of the 59 scenarios the new commits could affect\. /)
    expect(says(round({ unit: 'scenarios', now: 'trying', listed: true, items: items(['pass', 'trying']), retest: { of: 2, rerun: 2, because: 'dependencies changed (package-lock.json)' } })))
      .toMatch(/^Retesting all 2 scenarios, as dependencies changed \(package-lock\.json\), 1 done\. /)
  })
  it('says it checks the new commits before the test pass, and for a pass with no earlier one', () => {
    expect(says(round(null, 'check'))).toMatch(/^Checking the new commits\. /)
    expect(says(round({ unit: 'scenarios', now: 'trying', listed: false, items: items(['pass']) }))).toMatch(/^Checking the new commits\. /)
  })
})

describe('posting one comment at a time', () => {
  const pr = { url: 'https://github.com/acme/app/pull/7', number: 7, head_sha: 'abc123', head: 'feature' } as Parameters<typeof fillBlobLinks>[1]
  it('fills a link to code written without its commit with the PR’s head', () => {
    expect(fillBlobLinks('See [calc.js](https://github.com/acme/app/blob//calc.js#L2).', pr)).toBe('See [calc.js](https://github.com/acme/app/blob/abc123/calc.js#L2).')
    expect(fillBlobLinks('https://github.com/acme/app/blob/def456/calc.js', pr)).toBe('https://github.com/acme/app/blob/def456/calc.js')
    // No head commit known: the PR's head ref, which GitHub resolves.
    expect(fillBlobLinks('https://github.com/acme/app/blob//a.js', { url: 'https://github.com/acme/app/pull/7', number: 7 } as typeof pr)).toBe('https://github.com/acme/app/blob/refs/pull/7/head/a.js')
    expect(fillBlobLinks('https://github.com/acme/app/blob//a.js', null)).toBe('https://github.com/acme/app/blob//a.js')
  })
  it('reads what a post answered, keeping only GitHub links', () => {
    expect(toCommentsPosted({ posted: [{ ids: ['BUG-1'], url: 'https://github.com/acme/app/pull/7#pullrequestreview-1' }, { ids: ['X', 2], url: 'https://example.com/x' }, 'junk'] }))
      .toEqual({ posted: [{ ids: ['BUG-1'], url: 'https://github.com/acme/app/pull/7#pullrequestreview-1' }, { ids: ['X'], url: null }] })
    expect(toCommentsPosted(null)).toEqual({ posted: [] })
  })
  it('posts Comment on all together only once every one is drafted, and never one already up', () => {
    const d = (n: number, ids: string[], more: object = {}) => ({ n, ids, file: null, line: null, body: `draft ${n}`, posted: false, ...more })
    expect(togetherReady({ drafts: [d(1, ['A'])] }, ['A', 'B'])).toBeNull()
    expect(togetherReady({ drafts: [d(1, ['A']), d(2, ['B'], { stale: true })] }, ['A', 'B'])).toBeNull()
    expect(togetherReady({ drafts: [d(1, ['A', 'B']), d(2, ['C'], { posted: true })] }, ['A', 'B', 'C'])?.map((x) => x.n)).toEqual([1])
    expect(togetherReady({ drafts: [d(1, ['A'], { posted: true })] }, ['A'])).toEqual([])
  })
})

describe('comments after the author pushed (design.md section 31)', () => {
  // A comment you decided from a round's findings, drafted, not posted; then the author pushes again, and Review what
  // changed runs. Each comment goes up on the commit its finding was found on, so neither holds it.
  const found = 'abc1234def567890abc1234def567890abc12345'
  const draft = { n: 9, ids: ['D9'], file: 'calc.js', line: 2, body: 'Guard the empty list.', posted: false, commit: found, behind: true }
  const pushed = (more: Partial<TaskStatus> = {}): TaskStatus => {
    const s = snap('7-author-pushed')
    return { ...s, phase: 'round', comments: { ...s.comments!, drafts: [...s.comments!.drafts, draft] }, ...more }
  }
  const round: Partial<TaskStatus> = { running: [{ lock: '.lock-doc', command: 'followup', pid: 1 }] }

  it('keeps a decided comment postable while the author pushed and a round runs', () => {
    for (const s of [pushed(), pushed(round)]) {
      const v = reviewView(s)
      expect(v.followup.author_pushed).toBe(true)
      expect(draftPostable(v.drafts.find((d) => d.n === 9)!)).toBe(true)
      // Drafting and posting wait only for another `flow comments`, never for the round.
      expect(commentsFree(s)).toBe(true)
    }
    expect(commentsFree(pushed({ running: [{ lock: '.lock-conversation-comments', command: 'comments', pid: 1 }] }))).toBe(false)
  })

  it('offers Draft again for drafts that did not finish, pushed or not, and while the round runs', () => {
    const due = (s: TaskStatus): TaskStatus => ({ ...s, comments: { ...s.comments!, to_draft: ['D10'] } })
    expect(reviewPrimary(due(pushed()), reviewView(due(pushed())))).toMatchObject({ label: 'Draft again', action: 'draft' })
    expect(reviewPrimary(due(pushed(round)), reviewView(due(pushed(round))))).toMatchObject({ label: 'Draft again', action: 'draft' })
    // Nothing due: the round is what runs, and the button says so.
    expect(reviewPrimary(pushed(round), reviewView(pushed(round)))).toMatchObject({ kind: 'wait', label: 'Review what changed' })
  })

  it('keeps the comments reachable beside the push: their tab, and both on the Next panel', () => {
    const s = pushed()
    const v = reviewView(s)
    expect(v.stage).toBe('round')
    expect(defaultReviewTab(v)).toBe('comments')
    const next = reviewNextView(s, v)
    expect(next.says).toMatch(/1 new comment to look at\.$/)
    expect(next.primary).toMatchObject({ label: 'Review what changed', action: 'followup' })
    expect(next.secondary).toMatchObject({ label: 'Read them', tab: 'comments' })
    // Flow reviewing the push by itself: the comments lead, the round stays a quiet second button.
    const soon = { ...s, followup: { ...s.followup!, auto: { state: 'waiting', command: 'followup' } } }
    const quiet = reviewNextView(soon, reviewView(soon))
    expect(quiet.state).toBe('needs_you')
    expect(quiet.primary).toMatchObject({ label: 'Read them', tab: 'comments' })
    expect(quiet.secondary).toMatchObject({ label: 'Review what changed', action: 'followup' })
  })

  it('says quietly where a draft goes up once the PR moved past it, and why when its commit is gone', () => {
    expect(draftAnchorLine(draft, 'priya')).toBe('priya pushed since; this goes up on the commit it was found on (abc1234), and GitHub marks it outdated if those lines changed.')
    expect(draftAnchorLine({ ...draft, behind: false })).toBeNull()
    expect(draftAnchorLine({ ...draft, posted: true })).toBeNull()
    expect(draftAnchorLine({ ...draft, gone: 'it was found on commit abc1234d, which is no longer part of the pull request' }))
      .toBe("Can't go up: it was found on commit abc1234d, which is no longer part of the pull request.")
  })
})

describe('posting several picked at once', () => {
  it('lets a draft be picked exactly when its own Post can go up', () => {
    expect(draftPostable({ posted: false })).toBe(true)
    expect(draftPostable({ posted: false, stale: true })).toBe(false)
    expect(draftPostable({ posted: true })).toBe(false)
  })
  it('drops from the pick what can no longer go up, keeping the order picked', () => {
    expect(keepPicked(['B', 'reply:X', 'A'], new Set(['A', 'B', 'C']))).toEqual(['B', 'A'])
    expect(keepPicked([], new Set(['A']))).toEqual([])
  })
  it('names exactly what goes up, singular and plural', () => {
    expect(postPickedLabel(3, 0)).toBe('Post 3 comments')
    expect(postPickedLabel(1, 0)).toBe('Post 1 comment')
    expect(postPickedLabel(2, 1)).toBe('Post 2 comments and 1 reply')
    expect(postPickedLabel(1, 2)).toBe('Post 1 comment and 2 replies')
    expect(postPickedLabel(0, 1)).toBe('Post 1 reply')
  })
  it('asks once, saying what goes up and how', () => {
    expect(postPickedAsk(3, 0)).toEqual({ title: 'Post 3 comments to the PR as one review?', line: 'They go up together, each where it was drafted.' })
    expect(postPickedAsk(1, 0).title).toBe('Post 1 comment to the PR?')
    expect(postPickedAsk(2, 1)).toEqual({ title: 'Post 2 comments and 1 reply to the PR?', line: 'The comments go up together as one review, and the reply on its thread.' })
    expect(postPickedAsk(0, 2)).toEqual({ title: 'Post 2 replies to the PR?', line: 'Each goes on its own thread.' })
    expect(postPickedAsk(1, 2).line).toBe('The comment goes up as a review, and each reply on its own thread.')
  })
})

describe('a comment’s pictures are never posted, and the app says so', () => {
  it('lists the screenshot of its screen, then the pictures attached to its findings', () => {
    expect(draftPictures({})).toEqual([])
    expect(draftPictures({ screenshot: { id: 's', name: 'screen.png' }, pictures: [{ id: 'a', name: 'a.png' }] }).map((x) => x.id)).toEqual(['s', 'a'])
  })

  it('says before posting that only the words go up, and what to do', () => {
    expect(picturesNotPosted(0)).toBeNull()
    expect(picturesNotPosted(1)).toBe('This picture is not posted: GitHub takes no images from Flow. Only the words go up; add it on GitHub yourself afterwards.')
    expect(picturesNotPosted(2)).toBe('These pictures are not posted: GitHub takes no images from Flow. Only the words go up; add them on GitHub yourself afterwards.')
  })

  it('says after posting that it was not posted', () => {
    expect(picturesNotPosted(1, true)).toBe('This picture was not posted: GitHub takes no images from Flow. Add it to the comment on GitHub yourself.')
    expect(picturesNotPosted(3, true)).toContain('These pictures were not posted')
  })
})

describe('what a draft is about', () => {
  it("names its findings by title, whether the review's own, a round's, or raised from a point; never by key", async () => {
    const { draftAbout } = await import('@shared/review')
    const v = {
      findings: new Map([['k1', { key: 'k1', id: 'F1', title: 'Totals skip the last order' }]]),
      followup: { findings: [{ id: 'UX-7', key: 'round:ux-7', title: 'The legend is unreadable on hover', file: null, line: null }] }
    } as unknown as Parameters<typeof draftAbout>[1]
    const s = { discuss: { points: [{ id: 'D1', finding: 'UX-7' }, { id: 'D2', summary: 'Say why the limit is 50' }] } } as unknown as Parameters<typeof draftAbout>[0]
    expect(draftAbout(s, v, ['F1'])).toBe('Totals skip the last order')
    expect(draftAbout(s, v, ['D1'])).toBe('The legend is unreadable on hover')
    expect(draftAbout(s, v, ['D2'])).toBe('Say why the limit is 50')
    expect(draftAbout(s, v, ['F1', 'D1'])).toBe('Totals skip the last order; The legend is unreadable on hover')
    expect(draftAbout(s, v, ['Z9'])).toBe('')
  })
})
