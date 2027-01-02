#!/usr/bin/env node
// `node scripts/build-link.mjs [--mac | --linux | --all] [--check]`: builds, from link/ in this repository, the two
// programs Flow ships beside the app for reaching a machine from anywhere, into build/link/ (git-ignored):
//
//   mac-arm64/flow-link  mac-arm64/Flow   what electron-builder.yml puts in each Mac app's Contents/Resources/link.
//   mac-x64/flow-link    mac-x64/Flow     Flow is link/sign/flow-sign.swift: Touch ID's prompt shows the file's name.
//   mac-arm64/flow-select  mac-x64/flow-select   link/select/flow-select.swift: reads the text highlighted in the app in
//                 front, for asking Flow from anywhere (src/main/overlay.ts). Not part of remote access; it ships here.
//   linux-x64/flow-link  linux-arm64/flow-link   the same for the Linux packages' resources/link; static (musl).
//   release/flow-link-linux-x86_64  release/flow-link-linux-aarch64   those two files again, as the release's assets:
//                 a remote server downloads its one from the GitHub release and checks its SHA-256.
//   assets.json   what the app reads to do that: flow-link's version, where this app version's release is downloaded
//                 from, each asset's SHA-256, and the relay server's own downloads (copied from link/relay.json).
//   stamp.json    each file's SHA-256 and a hash of what they were built from (everything in link/ but its tests and
//                 cargo's folder, and the release address, which carries the app's version).
//   target/       cargo's folder, apart from link/target, so this never waits on someone's own cargo build. Nothing
//                 in it is packaged; a copy of the repository made for the Linux build can leave it out.
//
// With no flag it builds what this machine can: on a Mac everything (the Linux programs through zig and
// cargo-zigbuild, when they are installed); on Linux the Linux programs. --mac, --linux and --all say which, and
// stop when a tool is missing. assets.json lists the Linux programs' checksums, so it is only written once those
// are built from the same sources: a package needs --all.
//
// The Linux packages are made in a VM with no Rust, from a copy of this repository. There the build is not run
// again: `--linux` finds the programs that came with the copy, checks them against stamp.json and this copy's
// link/, and uses them as they are, so a package and the release it belongs to carry the very same files.
// `--check` is that check alone, on any machine: every file for this platform (or for the flags given) is there,
// can be run, is for the right processor, is the file the stamp recorded, and was built from these sources.
//
// The programs carry no path of the machine that built them (cargo's and this repository's folders are renamed in
// what rustc records), and the Swift helper is never built with its test-only commands.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(app, '..')

/** The release assets' names, by the processor electron-builder names. They carry no version: the release does. */
export const ASSETS = { x64: 'flow-link-linux-x86_64', arm64: 'flow-link-linux-aarch64' }

/** Every program the build makes: its place under build/link, the set it belongs to, and what it must be. */
export const PROGRAMS = [
  { path: 'mac-arm64/flow-link', set: 'mac', format: 'macho', arch: 'arm64' },
  { path: 'mac-arm64/Flow', set: 'mac', format: 'macho', arch: 'arm64' },
  { path: 'mac-arm64/flow-select', set: 'mac', format: 'macho', arch: 'arm64' },
  { path: 'mac-x64/flow-link', set: 'mac', format: 'macho', arch: 'x64' },
  { path: 'mac-x64/Flow', set: 'mac', format: 'macho', arch: 'x64' },
  { path: 'mac-x64/flow-select', set: 'mac', format: 'macho', arch: 'x64' },
  { path: 'linux-x64/flow-link', set: 'linux', format: 'elf', arch: 'x64' },
  { path: 'linux-arm64/flow-link', set: 'linux', format: 'elf', arch: 'arm64' },
  { path: `release/${ASSETS.x64}`, set: 'linux', format: 'elf', arch: 'x64' },
  { path: `release/${ASSETS.arm64}`, set: 'linux', format: 'elf', arch: 'arm64' }
]
const MANIFEST = 'assets.json'
const STAMP = 'stamp.json'
const RUST = { 'mac-arm64': 'aarch64-apple-darwin', 'mac-x64': 'x86_64-apple-darwin', 'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl' }
const SWIFT = { 'mac-arm64': 'arm64-apple-macos11', 'mac-x64': 'x86_64-apple-macos11' }
/** A string only a helper built with -D FLOW_SIGN_TESTING holds (link/sign/flow-sign.swift). */
const TEST_ONLY = '--no-presence'

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** What a program file is, from its header: {format: 'macho' | 'elf', arch: 'arm64' | 'x64' | ..., program, static},
 *  or null for anything else. `program` is whether it is something to run (not a library or an object file);
 *  `static` is whether it runs with nothing from the system (an ELF file that names no loader). */
export function describeBinary(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (b.length < 20) return null
  const magic = b.readUInt32LE(0)
  if (magic === 0xfeedfacf) {
    const cpu = b.readUInt32LE(4)
    const arch = cpu === 0x0100000c ? 'arm64' : cpu === 0x01000007 ? 'x64' : `cpu 0x${cpu.toString(16)}`
    return { format: 'macho', arch, program: b.readUInt32LE(12) === 2, static: false }
  }
  // One file for several processors: never what a single-architecture package wants.
  if (b.readUInt32BE(0) === 0xcafebabe || b.readUInt32BE(0) === 0xcafebabf) return { format: 'macho', arch: 'universal', program: true, static: false }
  if (b.readUInt32BE(0) !== 0x7f454c46) return null
  if (b[4] !== 2 || b[5] !== 1 || b.length < 64) return { format: 'elf', arch: b[4] === 1 ? '32-bit' : 'big-endian', program: false, static: false }
  const type = b.readUInt16LE(16)
  const machine = b.readUInt16LE(18)
  const arch = machine === 183 ? 'arm64' : machine === 62 ? 'x64' : `machine ${machine}`
  // Its program headers: one of type 3 (PT_INTERP) names the system's loader, which a static program has none of.
  const at = Number(b.readBigUInt64LE(32))
  const each = b.readUInt16LE(54)
  const count = b.readUInt16LE(56)
  let loader = false
  for (let i = 0; i < count; i++) {
    const p = at + i * each
    if (p + 4 > b.length) return { format: 'elf', arch, program: false, static: false }
    if (b.readUInt32LE(p) === 3) loader = true
  }
  return { format: 'elf', arch, program: type === 2 || type === 3, static: !loader }
}

/** flow-link's version: `version` in the [package] part of link/Cargo.toml. */
export function linkVersion(cargoToml) {
  const pkg = /^\[package\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(cargoToml)?.[1] ?? ''
  const version = /^version\s*=\s*"([^"]+)"/m.exec(pkg)?.[1]
  if (!version) throw new Error('link/Cargo.toml names no version in its [package] part.')
  return version
}

/** The GitHub repository releases go to: `publish` in electron-builder.yml. Null when it names none. */
export function publishRepo(builderYml) {
  const at = builderYml.search(/^publish:/m)
  const publish = at < 0 ? '' : builderYml.slice(at)
  const owner = /^\s+owner:\s*(\S+)/m.exec(publish)?.[1]
  const name = /^\s+repo:\s*(\S+)/m.exec(publish)?.[1]
  return owner && name ? { owner, name } : null
}

/** Where a release's files are downloaded from. */
export const releaseBase = (repoSlug, appVersion) => `https://github.com/${repoSlug}/releases/download/v${appVersion}`

/** assets.json: what the app needs to put flow-link (and the relay server) on a remote machine. `checksums` is the
 *  SHA-256 of each Linux program by processor ({x64, arm64}); `relay` is link/relay.json, as it is. */
export function manifest({ version, base, checksums, relay }) {
  const hex = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
  if (!hex(checksums?.x64) || !hex(checksums?.arm64)) throw new Error('assets.json needs the SHA-256 of both Linux programs.')
  if (typeof relay?.version !== 'string' || !relay.version) throw new Error('link/relay.json names no version.')
  for (const cpu of ['x86_64', 'aarch64']) {
    if (!/^https:\/\/\S+$/.test(relay[cpu]?.url ?? '') || !hex(relay[cpu]?.sha256)) throw new Error(`link/relay.json has no https url and SHA-256 for ${cpu}.`)
  }
  return { version, base, files: { [ASSETS.x64]: { sha256: checksums.x64 }, [ASSETS.arm64]: { sha256: checksums.arm64 } }, relay }
}

/** assets.json as it is written: the bytes the app, the release and the checks all compare. */
export const manifestText = (m) => JSON.stringify(m, null, 2) + '\n'

/** The files flow-link and the helper are built from, under `link`: all of it but cargo's folder, the tests and what
 *  Finder leaves behind. Sorted, with forward slashes. */
export function sourceFiles(link) {
  const walk = (dir, rel) => readdirSync(dir).sort().flatMap((n) => {
    if (n === '.DS_Store' || (!rel && (n === 'target' || n === 'tests'))) return []
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p, `${rel}${n}/`) : [`${rel}${n}`]
  })
  return existsSync(link) ? walk(link, '') : []
}

/** One hash of everything the build depends on: each source file's name and bytes, and the release address. */
export function sourcesHash(link, base) {
  const h = createHash('sha256')
  for (const f of sourceFiles(link)) h.update(f).update('\0').update(readFileSync(join(link, f))).update('\0')
  return h.update(base).digest('hex')
}

/** The files a set needs under build/link. */
export const expected = (sets) => [...PROGRAMS.filter((p) => sets.includes(p.set)).map((p) => p.path), MANIFEST]

/** stamp.json for what is in `out` now: every known file there, with its SHA-256 and size. */
export function stamp({ out, sources, builtOn }) {
  const files = {}
  for (const path of [...PROGRAMS.map((p) => p.path), MANIFEST]) {
    if (!existsSync(join(out, path))) continue
    const bytes = readFileSync(join(out, path))
    files[path] = { sha256: sha256(bytes), size: bytes.length }
  }
  return { sources, built_on: builtOn, files }
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** What is wrong with the build in `out` for these sets ('mac', 'linux'), one sentence each; nothing when every
 *  file is there, can be run, is for its processor, is what the stamp recorded and was built from `link` as it is
 *  now, for the release at `base`. */
export function check({ out, link, base, sets }) {
  const record = readJson(join(out, STAMP))
  if (!record?.files || typeof record.sources !== 'string') return [`build/link has no ${STAMP}: the programs were not built here, or not copied whole.`]
  if (record.sources !== sourcesHash(link, base)) return ['build/link was built from other sources: link/ or the app\'s version changed since.']
  const problems = []
  const read = (path) => {
    const p = join(out, path)
    if (!existsSync(p)) return void problems.push(`build/link/${path} is missing.`)
    const bytes = readFileSync(p)
    if (!record.files[path]) return void problems.push(`build/link/${path} is not in ${STAMP}: it was not built with the rest.`)
    if (record.files[path].sha256 !== sha256(bytes)) return void problems.push(`build/link/${path} is not the file that was built: its SHA-256 differs from ${STAMP}.`)
    return bytes
  }
  const sums = {}
  for (const p of PROGRAMS.filter((p) => sets.includes(p.set))) {
    const bytes = read(p.path)
    if (!bytes) continue
    sums[p.path] = sha256(bytes)
    const is = describeBinary(bytes)
    const want = `${p.format === 'macho' ? 'a Mac' : 'a Linux'} program for ${p.arch}`
    if (!is || is.format !== p.format || !is.program) problems.push(`build/link/${p.path} is not ${want}.`)
    else if (is.arch !== p.arch) problems.push(`build/link/${p.path} is for ${is.arch}, not ${p.arch}.`)
    else if (p.format === 'elf' && !is.static) problems.push(`build/link/${p.path} is not static: it needs the system's own libraries.`)
    if (!(statSync(join(out, p.path)).mode & 0o100)) problems.push(`build/link/${p.path} is not marked as a program (chmod +x).`)
    if (p.path.endsWith('/Flow') && bytes.includes(TEST_ONLY)) problems.push(`build/link/${p.path} was built with its test-only commands (FLOW_SIGN_TESTING).`)
  }
  const text = read(MANIFEST)?.toString('utf8')
  if (text !== undefined) {
    const has = readJson(join(out, MANIFEST))
    let want = null
    try {
      want = manifestText(manifest({ version: linkVersion(readFileSync(join(link, 'Cargo.toml'), 'utf8')), base, relay: readJson(join(link, 'relay.json')),
        checksums: { x64: has?.files?.[ASSETS.x64]?.sha256, arm64: has?.files?.[ASSETS.arm64]?.sha256 } }))
    } catch { /* said below */ }
    if (text !== want) problems.push(`build/link/${MANIFEST} is not what this checkout's link/ and the app's version give.`)
    else if (sets.includes('linux')) {
      for (const arch of ['x64', 'arm64']) {
        const asset = sums[`release/${ASSETS[arch]}`]
        if (!asset) continue
        if (asset !== has.files[ASSETS[arch]].sha256) problems.push(`build/link/${MANIFEST} lists another SHA-256 for ${ASSETS[arch]} than the file has.`)
        if (sums[`linux-${arch}/flow-link`] && sums[`linux-${arch}/flow-link`] !== asset) problems.push(`build/link/linux-${arch}/flow-link and release/${ASSETS[arch]} are not the same file.`)
      }
    }
  }
  return problems
}

/** What this checkout's release is: flow-link's version, the app's, the repository it is published to, and the
 *  address its files are downloaded from. */
export function release(appDir = app) {
  const appVersion = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8')).version
  const to = publishRepo(readFileSync(join(appDir, 'electron-builder.yml'), 'utf8'))
  if (!to) throw new Error("electron-builder.yml's publish names no GitHub owner and repo.")
  const slug = `${to.owner}/${to.name}`
  return { appVersion, repo: slug, base: releaseBase(slug, appVersion), version: linkVersion(readFileSync(join(appDir, '..', 'link', 'Cargo.toml'), 'utf8')) }
}

/** The first version number in what `flow-link --version` prints ("flow-link 0.1.0"), or null. */
export const versionIn = (printed) => /(?:^|\s)v?(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)/.exec(printed ?? '')?.[1] ?? null

// From here on: the build itself.

const say = (line) => console.log(`build-link: ${line}`)
const fail = (why) => {
  console.error(`build-link: ${why}`)
  process.exit(1)
}
const size = (bytes) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`)
const listed = (out, paths) => {
  const width = Math.max(...paths.map((p) => p.length))
  for (const p of paths) console.log(`  ${p.padEnd(width)}  ${size(statSync(join(out, p)).size)}`)
}

function main(argv) {
  const out = join(app, 'build', 'link')
  const link = join(repo, 'link')
  const unknown = argv.filter((a) => !['--mac', '--linux', '--all', '--check'].includes(a))
  if (unknown.length) fail(`unknown ${unknown.join(' ')}. Usage: node scripts/build-link.mjs [--mac | --linux | --all] [--check]`)
  const host = process.platform === 'darwin' ? 'mac' : process.platform === 'linux' ? 'linux' : null
  if (!host) fail('builds on macOS and Linux only.')
  const asked = argv.includes('--all') ? ['mac', 'linux'] : ['mac', 'linux'].filter((s) => argv.includes(`--${s}`))
  let about
  try {
    about = release()
    if (!existsSync(join(link, 'sign', 'flow-sign.swift'))) throw new Error('link/sign/flow-sign.swift is not there.')
    if (!existsSync(join(link, 'select', 'flow-select.swift'))) throw new Error('link/select/flow-select.swift is not there.')
    manifest({ version: about.version, base: about.base, checksums: { x64: '0'.repeat(64), arm64: '0'.repeat(64) }, relay: readJson(join(link, 'relay.json')) })
  } catch (e) {
    fail(e.message)
  }
  const { base, version } = about
  const where = (sets) => (sets.length === 2 ? 'the Mac and Linux packages' : sets[0] === 'mac' ? 'the Mac packages' : 'the Linux packages')
  const rebuild = host === 'mac'
    ? 'Run `node scripts/build-link.mjs --all` in app/ (it needs Rust, zig, cargo-zigbuild and Swift; app/README.md, "Package it").'
    : 'Run `node scripts/build-link.mjs --all` in app/ on the Mac the release is made on, then copy app/build/link here with the rest of the repository (app/README.md, "Package it").'

  if (argv.includes('--check')) {
    const sets = asked.length ? asked : [host]
    const problems = check({ out, link, base, sets })
    if (problems.length) fail(`${problems.join('\n  ')}\n  ${rebuild}`)
    say(`flow-link ${version} in build/link is complete for ${where(sets)}, and built from this checkout's link/.`)
    return
  }

  if (host === 'linux') {
    if (asked.includes('mac')) fail('the Mac programs are built on a Mac. Here: node scripts/build-link.mjs --linux')
    // What came with this copy of the repository is used as it is: the release's assets are those very files.
    const problems = check({ out, link, base, sets: ['linux'] })
    if (!problems.length) {
      say(`flow-link ${version}: using the programs in build/link as they were built (on ${readJson(join(out, STAMP)).built_on}).`)
      return listed(out, expected(['linux']))
    }
    if (!tools().cargo) fail(`${problems.join('\n  ')}\n  This machine has no Rust to build them with. ${rebuild}`)
  }

  const has = tools()
  if (!has.cargo) fail('Rust is not installed: cargo is neither on PATH nor in ~/.cargo/bin. Install it from https://rustup.rs.')
  const cross = has.zig && has.zigbuild
  const needs = 'zig and cargo-zigbuild (brew install zig; cargo install --locked cargo-zigbuild)'
  if (host === 'mac' && asked.includes('linux') && !cross) fail(`the Linux programs are built with ${needs}.`)
  if (host === 'mac' && !has.swiftc) fail('swiftc is not installed (xcode-select --install): it builds the Mac helpers.')
  const sets = asked.length ? asked : host === 'mac' ? ['mac', ...(cross ? ['linux'] : [])] : ['linux']
  if (!asked.length && host === 'mac' && !cross) say(`not building the Linux programs: that takes ${needs}.`)
  const dirs = Object.keys(RUST).filter((d) => sets.includes(d.split('-')[0]))
  if (has.targets) {
    const missing = dirs.map((d) => RUST[d]).filter((t) => !has.targets.includes(t))
    if (missing.length) fail(`Rust cannot build for ${missing.join(' and ')} yet. Run: rustup target add ${missing.join(' ')}`)
  }

  alone(join(out, 'target'))
  const started = Date.now()
  const sources = sourcesHash(link, base)
  // Files from other sources never stay beside new ones: one stamp describes them all.
  const before = readJson(join(out, STAMP))
  const fresh = before?.sources === sources
  if (!fresh) for (const old of ['mac-arm64', 'mac-x64', 'linux-x64', 'linux-arm64', 'release', MANIFEST, STAMP]) rmSync(join(out, old), { recursive: true, force: true })
  /** A file that is already the same stays as it is (a build that changes nothing touches nothing, so another
   *  process reading build/link meanwhile sees it whole); otherwise a new file, never one written over: macOS ends
   *  a program whose file changed under its signature. */
  const place = (from, path) => {
    const to = join(out, path)
    if (!existsSync(to) || !readFileSync(to).equals(readFileSync(from))) {
      mkdirSync(dirname(to), { recursive: true })
      rmSync(to, { force: true })
      copyFileSync(from, to)
    }
    chmodSync(to, 0o755)
  }
  const write = (path, text) => {
    const to = join(out, path)
    if (existsSync(to) && readFileSync(to, 'utf8') === text) return
    writeFileSync(`${to}.new`, text)
    renameSync(`${to}.new`, to)
  }
  const asBuilt = (path) => fresh && existsSync(join(out, path)) && before.files?.[path]?.sha256 === sha256(readFileSync(join(out, path)))

  say(`flow-link ${version} for ${where(sets)}${existsSync(join(out, 'target', RUST[dirs[0]])) ? '' : ' (the first build takes a few minutes)'}`)
  // Nothing of this machine in the programs: rustc records source paths (in panic messages), so cargo's folder and
  // this repository get fixed names.
  const cargoHome = process.env.CARGO_HOME || join(homedir(), '.cargo')
  const flags = [process.env.RUSTFLAGS, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${repo}=/flow`].filter(Boolean).join(' ')
  const env = { ...process.env, PATH: has.path, CARGO_TARGET_DIR: join(out, 'target'), RUSTFLAGS: flags, MACOSX_DEPLOYMENT_TARGET: '11.0' }
  for (const dir of dirs) {
    const triple = RUST[dir]
    const zig = dir.startsWith('linux') && cross
    // cargo decides by itself whether anything needs compiling again. Run in link/, as someone working on it runs
    // it, so the same toolchain and cargo settings apply.
    const built = spawnSync('cargo', [zig ? 'zigbuild' : 'build', '--quiet', '--release', '--locked', '--target', triple], { cwd: link, stdio: 'inherit', env })
    if (built.status !== 0) fail(`cargo could not build flow-link for ${triple}; what it said is above.${dir.startsWith('linux') && !cross ? ` Building for another processor takes ${needs}.` : ''}`)
    place(join(out, 'target', triple, 'release', 'flow-link'), `${dir}/flow-link`)
    if (dir.startsWith('linux')) place(join(out, dir, 'flow-link'), `release/${ASSETS[dir.slice('linux-'.length)]}`)
    // swiftc does not: the helper is compiled again only when its source (part of the stamp) or the file changed.
    if (SWIFT[dir] && !asBuilt(`${dir}/Flow`)) swift(SWIFT[dir], join(link, 'sign', 'flow-sign.swift'), (file) => place(file, `${dir}/Flow`))
    if (SWIFT[dir] && !asBuilt(`${dir}/flow-select`)) swift(SWIFT[dir], join(link, 'select', 'flow-select.swift'), (file) => place(file, `${dir}/flow-select`))
  }

  // A stamp only for sources that stood still: what was compiled is then what the hash is of.
  if (sourcesHash(link, base) !== sources) {
    rmSync(join(out, STAMP), { force: true })
    fail('link/ changed while this ran, so nothing is stamped. Run it again.')
  }
  // assets.json names the Linux programs' checksums, so it exists only beside them.
  const checksums = Object.fromEntries(['x64', 'arm64'].map((a) => [a, existsSync(join(out, 'release', ASSETS[a])) ? sha256(readFileSync(join(out, 'release', ASSETS[a]))) : null]))
  const whole = Boolean(checksums.x64 && checksums.arm64)
  if (whole) write(MANIFEST, manifestText(manifest({ version, base, checksums, relay: readJson(join(link, 'relay.json')) })))
  else rmSync(join(out, MANIFEST), { force: true })
  write(STAMP, JSON.stringify(stamp({ out, sources, builtOn: `${process.platform}-${process.arch}` }), null, 2) + '\n')

  listed(out, expected(sets).filter((p) => existsSync(join(out, p))))
  if (!whole) return say(`${MANIFEST} is not written: it lists the Linux programs' checksums. Run with --all before packaging.`)
  // And what was built must be what a package wants: for its processor, static, without test-only commands.
  const problems = check({ out, link, base, sets })
  if (problems.length) fail(problems.join('\n  '))
  say(`built in ${Math.round((Date.now() - started) / 1000)} s`)
}

/** One build at a time in this folder (several agents, or two test runs, may ask at once): the next one waits, and
 *  then finds the work done. The lock names the process, so one left by a build that was ended is taken over. */
function alone(dir) {
  const lock = join(dir, '.build-link.lock')
  mkdirSync(dir, { recursive: true })
  const running = (pid) => {
    try {
      return pid > 0 && (process.kill(pid, 0), true)
    } catch (e) {
      return e.code === 'EPERM'
    }
  }
  for (let told = false; ; ) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' })
      break
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
    const other = Number(readJson(lock))
    if (!running(other)) rmSync(lock, { force: true })
    else {
      if (!told) say(`waiting for another build of it to finish (process ${other})`)
      told = true
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
    }
  }
  process.on('exit', () => rmSync(lock, { force: true }))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1))
}

/** Which build tools this machine has, and the PATH to run them with (cargo's own folder added: a shell started
 *  by npm or an app often lacks it). `targets` is what rustup has installed, or null without rustup. */
function tools() {
  const cargoBin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin')
  const path = [process.env.PATH, existsSync(cargoBin) ? cargoBin : null].filter(Boolean).join(delimiter)
  const runs = (cmd, ...args) => {
    const r = spawnSync(cmd, args, { env: { ...process.env, PATH: path }, encoding: 'utf8' })
    return r.status === 0 ? r.stdout : null
  }
  const targets = runs('rustup', 'target', 'list', '--installed')
  return { path, cargo: runs('cargo', '--version') !== null, zig: runs('zig', 'version') !== null, zigbuild: runs('cargo', 'zigbuild', '--help') !== null,
    swiftc: runs('swiftc', '--version') !== null, targets: targets === null ? null : targets.split('\n').map((t) => t.trim()).filter(Boolean) }
}

/** Compiles one of the Mac helpers for one processor and hands the file to `keep`. Never with FLOW_SIGN_TESTING. */
function swift(target, source, keep) {
  const scratch = mkdtempSync(join(tmpdir(), 'flow-sign-'))
  try {
    const file = join(scratch, 'Flow')
    const argv = ['-O', '-target', target, source, '-o', file]
    let built = spawnSync('swiftc', argv, { encoding: 'utf8' })
    // Some Command Line Tools installs carry the same module map twice, and every compile stops on it. Only then:
    // the compiler is shown an empty file in place of the stale copy. A healthy toolchain never gets here.
    if (built.status !== 0 && /redefinition of module 'SwiftBridging'/.test(`${built.stderr}${built.stdout}`)) {
      writeFileSync(join(scratch, 'empty.modulemap'), '')
      writeFileSync(join(scratch, 'overlay.yaml'), JSON.stringify({ version: 0, 'case-sensitive': 'false', roots: [{ name: '/Library/Developer/CommandLineTools/usr/include/swift', type: 'directory',
        contents: [{ name: 'module.modulemap', type: 'file', 'external-contents': join(scratch, 'empty.modulemap') }] }] }))
      built = spawnSync('swiftc', ['-vfsoverlay', join(scratch, 'overlay.yaml'), ...argv], { encoding: 'utf8' })
    }
    if (built.status !== 0) fail(`swiftc could not build ${source} for ${target}:\n${`${built.stderr}${built.stdout}`.trim() || built.error}`)
    keep(file)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2))
