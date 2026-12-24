// Setting up another machine (design.md section 13) with This Mac's checklist: the remote command (and its sudo
// password, which never lands anywhere), the probe read back into facts, the checklist from the shared definition,
// and a whole setup of a bare stand-in Ubuntu server through tests/helpers/fake-ssh. No real host is reached.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, lstatSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setupState, type RemoteFacts, type SetupLine, type SetupProbe } from '@shared/setup'
import type { DoctorItem } from '@shared/types'
import { LoginNeeded, readProbe, remoteCommand, RemoteSetup } from '../../src/main/setup-remote'
import { systemPath } from '../helpers/fake-remote.mts'

const standins = join(import.meta.dirname, '..', 'e2e', 'remote-standins')
const fakeBin = join(import.meta.dirname, '..', 'helpers', 'fake-ssh')
const COMMIT = 'bada55000000000000000000000000000000f10e'

describe('the command sent over SSH', () => {
  it('keeps ~/ as the home folder there, quotes everything else, and exports what it is given', () => {
    const c = remoteCommand(['sh', '~/flow/x y.sh', "it's"], { GH_BROWSER: 'true', GH_PROMPT_DISABLED: '' })
    expect(c.startsWith("sh -c '")).toBe(true)
    const home = mkdtempSync(join(tmpdir(), 'flow-remote-cmd-'))
    try {
      mkdirSync(join(home, 'flow'))
      writeFileSync(join(home, 'flow', 'x y.sh'), 'echo "$1 $GH_BROWSER ${GH_PROMPT_DISABLED-unset}"')
      const out = execFileSync('/bin/sh', ['-c', remoteCommand(['sh', '~/flow/x y.sh', "it's"], { GH_BROWSER: 'true', GH_PROMPT_DISABLED: '' })],
        { env: { HOME: home, PATH: '/usr/bin:/bin', GH_PROMPT_DISABLED: '1' } }).toString()
      expect(out).toBe("it's true unset\n")
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('takes the sudo password on stdin into a file only the askpass helper reads, never the environment, and removes both after', () => {
    const c = remoteCommand(['sh', '-c', 'cat "$SUDO_ASKPASS"; "$SUDO_ASKPASS"; echo "$SUDO_ASKPASS"; d=$(dirname "$SUDO_ASKPASS"); ' +
      'ls -ld "$d" "$d/password" | cut -c1-10; umask; echo ENV; env'], {}, { sudo: true })
    expect(c).not.toContain('s3cr')
    const r = spawnSync('/bin/sh', ['-c', `umask 022; ${c}`], { input: "s3cr'et $x\n", env: { HOME: tmpdir(), PATH: '/usr/bin:/bin' } })
    const out = r.stdout.toString()
    const [script1, script2, password, helper, folderMode, fileMode, umask] = out.split('\n')
    expect(script1).toBe('#!/bin/sh')
    expect(script2).toMatch(/^exec cat ".+\/password"$/)
    expect(password).toBe("s3cr'et $x")
    expect(folderMode).toBe('drwx------')
    expect(fileMode).toBe('-rw-------')
    // The command runs with the person's own umask, not the helper's.
    expect(umask).toBe('0022')
    // The command (and every installer it runs) has no copy of it in its environment.
    expect(out.split('ENV\n')[1]).not.toContain('s3cr')
    expect(existsSync(helper)).toBe(false)
    expect(existsSync(helper.replace(/askpass$/, 'password'))).toBe(false)
  })
})

const probeOut = (parts: string[]) => parts.join('\n@@flow-setup@@\n')

describe('what the probe found', () => {
  it('reads a bare Ubuntu server: its system, the packages it lacks, no Flow, sudo with a password', () => {
    const { facts, doctor } = readProbe('box', probeOut([
      '{"step": "system", "state": "ok", "message": "Ubuntu 24.04.1 LTS · x86_64"}\n{"step": "packages", "state": "add", "message": "git curl"}',
      'Linux', 'password', 'missing', '', '', '']), COMMIT)
    expect(facts).toEqual({ host: 'box', os: 'linux', system: 'Ubuntu 24.04.1 LTS · x86_64', unsupported: null, packages: 'git curl',
      flow: 'missing', settings: false, sudo: 'password' })
    expect(doctor).toBeNull()
  })
  it("tells this app's Flow from another version, and reads its doctor", () => {
    const doctor = '[{"level": "ok", "area": "tools", "message": "git found", "id": "tool.git", "required": true, "action": null, "fix": null}]'
    const same = readProbe('box', probeOut(['{"step": "system", "state": "ok", "message": "Fedora Linux 41 · aarch64"}', 'Linux', 'root',
      `{"commit": "${COMMIT}"}`, 'settings', '', `doctor says:\n${doctor}`]), COMMIT)
    expect(same.facts).toMatchObject({ flow: 'same', settings: true, sudo: 'root', packages: null })
    expect(same.doctor?.map((d) => d.id)).toEqual(['tool.git'])
    const other = readProbe('box', probeOut(['{"step": "system", "state": "ok", "message": "x"}', 'Linux', 'nopass', '{"commit": "1111111"}', '', '', doctor]), COMMIT)
    expect(other.facts.flow).toBe('other')
  })
  it("says why when Flow can't set the system up, or its doctor didn't answer", () => {
    const why = 'This is Arch Linux. Flow sets up Debian, Ubuntu, Fedora, RHEL (or Rocky, AlmaLinux, CentOS Stream) and Amazon Linux 2023, on x86_64 or arm64.'
    expect(readProbe('box', probeOut([`{"step": "system", "state": "failed", "message": "${why}"}`, 'Linux', 'none', 'missing', '', '', '']), null).facts.unsupported).toBe(why)
    const r = readProbe('box', probeOut(['{"step": "system", "state": "ok", "message": "x"}', 'Linux', 'root', '{"commit": "a"}', '', '', 'Traceback\nKeyError: x']), null)
    expect(r.doctor).toBeNull()
    expect(r.doctorError).toBe('KeyError: x')
    // A Flow there whose version doesn't answer is not taken for this app's.
    expect(readProbe('box', probeOut(['{"step": "system", "state": "ok", "message": "x"}', 'Linux', 'root', 'unknown', '', '', '']), COMMIT).facts.flow).toBe('other')
  })
  it("reads doctor's items with its warnings around them (its stderr comes along)", () => {
    const items = JSON.stringify([{ level: 'ok', area: 'tools', message: 'gh is signed in', id: 'signin.gh', required: true, action: null, fix: null }], null, 2)
    const r = readProbe('box', probeOut(['{"step": "system", "state": "ok", "message": "x"}', 'Linux', 'root', `{"commit": "${COMMIT}"}`, 'settings', '',
      `warning: [lib] something said this first\n${items}\nand [this] after it`]), COMMIT)
    expect(r.doctorError).toBeNull()
    expect(r.doctor?.map((d) => d.id)).toEqual(['signin.gh'])
  })
  it('on a Mac, the Command Line Tools are its system packages', () => {
    expect(readProbe('mini', probeOut(['{"step": "system", "state": "ok", "message": "macOS 15.1 · arm64"}', 'Darwin', 'password', 'missing', '', '', '']), null).facts)
      .toMatchObject({ os: 'mac', packages: 'the Command Line Tools' })
  })
})

const facts = (f: Partial<RemoteFacts> = {}): RemoteFacts => ({
  host: 'box', os: 'linux', system: 'Ubuntu 24.04.1 LTS · x86_64', unsupported: null, packages: null, flow: 'same', settings: true,
  sudo: 'root', hasPassword: false, ...f
})
const remote = (f: Partial<RemoteFacts>, doctor: DoctorItem[] | null = null): SetupProbe =>
  ({ clt: true, engine: '~/flow', doctor, brew: true, containerApp: null, remote: facts(f) })
const S1 = (level: DoctorItem['level'], id: string, required = true, action: DoctorItem['action'] = null): DoctorItem =>
  ({ level, area: 'tools', message: id, fix: null, id, required, action: level === 'ok' ? null : action })
const install = (step: string) => ({ kind: 'install' as const, step, argv: ['/home/u/flow/scripts/setup-machine.sh', '--only', step, '--json'] })

describe("another machine's checklist, from the same definition as This Mac's", () => {
  it('starts a bare server with its system packages, then Flow; the rest waits for Flow', () => {
    const s = setupState(remote({ packages: 'git curl', flow: 'missing', sudo: 'password' }))
    expect(s.steps.map((x) => x.id)).toEqual(['clt', 'flow', 'agents', 'tools', 'containers', 'github', 'codex', 'claude', 'identity', 'rest'])
    expect(s.steps[0]).toMatchObject({ title: 'System packages', status: 'todo', note: 'Installs git and curl.', password: true })
    expect(s.steps[0].why).toBe("git, Python and curl, from Ubuntu 24.04.1 LTS's own packages.")
    expect(s.steps[1]).toMatchObject({ status: 'blocked', note: 'Needs the system packages first.' })
    expect(s.auto).toBe(false)
    const next = setupState(remote({ flow: 'missing', settings: false }))
    expect(next.current).toBe('flow')
    expect(next.steps[1].note).toBe("Puts this app's version of Flow there, and copies your settings from This Mac, keys and each app's env file included.")
    expect(next.steps[1].why).toBe('What runs your changes there.')
    expect(next.steps[2]).toMatchObject({ status: 'blocked', note: 'Needs Flow there first.' })
    expect(next.steps.filter((x) => x.note === 'Needs Flow there first.')).toHaveLength(1)
    expect(s.steps.filter((x) => x.note === 'Needs the system packages first.')).toHaveLength(1)
  })
  it("groups doctor's items as This Mac does; installs as root ask for the password until it is held", () => {
    const doctor = [S1('ok', 'tool.git'), S1('fail', 'tool.gh', true, install('gh')), S1('warn', 'tool.docker', true, install('docker')),
      S1('ok', 'install.link'), S1('fail', 'signin.claude', true, { kind: 'signin', step: 'claude', argv: ['claude', 'auth', 'login'] }),
      S1('warn', 'update.behind', false), S1('warn', 'tool.rsync', false, install('packages'))]
    const s = setupState(remote({ sudo: 'password' }, doctor))
    const step = (id: string) => s.steps.find((x) => x.id === id)!
    expect(step('flow')).toMatchObject({ status: 'done', note: 'On the same version as this app.' })
    // Its doctor not answering leaves Flow to do, saying why, since every step after it goes by that doctor.
    expect(setupState({ ...remote({}), doctorError: 'KeyError: x' }).steps.find((x) => x.id === 'flow'))
      .toMatchObject({ status: 'todo', note: "Flow there didn't answer its check: KeyError: x" })
    expect(step('tools')).toMatchObject({ status: 'todo', password: true })
    expect(step('tools').why).toBe('Your AI tools and what Flow uses with them.')
    expect(step('containers')).toMatchObject({ status: 'todo', note: 'Installs Docker Engine, then starts it.', password: true })
    expect(step('claude').status).toBe('todo')
    expect(step('claude').password).toBeUndefined()
    // Flow's version there is the app's to keep: its update checks say nothing.
    expect(step('rest').items.map((d) => d.id)).toEqual(['tool.rsync'])
    expect(setupState(remote({ sudo: 'password', hasPassword: true }, doctor)).steps.find((x) => x.id === 'tools')!.password).toBeUndefined()
    expect(setupState(remote({ sudo: 'nopass' }, doctor)).steps.find((x) => x.id === 'tools')!.password).toBeUndefined()
  })
  it('stops at once on a system Flow cannot set up, and says so once', () => {
    const s = setupState(remote({ unsupported: 'This is Arch Linux. Flow sets up …', flow: 'missing' }))
    expect(s.problem).toBe('This is Arch Linux. Flow sets up …')
    expect(s.done).toBe(false)
    expect(s.steps.every((x) => x.status === 'blocked')).toBe(true)
    expect(s.current).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------- a whole setup

describe('a bare Ubuntu server, set up from the checklist over the stand-in ssh', () => {
  const dir = mkdtempSync(join(tmpdir(), 'flow-remote-setup-'))
  const box = join(dir, 'box')
  const state = join(dir, 'box-state')
  const sshDir = join(dir, 'ssh')
  const opened: string[] = []
  let setup: RemoteSetup
  const saved = { ...process.env }

  beforeAll(() => {
    for (const d of [box, join(box, '.local', 'bin'), state, sshDir, join(dir, 'mac', '.config', 'flow')]) mkdirSync(d, { recursive: true })
    chmodSync(join(fakeBin, 'ssh'), 0o755)
    writeFileSync(join(state, 'sudo-password'), 'hunter2')
    writeFileSync(join(sshDir, 'env-box'), [`HOME=${box}`, `PATH=${join(standins, 'bin')}:${systemPath(dir)}`, `FLOW_SETUP_STATE=${state}`,
      `FLOW_SETUP_LATER=${join(standins, 'later')}`, `FLOW_SETUP_BIN=${join(box, '.local', 'bin')}`, 'GIT_CONFIG_NOSYSTEM=1'].join('\n'))
    // This Mac: its own identity and private folder, which the machine gets.
    writeFileSync(join(dir, 'mac', '.gitconfig'), '[user]\n\tname = Tess Tester\n\temail = tess@example.com\n')
    writeFileSync(join(dir, 'mac', '.config', 'flow', 'config.json'), '{}\n')
    Object.assign(process.env, { PATH: `${fakeBin}:${process.env.PATH}`, FAKE_SSH_DIR: sshDir, FLOW_APP_INHERIT_ENV: '1', HOME: join(dir, 'mac'),
      FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%C'), FLOW_APP_SETUP_POLL_MS: '200', GIT_CONFIG_NOSYSTEM: '1' })
    setup = new RemoteSetup('box', {
      askpass: '/nonexistent', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => COMMIT,
      openExternal: (url) => void opened.push(url)
    })
  })
  afterAll(() => {
    setup?.close()
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  })

  const run = async (step: Parameters<RemoteSetup['run']>[0], input: Record<string, unknown> = {}, onLine: (l: SetupLine) => void = () => {}) => {
    const lines: SetupLine[] = []
    const r = await setup.run(step, input, (l) => (lines.push(l), onLine(l)))
    return { ...r, lines }
  }
  const statusOf = async () => Object.fromEntries((await setup.state()).steps.map((s) => [s.id, s.status]))

  it('goes step by step, asking for the password once, until the server is ready', async () => {
    let s = await setup.state()
    expect(s.probe.remote).toMatchObject({ system: 'Ubuntu 24.04.1 LTS · x86_64', packages: 'tmux rsync ffmpeg', flow: 'missing', sudo: 'password' })
    expect(s.current).toBe('clt')
    expect(s.steps[0].password).toBe(true)
    expect(existsSync(join(box, '.cache', 'flow', 'setup-machine.sh'))).toBe(true)

    expect(await run('clt')).toMatchObject({ ok: false, error: 'Flow needs your password on box for this step.' })
    expect(await run('clt', { password: 'wrong' })).toMatchObject({ ok: false, error: "That password didn't work on box." })
    expect((await run('clt', { password: 'hunter2' })).ok).toBe(true)
    s = await setup.state()
    expect(s.probe.remote?.hasPassword).toBe(true)
    expect(s.current).toBe('flow')

    // Flow: this app's copy, sent by its own engine, with This Mac's settings.
    expect((await run('flow')).ok).toBe(true)
    expect(existsSync(join(box, 'flow', 'bin', 'flow'))).toBe(true)
    expect(existsSync(join(box, '.config', 'flow', 'config.json'))).toBe(true)
    expect(await statusOf()).toMatchObject({ clt: 'done', flow: 'done', tools: 'todo', containers: 'todo' })

    // The tools: each setup-machine.sh step once (git and Python are one `packages` step on Linux), as root.
    const tools = await run('tools')
    expect(tools.ok).toBe(true)
    expect(tools.lines.filter((l) => l.type === 'item').map((l) => (l as { step: string }).step)).toEqual(['claude', 'codex', 'gh', 'node'])
    const containers = await run('containers')
    expect(containers).toMatchObject({ ok: true })
    expect(await statusOf()).toMatchObject({ tools: 'done', containers: 'done', github: 'todo' })

    // GitHub: gh without its prompts (with them it asks about git first, and nothing over ssh answers), the one-time
    // code from the machine's gh, the device page opened here, and git set up there to push as that account.
    const gh = await run('github')
    expect(gh.ok).toBe(true)
    expect(gh.lines.some((l) => l.type === 'login' && l.code === 'AB12-CD34')).toBe(true)
    expect(opened).toEqual(['https://github.com/login/device'])
    expect(existsSync(join(state, 'setup-git.gh'))).toBe(true)
    // Codex: its device sign-in, which works from a browser on any machine. One that ends but doesn't hold says so.
    writeFileSync(join(state, 'codex-forgets'), '')
    const forgot = await run('codex')
    expect(forgot).toMatchObject({ ok: false, error: 'Codex\'s sign-in ended, but it still says you are not signed in: "Not logged in". See Details, then try again.' })
    rmSync(join(state, 'codex-forgets'))
    // One that holds by Codex's own word, while Flow's check there doesn't agree (it still holds to a refused run):
    // the step says what that check says, instead of coming back as if nothing happened.
    writeFileSync(join(state, 'refused.codex'), '')
    const refused = await run('codex')
    expect(refused).toMatchObject({ ok: false, error: 'Codex says you are signed in, but Flow\'s check still says: "codex\'s sign-in has ended (its last run was refused)". See Details, then try again.' })
    rmSync(join(state, 'refused.codex'))
    const codex = await run('codex')
    expect(codex.ok).toBe(true)
    expect((await setup.state()).steps.find((x) => x.id === 'codex')?.status).toBe('done')
    expect(codex.lines.find((l) => l.type === 'login' && l.code)).toMatchObject({ code: 'WXYZ-12345', url: 'https://auth.openai.com/codex/device' })
    // Claude: the page's code pasted back, into the machine's terminal.
    const claude = run('claude', {}, (l) => {
      if (l.type === 'login' && l.asksCode) setTimeout(() => setup.input('claude', 'pasted-code'), 50)
    })
    expect((await claude).ok).toBe(true)

    // The identity: This Mac's, offered for the machine's commits.
    expect(await setup.identityDefaults()).toEqual({ name: 'Tess Tester', email: 'tess@example.com' })
    expect((await run('identity', { name: 'Tess Tester', email: 'tess@example.com' })).ok).toBe(true)
    expect(readFileSync(join(box, '.gitconfig'), 'utf8')).toContain('tess@example.com')
    s = await setup.state()
    expect(s.done).toBe(true)
  }, 60_000)

  it('Gemini signs in there with an API key, sent on stdin alone, or with a company account and its code', async () => {
    // The Flow there has its own command for it (lib/flowsignin.py; this one stands in, as on the stand-in Mac).
    mkdirSync(join(box, 'flow', 'lib'), { recursive: true })
    copyFileSync(join(standins, '..', 'setup-standins', 'flow', 'lib', 'flowsignin.py'), join(box, 'flow', 'lib', 'flowsignin.py'))
    expect(await run('gemini', { key: '  ' })).toMatchObject({ ok: false, error: 'Paste your Gemini API key first.' })
    const wrong = await run('gemini', { key: 'a-wrong-key' })
    expect(wrong).toMatchObject({ ok: false, error: "Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API." })
    const kept = await run('gemini', { key: ' an-invented-key ' })
    expect(kept.ok).toBe(true)
    expect(readFileSync(join(state, 'signin.gemini'), 'utf8')).toBe('key an-invented-key')
    expect(readFileSync(join(sshDir, 'calls.log'), 'utf8')).not.toMatch(/a-wrong-key|an-invented-key/)
    expect(JSON.stringify([wrong.lines, kept.lines])).not.toMatch(/a-wrong-key|an-invented-key/)

    rmSync(join(state, 'signin.gemini'))
    const company = (code: string, input: { project?: string }) => run('gemini', input, (l) => {
      if (l.type === 'login' && l.asksCode) setTimeout(() => setup.input('gemini', code), 50)
    })
    // Why it didn't work is its last line, for the person.
    expect(await company('personal', { project: 'acme-tools-123' })).toMatchObject({ ok: false, error: "Google no longer lets personal accounts use Gemini CLI. Use a Gemini API key, or a company account with Gemini Code Assist." })
    // Started over: the same project, without typing it again.
    opened.length = 0
    expect((await company('work-code', {})).ok).toBe(true)
    expect(opened).toEqual(['https://accounts.google.com/o/oauth2/v2/auth?client_id=stand-in&state=1'])
    expect(readFileSync(join(state, 'signin.gemini'), 'utf8')).toBe('google work-code in acme-tools-123')
  }, 30_000)

  it('Antigravity signs in there with Google by the code its page shows, or with a key; the sudo password never answers it', async () => {
    // Where Google's installer puts it, found there as Claude Code is.
    mkdirSync(join(box, '.local', 'bin'), { recursive: true })
    copyFileSync(join(standins, '..', 'setup-standins', 'later', 'agy'), join(box, '.local', 'bin', 'agy'))
    const google = (code: string) => run('antigravity', {}, (l) => {
      if (l.type === 'login' && l.asksCode) setTimeout(() => setup.input('antigravity', code), 50)
    })
    opened.length = 0
    // One try a run, and why it didn't work is its last line, for the person.
    expect(await google('mistyped')).toMatchObject({ ok: false, error: "Google didn't accept that code. Start the sign-in again, and paste the whole code it shows." })
    const signed = await google('4/an-invented-code')
    expect(signed.ok).toBe(true)
    expect(opened).toHaveLength(2)
    expect(opened[0]).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/)
    // The code is not shown again in the step's output, and the sudo password this setup holds is not what it was given.
    expect(JSON.stringify(signed.lines)).not.toContain('an-invented-code')
    expect(readFileSync(join(state, 'signin.antigravity'), 'utf8')).toBe('google 4/an-invented-code')

    expect(await run('antigravity', { key: 'a-wrong-key' })).toMatchObject({ ok: false, error: "Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API." })
    expect((await run('antigravity', { key: 'an-invented-key' })).ok).toBe(true)
    expect(readFileSync(join(state, 'signin.antigravity'), 'utf8')).toBe('key an-invented-key')
    expect(readFileSync(join(sshDir, 'calls.log'), 'utf8')).not.toMatch(/a-wrong-key|an-invented-/)
  }, 30_000)

  it('never writes the password anywhere: not in ssh calls, files there, or a command line', () => {
    const found: string[] = []
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f)
        const st = lstatSync(p, { throwIfNoEntry: false }) // not followed: the stand-in system-bin links into /usr/bin, X11 into itself
        if (!st) continue
        if (st.isDirectory()) walk(p)
        else if (st.isFile() && p !== join(state, 'sudo-password') && readFileSync(p).includes('hunter2')) found.push(p)
      }
    }
    walk(dir)
    expect(found).toEqual([])
    expect(readFileSync(join(sshDir, 'calls.log'), 'utf8')).toContain('askpass')
  })

  it('forgets the password when the setup closes', async () => {
    setup.close()
    expect((await setup.state()).probe.remote?.hasPassword).toBe(false)
  })

  it('a system Flow cannot set up says so, and nothing runs', async () => {
    writeFileSync(join(state, 'unsupported'), 'This is Arch Linux. Flow sets up Debian, Ubuntu, Fedora, RHEL and Amazon Linux.')
    const s = await setup.state()
    expect(s.problem).toBe('This is Arch Linux. Flow sets up Debian, Ubuntu, Fedora, RHEL and Amazon Linux.')
    rmSync(join(state, 'unsupported'))
  })

  it("a machine that doesn't know this Mac asks for its password once; Flow's key goes there and nothing asks again", async () => {
    // fresh: a new server that takes a password, whose sudo takes the same one.
    const fresh = join(dir, 'fresh')
    const freshState = join(dir, 'fresh-state')
    for (const d of [join(fresh, '.local', 'bin'), freshState]) mkdirSync(d, { recursive: true })
    writeFileSync(join(freshState, 'sudo-password'), 'hunter2')
    writeFileSync(join(sshDir, 'env-fresh'), readFileSync(join(sshDir, 'env-box'), 'utf8').replaceAll(box, fresh).replaceAll(state, freshState))
    writeFileSync(join(sshDir, 'password-fresh'), 'hunter2')
    const one = new RemoteSetup('fresh', { askpass: '', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => COMMIT, openExternal: () => {} })
    const asked = await one.state().catch((e) => e)
    expect(asked).toBeInstanceOf(LoginNeeded)
    expect(asked).toMatchObject({ kind: 'password', host: 'fresh' })
    await expect(one.login('wrong')).rejects.toThrow("That password didn't work on fresh.")
    const s = await one.login('hunter2')
    // Flow's key, made on this Mac, is in the machine's authorized_keys; the same password installs as root there.
    const pub = readFileSync(join(dir, 'mac', '.ssh', 'flow_ed25519.pub'), 'utf8').trim()
    expect(readFileSync(join(fresh, '.ssh', 'authorized_keys'), 'utf8').split('\n')).toContain(pub)
    expect(s.probe.remote).toMatchObject({ sudo: 'password', hasPassword: true })
    expect(s.steps.find((x) => x.id === 'clt')!.password).toBeUndefined()
    one.close()
    // Later, a new setup: the key signs in, with no password.
    const again = new RemoteSetup('fresh', { askpass: '', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => COMMIT, openExternal: () => {} })
    expect((await again.state()).probe.remote?.flow).toBe('missing')
    again.close()
    await one.login('hunter2')
    expect(readFileSync(join(fresh, '.ssh', 'authorized_keys'), 'utf8').split(pub).length).toBe(2)
    one.close()
    // Nothing kept the password: not the calls, not a file on this Mac or there.
    expect(readFileSync(join(sshDir, 'calls.log'), 'utf8')).not.toContain('hunter2')
  }, 60_000)

  it('a machine that takes only keys gets Flow\'s key to add, not a password box', async () => {
    writeFileSync(join(sshDir, 'env-keys'), readFileSync(join(sshDir, 'env-box'), 'utf8'))
    writeFileSync(join(sshDir, 'keyonly-keys'), '')
    const keys = new RemoteSetup('keys', { askpass: '', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => COMMIT, openExternal: () => {} })
    const asked = await keys.state().catch((e) => e)
    expect(asked).toMatchObject({ kind: 'key', host: 'keys' })
    expect(await keys.ensureKey()).toMatch(/^ssh-ed25519 \S+ flow@/)
  })

  it("a machine that can't be reached says so in ssh's words", async () => {
    writeFileSync(join(sshDir, 'down-gone'), '')
    const gone = new RemoteSetup('gone', { askpass: '', engine: () => ({ root: join(standins, 'engine'), error: null }), engineCommit: () => null, openExternal: () => {} })
    await expect(gone.state()).rejects.toThrow("Couldn't reach gone over SSH: ssh: connect to host gone port 22: Connection refused")
  })
})
