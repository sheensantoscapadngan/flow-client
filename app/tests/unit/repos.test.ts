import { describe, expect, it } from 'vitest'
import { branchFor, githubName, okBranch, matches, toBranches, toMyTickets, toRepoSearch, whereRepo, worktreeFor } from '../../src/shared/repos'

describe('repositories for New card', () => {
  it('reads owner/name from any GitHub link or owner/name, and nothing else', () => {
    expect(githubName('https://github.com/acme/app')).toBe('acme/app')
    expect(githubName('https://github.com/acme/app/pull/12')).toBe('acme/app')
    expect(githubName('git@github.com:acme/app.git')).toBe('acme/app')
    expect(githubName('acme/app')).toBe('acme/app')
    expect(githubName('make it faster')).toBeNull()
    expect(githubName('https://gitlab.com/acme/app')).toBeNull()
  })

  it("reads the engine's search (lib/flowrepos.py search()) and shows a checkout once", () => {
    const s = toRepoSearch({
      recent: [{ path: '/Users/x/src/app', full_name: 'acme/app', default_branch: 'main', last_used: '2026-12-12' }],
      local: [{ path: '/Users/x/src/app', full_name: 'acme/app', default_branch: 'main' }],
      remote: [
        { full_name: 'acme/app', owner: 'acme', name: 'app', local: '/Users/x/src/app', clone_to: null },
        { full_name: 'acme/web', owner: 'acme', name: 'web', local: null, clone_to: '/Users/x/src/web', private: true, default_branch: 'trunk' }
      ],
      sso_required: [{ org: 'globex', url: 'https://github.com/orgs/globex/sso' }],
      error: null, resolved: null, resolve_error: { reason: 'not_found', message: 'GitHub has no repository a/b' }
    })
    expect(s.recent.map((r) => r.key)).toEqual(['acme/app'])
    expect(s.remote.map((r) => r.key)).toEqual(['acme/web'])
    expect(s.remote[0]).toMatchObject({ path: null, cloneTo: '/Users/x/src/web', defaultBranch: 'trunk', private: true })
    expect(s.sso).toEqual([{ org: 'globex', url: 'https://github.com/orgs/globex/sso' }])
    expect(s.resolveError).toBe('GitHub has no repository a/b')
    expect(whereRepo(s.local[0], '/Users/x')).toBe('~/src/app')
    expect(whereRepo(s.remote[0], '/Users/x')).toBe('Clones to ~/src/web')
    // A checkout without a GitHub remote is known by its folder.
    expect(toRepoSearch({ local: [{ path: '/tmp/thing' }] }).local[0]).toMatchObject({ key: '/tmp/thing', name: 'thing', github: null })
    expect(matches(s.remote[0], 'ac we')).toBe(true)
    expect(matches(s.remote[0], 'api')).toBe(false)
  })

  it('puts the default branch first, whatever shape the branches come in', () => {
    expect(toBranches({ default_branch: 'trunk', branches: [{ name: 'next' }, { name: 'trunk', default: true }] })).toEqual({ default: 'trunk', branches: ['trunk', 'next'] })
    expect(toBranches(['main', 'dev'])).toEqual({ default: 'main', branches: ['main', 'dev'] })
  })

  it('reads your tickets and the first error a source gave', () => {
    const t = toMyTickets({ tickets: [{ source: 'linear', key: 'ENG-1', title: 'T', url: 'https://linear.app/a/issue/ENG-1' }], connected: ['linear'],
      errors: [{ source: 'linear', message: 'Linear did not answer' }] })
    expect(t.tickets.map((x) => x.key)).toEqual(['ENG-1'])
    expect(t.error).toBe('Linear did not answer')
  })

  it('names the branch and its folder as the summary line says them', () => {
    expect(branchFor("Fix the login page's redirect")).toBe('fix-the-login-page-s-redirect')
    expect(branchFor('!!!')).toBe('change')
    expect(okBranch('feature/x')).toBe(true)
    expect(okBranch('a..b')).toBe(false)
    expect(okBranch('x/')).toBe(false)
    const r = toRepoSearch({ remote: [{ full_name: 'acme/web', clone_to: '/Users/x/src/web' }] }).remote[0]
    expect(worktreeFor(r, 'eng-1-x', '/Users/x')).toBe('~/src/web-worktrees/eng-1-x')
  })
})
