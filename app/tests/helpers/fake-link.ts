// Remote access for the unit tests: tests/helpers/fake-link/flow-link stands in for the program (this computer's and
// the machine's), tests/helpers/fake-ssh for ssh, and this computer plays every machine. No network is used and no
// real host is reached. docs/shapes-link.md, "The stand-in", says what each piece does.
import { execFile, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LinkAssets, LinkView } from '../../src/shared/link'
import { LinkClient, LinkSupervisor, type LinkPaths } from '../../src/main/link'
import { LinkFlows, type LinkFlowsOptions, type LinkSsh, type LinkTimes } from '../../src/main/link-flows'
import { SshManager } from '../../src/main/ssh'
import { until } from './fake-machine'
import { linkStandIn, standInMachineBin, standInMachineEnv, standInProgram } from './link-standin.mts'

const fakeSsh = join(import.meta.dirname, 'fake-ssh')
export const fakeProgram = standInProgram
const machineBin = standInMachineBin

/** Short waits, so a failure path takes a moment and not a minute. */
export const QUICK: LinkTimes = { poll: 200, joinPoll: 40, start: 10_000, init: 10_000, phrase: 600, join: 20_000, exit: 8000,
  verify: 10_000, verifyTries: 2, verifyGap: 50, leave: 8000, left: 300, remove: 8000, apply: 10_000, back: 1200, backGap: 100, sync: 600_000 }

/** Flow's own public key in these tests: an invented one, the only key a machine that joins may be told to let in. */
export const FLOW_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowStandInKeyForTheTestsOnly0000000000000000 flow'

export interface LogLine { who: string; op?: string; cmd?: string; host?: string; sudo?: string | null; [k: string]: unknown }

/**
 * One test's remote access: a folder of its own for this computer's side (`dir`), the stand-in program supervised as
 * the app supervises the real one, the app's ssh over the stand-in ssh, and the flows on top. `machine(host)` makes
 * this computer answer as that machine, with stand-ins for sudo, curl and sha256sum in its PATH.
 */
export function fakeLink(prefix: string, more: Partial<LinkFlowsOptions> & { signer?: boolean; assets?: Partial<LinkAssets>; wrapSsh?: (ssh: SshManager) => LinkSsh } = {}) {
  chmodSync(join(fakeSsh, 'ssh'), 0o755)
  const root = mkdtempSync(join(tmpdir(), prefix))
  const dir = join(root, 'link')
  const sshState = join(root, 'ssh')
  const home = join(root, 'home')
  mkdirSync(sshState)
  mkdirSync(home)
  const standIn = linkStandIn(join(root, 'bin'), { signer: more.signer, assets: more.assets })
  const assets = standIn.assets as LinkAssets
  const paths: LinkPaths = { link: standIn.link, signer: standIn.signer, assets: standIn.assetsPath }

  // Every ssh call the app makes reads this computer's list from here (main/link.ts linkDir).
  const before = process.env.FLOW_APP_LINK_DIR
  process.env.FLOW_APP_LINK_DIR = dir

  const client = new LinkClient(join(dir, 'link.sock'), { timeout: 5000 })
  let allowed = true
  const logged: string[] = []
  const supervisor = new LinkSupervisor({
    dir, paths: () => paths, allowed: () => allowed, backoff: { first: 100, max: 400 }, readyEvery: 40, log: (l) => logged.push(l),
    ready: () => client.ask({ op: 'status' }, 2000).then(() => true, () => false)
  })
  const ssh = new SshManager({
    controlPath: join(root, 'cm', '%h'),
    env: () => ({ ...process.env, PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: sshState }),
    backoff: { first: 100, max: 400 }, connectTimeout: 8000
  })
  const views: LinkView[] = []
  const flows = new LinkFlows({
    dir, paths: () => paths, supervisor, client, ssh: more.wrapSsh ? more.wrapSsh(ssh) : ssh, times: QUICK, remoteProgram: fakeProgram, log: (l) => logged.push(l),
    flowKey: async () => FLOW_KEY,
    ...more, send: (v) => (views.push(v), more.send?.(v))
  })
  const children: ChildProcess[] = []

  const world = {
    root, dir, home, sshState, paths, assets, client, supervisor, ssh, flows, views, logged,
    /** Whether the app may run remote access at all (false: demo data, or a test run without a stand-in). */
    allow: (yes: boolean) => (allowed = yes),
    /** The stand-in's script (D/fake/script.json), replaced; it is read again for every request. */
    script(s: Record<string, unknown>) {
      mkdirSync(join(dir, 'fake'), { recursive: true })
      // Put in place whole: the program may read it at any moment.
      writeFileSync(join(dir, 'fake', 'script.json.new'), JSON.stringify(s))
      renameSync(join(dir, 'fake', 'script.json.new'), join(dir, 'fake', 'script.json'))
    },
    /** What the stand-in was asked and what ran on the machine, oldest first. */
    log(): LogLine[] {
      try {
        return readFileSync(join(dir, 'fake', 'log.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as LogLine)
      } catch {
        return []
      }
    },
    ops: () => world.log().filter((l) => l.who === 'run' && l.op).map((l) => l.op as string),
    /** What ran on the machine: `join`, `leave`, `update-apply`, `update-confirm`, `curl`. */
    ran: () => world.log().filter((l) => l.who === 'machine').map((l) => l.cmd as string),
    /** How often the program was started. */
    starts: () => (existsSync(join(dir, 'fake', 'starts')) ? Number(readFileSync(join(dir, 'fake', 'starts'), 'utf8')) : 0),
    /** hosts.json's hosts, or null when there is no such file. */
    hosts(): Record<string, { id: string; kind: string; pipe: string }> | null {
      try {
        return (JSON.parse(readFileSync(join(dir, 'hosts.json'), 'utf8')) as { hosts: Record<string, { id: string; kind: string; pipe: string }> }).hosts
      } catch {
        return null
      }
    },
    machineState: () => JSON.parse(existsSync(join(dir, 'fake', 'machine.json')) ? readFileSync(join(dir, 'fake', 'machine.json'), 'utf8') : '{"left":0,"applied":[],"confirmed":0,"broken":[],"versions":{}}') as
      { left: number; applied: string[]; confirmed: number; broken: string[]; versions: Record<string, string> },
    /** Every ssh call made so far, as its arguments. */
    calls: () => (existsSync(join(sshState, 'calls.log')) ? readFileSync(join(sshState, 'calls.log'), 'utf8').split('\n').filter(Boolean) : []),
    /** This computer answers as `host`: its own home, and stand-ins for sudo, curl and sha256sum. */
    machine(host: string) {
      writeFileSync(join(sshState, `env-${host}`), standInMachineEnv(home, dir))
    },
    /** The machine's account must type a password for sudo (or no longer must). */
    sudoAsks(yes: boolean) {
      mkdirSync(join(dir, 'fake'), { recursive: true })
      if (yes) writeFileSync(join(dir, 'fake', 'sudo-password'), '')
      else rmSync(join(dir, 'fake', 'sudo-password'), { force: true })
    },
    /** Someone pastes `line` into a terminal on a machine: resolves with how it ended and what it printed. */
    paste(line: string): Promise<{ code: number; out: string }> {
      return new Promise((done) => {
        const p = execFile('/bin/sh', ['-c', line], { env: { HOME: home, PATH: `${machineBin}:${process.env.PATH}`, FAKE_LINK_DIR: dir, TMPDIR: process.env.TMPDIR ?? '/tmp' } },
          (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}` }))
        children.push(p)
      })
    },
    /** The state once `check` holds for it. */
    async when(check: (v: LinkView) => boolean, ms = 10_000): Promise<LinkView> {
      let last = await flows.refresh()
      const end = Date.now() + ms
      while (!check(last)) {
        if (Date.now() > end) throw new Error(`the state never came: ${JSON.stringify(last)}`)
        await new Promise((r) => setTimeout(r, 30))
        last = await flows.refresh()
      }
      return last
    },
    /** Remote access set up on a relay at 203.0.113.5 (`root@relay-box`), the quick way: as the flows leave it. */
    async setUp(machines: string[] = []) {
      world.script({ ...world.scripted(), join: { candidateAfterMs: 0, candidate: { hostname: 'relay-box', user: 'root', name: 'relay-box' } } })
      await flows.setupRelay('203.0.113.5')
      await world.when((v) => v.join?.state === 'candidate')
      await flows.confirm()
      await world.when((v) => v.join?.state === 'joined')
      await flows.cancel()
      world.machine('root@relay-box')
      const s = world.scripted()
      delete s.join
      world.script(s)
      for (const host of machines) await world.add(host)
      views.length = 0
    },
    /** A machine added to remote access (`tester@build-box`: its account and name), the quick way. */
    async add(host: string) {
      const [user, name] = host.split('@')
      const before = world.scripted()
      world.script({ ...before, join: { candidateAfterMs: 0, candidate: { hostname: name, user, name } } })
      await flows.addMachine()
      await world.when((v) => v.join?.state === 'candidate')
      await flows.confirm()
      await world.when((v) => v.join?.state === 'joined')
      await flows.cancel()
      world.machine(host)
      world.script(before)
    },
    scripted(): Record<string, unknown> {
      try {
        return JSON.parse(readFileSync(join(dir, 'fake', 'script.json'), 'utf8')) as Record<string, unknown>
      } catch {
        return {}
      }
    },
    /** After a test: the program stopped, connections closed, nothing left running. */
    async dispose() {
      flows.unwatch()
      await supervisor.dispose()
      ssh.dispose()
      for (const p of children) if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
      await until(() => !readdirSync(sshState).some((f) => f.startsWith('master-'))).catch(() => {})
      if (before === undefined) delete process.env.FLOW_APP_LINK_DIR
      else process.env.FLOW_APP_LINK_DIR = before
      rmSync(root, { recursive: true, force: true })
    }
  }
  return world
}
