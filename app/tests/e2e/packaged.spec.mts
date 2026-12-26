// The packaged Flow.app for this Mac's architecture (from `npm run package`, or FLOW_APP_PACKAGED: the release folder
// `FLOW_APP_E2E_PACKAGE=1 npm run test:e2e` packages into its own run folder) opens on its bundled demo data, and
// adds a machine with the copy of Flow it carries (a stand-in ssh; no real host). Skipped when it has not been
// packaged.
import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { arch, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describeBinary, versionIn } from '../../scripts/build-link.mjs'
import { closeApp } from '../helpers/close-app.mts'
import { thisMachine } from '../helpers/os.mts'

const root = join(import.meta.dirname, '..', '..')
const release = process.env.FLOW_APP_PACKAGED || join(root, 'release')
const exe = join(release, arch() === 'arm64' ? 'mac-arm64' : 'mac', 'Flow.app', 'Contents', 'MacOS', 'Flow')

test('the packaged app opens the board', async () => {
  test.skip(!existsSync(exe), 'not packaged; run npm run package')
  const userData = mkdtempSync(join(tmpdir(), 'flow-app-packaged-'))
  const app = await electron.launch({ executablePath: exe, env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: userData } as Record<string, string> })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('board')).toBeVisible()
    await expect(page.getByTestId('tile')).toHaveCount(6)
    await page.getByText('Make average handle empty lists').click()
    await expect(page.getByTestId('next').getByTestId('next-says')).toHaveText('A serious finding needs your decision.')
  } finally {
    await closeApp(app)
    rmSync(userData, { recursive: true, force: true })
  }
})

test('a packaged app notices its app.asar changing under it', async () => {
  test.skip(!existsSync(exe), 'not packaged; run npm run package')
  // A copy (an APFS clone, so quick), so the real package is left alone.
  const dir = mkdtempSync(join(tmpdir(), 'flow-app-packaged-'))
  execFileSync('cp', ['-cR', join(exe, '..', '..', '..'), join(dir, 'Flow.app')])
  // Signed ad hoc: a copy of a release (signed with a Developer ID) is guarded by macOS's App Management once it has
  // run, so this test could not change its app.asar (EPERM); an updater or the person replacing the app can.
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', join(dir, 'Flow.app')], { stdio: 'pipe' })
  const app = await electron.launch({ executablePath: join(dir, 'Flow.app', 'Contents', 'MacOS', 'Flow'),
    env: { ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_UPDATE_POLL_MS: '150' } as Record<string, string> })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('board')).toBeVisible()
    await page.waitForTimeout(800)
    await expect(page.getByTestId('update-bar')).toHaveCount(0)
    const later = new Date(Date.now() + 60_000)
    utimesSync(join(dir, 'Flow.app', 'Contents', 'Resources', 'app.asar'), later, later)
    await expect(page.getByTestId('update-bar')).toBeVisible()
  } finally {
    await closeApp(app)
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Whether the app's code changed in a commit after the one the package was built at: such a package says nothing
 *  about this code (it is also often the copy someone is running, so the tests never repackage it). */
function olderThanSource(builtAt: string): boolean {
  const last = spawnSync('git', ['log', '-1', '--format=%H', '--', 'src'], { cwd: root, encoding: 'utf8' }).stdout.trim()
  return Boolean(last) && spawnSync('git', ['merge-base', '--is-ancestor', last, builtAt], { cwd: root }).status === 1
}

test('the packaged app carries Flow, copies it out on launch, and its doctor runs from the copy', async () => {
  test.skip(!existsSync(exe), 'not packaged; run npm run package')
  const bundle = join(exe, '..', '..', 'Resources', 'flow')
  expect(existsSync(join(bundle, 'bin', 'flow'))).toBe(true)
  const bundled = JSON.parse(readFileSync(join(bundle, '.bundled'), 'utf8'))
  test.skip(olderThanSource(bundled.commit), `packaged at ${String(bundled.commit).slice(0, 7)}, before the app's latest changes; run npm run package`)
  expect(bundled.commit).toMatch(/^[0-9a-f]{40}$/)
  // What the engine needs, and nothing it does not: no tests, no app.
  expect(readdirSync(bundle).sort()).toEqual(['.bundled', 'bin', 'browser', 'config.defaults.json', 'config.example.json', 'hooks', 'install.sh', 'lib', 'scripts', 'shared', 'skills'])
  // The libraries its pages carry inside them, so a page fetches nothing (bin/flow page_template).
  expect(existsSync(join(bundle, 'shared', 'vendor', 'marked.min.js'))).toBe(true)

  const dir = mkdtempSync(join(tmpdir(), 'flow-app-packaged-'))
  const home = join(dir, 'home')
  mkdirSync(home)
  const app = await electron.launch({ executablePath: exe,
    env: { ...process.env, HOME: home, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data') } as Record<string, string> })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('board')).toBeVisible()
    await page.getByTestId('nav-machine').click()
    await page.locator('[data-testid=machine-row][data-machine=local]').getByTestId('machine-name').click()
    await expect(page.getByTestId('engine')).toHaveText(`Flow ${bundled.app_version}`)
    await expect(page.getByTestId('engine')).toHaveAttribute('title', `Engine ${bundled.commit}`)
  } finally {
    await closeApp(app)
  }
  try {
    const name = bundled.dirty ? `${bundled.commit}-dirty-${bundled.dirty}` : bundled.commit
    const copy = join(dir, 'user-data', 'engine', name)
    expect(readdirSync(join(dir, 'user-data', 'engine'))).toEqual([name])
    const r = spawnSync('python3', [join(copy, 'bin', 'flow'), 'doctor', '--json', '--offline'], { env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 60_000 })
    const items = JSON.parse(r.stdout) as { id: string }[]
    expect(items.map((d) => d.id)).toEqual(expect.arrayContaining(['tool.git', 'install.link', 'settings.folder']))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the packaged app carries flow-link and the Touch ID helper for this Mac, and the checksums a remote machine checks its download against', () => {
  test.skip(!existsSync(exe), 'not packaged; run npm run package')
  const resources = join(exe, '..', '..', 'Resources')
  const bundled = JSON.parse(readFileSync(join(resources, 'flow', '.bundled'), 'utf8'))
  test.skip(olderThanSource(bundled.commit), `packaged at ${String(bundled.commit).slice(0, 7)}, before the app's latest changes; run npm run package`)
  const link = join(resources, 'link')
  expect(readdirSync(link).sort()).toEqual(['Flow', 'assets.json', 'flow-link'])
  // Both are programs for this Mac's processor, and the app never has to mark them as such itself.
  for (const name of ['flow-link', 'Flow']) {
    expect(statSync(join(link, name)).mode & 0o111, name).toBe(0o111)
    expect(describeBinary(readFileSync(join(link, name))), name).toMatchObject({ format: 'macho', arch: arch() === 'arm64' ? 'arm64' : 'x64', program: true })
  }
  // flow-link runs from inside the package, and is the version assets.json is about.
  const assets = JSON.parse(readFileSync(join(link, 'assets.json'), 'utf8'))
  const printed = spawnSync(join(link, 'flow-link'), ['--version'], { encoding: 'utf8', timeout: 30_000 })
  expect(printed.status).toBe(0)
  expect(versionIn(printed.stdout)).toBe(assets.version)
  // What a remote machine downloads is in this app version's release, and each file has its checksum.
  expect(assets.base).toMatch(new RegExp(`^https://github\\.com/[^/]+/[^/]+/releases/download/v${String(bundled.app_version).replace(/\./g, '\\.')}$`))
  expect(Object.keys(assets.files).sort()).toEqual(['flow-link-linux-aarch64', 'flow-link-linux-x86_64'])
  for (const file of Object.values(assets.files) as { sha256: string }[]) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
  for (const cpu of ['x86_64', 'aarch64']) {
    expect(assets.relay[cpu].url).toMatch(/^https:\/\//)
    expect(assets.relay[cpu].sha256).toMatch(/^[0-9a-f]{64}$/)
  }
})

/** A stand-in ssh, as tests/machines_test.py has: a command runs here, in hosts/<host> as HOME with a plain PATH; a
 *  host without a folder does not resolve; hosts/<host>.stubs.json answers what would install or sign in for real. */
const STAND_IN_SSH = String.raw`#!/usr/bin/python3
import json, os, re, sys
WITH_ARG = set("bcDEeFIiJLlmOoPpQRSWw")
args, i, control = sys.argv[1:], 0, None
while i < len(args) and args[i].startswith("-"):
    if len(args[i]) == 2 and args[i][1] in WITH_ARG:
        if args[i] == "-O":
            control = args[i + 1]
        i += 2
    else:
        i += 1
host, cmd = args[i], " ".join(args[i + 1:])
root = os.environ["FAKE_SSH_HOSTS"]
home = os.path.join(root, host)
if not os.path.isdir(home):
    sys.stderr.write("ssh: Could not resolve hostname %s: nodename nor servname provided, or not known\n" % host)
    sys.exit(255)
if control or not cmd:
    sys.exit(0)
stubs = os.path.join(root, host + ".stubs.json")
for st in json.load(open(stubs)) if os.path.exists(stubs) else []:
    if re.search(st["match"], cmd):
        sys.stdout.write(st.get("out", ""))
        sys.stderr.write(st.get("err", ""))
        sys.exit(st.get("code", 0))
env = {"HOME": home, "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C.UTF-8", "GIT_CONFIG_NOSYSTEM": "1",
       "TMPDIR": os.environ.get("TMPDIR", "/tmp")}
os.chdir(home)
os.execve("/bin/sh", ["/bin/sh", "-c", cmd], env)
`

const freePort = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => {
    const { port } = s.address() as { port: number }
    s.close(() => ok(port))
  })
})

test('Add and Update a machine in the packaged app: the copy of Flow it carries reaches the machine, at its commit', async () => {
  test.setTimeout(240_000)
  test.skip(!existsSync(exe), 'not packaged; run npm run package')
  const bundled = JSON.parse(readFileSync(join(exe, '..', '..', 'Resources', 'flow', '.bundled'), 'utf8'))
  test.skip(olderThanSource(bundled.commit), `packaged at ${String(bundled.commit).slice(0, 7)}, before the app's latest changes; run npm run package`)
  const dir = mkdtempSync(join(tmpdir(), 'flow-app-packaged-'))
  const home = join(dir, 'home')
  const hosts = join(dir, 'hosts')
  const box = join(hosts, 'gpu-1')
  for (const d of [join(home, '.config', 'flow'), join(dir, 'bin'), join(box, '.config', 'flow'), join(dir, 'user-data')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(home, '.config', 'flow', 'machine.json'), JSON.stringify({ home_port: await freePort() }))
  writeFileSync(join(box, '.config', 'flow', 'machine.json'), JSON.stringify({ home_port: await freePort() }))
  writeFileSync(join(home, '.gitconfig'), '[user]\n\temail = t@t\n\tname = t\n')
  writeFileSync(join(dir, 'user-data', 'settings.json'), JSON.stringify({ repos: [] }))
  writeFileSync(join(dir, 'bin', 'ssh'), STAND_IN_SSH)
  chmodSync(join(dir, 'bin', 'ssh'), 0o755)
  // Installing and signing in are answered; the clone fails as a private repository would without gh signed in, so
  // the app's copy itself goes over (it would also when the package's commit is not pushed).
  writeFileSync(join(hosts, 'gpu-1.stubs.json'), JSON.stringify([
    { match: 'NONINTERACTIVE=1 sh ~/.cache/flow/setup-machine.sh', out: 'Installed git, gh, docker\n' },
    { match: 'gh auth status', out: 'Logged in\n' },
    { match: 'claude auth status', out: '{"loggedIn": true}' },
    { match: 'codex login status', out: 'Logged in using ChatGPT\n' },
    { match: 'git clone', err: "fatal: could not read Username for 'https://github.com'\n", code: 128 }
  ]))
  const env = { ...process.env, HOME: home, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, FAKE_SSH_HOSTS: hosts, GIT_CONFIG_NOSYSTEM: '1',
    FLOW_NO_UPDATE_NOTICE: '1', FLOW_WORK_DIR: join(dir, 'work') } as Record<string, string>
  const app = await electron.launch({ executablePath: exe,
    env: { ...env, FLOW_APP_INHERIT_ENV: '1', FLOW_APP_SETUP: '0', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data') } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('board')).toBeVisible({ timeout: 60_000 })
    await page.getByTestId('nav-machine').click()
    await page.getByTestId('machine-add').click()
    const dialog = page.getByTestId('machine-setup')
    await dialog.getByTestId('machine-host').fill('gpu-1')
    await dialog.getByTestId('machine-connect').click()
    // The checklist for gpu-1: its Flow step puts the package's own Flow there.
    const flowStep = dialog.getByTestId('step-flow')
    await expect(flowStep).toBeVisible({ timeout: 60_000 })
    if ((await flowStep.getAttribute('data-status')) !== 'done') {
      await flowStep.locator('.setup-step-head').click()
      await flowStep.getByTestId('setup-go').click()
    }
    await expect(flowStep).toHaveAttribute('data-status', 'done', { timeout: 180_000 })
    await expect(dialog.getByTestId('machine-setup-error')).toHaveCount(0)
    // The machine runs the same Flow as this Mac: the commit the package carries.
    const sent = JSON.parse(readFileSync(join(box, 'flow', '.bundled'), 'utf8'))
    expect(sent.commit).toBe(bundled.commit)
    expect(existsSync(join(box, 'bin', 'flow'))).toBe(true)
    await dialog.getByTestId('machine-setup-close').click()
    const row = page.locator('[data-testid="machine-row"][data-machine="gpu-1"]')
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(row.getByTestId('machine-flow-line')).toHaveText('Flow · Up to date', { timeout: 30_000 })

    // Later it runs another Flow of the same app version, which flow home can't tell is older: it is left as it is, its
    // page says so, and Update now puts this app's back, asking first while a card runs.
    writeFileSync(join(box, 'flow', '.bundled'), JSON.stringify({ ...sent, commit: '1'.repeat(40) }))
    await page.getByTestId('page-header').getByTestId('more').click()
    await page.getByTestId('machines-check').click()
    // The note and Update are on the machine's own page (design.md section 13).
    await row.getByTestId('machine-name').click()
    const detail = page.getByTestId('machine-detail')
    await expect(detail.getByTestId('machine-flow-update')).toHaveText(`Flow · Not the same version as on ${thisMachine}`, { timeout: 60_000 })
    const sleeper = spawn('sleep', ['120'])
    try {
      mkdirSync(join(box, 'work', 'card-a'), { recursive: true })
      writeFileSync(join(box, 'work', 'card-a', '.lock'), `${sleeper.pid}\n`)
      await detail.getByTestId('machine-update').click()
      await expect(page.getByTestId('update-confirm')).toContainText('card-a is running there.', { timeout: 60_000 })
      await page.getByTestId('update-confirm-ok').click()
      await expect(detail.getByTestId('machine-flow-update')).toHaveText('Flow · Up to date', { timeout: 120_000 })
      await expect(detail.getByTestId('machine-update-error')).toHaveCount(0)
    } finally {
      sleeper.kill()
    }
    expect(JSON.parse(readFileSync(join(box, 'flow', '.bundled'), 'utf8')).commit).toBe(bundled.commit)
    expect(existsSync(join(box, 'work', 'card-a', '.lock'))).toBe(true)
  } finally {
    await closeApp(app)
    // The flow homes the app started, here and on the stand-in machine.
    const engines = join(dir, 'user-data', 'engine')
    const copies = existsSync(engines) ? readdirSync(engines).filter((n) => !n.startsWith('.')).map((n) => join(engines, n, 'bin', 'flow')) : []
    for (const [bin, h] of [[copies[0], home], [join(box, 'flow', 'bin', 'flow'), box]]) {
      if (bin && existsSync(bin)) spawnSync('python3', [bin, 'home', 'stop'], { env: { ...env, HOME: h }, timeout: 30_000 })
    }
    rmSync(dir, { recursive: true, force: true })
  }
})
