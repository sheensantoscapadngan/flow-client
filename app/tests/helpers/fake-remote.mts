// Another machine for the e2e tests of Set up (design.md section 13): a stand-in Ubuntu server that
// tests/helpers/fake-ssh reaches as `host`, from the stand-ins in tests/e2e/remote-standins. Its HOME, PATH and state
// are its own (FAKE_SSH_DIR/env-<host>), so nothing runs in this Mac's HOME. `bare` is a fresh server: no system
// packages, no Flow, sudo with a password; with `login`, it also takes that password to sign in (until a key it knows
// is used), as a new server does. `ready` has everything but what `signedOut` names.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export const standins = join(import.meta.dirname, '..', 'e2e', 'remote-standins')
export const SUDO_PASSWORD = 'hunter2'

export interface FakeRemote {
  home: string
  state: string
}

/** `dir` holds the machines; `sshDir` is FAKE_SSH_DIR. */
export function fakeRemote(dir: string, sshDir: string, host: string, kind: 'bare' | 'ready', signedOut: string[] = [], login = false): FakeRemote {
  const home = join(dir, host)
  const state = join(dir, `${host}-state`)
  rmSync(home, { recursive: true, force: true })
  rmSync(state, { recursive: true, force: true })
  const bin = join(home, '.local', 'bin')
  for (const d of [bin, state, sshDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(state, 'sudo-password'), SUDO_PASSWORD)
  const env = [`HOME=${home}`, `PATH=${join(standins, 'bin')}:${systemPath(dir)}`, `FLOW_SETUP_STATE=${state}`,
    `FLOW_SETUP_LATER=${join(standins, 'later')}`, `FLOW_SETUP_BIN=${bin}`, 'GIT_CONFIG_NOSYSTEM=1']
  writeFileSync(join(sshDir, `env-${host}`), env.join('\n'))
  rmSync(join(sshDir, `password-${host}`), { force: true })
  if (login) writeFileSync(join(sshDir, `password-${host}`), SUDO_PASSWORD)
  if (kind === 'ready') {
    writeFileSync(join(state, 'packages'), '')
    writeFileSync(join(state, 'docker.running'), '')
    for (const t of ['gh', 'claude', 'codex', 'docker', 'npx']) cpSync(join(standins, 'later', t), join(bin, t))
    for (const t of ['gh', 'claude', 'codex']) if (!signedOut.includes(t)) writeFileSync(join(state, `signin.${t}`), '')
    cpSync(join(standins, 'engine'), join(home, 'flow'), { recursive: true })
    execFileSync('/bin/sh', [join(home, 'flow', 'install.sh')], { env: { HOME: home, PATH: '/usr/bin:/bin' } })
    mkdirSync(join(home, '.config', 'flow'), { recursive: true })
    writeFileSync(join(home, '.config', 'flow', 'config.json'), '{}\n')
    writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
  }
  return { home, state }
}

/** Tools the stand-ins play (remote-standins/later), and Node's, which a Linux host may have in its own /usr/bin. */
const PLAYED = new Set(['claude', 'codex', 'agy', 'gemini', 'gh', 'docker', 'node', 'npm', 'npx'])

/** The machine's system folders: a Mac's /usr/bin has none of the tools the stand-ins play, so it is used as it is. A
 * Linux host's may (a CI runner has gh, Node and Docker there), so the machine gets a folder of links to the rest of
 * it instead, made once in `dir`. */
export function systemPath(dir: string): string {
  if (process.platform === 'darwin') return '/usr/bin:/bin:/usr/sbin:/sbin'
  const sys = join(dir, 'system-bin')
  if (!existsSync(sys)) {
    mkdirSync(sys, { recursive: true })
    for (const from of ['/usr/bin', '/bin'])
      for (const name of existsSync(from) ? readdirSync(from) : [])
        if (!PLAYED.has(name) && !existsSync(join(sys, name))) symlinkSync(join(from, name), join(sys, name))
  }
  return `${sys}:/usr/sbin:/sbin`
}
