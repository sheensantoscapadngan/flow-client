import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { folderName, installEngine, linkedFolder, linkedToOldEngine, linkNewSkills, prune, resolveEngine, runningFrom, shouldLink, terminalCheckout } from '../../src/main/engine'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

/** A Mac in a folder: the app's bundle, Application Support's engine folder, and a home. */
function mac() {
  const root = mkdtempSync(join(tmpdir(), 'flow-app-engine-'))
  dirs.push(root)
  const bundle = (commit: string, extra: Record<string, unknown> = {}) => {
    const b = join(root, `bundle-${commit.slice(0, 4)}`)
    mkdirSync(join(b, 'bin'), { recursive: true })
    writeFileSync(join(b, 'bin', 'flow'), `#!/usr/bin/env python3\n# ${commit}\n`, { mode: 0o755 })
    writeFileSync(join(b, 'install.sh'), '#!/bin/sh\n', { mode: 0o755 })
    writeFileSync(join(b, '.bundled'), JSON.stringify({ commit, app_version: '0.1.0', ...extra }))
    return b
  }
  const home = join(root, 'home')
  mkdirSync(join(home, 'bin'), { recursive: true })
  return { root, bundle, base: join(root, 'support', 'engine'), home }
}

describe('the engine the app came with', () => {
  it('is copied to engine/<commit> on first launch, whole, and left alone after', () => {
    const m = mac()
    const r = installEngine(m.bundle(A), m.base, m.home)
    expect(r.root).toBe(join(m.base, A))
    expect(existsSync(join(r.root, 'bin', 'flow'))).toBe(true)
    expect(existsSync(join(r.root, '.bundled'))).toBe(true)
    expect(readdirSync(m.base)).toEqual([A])
    // Second launch: nothing copied again (a file added to the copy survives).
    writeFileSync(join(r.root, 'marker'), '')
    installEngine(m.bundle(A), m.base, m.home)
    expect(existsSync(join(r.root, 'marker'))).toBe(true)
  })

  it('names a working-tree build apart from its commit', () => {
    expect(folderName({ commit: A })).toBe(A)
    expect(folderName({ commit: A, dirty: '56208ed2e4' })).toBe(`${A}-dirty-56208ed2e4`)
  })

  it('removes older copies, but keeps the one ~/bin/flow links to, and a copy in progress', () => {
    const m = mac()
    const old = installEngine(m.bundle(B), m.base, m.home).root
    symlinkSync(join(old, 'bin', 'flow'), join(m.home, 'bin', 'flow'))
    mkdirSync(join(m.base, 'c'.repeat(40)))
    mkdirSync(join(m.base, `.tmp-${A}-999`))
    const stale = join(m.base, `.tmp-${A}-998`)
    mkdirSync(stale)
    const hourAgo = new Date(Date.now() - 2 * 3_600_000)
    utimesSync(stale, hourAgo, hourAgo)
    installEngine(m.bundle(A), m.base, m.home)
    expect(readdirSync(m.base).sort()).toEqual([`.tmp-${A}-999`, A, B].sort())
    expect(linkedFolder(m.base, m.home)).toBe(B)
    expect(linkedToOldEngine(m.base, m.home, A)).toBe(true)
    expect(linkedToOldEngine(m.base, m.home, B)).toBe(false)
  })

  it('links Flow into Terminal by itself when it leads to any other copy, and leaves the person\'s own alone', () => {
    const m = mac()
    const b = installEngine(m.bundle(B), m.base, m.home).root
    const a = installEngine(m.bundle(A), m.base, m.home).root
    const relink = (target: string) => {
      rmSync(join(m.home, 'bin', 'flow'), { force: true })
      symlinkSync(target, join(m.home, 'bin', 'flow'))
    }
    // A new Mac: no ~/bin/flow yet (setup may have stopped before its link step).
    expect(shouldLink(m.home, a)).toBe(true)
    relink(join(a, 'bin', 'flow'))
    expect(shouldLink(m.home, a)).toBe(false)
    // An older copy of the app's engine (an update), and the newer one seen from the older.
    relink(join(b, 'bin', 'flow'))
    expect(shouldLink(m.home, a)).toBe(true)
    // Any other copy that is not a checkout: one Set up sent from another Mac, another app's.
    const sent = join(m.root, 'home', 'flow')
    mkdirSync(join(sent, 'bin'), { recursive: true })
    writeFileSync(join(sent, 'bin', 'flow'), '')
    relink(join(sent, 'bin', 'flow'))
    expect(shouldLink(m.home, a)).toBe(true)
    // A link into a copy that is gone.
    relink(join(m.root, 'gone', 'bin', 'flow'))
    expect(shouldLink(m.home, a)).toBe(true)
    // A git checkout is the person's own (a developer Mac, or Flow from git before the app), and a file is theirs.
    const checkout = join(m.root, 'src', 'flow')
    mkdirSync(join(checkout, 'bin'), { recursive: true })
    mkdirSync(join(checkout, '.git'))
    writeFileSync(join(checkout, 'bin', 'flow'), '')
    relink(join(checkout, 'bin', 'flow'))
    expect(shouldLink(m.home, a)).toBe(false)
    rmSync(join(m.home, 'bin', 'flow'))
    writeFileSync(join(m.home, 'bin', 'flow'), '#!/bin/sh\n')
    expect(shouldLink(m.home, a)).toBe(false)
  })

  it("links again when ~/bin/flow is the app's but a skill is missing or another copy's", () => {
    const m = mac()
    const b = installEngine(m.bundle(B), m.base, m.home).root
    const a = installEngine(m.bundle(A), m.base, m.home).root
    for (const root of [a, b]) mkdirSync(join(root, 'skills', 'acme-review'), { recursive: true })
    symlinkSync(join(a, 'bin', 'flow'), join(m.home, 'bin', 'flow'))
    for (const tool of ['.claude', '.codex']) mkdirSync(join(m.home, tool, 'skills'), { recursive: true })
    expect(shouldLink(m.home, a)).toBe(true)
    symlinkSync(join(a, 'skills', 'acme-review'), join(m.home, '.claude', 'skills', 'acme-review'))
    symlinkSync(join(b, 'skills', 'acme-review'), join(m.home, '.codex', 'skills', 'acme-review'))
    expect(shouldLink(m.home, a)).toBe(true)
    rmSync(join(m.home, '.codex', 'skills', 'acme-review'))
    symlinkSync(join(a, 'skills', 'acme-review'), join(m.home, '.codex', 'skills', 'acme-review'))
    expect(shouldLink(m.home, a)).toBe(false)
    // A skill folder of the person's own (not a link) is theirs: install.sh leaves it, and so does this.
    rmSync(join(m.home, '.codex', 'skills', 'acme-review'))
    mkdirSync(join(m.home, '.codex', 'skills', 'acme-review'))
    expect(shouldLink(m.home, a)).toBe(false)
  })

  it("links the skills a person's own checkout has gained, and changes nothing else", () => {
    const m = mac()
    const engine = installEngine(m.bundle(A), m.base, m.home).root
    const checkout = join(m.root, 'src', 'flow')
    const gain = (name: string) => mkdirSync(join(checkout, 'skills', name), { recursive: true })
    const at = (tool: string, name: string) => join(m.home, tool, 'skills', name)
    const names = (tool: string) => readdirSync(join(m.home, tool, 'skills')).sort()
    for (const name of ['acme-plan', 'acme-review', 'acme-walk']) gain(name)
    mkdirSync(join(checkout, 'bin'))
    mkdirSync(join(checkout, '.git'))
    for (const f of ['bin/flow', 'install.sh']) writeFileSync(join(checkout, f), '')
    symlinkSync(join(checkout, 'bin', 'flow'), join(m.home, 'bin', 'flow'))
    // Never linked there: that is the person's step to take, not upkeep.
    expect(linkNewSkills(m.home, engine)).toEqual([])
    expect(existsSync(join(m.home, '.claude'))).toBe(false)
    for (const tool of ['.claude', '.codex']) mkdirSync(join(m.home, tool, 'skills'), { recursive: true })
    for (const name of ['acme-plan', 'acme-review', 'acme-walk']) symlinkSync(join(checkout, 'skills', name), at('.claude', name))
    // Codex's lead to another copy: linking the new ones alone would leave it half on each.
    const other = join(m.root, 'other', 'skills', 'acme-plan')
    mkdirSync(other, { recursive: true })
    symlinkSync(other, at('.codex', 'acme-plan'))
    for (const name of ['acme-new', 'acme-own', 'acme-theirs']) gain(name)
    // What the person put there under a new skill's name stays: a folder, and a link of their own (even a broken one).
    mkdirSync(at('.claude', 'acme-own'))
    symlinkSync(join(m.root, 'nowhere'), at('.claude', 'acme-theirs'))
    expect(linkNewSkills(m.home, engine)).toEqual([at('.claude', 'acme-new')])
    expect(realpathSync(at('.claude', 'acme-new'))).toBe(realpathSync(join(checkout, 'skills', 'acme-new')))
    expect(lstatSync(at('.claude', 'acme-own')).isSymbolicLink()).toBe(false)
    expect(readlinkSync(at('.claude', 'acme-theirs'))).toBe(join(m.root, 'nowhere'))
    expect(names('.codex')).toEqual(['acme-plan'])
    expect(readlinkSync(join(m.home, 'bin', 'flow'))).toBe(join(checkout, 'bin', 'flow'))
    expect(linkNewSkills(m.home, engine)).toEqual([])
  })

  it("links no skills by itself where ~/bin/flow is not a checkout of Flow's", () => {
    const m = mac()
    const engine = installEngine(m.bundle(A), m.base, m.home).root
    mkdirSync(join(m.home, '.claude', 'skills'), { recursive: true })
    expect(linkNewSkills(m.home, engine)).toEqual([])
    // A repository of their own with a `flow` in it, and skills they link themselves.
    const theirs = join(m.root, 'src', 'tools')
    for (const d of ['bin', '.git', 'skills/acme-a', 'skills/acme-b']) mkdirSync(join(theirs, d), { recursive: true })
    writeFileSync(join(theirs, 'bin', 'flow'), '')
    symlinkSync(join(theirs, 'bin', 'flow'), join(m.home, 'bin', 'flow'))
    symlinkSync(join(theirs, 'skills', 'acme-a'), join(m.home, '.claude', 'skills', 'acme-a'))
    expect(linkNewSkills(m.home, engine)).toEqual([])
    expect(readdirSync(join(m.home, '.claude', 'skills'))).toEqual(['acme-a'])
  })

  it('never takes a half-made copy for a whole one', () => {
    const m = mac()
    // A launch cut short left the folder without bin/flow: the next one copies again.
    mkdirSync(join(m.base, A), { recursive: true })
    installEngine(m.bundle(A), m.base, m.home)
    expect(existsSync(join(m.base, A, 'bin', 'flow'))).toBe(true)
  })

  it('refuses a bundle without .bundled', () => {
    const m = mac()
    const b = m.bundle(A)
    rmSync(join(b, '.bundled'))
    expect(() => installEngine(b, m.base, m.home)).toThrow(/built without Flow/)
  })

  it('prune keeps what it is told to', () => {
    const m = mac()
    for (const n of ['x', 'y', 'z']) mkdirSync(join(m.base, n), { recursive: true })
    expect(prune(m.base, ['y', null]).sort()).toEqual(['x', 'z'])
  })

  it('keeps the copies a running process started from', () => {
    const m = mac()
    const ps = [
      `/usr/bin/python3 ${join(m.base, 'old1')}/bin/flow run add-csv`,
      `python3 ${join(m.base, 'old2', 'bin', 'flow')} home start --json`,
      '/bin/zsh -l',
      `python3 ${m.base}-other/x/bin/flow`
    ].join('\n')
    expect(runningFrom(m.base, ps).sort()).toEqual(['old1', 'old2'])
    expect(runningFrom(m.base, '')).toEqual([])
  })

  it('runs FLOW_APP_ENGINE over the bundle, the bundle when packaged, and nothing in a bare dev build', () => {
    const m = mac()
    const opts = { packaged: false, resourcesPath: join(m.root, 'Resources'), base: m.base, home: m.home }
    expect(resolveEngine({ ...opts, env: { FLOW_APP_ENGINE: '/src/flow', FLOW_APP_BUNDLE: m.bundle(A) } })).toEqual(
      { root: '/src/flow', flow: '/src/flow/bin/flow', origin: 'dev', commit: null })
    expect(resolveEngine({ ...opts, env: {} })).toBeNull()
    mkdirSync(opts.resourcesPath)
    const b = m.bundle(A)
    const packaged = resolveEngine({ ...opts, packaged: true, resourcesPath: m.root, env: { FLOW_APP_BUNDLE: b } })
    expect(packaged).toMatchObject({ root: join(m.base, A), origin: 'bundled', commit: A })
  })

  it("leaves a developer's own checkout on ~/bin/flow alone", () => {
    const m = mac()
    const engine = installEngine(m.bundle(A), m.base, m.home).root
    expect(terminalCheckout(m.home, engine)).toBeNull()
    symlinkSync(join(engine, 'bin', 'flow'), join(m.home, 'bin', 'flow'))
    expect(terminalCheckout(m.home, engine)).toBeNull()
    const checkout = join(m.root, 'src', 'flow')
    mkdirSync(join(checkout, 'bin'), { recursive: true })
    mkdirSync(join(checkout, '.git'))
    writeFileSync(join(checkout, 'bin', 'flow'), '')
    rmSync(join(m.home, 'bin', 'flow'))
    symlinkSync(join(checkout, 'bin', 'flow'), join(m.home, 'bin', 'flow'))
    expect(terminalCheckout(m.home, engine)).toMatch(/src\/flow$/)
  })
})
