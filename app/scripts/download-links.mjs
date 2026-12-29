#!/usr/bin/env node
// `node scripts/download-links.mjs [--check] [--tag v1.2.3] [--from <folder>]`: gives a release the installers
// people download by hand under names that never change, so a link starts the download without a visit to the
// release's page:
//   https://github.com/<owner>/<repo>/releases/latest/download/Flow-mac-apple-silicon.dmg
// GitHub answers releases/latest/download/<name> only for a name the latest release has, and an installer's own name
// carries its version (the updater asks for it by that name, so it stays). Each name in DOWNLOADS is a second copy
// of one installer, byte for byte. The README's download links are these names and no others
// (tests/unit/download-links.test.ts).
//
// scripts/release.mjs uploads the Mac's two with the release, before it is published. The Linux packages reach the
// release afterwards, so this runs once they are there: it adds every copy that is missing or is not its installer,
// then checks all of them, a copy's SHA-256 against its installer's as GitHub reports both. --check only checks.
// --from names a folder that already holds the installers, to save downloading them again. It exits 1 while any link
// would fail. The tag is `v<version>` of package.json unless --tag names another.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { publishRepo, sha256 } from './build-link.mjs'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** The installers with a name that never changes: the name, the installer it copies, and the system it is for. */
export const DOWNLOADS = [
  { name: 'Flow-mac-apple-silicon.dmg', installer: (version) => `Flow-${version}-arm64.dmg`, os: 'mac' },
  { name: 'Flow-mac-intel.dmg', installer: (version) => `Flow-${version}-x64.dmg`, os: 'mac' },
  { name: 'Flow-linux-x86_64.AppImage', installer: (version) => `Flow-${version}-x86_64.AppImage`, os: 'linux' },
  { name: 'Flow-linux-arm64.AppImage', installer: (version) => `Flow-${version}-arm64.AppImage`, os: 'linux' }
]

/** The link that downloads one of DOWNLOADS from whatever the latest release is. */
export const downloadUrl = (repoSlug, name) => `https://github.com/${repoSlug}/releases/latest/download/${name}`

/**
 * What stops a release's download links from working, one line each; none when they all do. `assets` is what the
 * release holds: {name, size, digest}, the digest as GitHub gives it ("sha256:…") or absent.
 *   absent   the installer itself is not on the release (yet), so there is nothing to copy;
 *   missing  the installer is there and its copy is not;
 *   differs  the copy is not the installer: another size or another SHA-256.
 */
export function downloadProblems(version, assets) {
  const byName = new Map(assets.map((a) => [a.name, a]))
  const problems = []
  for (const d of DOWNLOADS) {
    const installer = byName.get(d.installer(version))
    const copy = byName.get(d.name)
    if (!installer) problems.push({ ...d, kind: 'absent', why: `${d.installer(version)} is not on the release, so ${d.name} cannot be made from it` })
    else if (!copy) problems.push({ ...d, kind: 'missing', why: `${d.name} is not on the release` })
    else if (copy.size !== installer.size || (copy.digest && installer.digest && copy.digest !== installer.digest))
      problems.push({ ...d, kind: 'differs', why: `${d.name} is not ${d.installer(version)} (another size or SHA-256)` })
  }
  return problems
}

function main(args) {
  const say = (line) => console.log(`download-links: ${line}`)
  const fail = (why) => {
    console.error(`download-links: ${why}`)
    process.exit(1)
  }
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
  const checkOnly = args.includes('--check')
  const from = value('--from')
  const tag = value('--tag') ?? `v${JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version}`
  const version = tag.replace(/^v/, '')
  const published = publishRepo(readFileSync(join(app, 'electron-builder.yml'), 'utf8'))
  if (!published) fail("electron-builder.yml's publish names no GitHub owner and repo.")
  const repo = `${published.owner}/${published.name}`

  const assetsNow = () => {
    const r = spawnSync('gh', ['release', 'view', tag, '--repo', repo, '--json', 'assets'], { cwd: app, encoding: 'utf8' })
    if (r.status !== 0) fail(`could not read ${tag} on ${repo}: ${(r.stderr ?? '').trim().split('\n')[0] || r.error}`)
    return JSON.parse(r.stdout).assets
  }

  let assets = assetsNow()
  let problems = downloadProblems(version, assets)
  if (!checkOnly) {
    const scratch = mkdtempSync(join(tmpdir(), 'flow-downloads-'))
    try {
      for (const p of problems.filter((p) => p.kind !== 'absent')) {
        const installer = p.installer(version)
        let source = from && existsSync(join(from, installer)) ? join(from, installer) : null
        if (!source) {
          say(`downloading ${installer}`)
          execFileSync('gh', ['release', 'download', tag, '--repo', repo, '--pattern', installer, '--dir', scratch], { cwd: app, stdio: 'inherit' })
          source = join(scratch, installer)
        }
        // What goes up under the fixed name is the installer on the release, never another build of it.
        const digest = assets.find((a) => a.name === installer)?.digest
        if (digest && digest !== `sha256:${sha256(readFileSync(source))}`) fail(`${source} is not the ${installer} on ${tag} (its SHA-256 differs); nothing was uploaded for it.`)
        const copy = join(scratch, p.name)
        copyFileSync(source, copy)
        say(`uploading ${p.name}, a copy of ${installer}`)
        execFileSync('gh', ['release', 'upload', tag, copy, '--repo', repo, '--clobber'], { cwd: app, stdio: 'inherit' })
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    assets = assetsNow()
    problems = downloadProblems(version, assets)
  }

  for (const d of DOWNLOADS) if (!problems.some((p) => p.name === d.name)) say(`ok  ${d.name} is ${d.installer(version)}`)
  for (const p of problems) console.error(`download-links: ${p.why}`)
  if (problems.length) fail(`${problems.length} of the ${DOWNLOADS.length} download links would fail for ${tag}.`)
  say(`every download link works for ${tag}: ${downloadUrl(repo, '<name>')}`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main(process.argv.slice(2))
