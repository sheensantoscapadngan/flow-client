// scripts/build-link.mjs builds flow-link and the Touch ID helper that every package carries, and
// scripts/check-packed.mjs stops a package without them. Their pure parts: reading a program's processor from its
// header, assets.json's shape, and the check that what is in build/link was built from link/ as it is now.
import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ASSETS, PROGRAMS, check, describeBinary, expected, linkVersion, manifest, manifestText, publishRepo, releaseBase, sha256, sourceFiles,
  sourcesHash, stamp, versionIn } from '../../scripts/build-link.mjs'
import { packedProblems } from '../../scripts/check-packed.mjs'

const appDir = join(import.meta.dirname, '..', '..')

/** The start of a Mac program for one processor. */
function macho(arch: 'arm64' | 'x64', rest = ''): Buffer {
  const b = Buffer.alloc(32)
  b.writeUInt32LE(0xfeedfacf, 0)
  b.writeUInt32LE(arch === 'arm64' ? 0x0100000c : 0x01000007, 4)
  b.writeUInt32LE(2, 12)
  return Buffer.concat([b, Buffer.from(rest)])
}

/** A Linux program's header with one program header: a loader's name (as a dynamic program has) or plain code. */
function elf(arch: 'arm64' | 'x64', { loader = false, rest = '' } = {}): Buffer {
  const b = Buffer.alloc(64 + 56)
  b.writeUInt32BE(0x7f454c46, 0)
  b[4] = 2
  b[5] = 1
  b.writeUInt16LE(3, 16)
  b.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  b.writeBigUInt64LE(64n, 32)
  b.writeUInt16LE(56, 54)
  b.writeUInt16LE(1, 56)
  b.writeUInt32LE(loader ? 3 : 1, 64)
  return Buffer.concat([b, Buffer.from(rest)])
}

const relay = { version: '9.9.9', x86_64: { url: 'https://example.com/relay-x86_64.tar.gz', sha256: 'a'.repeat(64) }, aarch64: { url: 'https://example.com/relay-aarch64.tar.gz', sha256: 'b'.repeat(64) } }
const base = releaseBase('acme/shop', '1.2.3')

describe('a program\'s processor, read from its header', () => {
  it('tells a Mac program for Apple silicon from one for Intel', () => {
    expect(describeBinary(macho('arm64'))).toEqual({ format: 'macho', arch: 'arm64', program: true, static: false })
    expect(describeBinary(macho('x64'))).toMatchObject({ format: 'macho', arch: 'x64', program: true })
  })

  it('names a file for several processors as universal: never what a one-processor package wants', () => {
    const fat = Buffer.alloc(32)
    fat.writeUInt32BE(0xcafebabe, 0)
    expect(describeBinary(fat)).toMatchObject({ format: 'macho', arch: 'universal' })
  })

  it('tells a Linux program for x86_64 from one for aarch64, and a static one from one that needs a loader', () => {
    expect(describeBinary(elf('x64'))).toEqual({ format: 'elf', arch: 'x64', program: true, static: true })
    expect(describeBinary(elf('arm64'))).toMatchObject({ format: 'elf', arch: 'arm64', static: true })
    expect(describeBinary(elf('x64', { loader: true }))).toMatchObject({ format: 'elf', arch: 'x64', static: false })
  })

  it('says nothing of a file that is not a program, or is cut short', () => {
    expect(describeBinary(Buffer.from('#!/bin/sh\necho flow-link 0.1.0\n'))).toBeNull()
    expect(describeBinary(Buffer.alloc(3))).toBeNull()
    const cut = elf('x64').subarray(0, 64)
    expect(describeBinary(cut)).toMatchObject({ format: 'elf', program: false })
  })
})

describe('assets.json', () => {
  const checksums = { x64: '1'.repeat(64), arm64: '2'.repeat(64) }

  it('has flow-link\'s version, the release\'s download address, each asset\'s SHA-256 and the relay\'s downloads', () => {
    expect(manifest({ version: '0.1.0', base, checksums, relay })).toEqual({
      version: '0.1.0',
      base: 'https://github.com/acme/shop/releases/download/v1.2.3',
      files: { 'flow-link-linux-x86_64': { sha256: '1'.repeat(64) }, 'flow-link-linux-aarch64': { sha256: '2'.repeat(64) } },
      relay
    })
    expect(manifestText(manifest({ version: '0.1.0', base, checksums, relay })).endsWith('}\n')).toBe(true)
  })

  it('is not made without both checksums, or with a relay that has no https download and checksum', () => {
    expect(() => manifest({ version: '0.1.0', base, checksums: { x64: checksums.x64 }, relay })).toThrow(/both Linux programs/)
    expect(() => manifest({ version: '0.1.0', base, checksums: { ...checksums, arm64: 'abc' }, relay })).toThrow(/both Linux programs/)
    expect(() => manifest({ version: '0.1.0', base, checksums, relay: { ...relay, aarch64: { url: 'http://example.com/relay', sha256: 'b'.repeat(64) } } })).toThrow(/aarch64/)
    expect(() => manifest({ version: '0.1.0', base, checksums, relay: { ...relay, version: '' } })).toThrow(/version/)
  })

  it('names the release assets without a version: the release carries it', () => {
    expect(ASSETS).toEqual({ x64: 'flow-link-linux-x86_64', arm64: 'flow-link-linux-aarch64' })
  })
})

describe('what a release is, read from the repository', () => {
  it('reads flow-link\'s version from the [package] part of Cargo.toml only', () => {
    expect(linkVersion('[package]\nname = "flow-link"\nversion = "0.4.2"\n\n[dependencies]\nserde = { version = "1" }\nversion = "9.9.9"\n')).toBe('0.4.2')
    expect(() => linkVersion('[dependencies]\nversion = "1"\n')).toThrow(/version/)
  })

  it('reads the repository from electron-builder.yml\'s publish, which is the app\'s homepage', () => {
    expect(publishRepo('mac:\n  owner: someone\npublish:\n  provider: github\n  owner: acme\n  repo: shop\n')).toEqual({ owner: 'acme', name: 'shop' })
    expect(publishRepo('mac:\n  owner: someone\n')).toBeNull()
    const to = publishRepo(readFileSync(join(appDir, 'electron-builder.yml'), 'utf8'))!
    expect(`https://github.com/${to.owner}/${to.name}`).toBe(JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).homepage)
  })

  it('reads the version flow-link prints', () => {
    expect(versionIn('flow-link 0.1.0\n')).toBe('0.1.0')
    expect(versionIn('0.2.0-rc.1')).toBe('0.2.0-rc.1')
    expect(versionIn('')).toBeNull()
    expect(versionIn(undefined)).toBeNull()
  })
})

describe('the check of what is in build/link', () => {
  const made: string[] = []
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** A link/ folder and a build of it, as build-link leaves them: every program, assets.json and the stamp. */
  function built(change: Record<string, Buffer> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'flow-build-link-'))
    made.push(dir)
    const [link, out] = [join(dir, 'link'), join(dir, 'build')]
    const put = (path: string, bytes: Buffer | string, mode = 0o644) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, bytes)
      chmodSync(path, mode)
    }
    put(join(link, 'Cargo.toml'), '[package]\nname = "flow-link"\nversion = "0.1.0"\n')
    put(join(link, 'Cargo.lock'), 'version = 4\n')
    put(join(link, 'src', 'main.rs'), 'fn main() {}\n')
    put(join(link, 'data', 'words.txt'), 'one\ntwo\n')
    put(join(link, 'sign', 'flow-sign.swift'), 'print("ok")\n')
    put(join(link, 'select', 'flow-select.swift'), 'print("ok")\n')
    put(join(link, 'relay.json'), JSON.stringify(relay))
    for (const p of PROGRAMS) put(join(out, p.path), change[p.path] ?? (p.format === 'macho' ? macho(p.arch, p.path.endsWith('/Flow') ? 'helper' : 'link') : elf(p.arch)), 0o755)
    const checksums = { x64: sha256(readFileSync(join(out, 'release', ASSETS.x64))), arm64: sha256(readFileSync(join(out, 'release', ASSETS.arm64))) }
    put(join(out, 'assets.json'), manifestText(manifest({ version: '0.1.0', base, checksums, relay })))
    const restamp = () => writeFileSync(join(out, 'stamp.json'), JSON.stringify(stamp({ out, sources: sourcesHash(link, base), builtOn: 'darwin-arm64' })))
    restamp()
    return { link, out, put, restamp, problems: (sets: ('mac' | 'linux')[] = ['mac', 'linux']) => check({ out, link, base, sets }) }
  }

  it('passes a whole build, for the Mac packages, the Linux ones or both', () => {
    const b = built()
    expect(b.problems()).toEqual([])
    expect(b.problems(['mac'])).toEqual([])
    expect(b.problems(['linux'])).toEqual([])
    expect(expected(['linux'])).toEqual(['linux-x64/flow-link', 'linux-arm64/flow-link', 'release/flow-link-linux-x86_64', 'release/flow-link-linux-aarch64', 'assets.json'])
    expect(expected(['mac'])).toEqual(['mac-arm64/flow-link', 'mac-arm64/Flow', 'mac-arm64/flow-select', 'mac-x64/flow-link', 'mac-x64/Flow', 'mac-x64/flow-select', 'assets.json'])
  })

  it('fails once a source changed: flow-link\'s code, what it embeds, its dependencies, the helper, the relay, or the app\'s version', () => {
    for (const source of ['src/main.rs', 'data/words.txt', 'Cargo.lock', 'Cargo.toml', 'sign/flow-sign.swift', 'select/flow-select.swift', 'relay.json']) {
      const b = built()
      b.put(join(b.link, source), readFileSync(join(b.link, source), 'utf8') + '\n')
      expect(b.problems(), source).toEqual(['build/link was built from other sources: link/ or the app\'s version changed since.'])
    }
    const b = built()
    b.put(join(b.link, 'src', 'new.rs'), '// new\n')
    expect(b.problems()).toHaveLength(1)
    expect(check({ out: built().out, link: built().link, base: releaseBase('acme/shop', '1.2.4'), sets: ['linux'] })).toEqual(['build/link was built from other sources: link/ or the app\'s version changed since.'])
  })

  it('does not count cargo\'s folder, the tests or what Finder leaves behind as sources', () => {
    const b = built()
    b.put(join(b.link, 'target', 'release', 'flow-link'), 'x')
    b.put(join(b.link, 'tests', 'pipe.rs'), '// a test\n')
    b.put(join(b.link, 'src', '.DS_Store'), 'x')
    expect(sourceFiles(b.link)).toEqual(['Cargo.lock', 'Cargo.toml', 'data/words.txt', 'relay.json', 'select/flow-select.swift', 'sign/flow-sign.swift', 'src/main.rs'])
    expect(b.problems()).toEqual([])
  })

  it('fails without a stamp, and when a file is missing, changed after it was built, or not marked as a program', () => {
    const none = built()
    rmSync(join(none.out, 'stamp.json'))
    expect(none.problems()).toEqual(['build/link has no stamp.json: the programs were not built here, or not copied whole.'])

    const missing = built()
    rmSync(join(missing.out, 'linux-arm64', 'flow-link'))
    expect(missing.problems(['linux'])).toEqual(['build/link/linux-arm64/flow-link is missing.'])
    expect(missing.problems(['mac'])).toEqual([])

    const changed = built()
    changed.put(join(changed.out, 'mac-x64', 'flow-link'), macho('x64', 'another build'), 0o755)
    expect(changed.problems(['mac'])).toEqual(['build/link/mac-x64/flow-link is not the file that was built: its SHA-256 differs from stamp.json.'])

    const plain = built()
    chmodSync(join(plain.out, 'mac-arm64', 'Flow'), 0o644)
    expect(plain.problems(['mac'])).toEqual(['build/link/mac-arm64/Flow is not marked as a program (chmod +x).'])
  })

  it('fails on a program for the other processor, a Linux program that is not static, and a file that is no program', () => {
    expect(built({ 'mac-arm64/flow-link': macho('x64') }).problems(['mac'])).toEqual(['build/link/mac-arm64/flow-link is for x64, not arm64.'])
    expect(built({ 'mac-x64/Flow': elf('x64') }).problems(['mac'])).toEqual(['build/link/mac-x64/Flow is not a Mac program for x64.'])
    expect(built({ 'linux-x64/flow-link': elf('x64', { loader: true }), 'release/flow-link-linux-x86_64': elf('x64', { loader: true }) }).problems(['linux'])).toEqual([
      'build/link/linux-x64/flow-link is not static: it needs the system\'s own libraries.',
      'build/link/release/flow-link-linux-x86_64 is not static: it needs the system\'s own libraries.'
    ])
    expect(built({ 'linux-arm64/flow-link': Buffer.from('#!/bin/sh\n') }).problems(['linux'])[0]).toBe('build/link/linux-arm64/flow-link is not a Linux program for arm64.')
  })

  it('fails on a helper built with its test-only commands', () => {
    expect(built({ 'mac-arm64/Flow': macho('arm64', 'create --no-presence') }).problems(['mac'])).toEqual(['build/link/mac-arm64/Flow was built with its test-only commands (FLOW_SIGN_TESTING).'])
  })

  it('fails when assets.json lists another file than the release asset, or the asset is not the packaged program', () => {
    const other = built()
    other.put(join(other.out, 'release', ASSETS.arm64), elf('arm64', { rest: 'rebuilt' }), 0o755)
    other.restamp()
    expect(other.problems(['linux'])).toEqual([
      'build/link/assets.json lists another SHA-256 for flow-link-linux-aarch64 than the file has.',
      'build/link/linux-arm64/flow-link and release/flow-link-linux-aarch64 are not the same file.'
    ])

    const edited = built()
    const m = JSON.parse(readFileSync(join(edited.out, 'assets.json'), 'utf8'))
    edited.put(join(edited.out, 'assets.json'), manifestText({ ...m, base: releaseBase('acme/shop', '1.2.2') }))
    edited.restamp()
    expect(edited.problems(['mac'])).toEqual(['build/link/assets.json is not what this checkout\'s link/ and the app\'s version give.'])
  })

  it('checks a packed app\'s resources against the build: there, for the package\'s processor, and the very files', () => {
    const b = built()
    const pack = (os: 'mac' | 'linux', arch: 'arm64' | 'x64', from = `${os}-${arch}`) => {
      const resources = join(b.out, '..', `packed-${os}-${arch}-${from}`)
      for (const name of readdirSync(join(b.out, from))) b.put(join(resources, 'link', name), readFileSync(join(b.out, from, name)), 0o755)
      b.put(join(resources, 'link', 'assets.json'), readFileSync(join(b.out, 'assets.json')))
      return resources
    }
    for (const [os, arch] of [['mac', 'arm64'], ['mac', 'x64'], ['linux', 'x64'], ['linux', 'arm64']] as const)
      expect(packedProblems({ resources: pack(os, arch), built: b.out, os, arch }), `${os} ${arch}`).toEqual([])

    // The Intel folder's files in the Apple silicon app.
    expect(packedProblems({ resources: pack('mac', 'arm64', 'mac-x64'), built: b.out, os: 'mac', arch: 'arm64' })).toEqual([
      'link/flow-link in the package is for x64 (macho), not for mac arm64.', 'link/flow-link in the package is not build/link/mac-arm64/flow-link.',
      'link/Flow in the package is for x64 (macho), not for mac arm64.', 'link/Flow in the package is not build/link/mac-arm64/Flow.',
      'link/flow-select in the package is for x64 (macho), not for mac arm64.', 'link/flow-select in the package is not build/link/mac-arm64/flow-select.'
    ])
    // Nothing copied at all (electron-builder only warns), and a program that lost its mode on the way.
    expect(packedProblems({ resources: join(b.out, 'nowhere'), built: b.out, os: 'mac', arch: 'x64' })).toEqual([
      'link/flow-link is not in the package.', 'link/Flow is not in the package.', 'link/flow-select is not in the package.', 'link/assets.json is not in the package.'
    ])
    const plain = pack('linux', 'x64')
    chmodSync(join(plain, 'link', 'flow-link'), 0o644)
    b.put(join(plain, 'link', 'assets.json'), '{}\n')
    expect(packedProblems({ resources: plain, built: b.out, os: 'linux', arch: 'x64' })).toEqual([
      'link/flow-link in the package is not marked as a program.', 'link/assets.json in the package is not build/link/assets.json.'
    ])
  })
})

describe('every way the app is packaged', () => {
  const read = (rel: string) => readFileSync(join(appDir, rel), 'utf8')

  it('takes the programs for the package\'s own system and processor, and is checked after packing', () => {
    const config = read('electron-builder.yml')
    expect(config).toMatch(/^ {2}- from: build\/link\/\$\{os\}-\$\{arch\}\n {4}to: link$/m)
    expect(config).toMatch(/^ {2}- from: build\/link\/assets\.json\n {4}to: link\/assets\.json$/m)
    expect(config).toMatch(/^afterPack: scripts\/check-packed\.mjs$/m)
    // The folders build-link makes are the ones those two macros name.
    expect([...new Set(PROGRAMS.map((p) => p.path.split('/')[0]))].sort()).toEqual(['linux-arm64', 'linux-x64', 'mac-arm64', 'mac-x64', 'release'])
  })

  it('builds them first: each npm script and each script here that runs electron-builder runs build-link before it', () => {
    const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>
    const packaging = Object.entries(scripts).filter(([, cmd]) => /(^|\s)electron-builder\s/.test(cmd))
    expect(packaging.map(([name]) => name).sort()).toEqual(['package', 'package:linux'])
    for (const [name, cmd] of packaging) expect(cmd.indexOf('scripts/build-link.mjs'), name).toBeGreaterThanOrEqual(0)
    for (const [name, cmd] of packaging) expect(cmd.indexOf('scripts/build-link.mjs'), name).toBeLessThan(cmd.search(/(^|\s)electron-builder\s/))
    for (const file of readdirSync(join(appDir, 'scripts')).filter((f) => f.endsWith('.mjs'))) {
      const text = read(`scripts/${file}`)
      const builder = text.indexOf("'electron-builder'")
      if (builder < 0) continue
      expect(text.indexOf("'scripts/build-link.mjs'"), file).toBeGreaterThanOrEqual(0)
      expect(text.indexOf("'scripts/build-link.mjs'"), file).toBeLessThan(builder)
    }
    // Running the app from its sources needs none of this.
    for (const name of ['dev', 'build', 'start', 'test', 'typecheck']) expect(scripts[name]).not.toContain('build-link')
  })
})
