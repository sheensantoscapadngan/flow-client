// The stand-in for remote access's program, for a test that runs the app itself (docs/shapes-link.md, "The
// stand-in"): a folder to name in FLOW_APP_LINK, and what a stand-in machine needs in its environment. It has no
// dependency on the app's source, so the unit tests and the end-to-end tests both use it.
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const here = join(import.meta.dirname, 'fake-link')
/** The stand-in program: this computer's side and the machine's. */
export const standInProgram = join(here, 'flow-link')
/** Stand-ins for sudo, curl and sha256sum, for the PATH of a stand-in machine. */
export const standInMachineBin = join(here, 'machine-bin')

export interface StandInAssets {
  version: string
  base: string
  files: Record<string, { sha256: string }>
  relay: { version?: string; x86_64?: { url: string; sha256: string }; aarch64?: { url: string; sha256: string } }
}

/**
 * Makes `folder` one the app takes as FLOW_APP_LINK: the stand-in as `flow-link`, an `assets.json` whose checksums
 * are the stand-in's own (so the pasted line's check passes on a stand-in machine), and, with `signer`, an empty file
 * named `Flow` where the Touch ID helper would be. Returns what was written and the environment for the app.
 */
export function linkStandIn(folder: string, more: { signer?: boolean; assets?: Partial<StandInAssets> } = {}) {
  for (const f of [standInProgram, ...['sudo', 'curl', 'sha256sum'].map((n) => join(standInMachineBin, n))]) chmodSync(f, 0o755)
  mkdirSync(folder, { recursive: true })
  const link = join(folder, 'flow-link')
  copyFileSync(standInProgram, link)
  chmodSync(link, 0o755)
  const sha256 = createHash('sha256').update(readFileSync(standInProgram)).digest('hex')
  const assets: StandInAssets = {
    version: '0.1.0', base: 'https://example.com/acme/flow/releases/download/v1.2.3',
    files: { 'flow-link-linux-x86_64': { sha256 }, 'flow-link-linux-aarch64': { sha256 } },
    relay: { version: '1.7.0', x86_64: { url: 'https://example.com/relay/x86_64.tar.gz', sha256: 'c'.repeat(64) }, aarch64: { url: 'https://example.com/relay/aarch64.tar.gz', sha256: 'd'.repeat(64) } },
    ...more.assets
  }
  writeFileSync(join(folder, 'assets.json'), JSON.stringify(assets))
  const signer = more.signer ? join(folder, 'Flow') : null
  if (signer) writeFileSync(signer, '')
  return {
    folder, link, signer, assets, assetsPath: join(folder, 'assets.json'),
    /** For the app: where its program is, and where a machine's own copy is (the stand-in again). */
    env: { FLOW_APP_LINK: folder, FLOW_APP_LINK_REMOTE: standInProgram }
  }
}

/** The lines of a stand-in machine's environment (tests/helpers/fake-ssh `env-<host>`): its home folder, the
 * stand-ins first in its PATH, and where this computer's side of remote access is (`linkDir`), which is how the
 * stand-in's machine-side commands find it. */
export function standInMachineEnv(home: string, linkDir: string, path = process.env.PATH ?? ''): string {
  return `HOME=${home}\nPATH=${standInMachineBin}:${path}\nFAKE_LINK_DIR=${linkDir}\n`
}
