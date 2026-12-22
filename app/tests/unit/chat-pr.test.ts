// A repository chat about a pull request (design.md sections 37 and 38): the links a person pastes, what the engine
// answers, what the app says of it, and what a message waits for.
import { describe, expect, it } from 'vitest'
import { liveStatus, toChat } from '../../src/shared/chat'
import { chatLink, chatLinks, chatRepoRequest, linkedBranch, prBuildNote, prLine, repoChipLabel, toChatPr, toNewer, toPullLookup, toRepoChat, type ChatBranches, type ChatPr } from '../../src/shared/chats'
import { reasonLine } from '../../src/shared/reasons'

const pr = (over: Partial<ChatPr> = {}): ChatPr => ({
  number: 42, url: 'https://github.com/acme/shop/pull/42', title: 'Refund an order', state: 'open', head: 'feature/refunds', base: 'main',
  fork: false, headOwner: 'acme', author: 'devon', build: { base: 'feature/refunds', why: 'open' }, ...over
})
const branches = (...names: string[]): ChatBranches => ({ default: 'main', current: null, error: null, branches: names.map((name) => ({ name, at: null, local: false, remote: true })) })

describe('a pasted link', () => {
  it('is a pull request in every form GitHub gives', () => {
    for (const t of ['https://github.com/acme/shop/pull/42', 'https://github.com/acme/shop/pull/42/', 'https://github.com/acme/shop/pull/42/files',
      'https://github.com/acme/shop/pull/42/commits/0a1b2c3', 'https://github.com/acme/shop/pull/42?w=1', 'https://github.com/acme/shop/pull/42/files?w=1#diff-0a1b',
      'https://github.com/acme/shop/pull/42#issuecomment-7', 'http://www.github.com/acme/shop/pull/42', 'github.com/acme/shop/pull/42', 'acme/shop#42', '  acme/shop#42\n'])
      expect(chatLink(t), t).toMatchObject({ repo: 'acme/shop', pr: 42 })
  })
  it('is a branch, its name with its slashes, encoded or not', () => {
    expect(chatLink('https://github.com/acme/shop/tree/main')).toMatchObject({ repo: 'acme/shop', branch: 'main' })
    expect(chatLink('https://github.com/acme/shop/tree/feature/refunds/v2')).toMatchObject({ branch: 'feature/refunds/v2' })
    expect(chatLink('https://github.com/acme/shop/tree/fix%2Fcart-totals?tab=readme')).toMatchObject({ branch: 'fix/cart-totals' })
  })
  it('is nothing else', () => {
    for (const t of ['', 'hello', 'acme/shop', 'https://github.com/acme/shop', 'https://github.com/acme/shop/issues/42', 'https://example.com/acme/shop/pull/42',
      'https://github.com/acme/shop/pull/0', 'https://github.com/acme/shop/tree/--upload', 'see https://github.com/acme/shop/pull/42'])
      expect(chatLink(t), t).toBeNull()
  })
  it('is found inside a sentence, each once', () => {
    expect(chatLinks('Does (https://github.com/acme/shop/pull/42) clash with acme/api#7, or https://github.com/acme/shop/pull/42/files?').map((l) => `${l.repo}#${l.pr}`))
      .toEqual(['acme/shop#42', 'acme/api#7'])
    expect(chatLinks('nothing to read here')).toEqual([])
  })
  it('names the longest branch the repository has, when it goes on into a folder', () => {
    expect(linkedBranch('main/src/cart', branches('main', 'release/2.4'))).toBe('main')
    expect(linkedBranch('release/2.4/src', branches('release', 'release/2.4'))).toBe('release/2.4')
    expect(linkedBranch('feature/new', branches('main'))).toBe('feature/new')
    expect(linkedBranch('mainline', branches('main'))).toBe('mainline')
  })
})

describe('a chat that reads a pull request', () => {
  it('is asked for by its number, never with a branch too', () => {
    expect(chatRepoRequest([{ path: null, github: 'acme/shop', branch: 'main', pr: 42 }, { path: '/src/api', github: 'acme/api', branch: 'dev' }]))
      .toEqual([{ github: 'acme/shop', pr: 42 }, { repo: '/src/api', branch: 'dev' }])
  })
  it('is read as the engine gives it, before and after GitHub has answered', () => {
    const c = toRepoChat({ id: 'rc-1a', repos: [{ name: 'shop', github: 'acme/shop', branch: null, pr: { number: 42, url: pr().url } }] })
    expect(c?.prs).toBe(true)
    expect(c?.repos[0].pr).toMatchObject({ number: 42, title: null, state: null, build: null })
    expect(repoChipLabel(c!.repos[0])).toBe('acme/shop #42')
    // An engine from before says nothing of pull requests.
    expect(toRepoChat({ id: 'rc-1a', repos: [{ name: 'shop', github: 'acme/shop', branch: null }] })?.prs).toBe(false)
    expect(toChatPr({ number: 0, url: 'x' })).toBeNull()
  })
  it('says its branches, its state and its fork', () => {
    expect(prLine(pr())).toBe('feature/refunds into main')
    expect(prLine(pr({ state: 'merged' }))).toBe('feature/refunds into main · Merged')
    expect(prLine(pr({ fork: true, headOwner: 'sam', head: 'totals' }))).toBe('totals into main · from sam’s fork')
  })
  it('says where a change from it starts, and why', () => {
    expect(prBuildNote(pr(), 'feature/refunds')).toBe('This chat read #42, so the change starts from its branch and its pull request goes into it.')
    expect(prBuildNote(pr(), 'main')).toContain('starts from main, without #42’s changes')
    expect(prBuildNote(pr({ build: { base: 'main', why: 'fork' } }), 'main')).toMatch(/comes from a fork.*starts from main, without its changes/)
    expect(prBuildNote(pr({ build: { base: 'main', why: 'merged' } }), 'main')).toBe('#42 is merged, so the change starts from main, which has it.')
    expect(prBuildNote(pr({ build: { base: 'main', why: 'closed' } }), 'main')).toContain('closed without being merged')
  })
  it('says which of its reads have new commits', () => {
    expect(toNewer({ newer: [{ github: 'acme/shop', pr: 42 }, { github: 'acme/api', branch: 'feature/refunds', pr: null }] }).map((n) => n.what))
      .toEqual(['acme/shop #42', 'feature/refunds of acme/api'])
    expect(toNewer(null)).toEqual([])
  })
})

describe('what can go wrong', () => {
  it('is said in plain words, with what to do', () => {
    const say = (why: string) => reasonLine({ code: 'failed.repo_unread', fields: { why, repo: 'acme/shop', pr: 42 } })
    expect(say('no_pr')).toBe('acme/shop has no pull request #42. Check the link.')
    expect(say('no_access')).toMatch(/shows your account no repository acme\/shop.*ask for access/)
    expect(say('signin')).toMatch(/not signed in to GitHub.*Sign in under Settings/)
    expect(say('network')).toMatch(/can’t be reached.*Check your connection/)
    for (const why of ['no_pr', 'no_access', 'signin', 'sso', 'network', 'no_branch', 'other']) expect(say(why), why).not.toMatch(/undefined|null|failed\.|404|_/)
  })
  it('comes with the lookup, never beside a pull request', () => {
    expect(toPullLookup({ pr: null, error: { code: 'failed.repo_unread', fields: { why: 'no_pr', repo: 'acme/shop', pr: 404 } } }).error).toBe('acme/shop has no pull request #404. Check the link.')
    expect(toPullLookup({ pr: { number: 42, url: pr().url }, error: null }).error).toBeNull()
  })
})

describe('a message sent before the code is here', () => {
  const said = { type: 'user_message', text: 'What does it change?' }
  it('says what it waits for, then answers', () => {
    const wait = (...l: object[]) => liveStatus(toChat([said, ...l] as never)[0])
    expect(wait()).toBe('Starting…')
    expect(wait({ type: 'flow', event: 'clone', repo: 'acme/shop', percent: 0 })).toBe('Getting acme/shop onto this computer first…')
    expect(wait({ type: 'flow', event: 'clone', repo: 'acme/shop', percent: 40 })).toBe('Getting acme/shop onto this computer first… 40%')
    expect(wait({ type: 'flow', event: 'read_branch', repo: 'acme/shop', pr: 42 })).toBe('Getting acme/shop #42 first…')
    expect(wait({ type: 'flow', event: 'read_branch', repo: 'acme/shop', branch: 'dev' })).toBe('Getting dev of acme/shop first…')
    expect(wait({ type: 'flow', event: 'read_branch', repo: 'acme/shop', pr: 42 }, { type: 'flow', event: 'turn_start', text: said.text })).toBe('Starting…')
  })
  it('is one turn, not two', () => {
    expect(toChat([said, { type: 'flow', event: 'read_branch', repo: 'acme/shop', pr: 42 }, { type: 'flow', event: 'turn_start', text: said.text }] as never)).toHaveLength(1)
  })
})
