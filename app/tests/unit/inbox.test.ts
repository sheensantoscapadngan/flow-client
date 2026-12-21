import { describe, expect, it } from 'vitest'
import { authorTiles, checksSummary, checkWord, inboxPath, inboxSays, newCommitsLabel, reviewerRows, sizeLabel, ssoBannerWords, ssoOrgs, toGlance, toInbox, toInboxPreview, waitingTiles } from '../../src/shared/inbox'
import type { TaskSummary } from '../../src/shared/types'

// As GET /api/reviews/inbox answers (lib/flowinbox.py entry(), docs/shapes-review-inbox.md).
const pr = (over: Record<string, unknown> = {}) => ({
  key: 'acme/app#7', repo: 'acme/app', number: 7, title: 'Fix average', url: 'https://github.com/acme/app/pull/7', author: 'priya',
  updated: '2026-12-12T10:00:00Z', created: '2026-12-10T09:00:00Z', draft: false, why: 'asked you', team: null, files: 3,
  additions: 40, deletions: 5, checks: 'passing', labels: ['backend'], reviewed: 'never', re_requested: false,
  requested_at: '2026-12-12T08:00:00Z', card: null, ...over
})

describe('the inbox', () => {
  it('reads each PR waiting on you', () => {
    const i = toInbox({ signed_in: true, error: null, fix: null, errors: [], prs: [pr(), pr({ key: 'acme/web#12', repo: 'acme/web', number: 12,
      why: 'asked Platform', re_requested: true, checks: 'weird', starting: true })], hidden: 1, count: 2, seq: 4, checked: '2026-12-12T10:01:00Z' })
    expect(i.signedIn).toBe(true)
    expect(i.prs.map((p) => [p.key, p.why, p.reRequested, p.checks, p.starting])).toEqual([
      ['acme/app#7', 'asked you', false, 'passing', false], ['acme/web#12', 'asked Platform', true, 'none', true]])
    expect(i.prs[0]).toMatchObject({ author: 'priya', files: 3, additions: 40, deletions: 5, labels: ['backend'], requestedAt: '2026-12-12T08:00:00Z', card: null })
    expect([i.count, i.hidden, i.seq]).toEqual([2, 1, 4])
  })

  it('drops what is not a PR and fills what the engine left out', () => {
    const i = toInbox({ prs: [null, { title: 'no repo' }, { repo: 'a/b', number: 3 }] })
    expect(i.prs).toHaveLength(1)
    expect(i.prs[0]).toMatchObject({ key: 'a/b#3', url: 'https://github.com/a/b/pull/3', title: '#3', why: 'asked you', checks: 'none' })
    expect(i.count).toBe(1)
    expect(toInbox(null).prs).toEqual([])
  })

  it('says signed out, with the command that fixes it, and each organization that needs single sign-on', () => {
    const out = toInbox({ signed_in: false, error: 'gh is not signed in to GitHub.', fix: 'gh auth login', prs: [] })
    expect([out.signedIn, out.fix, out.prs.length]).toEqual([false, 'gh auth login', 0])
    const link = 'https://github.com/orgs/secretco/sso?authorization_request=A1b2'
    const sso = toInbox({ signed_in: true, errors: [{ org: 'secretco', error: 'secretco uses single sign-on.', fix: null, url: link },
      { org: null, error: 'gh needs read:org.', fix: 'gh auth refresh -h github.com -s read:org', url: 'https://evil.example/sso' }],
    prs: [pr(), pr({ key: 'secretco/gateway#5', repo: 'secretco/gateway', number: 5, files: null, head: null, sso: { org: 'secretco', url: link } })] })
    expect(sso.orgs).toEqual([{ org: 'secretco', error: 'secretco uses single sign-on.', fix: null, url: link, sso: true },
      { org: null, error: 'gh needs read:org.', fix: 'gh auth refresh -h github.com -s read:org', url: null, sso: false }])
    expect(sso.prs.map((p) => p.sso)).toEqual([null, { org: 'secretco', url: link }])
    expect(toInbox({ prs: [pr({ sso: { org: 'secretco', url: 'javascript:alert(1)' } })] }).prs[0].sso).toEqual({ org: 'secretco', url: null })
  })

  it('has something to say on the board with tiles, signed out, or an organization or error keeping PRs out', () => {
    const base = toInbox({ signed_in: true, prs: [] })
    expect(inboxSays(base, 0)).toBe(false)
    expect(inboxSays(null, 0)).toBe(false)
    expect(inboxSays(base, 1)).toBe(true)
    expect(inboxSays(toInbox({ signed_in: false, prs: [] }), 0)).toBe(true)
    expect(inboxSays(toInbox({ signed_in: true, errors: [{ org: null, error: 'An organization uses single sign-on.' }], prs: [] }), 0)).toBe(true)
    expect(inboxSays(toInbox({ signed_in: true, error: 'GitHub did not answer in 40 seconds.', prs: [] }), 0)).toBe(true)
  })

  it('shows a PR until it has a card, on this Mac or any other machine', () => {
    const i = toInbox({ prs: [pr(), pr({ key: 'acme/app#9', number: 9, url: 'https://github.com/acme/app/pull/9', card: 'review-9' }),
      pr({ key: 'acme/app#11', number: 11, url: 'https://github.com/acme/app/pull/11' })] })
    const elsewhere = { kind: 'review', name: 'box:review-11', pr: { url: 'https://github.com/Acme/App/pull/11', number: 11, title: null, state: 'open' } } as unknown as TaskSummary
    expect(waitingTiles(i, [elsewhere]).map((p) => p.key)).toEqual(['acme/app#7'])
    expect(waitingTiles(null, [])).toEqual([])
  })

  it('puts a PR you reviewed by whose turn it is: pushed to since, yours; nothing new, its author\'s', () => {
    const i = toInbox({ prs: [pr(), pr({ key: 'acme/app#29', number: 29, url: 'https://github.com/acme/app/pull/29', why: 'you asked for changes',
      reviewed: 'before_push', new_commits: 2, turn: 'yours' }),
    pr({ key: 'acme/web#40', repo: 'acme/web', number: 40, url: 'https://github.com/acme/web/pull/40', why: 'you approved', reviewed: 'since_push',
      new_commits: 0, turn: 'author' }),
    pr({ key: 'acme/web#41', repo: 'acme/web', number: 41, url: 'https://github.com/acme/web/pull/41', turn: 'author', card: 'review-41' })] })
    expect(i.prs.map((p) => [p.key, p.turn, p.newCommits])).toEqual([['acme/app#7', 'yours', 0], ['acme/app#29', 'yours', 2],
      ['acme/web#40', 'author', 0], ['acme/web#41', 'author', 0]])
    expect(waitingTiles(i, []).map((p) => p.key)).toEqual(['acme/app#7', 'acme/app#29'])
    expect(authorTiles(i, []).map((p) => p.key)).toEqual(['acme/web#40'])
    // Only your turn counts, when an older engine gave no count.
    expect(i.count).toBe(2)
    expect(inboxSays(toInbox({ prs: [] }), authorTiles(i, []).length)).toBe(true)
    // An older engine says neither: yours, nothing new.
    expect(toInbox({ prs: [pr({ new_commits: -3, turn: 'weird' })] }).prs[0]).toMatchObject({ turn: 'yours', newCommits: 0 })
    expect([newCommitsLabel(1), newCommitsLabel(2)]).toEqual(['1 new commit since your review', '2 new commits since your review'])
  })

  it('names each organization whose single sign-on hides its PRs, once, for the board\'s banner', () => {
    const link = 'https://github.com/orgs/Acme/sso?authorization_request=A1'
    const i = toInbox({ errors: [{ org: 'Acme', error: 'x', fix: null, url: link, sso: true },
      { org: 'Acme', error: 'y', fix: null, url: link, sso: true }, { org: null, error: 'An organization uses single sign-on.', fix: null, url: null, sso: true },
      { org: 'acme', error: 'gh needs read:org.', fix: 'gh auth refresh', url: null, sso: false },
      // An older engine: the sign-on link and no command.
      { org: 'globex', error: 'globex uses single sign-on.', fix: null, url: 'https://github.com/orgs/globex/sso' }], prs: [] })
    expect(ssoOrgs(i)).toEqual([{ org: 'Acme', url: link }, { org: 'globex', url: 'https://github.com/orgs/globex/sso' }])
    expect(ssoOrgs(null)).toEqual([])
    expect(ssoBannerWords(['Acme'])).toBe('Acme hides its pull requests from Flow until you allow it.')
    expect(ssoBannerWords(['Acme', 'globex'])).toBe('Acme and globex hide their pull requests from Flow until you allow it.')
    expect(ssoBannerWords(['a', 'b', 'c'])).toBe('a, b and c hide their pull requests from Flow until you allow it.')
  })
})

describe('the preview', () => {
  it('reads the description, files, areas, checks and reviewers', () => {
    const p = toInboxPreview({ key: 'acme/app#7', repo: 'acme/app', number: 7, title: 'Fix average', body: 'Divides by n.', additions: 40,
      deletions: 5, files_total: 3, files: [{ path: 'src/stats/average.js', additions: 30, deletions: 4 }, { nope: 1 }],
      areas: [{ area: 'src/stats/', files: 2, changed: 37 }], checks: [{ name: 'unit', state: 'success', url: null }],
      checks_state: 'success', reviewers: [{ login: 'ana', team: false, state: 'approved' }], conversation: 3, card: null })
    expect(p.files).toEqual([{ path: 'src/stats/average.js', additions: 30, deletions: 4 }])
    expect([p.body, p.filesTotal, p.areas[0].area, p.checks[0].state, p.reviewers[0].login, p.conversation]).toEqual(
      ['Divides by n.', 3, 'src/stats/', 'success', 'ana', 3])
    expect(toInboxPreview({}).body).toBe('')
  })
})

describe('the glance', () => {
  it('reads what a PR changes, and each area underneath, said or not', () => {
    const g = toGlance({ state: 'ready', head: 'abc1234', summary: ['Adds invoices.', '', 3], truncated: true,
      underneath: { database: { changed: true, what: ['new table invoices', 4] }, api: { changed: false, what: [] }, other: { changed: true } } })
    expect(g.summary).toEqual(['Adds invoices.'])
    expect(g.underneath?.database).toEqual({ changed: true, what: ['new table invoices'] })
    expect(g.underneath?.dependencies).toEqual({ changed: false, what: [] })
    expect(Object.keys(g.underneath ?? {})).toEqual(['database', 'api', 'config', 'permissions', 'dependencies'])
    expect([g.state, g.truncated]).toEqual(['ready', true])
    expect(toGlance({ state: 'running' })).toMatchObject({ state: 'running', summary: [], underneath: null })
    expect(toGlance({ state: 'weird' }).state).toBe('failed')
  })

  it('gives a tile its marks once the glance is done, and none before', () => {
    const i = toInbox({ prs: [pr({ head: 'abc1234', underneath: { database: true, api: false } }), pr({ key: 'acme/app#8', number: 8 })] })
    expect(i.prs[0].underneath).toEqual({ database: true, api: false, config: false, permissions: false, dependencies: false })
    expect(i.prs[0].head).toBe('abc1234')
    expect(i.prs[1].underneath).toBeNull()
  })
})

describe('the reviewers', () => {
  it('lists each person once: their latest review, and asked again when they are', () => {
    const rows = reviewerRows([{ login: 'tess', team: false, state: 'requested' }, { login: 'Frontend', team: true, state: 'requested' },
      { login: 'Tess', team: false, state: 'changes_requested' }, { login: 'ana', team: false, state: 'approved' }])
    expect(rows.map((r) => [r.login, r.words])).toEqual([['tess', 'Changes requested, asked again'], ['Frontend', 'Asked'], ['ana', 'Approved']])
    expect(rows[0]).toMatchObject({ review: 'changes_requested', asked: true })
  })
})

describe('words', () => {
  it('says the size, the checks and the route', () => {
    expect(sizeLabel({ files: 1, additions: 2, deletions: 0 })).toBe('1 file · +2 −0')
    expect(sizeLabel({ files: null, additions: null, deletions: null })).toBe('')
    expect(['SUCCESS', 'failure', 'in_progress', 'skipped'].map(checkWord)).toEqual(['passed', 'failed', 'running', 'skipped'])
    expect(checksSummary([{ name: 'a', state: 'success', url: null }, { name: 'b', state: 'failure', url: null }, { name: 'c', state: 'success', url: null }]))
      .toBe('1 failed, 2 passed')
    expect(checksSummary([])).toBe('No checks')
    expect(inboxPath('acme/app#7')).toBe('acme/app/7')
    expect(() => inboxPath('acme/app/7')).toThrow()
  })
})

// The board's inbox is asked by three requests at once (the one that waits for a PR to arrive, the reads while a
// review starts, Refresh): each answer is given to one store, which shows the newest by the engine's own count.
describe('the inbox, whichever request brought it', () => {
  const answer = (rev: number | undefined, over: Record<string, unknown> = {}) =>
    toInbox({ signed_in: true, error: null, fix: null, errors: [], prs: [pr(over)], hidden: 0, count: 1, seq: 4, checked: '2026-12-12T10:01:00Z', ...(rev === undefined ? {} : { rev }) })

  it('never goes back to an earlier answer that a slower request brought last', async () => {
    const { inbox, INBOX } = await import('../../src/renderer/src/resources')
    inbox.clear()
    inbox.seed(INBOX, answer(11, { starting: true }))
    // The read taken after the card was made answers first; the waiting request's answer from before it lands last.
    inbox.seed(INBOX, answer(13, { card: 'review-fix-average' }))
    inbox.seed(INBOX, answer(12, { starting: true }))
    expect(inbox.get(INBOX).value?.prs[0]).toMatchObject({ card: 'review-fix-average', starting: false })
    // A newer one shows, and one that says the same keeps the object shown.
    const shown = inbox.get(INBOX).value
    inbox.seed(INBOX, answer(14, { card: 'review-fix-average' }))
    expect(inbox.get(INBOX).value).toBe(shown)
    inbox.clear()
  })

  it('shows the answers of an engine that does not count them as they arrive', async () => {
    const { inbox, INBOX } = await import('../../src/renderer/src/resources')
    inbox.clear()
    inbox.seed(INBOX, answer(undefined, { card: 'review-fix-average' }))
    inbox.seed(INBOX, answer(undefined, { starting: true }))
    expect(inbox.get(INBOX).value?.prs[0].starting).toBe(true)
    inbox.clear()
  })
})
