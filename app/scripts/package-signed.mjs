#!/usr/bin/env node
// `npm run package:signed [-- --arm64|--x64] [-- --no-notarize]`: a Flow.app another Mac opens like any downloaded
// app. Built as `npm run package` builds it, then signed with this Mac's "Developer ID Application" certificate under
// the hardened runtime (build/entitlements.mac.plist), notarized by Apple and stapled, so Gatekeeper lets it open
// offline too; each app is then zipped to release/Flow-<commit>-<arch>.zip for copying.
// `--release` is what scripts/release.mjs runs: both arches as the update zips (with their blockmaps and
// latest-mac.yml) and a disk image each, and no commit-named copies.
//
// The notary login is the person's own, never in this repository: either a notarytool keychain profile
// (`xcrun notarytool store-credentials flow-notary …` once; APPLE_KEYCHAIN_PROFILE picks another name), or
// electron-builder's other variables (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER, or APPLE_ID,
// APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID). --no-notarize signs only: fine on a Mac that has the certificate,
// stopped by Gatekeeper the first time anywhere else.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeBinary } from './build-link.mjs'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const notarize = !args.includes('--no-notarize')
const forRelease = args.includes('--release')
const arches = forRelease ? [] : ['--arm64', '--x64'].filter((a) => args.includes(a))

const run = (cmd, argv, env = process.env) => execFileSync(cmd, argv, { cwd: app, stdio: 'inherit', env })
const out = (cmd, argv) => execFileSync(cmd, argv, { cwd: app, encoding: 'utf8' })
const fail = (why) => {
  console.error(`package:signed: ${why}`)
  process.exit(1)
}

if (!/"Developer ID Application: /.test(out('security', ['find-identity', '-v', '-p', 'codesigning'])))
  fail('this Mac has no "Developer ID Application" certificate in its keychain (Xcode → Settings → Accounts → Manage Certificates).')

const env = { ...process.env }
delete env.CSC_IDENTITY_AUTO_DISCOVERY
const login = env.APPLE_KEYCHAIN_PROFILE || env.APPLE_API_KEY || env.APPLE_ID
if (notarize && !login) env.APPLE_KEYCHAIN_PROFILE = 'flow-notary'

// flow-link and the Touch ID helper, for both Macs, with the Linux programs assets.json lists (scripts/build-link.mjs).
run('node', ['scripts/build-link.mjs', '--all'])
run('npx', ['electron-vite', 'build'])
run('node', ['scripts/bundle-engine.mjs', '--committed'])
// The config's target names both arches, which a bare --arm64 does not narrow: a plain `dir` target takes it.
const targets = forRelease ? ['zip', 'dmg'] : []
const only = forRelease ? ['--arm64', '--x64'] : arches.length ? ['-c.mac.target=dir', ...arches] : []
run('npx', ['electron-builder', '--mac', ...targets, '--config', 'electron-builder.yml', '--publish', 'never', ...only,
  ...(notarize ? [] : ['-c.mac.notarize=false'])], env)

/** What `codesign -dv --verbose=4` says about a file's signature, as {Authority, TeamIdentifier, flags, Timestamp}. */
function signature(file) {
  const said = spawnSync('codesign', ['-dv', '--verbose=4', file], { encoding: 'utf8' }).stderr ?? ''
  const field = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(said)?.[1] ?? ''
  return { Authority: field('Authority'), TeamIdentifier: field('TeamIdentifier'), Timestamp: field('Timestamp'), flags: / flags=(\S+)/.exec(said)?.[1] ?? '' }
}

/** A program inside the app that is run by itself (Contents/Resources/link) must stand as the app does wherever
 *  it is copied: for this app's processor, and signed with the same Developer ID under the hardened runtime, with a
 *  timestamp. An unsigned or ad-hoc one is refused by Apple's notary, and by Gatekeeper on another Mac. */
function signedAsTheApp(appPath, rel, arch) {
  const file = join(appPath, rel)
  if (!existsSync(file)) fail(`${rel} is not in the ${arch} app.`)
  const is = describeBinary(readFileSync(file))
  if (is?.format !== 'macho' || is.arch !== arch) fail(`${rel} in the ${arch} app is ${is ? `for ${is.arch}` : 'not a program'}.`)
  if (!(statSync(file).mode & 0o100)) fail(`${rel} in the ${arch} app is not marked as a program.`)
  run('codesign', ['--verify', '--strict', file])
  const [own, apps] = [signature(file), signature(appPath)]
  if (!own.Authority.startsWith('Developer ID Application: ') || !own.TeamIdentifier || own.TeamIdentifier !== apps.TeamIdentifier)
    fail(`${rel} in the ${arch} app is not signed with the app's Developer ID (${own.Authority || 'no authority'}).`)
  if (!/\bruntime\b/.test(own.flags)) fail(`${rel} in the ${arch} app is signed without the hardened runtime (flags ${own.flags || 'none'}).`)
  if (!own.Timestamp) fail(`${rel} in the ${arch} app is signed without a timestamp.`)
}

const commit = out('git', ['rev-parse', '--short', 'HEAD']).trim()
const built = [['arm64', 'release/mac-arm64/Flow.app'], ['x64', 'release/mac/Flow.app']]
  .filter(([arch]) => !arches.length || arches.includes(`--${arch}`))
for (const [arch, rel] of built) {
  const path = join(app, rel)
  if (!existsSync(path)) fail(`${rel} was not built.`)
  run('codesign', ['--verify', '--deep', '--strict', path])
  for (const name of ['flow-link', 'Flow', 'flow-select']) signedAsTheApp(path, join('Contents', 'Resources', 'link', name), arch)
  if (notarize) {
    run('xcrun', ['stapler', 'validate', path])
    run('spctl', ['--assess', '--type', 'execute', '--verbose', path])
  }
  if (forRelease) continue
  const zip = join(app, 'release', `Flow-${commit}-${arch}${notarize ? '' : '-signed-only'}.zip`)
  run('ditto', ['-c', '-k', '--keepParent', path, zip])
  console.log(`package:signed: ${zip}`)
}
