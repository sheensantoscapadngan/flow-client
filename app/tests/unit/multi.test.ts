import { describe, expect, it } from 'vitest'
import { toAppState } from '../../src/shared/browser'
import { appSlot, appsOf, duplicateAt, finishedAcross, multiSummary, paneTabs, parsePr, relatedProblems, relatedProgress, relatedUrls, repoFields, seamOpensWhere, seamReason, seamSide, seamsOf, spansRepos, tileRepos, toAppTabs, toCardRepos, toSeams, type RepoEntry } from '../../src/shared/multi'
import { toEvidence } from '../../src/shared/record'
import type { Repo } from '../../src/shared/repos'

const repo = (name: string, path: string | null, extra: Partial<Repo> = {}): Repo => ({
  key: `acme/${name}`, name: `acme/${name}`, github: `acme/${name}`, path, cloneTo: path ? null : `/Users/x/src/${name}`,
  defaultBranch: 'main', private: true, ...extra
})

describe('several repositories in one card', () => {
  it('sends one repository exactly as before, and several as repos with a base each', () => {
    const server: RepoEntry = { repo: repo('server', '/Users/x/src/server'), base: 'dev' }
    expect(repoFields([server])).toEqual({ repo: '/Users/x/src/server', base: 'dev' })
    expect(repoFields([{ repo: repo('cli', null), base: null }])).toEqual({ github: 'acme/cli' })
    expect(repoFields([server, { repo: repo('cli', null), base: 'main' }, { repo: null, base: null }])).toEqual({
      repos: [{ repo: '/Users/x/src/server', base: 'dev' }, { github: 'acme/cli', base: 'main' }]
    })
    expect(repoFields([])).toEqual({})
  })

  it('finds a repository listed twice', () => {
    const a = { repo: repo('server', '/s'), base: null }
    expect(duplicateAt([a, { repo: repo('cli', null), base: null }])).toBe(-1)
    expect(duplicateAt([a, { repo: null, base: null }, { repo: repo('Server', null, { key: 'ACME/server' }), base: null }])).toBe(2)
  })

  it('names every worktree, and what it clones first', () => {
    const s = multiSummary([{ repo: repo('server', '/Users/x/src/server'), base: null }, { repo: repo('cli', null), base: null }], 'eng-1-login', '/Users/x')
    expect(s.lead).toBe('Clones acme/cli, then new branch')
    expect(s.worktrees).toEqual(['~/src/server-worktrees/eng-1-login', '~/src/cli-worktrees/eng-1-login'])
    expect(multiSummary([{ repo: repo('server', '/s'), base: null }], 'b').lead).toBe('New branch')
  })

  it("reads status's repos, each with its own PR chip", () => {
    const repos = toCardRepos([
      { name: 'server', repo: 'acme/server', worktree: '/w/server', branch: 'x', base: 'dev', primary: true,
        pr: { url: 'https://github.com/acme/server/pull/41', number: 41, title: 'Server', state: 'open',
          details: { checks: { state: 'failing' }, review_decision: 'approved', conflicts: false } } },
      { name: 'cli', repo: 'acme/cli', worktree: '/w/cli', branch: 'x', base: 'main', primary: false, pr: { url: null } },
      { worktree: '/w/docs/' },
      'nonsense'
    ])
    expect(repos.map((r) => r.name)).toEqual(['server', 'cli', 'docs'])
    expect(repos[0].pr).toMatchObject({ number: 41, ci: 'failing', review: 'approved' })
    expect(repos[1].pr).toBeNull()
    expect(repos[0].primary && !repos[1].primary).toBe(true)
    expect(spansRepos(repos)).toBe(true)
    expect(spansRepos(repos.slice(0, 1))).toBe(false)
    expect(toCardRepos(undefined)).toEqual([])
  })

  it('takes a PR as its link or owner/name#number', () => {
    expect(parsePr('https://github.com/acme/cli/pull/12/files')).toMatchObject({ owner: 'acme', name: 'cli', number: 12 })
    expect(parsePr(' acme/cli#12 ')?.url).toBe('https://github.com/acme/cli/pull/12')
    expect(parsePr('acme/cli')).toBeNull()
    expect(parsePr('https://gitlab.com/acme/cli/pull/1')).toBeNull()
  })

  it("checks New review's related PRs: a PR, from another repository, once each", () => {
    const rows = ['https://github.com/acme/cli/pull/12', '', 'acme/cli', 'acme/app#4', 'acme/CLI#13', 'acme/docs#2']
    expect(relatedProblems(rows, 'acme/app')).toEqual([null, null, "Paste the PR's GitHub link, or owner/name#123.",
      "That's this PR's repository. Add one from another repository.", 'This repository is listed already.', null])
    expect(relatedUrls(rows)).toEqual(['https://github.com/acme/cli/pull/12', 'https://github.com/acme/app/pull/4',
      'https://github.com/acme/CLI/pull/13', 'https://github.com/acme/docs/pull/2'])
  })

  it('says where adding a related PR is, plainly', () => {
    expect(relatedProgress([])).toBe('Looking up the PR…')
    expect(relatedProgress([{ type: 'flow', event: 'clone', repo: 'acme/cli', percent: 40 }])).toBe('Cloning acme/cli · 40%')
    expect(relatedProgress([{ type: 'flow', event: 'step', step: 'checkout' }])).toBe('Checking out the PR…')
  })

  it('gives the browser pane a tab per running app, only when there are two', () => {
    const slot = { state: 'running', apps: [
      { repo: 'server', primary: true, role: 'app', state: 'running', url: 'http://slot1.localhost:9001' },
      { repo: 'web', primary: false, role: 'app', state: 'starting', url: null },
      { repo: 'cli', primary: false, role: 'uses', uses: ['server'], state: 'running' }
    ] }
    expect(toAppTabs(slot).map((a) => [a.repo, a.role, a.ready])).toEqual([['server', 'app', true], ['web', 'app', false], ['cli', 'uses', false]])
    expect(paneTabs(slot).map((a) => a.repo)).toEqual(['server', 'web'])
    expect(paneTabs({ apps: [slot.apps[0], slot.apps[2]] })).toEqual([])
    expect(toAppTabs({ apps: [{ repo: 'cli', role: 'uses', uses: 'server' }] })[0].uses).toEqual(['server'])
    expect(paneTabs(null)).toEqual([])
  })

  it("gives a repository's several web apps a tab each, by the app's name", () => {
    const slot = { state: 'running', apps: [
      { repo: 'shop', primary: true, role: 'app', state: 'running', url: 'http://slot1.localhost:9001', label: 'store' },
      { repo: 'shop/admin', primary: false, role: 'app', state: 'running', url: 'http://admin.slot1.localhost:9001', label: 'admin', of: 'shop' }
    ] }
    expect(paneTabs(slot).map((a) => [a.repo, a.label, a.web])).toEqual([['shop', 'store', true], ['shop/admin', 'admin', true]])
    expect(appSlot(slot, 'shop/admin')).toMatchObject({ url: 'http://admin.slot1.localhost:9001' })
    // A repository's own tab, on a card across repositories, keeps its name and its folder icon.
    expect(toAppTabs({ apps: [{ repo: 'server', role: 'app', state: 'running' }] })[0]).toMatchObject({ label: 'server', web: false })
  })

  it("finds each app's own page for the main process, and keeps it from the renderer", () => {
    const slot = { state: 'running', url: 'http://slot1.localhost:9001', slot: 1, stack: 'server', apps: [
      { repo: 'server', primary: true, role: 'app', state: 'running', url: 'http://slot1.localhost:9001', slot: 1, stack: 'server' },
      { repo: 'web', primary: false, role: 'app', state: 'running', url: 'http://slot2.localhost:9102', slot: 2, stack: 'web' }
    ] }
    expect(appSlot(slot, 'web')).toMatchObject({ state: 'running', url: 'http://slot2.localhost:9102', slot: 2, stack: 'web' })
    expect(appSlot(slot, 'docs')).toBeNull()
    expect(appSlot(slot, 'web')).not.toHaveProperty('machine')
    expect(appSlot({ ...slot, machine: 'box' }, 'web')).toMatchObject({ url: 'http://slot2.localhost:9102', machine: 'box' })
    const state = toAppState(slot)
    expect(state.apps?.map((a) => a.repo)).toEqual(['server', 'web'])
    expect(JSON.stringify(state)).not.toContain('localhost')
    expect('apps' in toAppState({ state: 'running', url: 'http://x' })).toBe(false)
  })
})

describe('where the repositories meet', () => {
  const repos = [{ name: 'app', repo: 'acme/app', worktree: '/w/app', primary: true }, { name: 'cli', repo: 'acme/cli', worktree: '/w/cli', primary: false }]
  const seams = [
    { sides: ['api/x.ts:3', 'cli:src/poll.ts:8'], what: 'the token response', ok: true, finding: null, title: null },
    { sides: ['docs/a.md:1', 'cli:src/a.ts:2'], what: 'the flag', ok: false, finding: 'XR-1', title: 'Docs promise xlsx' },
    { sides: [], what: 'no places' },
    'nonsense'
  ]

  it('reads the seam ledger tolerantly, a seam with no places dropped', () => {
    expect(toSeams(seams).map((s) => [s.sides, s.ok, s.finding])).toEqual([[['api/x.ts:3', 'cli:src/poll.ts:8'], true, null], [['docs/a.md:1', 'cli:src/a.ts:2'], false, 'XR-1']])
    expect(toSeams(undefined)).toEqual([])
  })

  it('has seams only on a card across repositories, with its own repository named', () => {
    expect(seamsOf({ repos, seams })).toMatchObject({ own: 'app', seams: [{ ok: true }, { ok: false }] })
    expect(seamsOf({ repos: repos.slice(0, 1), seams }).seams).toEqual([])
    expect(seamsOf(null)).toEqual({ seams: [], own: null })
  })

  it("splits a side into its linked repository, or the card's own", () => {
    expect(seamSide('cli:src/poll.ts:8', ['cli'])).toEqual({ repo: 'cli', at: 'src/poll.ts:8' })
    expect(seamSide('api/x.ts:3', ['cli'])).toEqual({ repo: null, at: 'api/x.ts:3' })
    expect(seamSide('other:src/a.ts:1', ['cli'])).toEqual({ repo: null, at: 'other:src/a.ts:1' })
  })

  it('reads a finished card across repositories as one change, and its tile in one row', () => {
    const at = (name: string, number: number | null, state = 'open') => ({ name, worktree: `/w/${name}`, ...(number ? { pr: { url: `https://github.com/acme/${name}/pull/${number}`, number, title: name, state } } : {}) })
    expect(finishedAcross(toCardRepos([at('core', 42), at('cli', 7)]))).toBe('Finished · 2 PRs open')
    expect(finishedAcross(toCardRepos([at('core', 42, 'merged'), at('cli', 7, 'merged')]))).toBe('Finished · 2 PRs merged')
    expect(finishedAcross(toCardRepos([at('core', 42, 'merged'), at('cli', 7), at('notify', 3)]))).toBe('Finished · 1 of 3 PRs merged')
    expect(finishedAcross(toCardRepos([at('core', 42), at('cli', null)]))).toBe('Finished · PR #42 open')
    expect(finishedAcross(toCardRepos([at('core', null), at('cli', null)]))).toBe('Finished')
    const t = tileRepos(toCardRepos([at('app', null), at('dashboard', 12), at('cli', 5)]))
    expect([t.shown.map((r) => r.name), t.more.map((r) => r.name)]).toEqual([['dashboard', 'cli'], ['app']])
    expect(tileRepos(toCardRepos([at('a', null), at('b', null)])).more).toEqual([])
  })

  it("gives a disagreement's reason in words: no finding key, no placeholder", () => {
    const seam = (title: string | null) => ({ sides: ['a.ts:1'], what: '', ok: false, finding: 'XR-1', title })
    expect(seamReason(seam('The docs promise Excel files; the app refuses anything but CSV.'))).toBe('The docs promise Excel files; the app refuses anything but CSV.')
    expect(seamReason(seam('XR-2: the CLI never retries'))).toBe('the CLI never retries')
    expect(['x', 'XR-1: x', 'tbd', 'n/a', '', null].map((t) => seamReason(seam(t)))).toEqual([null, null, null, null, null, null])
  })

  it('shows where a disagreement is at once only when the review gave no reason for it', () => {
    const seam = (ok: boolean, title: string | null) => ({ sides: ['a.ts:1', 'cli:b.ts:2'], what: 'the flag', ok, finding: ok ? null : 'XR-1', title })
    expect(seamOpensWhere(seam(false, null))).toBe(true)
    expect(seamOpensWhere(seam(false, 'XR-1: x'))).toBe(true)
    expect(seamOpensWhere(seam(false, 'Sign-in codes last minutes on core; cli reads `expires_in` as seconds'))).toBe(false)
    expect(seamOpensWhere(seam(true, null))).toBe(false)
  })

  it('says which apps a test scenario exercised, in its evidence too', () => {
    expect(appsOf(['app', 'cli', 'app', 3, ''])).toEqual(['app', 'cli'])
    expect(appsOf(undefined)).toEqual([])
    expect(toEvidence({ id: 'test:T1', kind: 'test', scenario: 'T1', result: 'holds', apps: ['app', 'dashboard'] })?.apps).toEqual(['app', 'dashboard'])
    expect(toEvidence({ id: 'test:T2', kind: 'test', scenario: 'T2', result: 'holds' })).not.toHaveProperty('apps')
  })
})
