#!/usr/bin/env node
// Copies the flow engine from this repository into a folder the app ships (design.md section 9, step 1):
// `node scripts/bundle-engine.mjs [--committed] [dest]` (default build/engine, which electron-builder puts in
// Contents/Resources/flow). Only what the engine runs on: no tests, no app/. By default it copies the working tree, so
// the live tests run the engine as it is being changed; `--committed` (what `npm run package` uses) copies the
// commit, so a package never carries someone's work in progress. A `.bundled` file records the commit, the app's
// version and, when the copy had uncommitted changes, a hash of what was copied, so the app never mistakes a
// working-tree build for the commit's. It also records the repository's origin (without any credentials in it): the
// copy has no .git, and `flow machine add` clones flow on another machine from there, at the same commit.
// FLOW_BUNDLE_ORIGIN names another repository instead: a release records the public one its tag is on
// (scripts/release.mjs).
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withoutCredentials } from './origin.mjs'

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(app, '..')
const args = process.argv.slice(2)
const committed = args.includes('--committed')
const dest = resolve(args.find((a) => !a.startsWith('--')) || join(app, 'build', 'engine'))
export const ENGINE = ['bin', 'lib', 'skills', 'scripts', 'shared', 'hooks', 'browser', 'install.sh', 'config.defaults.json', 'config.example.json']
const skip = (p) => /(^|\/)(__pycache__|\.DS_Store|tests?)(\/|$)|\.pyc$/.test(p)

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
if (committed) {
  // The commit's own files, through git archive; then the same skips as the copy.
  execFileSync('sh', ['-c', 'git archive --format=tar HEAD -- "$@" | tar -x -C "$0"', dest, ...ENGINE], { cwd: repo })
  for (const f of files(dest)) if (skip(relative(dest, f))) rmSync(f)
  for (const d of dirs(dest)) if (skip(relative(dest, d) + '/')) rmSync(d, { recursive: true, force: true })
} else for (const p of ENGINE) cpSync(join(repo, p), join(dest, p), { recursive: true, filter: (src) => !skip(relative(repo, src)) })

/** The origin's URL, with any user or token taken out of it (an https URL can carry one); null without an origin. */
function originUrl() {
  try {
    return withoutCredentials(git('remote', 'get-url', 'origin')) || null
  } catch {
    return null
  }
}

function dirs(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? [p, ...dirs(p)] : []
  })
}

function files(dir) {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : [p]
  })
}

const commit = git('rev-parse', 'HEAD')
const changed = committed ? '' : git('status', '--porcelain', '--', ...ENGINE)
const bundled = { commit, app_version: JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')).version }
const origin = process.env.FLOW_BUNDLE_ORIGIN ? withoutCredentials(process.env.FLOW_BUNDLE_ORIGIN) : originUrl()
if (origin) bundled.origin = origin
if (changed) {
  const h = createHash('sha256')
  for (const f of files(dest)) h.update(relative(dest, f)).update('\0').update(readFileSync(f)).update('\0')
  bundled.dirty = h.digest('hex').slice(0, 10)
}
writeFileSync(join(dest, '.bundled'), JSON.stringify(bundled, null, 2) + '\n')
console.log(`engine ${commit.slice(0, 7)}${bundled.dirty ? ` (with uncommitted changes, ${bundled.dirty})` : ''} -> ${relative(process.cwd(), dest) || '.'}`)
