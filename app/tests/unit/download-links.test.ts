// scripts/download-links.mjs gives a release its installers under names that never change, so that a link can start
// a download from whatever release is latest. Its pure part, and the rule that keeps the links working: every such
// link in what people read names one of those installers, and the release script uploads the Mac's with the release.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { publishRepo } from '../../scripts/build-link.mjs'
import { DOWNLOADS, downloadProblems, downloadUrl } from '../../scripts/download-links.mjs'

const appDir = join(import.meta.dirname, '..', '..')
const root = join(appDir, '..')

/** A release's files as GitHub lists them: every installer of 1.2.3, and the copies named. */
function release(copies: Record<string, { size?: number; digest?: string }> = {}) {
  const installers = DOWNLOADS.map((d, i) => ({ name: d.installer('1.2.3'), size: 1000 + i, digest: `sha256:${'a'.repeat(63)}${i}` }))
  const named = Object.entries(copies).map(([name, over]) => {
    const of = installers[DOWNLOADS.findIndex((d) => d.name === name)]
    return { name, size: over.size ?? of.size, digest: 'digest' in over ? over.digest : of.digest }
  })
  return [...installers, { name: 'latest-mac.yml', size: 700, digest: 'sha256:f' }, ...named]
}
const all = Object.fromEntries(DOWNLOADS.map((d) => [d.name, {}]))

describe('the installers under names that never change', () => {
  it('names one for each Mac and one AppImage for each Linux processor, each a copy of that version\'s installer', () => {
    expect(DOWNLOADS.map((d) => [d.name, d.installer('1.2.3'), d.os])).toEqual([
      ['Flow-mac-apple-silicon.dmg', 'Flow-1.2.3-arm64.dmg', 'mac'],
      ['Flow-mac-intel.dmg', 'Flow-1.2.3-x64.dmg', 'mac'],
      ['Flow-linux-x86_64.AppImage', 'Flow-1.2.3-x86_64.AppImage', 'linux'],
      ['Flow-linux-arm64.AppImage', 'Flow-1.2.3-arm64.AppImage', 'linux']
    ])
    // No name carries a version: that is the whole point of them.
    for (const d of DOWNLOADS) expect(d.name).not.toMatch(/\d+\.\d+/)
  })

  it('links to the latest release, whichever that is', () => {
    expect(downloadUrl('acme/shop', 'Flow-mac-intel.dmg')).toBe('https://github.com/acme/shop/releases/latest/download/Flow-mac-intel.dmg')
  })

  it('finds nothing wrong with a release that has every copy', () => {
    expect(downloadProblems('1.2.3', release(all))).toEqual([])
  })

  it('says which copies a release lacks', () => {
    const problems = downloadProblems('1.2.3', release({ 'Flow-mac-apple-silicon.dmg': {}, 'Flow-mac-intel.dmg': {} }))
    expect(problems.map((p) => [p.name, p.kind])).toEqual([['Flow-linux-x86_64.AppImage', 'missing'], ['Flow-linux-arm64.AppImage', 'missing']])
  })

  it('says when a copy is not its installer, by size or by SHA-256', () => {
    const bySize = downloadProblems('1.2.3', release({ ...all, 'Flow-mac-intel.dmg': { size: 5 } }))
    expect(bySize.map((p) => [p.name, p.kind])).toEqual([['Flow-mac-intel.dmg', 'differs']])
    const byDigest = downloadProblems('1.2.3', release({ ...all, 'Flow-linux-arm64.AppImage': { digest: 'sha256:other' } }))
    expect(byDigest.map((p) => [p.name, p.kind])).toEqual([['Flow-linux-arm64.AppImage', 'differs']])
    // A release listed without digests is still compared by size.
    expect(downloadProblems('1.2.3', release({ ...all, 'Flow-mac-intel.dmg': { digest: undefined } }))).toEqual([])
  })

  it('says when the installer itself is not there yet, as before the Linux packages are added', () => {
    const macOnly = release(all).filter((a) => !a.name.endsWith('.AppImage'))
    const problems = downloadProblems('1.2.3', macOnly)
    expect(problems.map((p) => [p.name, p.kind])).toEqual([['Flow-linux-x86_64.AppImage', 'absent'], ['Flow-linux-arm64.AppImage', 'absent']])
    expect(problems[0].why).toContain('Flow-1.2.3-x86_64.AppImage')
  })
})

describe('the download links people are given', () => {
  const published = publishRepo(readFileSync(join(appDir, 'electron-builder.yml'), 'utf8'))!
  const repo = `${published.owner}/${published.name}`
  const pages = ['README.md', 'app/README.md', 'docs/how-it-works.md'].map((p) => ({ p, text: readFileSync(join(root, p), 'utf8') }))
  const linked = pages.flatMap(({ p, text }) => [...text.matchAll(/https:\/\/github\.com\/([^/\s)"]+\/[^/\s)"]+)\/releases\/latest\/download\/([^\s)"<]+)/g)].map((m) => ({ p, repo: m[1], name: m[2] })))

  it('only ever name an installer every release carries', () => {
    const names = new Set(DOWNLOADS.map((d) => d.name))
    expect(linked.filter((l) => l.repo !== repo || !names.has(l.name))).toEqual([])
  })

  it('offer every one of them in the README, the two most people need first', () => {
    const readme = pages[0].text
    for (const d of DOWNLOADS) expect(readme).toContain(downloadUrl(repo, d.name))
    expect(readme).toContain(`<a href="${downloadUrl(repo, 'Flow-mac-apple-silicon.dmg')}">Download for Mac</a>`)
    expect(readme).toContain(`<a href="${downloadUrl(repo, 'Flow-linux-x86_64.AppImage')}">Download for Linux</a>`)
  })

  it('are on the release before it is published, for the Mac: the release script uploads them with it', () => {
    const script = readFileSync(join(appDir, 'scripts', 'release.mjs'), 'utf8')
    expect(script).toMatch(/DOWNLOADS\.filter\(\(d\) => d\.os === 'mac'\)/)
    expect(script).toMatch(/const paths = \[[^\]]*\.\.\.downloads\]/)
  })
})
