// The pickers' rules (shared/picks.ts, design.md section 14 "Shown from what is known"): what is known shows at once,
// grows while GitHub is asked, and only GitHub's whole answer takes anything away.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { baseOf, branchRows, firstRepo, following, keptIn, narrow, rememberBases, searched, settleBranches, settleRepos, steadyRows, toPickedLast, type Store } from '../../src/shared/picks'
import { toBranches, toRepoSearch, type Branches } from '../../src/shared/repos'
import { createResource } from '../../src/shared/resource'

const settle = (prev: Branches | undefined, next: Branches) => settleBranches(prev, next, (b) => b)
const repos = (o: object) => toRepoSearch({ recent: [], local: [], remote: [], ...o })
const web = { full_name: 'acme/web', default_branch: 'trunk', clone_to: '/src/web' }
const app = { full_name: 'acme/app', default_branch: 'main', path: '/src/app' }

/** A window's storage, `room` characters large. */
function storage(room = Infinity): Store & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (k) => all.get(k) ?? null,
    removeItem: (k) => void all.delete(k),
    setItem: (k, v) => {
      const used = [...all].reduce((n, [key, x]) => n + (key === k ? 0 : x.length), 0)
      if (used + v.length > room) throw new Error('QuotaExceededError')
      all.set(k, v)
    }
  }
}

describe('what a list shows while GitHub is asked', () => {
  it('loses nothing until the whole answer is there, which then decides', () => {
    const was: Branches = { default: 'main', branches: ['main', 'old', 'next'] }
    const part = settle(was, toBranches({ default_branch: null, branches: [{ name: 'new' }], refreshing: true, rev: 1, at: null }))
    expect(part.branches).toEqual(['new', 'main', 'old', 'next'])
    expect(settle(part, toBranches({ default_branch: 'main', branches: ['main', 'new', 'next'], refreshing: false, rev: 2, at: 5 })).branches).toEqual(['main', 'new', 'next'])
    // An older engine's answer is GitHub's, whole.
    expect(settle(was, toBranches({ default_branch: 'main', branches: ['main'] })).branches).toEqual(['main'])
  })

  it('keeps the repositories known from GitHub, and takes the checkouts here as they are', () => {
    const was = repos({ local: [app], remote: [web] })
    const next = settleRepos(was, repos({ local: [{ ...web, path: '/src/web' }], refreshing: true, rev: 1, at: null }))
    expect(next.local.map((r) => r.key)).toEqual(['acme/web'])
    expect(next.remote).toEqual([])
    expect(settleRepos(was, repos({ remote: [], refreshing: false, rev: 2, at: 9 })).remote).toEqual([])
  })

  it('filters what is known in the same frame as a letter typed, a link included', () => {
    const known = repos({ recent: [app], local: [app], remote: [web] })
    expect(narrow(known, 'we').remote.map((r) => r.key)).toEqual(['acme/web'])
    expect(narrow(known, 'https://github.com/acme/web/pull/3').remote.map((r) => r.key)).toEqual(['acme/web'])
    expect(narrow(known, 'acme/w').remote.map((r) => r.key)).toEqual(['acme/web'])
    expect(searched(known, undefined, 'app')?.local.map((r) => r.key)).toEqual(['acme/app'])
    expect(searched(known, repos({ remote: [{ full_name: 'acme/webhooks' }] }), 'web')?.remote.map((r) => r.key)).toEqual(['acme/webhooks', 'acme/web'])
  })
})

describe('the base branch', () => {
  const [repo] = repos({ local: [app] }).local
  const list = (o: Partial<Branches> = {}): Branches => ({ default: 'main', branches: ['main', 'next'], ...o })

  it('is there from whatever is known: the one used last, else the default the repository row gives', () => {
    expect(baseOf(repo, null, null, null)).toEqual({ base: 'main', note: null })
    expect(baseOf(repo, null, null, { repo: null, bases: { '/src/app': 'next' } }).base).toBe('next')
    expect(baseOf(repo, null, null, { repo: null, bases: { 'acme/app': 'next' } }).base).toBe('next')
    expect(baseOf({ ...repo, defaultBranch: null }, null, null, null)).toEqual({ base: null, note: null })
  })

  it('says when the branch is gone from GitHub, only once GitHub has said so', () => {
    const last = { repo: null, bases: { '/src/app': 'release' } }
    expect(baseOf(repo, null, list({ refreshing: true }), last)).toEqual({ base: 'release', note: null })
    expect(baseOf(repo, null, list({ error: 'offline' }), last).base).toBe('release')
    const gone = baseOf(repo, null, list(), last)
    expect(gone.base).toBe('main')
    expect(gone.note).toContain('GitHub has no release now')
    // One the person picked stays theirs, and says so.
    expect(baseOf(repo, 'release', list(), null)).toMatchObject({ base: 'release', note: expect.stringContaining('GitHub has no release now') })
    expect(baseOf(repo, 'next', list(), last)).toEqual({ base: 'next', note: null })
  })

  it('can be typed before any list is there', () => {
    expect(branchRows([], 'fix/late')).toEqual({ names: [], typed: 'fix/late' })
    expect(branchRows(['feature-next', 'next'], 'next')).toEqual({ names: ['next', 'feature-next'], typed: null })
    expect(branchRows([], 'a..b').typed).toBeNull()
  })

  it('is remembered for each repository, also from an app that kept only the last', () => {
    expect(toPickedLast({ newCard: { repo: '/src/app', base: 'next' }, repos: ['/src/other'] })).toEqual({ repo: '/src/app', bases: { '/src/app': 'next' } })
    expect(rememberBases({ a: '1', b: '2' }, [{ key: 'a', base: '3' }, { key: 'c', base: undefined }], 2)).toEqual({ b: '2', a: '3' })
    expect(firstRepo(repos({ local: [app], remote: [web] }), { repo: 'acme/web', bases: {} })?.key).toBe('acme/web')
  })
})

describe('an open list', () => {
  const rows = (...keys: string[]) => keys.map((key) => ({ key }))

  it('keeps every row in its place as others come and go', () => {
    const open = steadyRows(null, rows('main', 'a', 'b'), 10, 'mark')
    expect(steadyRows(open, rows('main', 'new', 'b'), 10, 'mark')).toEqual([{ key: 'main' }, { key: 'a', gone: true }, { key: 'b' }, { key: 'new' }])
    expect(steadyRows(open, rows('b', 'main'), 10, 'keep').map((r) => r.key)).toEqual(['main', 'a', 'b'])
    expect(steadyRows(open, rows('b', 'main'), 10, 'go').map((r) => r.key)).toEqual(['main', 'b'])
  })

  it('shows a few of thousands, fast', () => {
    const many = rows(...Array.from({ length: 20_000 }, (_, i) => `team/work-${i}`))
    const at = performance.now()
    const open = steadyRows(null, many, 200, 'mark')
    expect(steadyRows(open, many, 200, 'mark')).toHaveLength(200)
    expect(branchRows(many.map((r) => r.key), 'work-1999').names).toHaveLength(11)
    expect(performance.now() - at).toBeLessThan(200)
  })
})

describe('kept across restarts', () => {
  afterEach(() => vi.useRealTimers())

  it('shows the last value before anything is read, and reads it again', async () => {
    const s = storage()
    const ask = vi.fn(async (): Promise<Branches> => ({ default: 'main', branches: ['main', 'next'], refreshing: false, rev: 7 }))
    const make = () => createResource<Branches>({ load: ask, settle, kept: keptIn<Branches>(() => s, 'branches', 5) })
    const first = make()
    await first.refresh('acme/app')
    const again = make()
    expect(again.get('acme/app').value).toMatchObject({ default: 'main', branches: ['main', 'next'], refreshing: true })
    expect(again.get('acme/app').value).toBe(again.get('acme/app').value)
    expect(again.get('acme/other').value).toBeUndefined()
    again.want('acme/app', { every: null, arg: undefined, fresh: true })
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('keeps the ones used last, and never fails for want of room', () => {
    const s = storage(120)
    const kept = keptIn<{ v: string }>(() => s, 'x', 3)
    for (const k of ['a', 'b', 'c', 'd']) kept.write(k, { v: k.repeat(20) })
    expect(kept.read('d')?.v).toBe('d'.repeat(20))
    expect(kept.read('a')).toBeUndefined()
    kept.write('huge', { v: 'x'.repeat(500) })
    expect(kept.read('huge')).toBeUndefined()
    const broken = keptIn<{ v: string }>(() => { throw new Error('denied') }, 'x', 3)
    broken.write('a', { v: '1' })
    expect(broken.read('a')).toBeUndefined()
  })
})

describe('following a list the engine is asking GitHub for', () => {
  it('asks once for what is known, then once per newer answer, and stops with the last', async () => {
    const asked: (number | undefined)[] = []
    const answers: Branches[] = [
      { default: 'main', branches: ['main'], refreshing: true, partial: true, rev: 1 },
      { default: 'main', branches: ['main', 'a'], refreshing: true, partial: true, rev: 2 },
      { default: 'main', branches: ['main', 'a', 'b'], refreshing: false, rev: 3 }
    ]
    const res = createResource<Branches>({ settle, load: following(async (_k, after) => (asked.push(after), answers[asked.length - 1]), (k) => void res.refresh(k)) })
    await res.refresh('acme/app')
    await vi.waitFor(() => expect(res.get('acme/app').value?.branches).toEqual(['main', 'a', 'b']))
    await new Promise((done) => setTimeout(done, 20))
    expect(asked).toEqual([undefined, 1, 2])
  })
})

describe('one store for every picker', () => {
  it('no view asks for repositories or branches by itself', () => {
    const root = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && f !== 'picks.ts')
    const asks = files.filter((f) => /\.branches\(|flow\(\)\.repos\(/.test(readFileSync(join(root, f), 'utf8')))
    // New review looks once more for the PR's checkout as it starts, before cloning.
    expect(asks).toEqual([join('components', 'NewReview.tsx')])
  })
})
