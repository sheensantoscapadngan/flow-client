#!/usr/bin/env node
// `npm run release [-- --dry-run] [-- --no-notarize]`: publishes this commit as Flow's next version, which every
// signed Flow then downloads by itself (design.md section 35). It bumps nothing: the version is package.json's, and
// the release is `v<version>` on the repository electron-builder.yml's `publish` names.
//
// It refuses to run when the working tree has changes, when that version's tag or release already exists, or when
// this commit is not on that repository yet (the release's tag points at it, and linked machines clone Flow from
// there at the app's commit). Then scripts/package-signed.mjs --release builds both arches, signed, notarized and
// stapled, with the update zips, their blockmaps, latest-mac.yml and a disk image each, and this uploads them with
// the person's own `gh` login: a draft release first, published once every file is on it, so no Flow ever sees a
// release without its latest-mac.yml. No token is read, kept or written.
//
// The release also carries flow-link for Linux servers, flow-link-linux-x86_64 and flow-link-linux-aarch64
// (scripts/build-link.mjs): a remote machine downloads its one from this release and checks it against the SHA-256
// in the assets.json inside the app. So nothing is published unless both apps carry the same assets.json, it names
// this release, and the two files uploaded are the ones it lists. Their names carry no version: the release does.
//
// Each disk image also goes up a second time under a name that never changes (scripts/download-links.mjs), which is
// what a download link names: the README's "Download for Mac" starts the download from whatever release is latest.
// The Linux installers get theirs when they are added to the release, by running that script.
//
// --dry-run builds and checks everything and prints what it would publish, and publishes nothing. --no-notarize is
// for dry runs only: a release must be notarized.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ASSETS, release as linkRelease, sha256, versionIn } from './build-link.mjs'
import { DOWNLOADS } from './download-links.mjs'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const notarize = !args.includes('--no-notarize')

const say = (line) => console.log(`release: ${line}`)
const fail = (why) => {
  console.error(`release: ${why}`)
  process.exit(1)
}
const out = (cmd, argv) => execFileSync(cmd, argv, { cwd: app, encoding: 'utf8' }).trim()
/** A read-only `gh` call: {ok, out, err}. */
const gh = (...argv) => {
  const r = spawnSync('gh', argv, { cwd: app, encoding: 'utf8' })
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() || String(r.error ?? '') }
}
const notFound = (r) => /HTTP 404|Not Found|release not found|No commit found/i.test(r.err)

if (!notarize && !dryRun) fail('--no-notarize is for dry runs only: a release must be notarized.')
if (process.env.FLOW_APP_UPDATE_TEST_BUILD) fail('FLOW_APP_UPDATE_TEST_BUILD is set: that makes a build for the local update test, never a release.')

// What and where.
const version = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version
const tag = `v${version}`
const config = readFileSync(join(app, 'electron-builder.yml'), 'utf8')
const publish = config.slice(config.search(/^publish:/m))
const owner = /^\s+owner:\s*(\S+)/m.exec(publish)?.[1]
const name = /^\s+repo:\s*(\S+)/m.exec(publish)?.[1]
if (!owner || !name) fail("electron-builder.yml's publish names no GitHub owner and repo.")
const repo = `${owner}/${name}`
const commit = out('git', ['rev-parse', 'HEAD'])
say(`Flow ${version}, ${tag} on ${repo}, at ${commit.slice(0, 12)}${dryRun ? ' (dry run: nothing is published)' : ''}`)

// Nothing half-done goes out: the app and its engine are built from this commit exactly.
const dirty = out('git', ['status', '--porcelain'])
if (dirty) fail(`the working tree has changes; commit them or set them aside first:\n${dirty}`)

// Nothing private goes out: the deny list and the secret scan over every tracked file (scripts/check-publish.sh).
const publishCheck = spawnSync('sh', [join(app, '..', 'scripts', 'check-publish.sh'), '--all'], { cwd: app, stdio: 'inherit' })
if (publishCheck.status !== 0) fail('scripts/check-publish.sh --all found private words or secrets; nothing was published.')

// GitHub, read only: the tag and release must be new, and the commit already there.
const problems = []
const auth = gh('auth', 'status', '--hostname', 'github.com')
if (!auth.ok) problems.push(`gh is not signed in to github.com (gh auth login): ${auth.err.split('\n')[0]}`)
else {
  const tagThere = gh('api', `repos/${repo}/git/ref/tags/${tag}`)
  if (tagThere.ok) problems.push(`${tag} is already a tag on ${repo}; bump the version in app/package.json first.`)
  else if (!notFound(tagThere)) problems.push(`could not ask ${repo} about ${tag}: ${tagThere.err.split('\n')[0]}`)
  const releaseThere = gh('release', 'view', tag, '--repo', repo, '--json', 'tagName,isDraft')
  if (releaseThere.ok) problems.push(`${repo} already has a release ${tag} (perhaps a draft); bump the version or delete it first.`)
  const commitThere = gh('api', `repos/${repo}/commits/${commit}`, '--jq', '.sha')
  if (!commitThere.ok) problems.push(`${commit.slice(0, 12)} is not on ${repo} yet; push it there first.`)
}
if (problems.length && !dryRun) fail(problems.join('\n'))
for (const p of problems) say(`would stop here: ${p}`)

// Build: signed, notarized and stapled, both arches; the engine records the public repository as its origin.
const files = ['latest-mac.yml', ...['arm64', 'x64'].flatMap((a) => [`Flow-${version}-${a}.zip`, `Flow-${version}-${a}.zip.blockmap`, `Flow-${version}-${a}.dmg`])]
for (const f of files) rmSync(join(app, 'release', f), { force: true })
const env = { ...process.env, FLOW_BUNDLE_ORIGIN: `https://github.com/${repo}.git` }
const built = spawnSync('node', ['scripts/package-signed.mjs', '--release', ...(notarize ? [] : ['--no-notarize'])], { cwd: app, stdio: 'inherit', env })
if (built.status !== 0) fail('the build did not finish; nothing was published.')

// What the updater will read must name this version and both zips.
const missing = files.filter((f) => !existsSync(join(app, 'release', f)))
if (missing.length) fail(`the build left out ${missing.join(', ')}; nothing was published.`)
const feed = readFileSync(join(app, 'release', 'latest-mac.yml'), 'utf8')
if (!new RegExp(`^version: ${version.replace(/\./g, '\\.')}$`, 'm').test(feed)) fail(`latest-mac.yml is not for ${version}.`)
for (const a of ['arm64', 'x64']) if (!feed.includes(`url: Flow-${version}-${a}.zip`)) fail(`latest-mac.yml does not list the ${a} zip.`)
const bundled = JSON.parse(readFileSync(join(app, 'build', 'engine', '.bundled'), 'utf8'))
if (bundled.commit !== commit) fail(`the engine in the app is ${bundled.commit}, not ${commit}.`)

// flow-link: the build is whole and from this commit's link/ (every file there, for its processor, as stamped).
const linkDir = join(app, 'build', 'link')
const linkAssets = [ASSETS.x64, ASSETS.arm64].map((f) => join(linkDir, 'release', f))
if (spawnSync('node', ['scripts/build-link.mjs', '--check', '--all'], { cwd: app, stdio: 'inherit' }).status !== 0) fail('the flow-link build is not whole; nothing was published.')
// Both apps carry the same assets.json, in the folder that was signed and in the zip that is uploaded.
const manifestBytes = readFileSync(join(linkDir, 'assets.json'))
const manifestIn = 'Contents/Resources/link/assets.json'
for (const [a, dir] of [['arm64', 'mac-arm64'], ['x64', 'mac']]) {
  const inApp = join(app, 'release', dir, 'Flow.app', manifestIn)
  if (!existsSync(inApp) || !readFileSync(inApp).equals(manifestBytes)) fail(`the ${a} app's link/assets.json is not build/link/assets.json; nothing was published.`)
  const inZip = spawnSync('unzip', ['-p', join(app, 'release', `Flow-${version}-${a}.zip`), `Flow.app/${manifestIn}`])
  if (inZip.status !== 0 || !inZip.stdout.equals(manifestBytes)) fail(`the ${a} zip's link/assets.json is not build/link/assets.json; nothing was published.`)
}
// It names this release, so what a remote machine downloads is what is uploaded here.
const manifest = JSON.parse(manifestBytes.toString('utf8'))
if (manifest.version !== linkRelease().version) fail(`assets.json is for flow-link ${manifest.version}, not link/Cargo.toml's ${linkRelease().version}; nothing was published.`)
if (manifest.base !== `https://github.com/${repo}/releases/download/${tag}`) fail(`assets.json downloads from ${manifest.base}, which is not ${tag} on ${repo}; nothing was published.`)
for (const p of linkAssets) {
  const f = basename(p)
  if (!existsSync(p)) fail(`the build left out ${f}; nothing was published.`)
  if (sha256(readFileSync(p)) !== manifest.files?.[f]?.sha256) fail(`${f} is not the file assets.json lists (its SHA-256 differs); nothing was published.`)
}
// And the flow-link in this Mac's app runs as signed, and is that version.
const hostLink = join(app, 'release', process.arch === 'arm64' ? 'mac-arm64' : 'mac', 'Flow.app', 'Contents', 'Resources', 'link', 'flow-link')
const printed = spawnSync(hostLink, ['--version'], { encoding: 'utf8', timeout: 30_000 })
if (printed.status !== 0 || versionIn(printed.stdout) !== manifest.version)
  fail(`flow-link in the app says "${(printed.stdout || printed.stderr || String(printed.error ?? '')).trim()}" for --version, not ${manifest.version}; nothing was published.`)

// The disk images once more, under the names the download links use: a copy of what was just built and checked.
const downloads = DOWNLOADS.filter((d) => d.os === 'mac').map((d) => {
  const copy = join(app, 'release', d.name)
  copyFileSync(join(app, 'release', d.installer(version)), copy)
  return copy
})

const paths = [...files.map((f) => join(app, 'release', f)), ...linkAssets, ...downloads]
const mb = (p) => `${(statSync(p).size / 1e6).toFixed(1)} MB`
const create = ['release', 'create', tag, '--repo', repo, '--target', commit, '--title', `Flow ${version}`, '--generate-notes', '--draft', ...paths]
const publishIt = ['release', 'edit', tag, '--repo', repo, '--draft=false', '--latest']

if (dryRun) {
  say(`dry run: built and checked; it would publish ${tag} on ${repo} with:`)
  for (const p of paths) console.log(`  ${p}  ${mb(p)}`)
  say('by running:')
  console.log(`  gh ${create.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`)
  console.log(`  gh ${publishIt.join(' ')}`)
  if (!notarize) say('this dry run was not notarized; a release is.')
  process.exit(problems.length ? 1 : 0)
}

say(`uploading ${paths.length} files to a draft release ${tag}`)
execFileSync('gh', create, { cwd: app, stdio: 'inherit' })
execFileSync('gh', publishIt, { cwd: app, stdio: 'inherit' })
say(`published ${tag}: https://github.com/${repo}/releases/tag/${tag}`)
