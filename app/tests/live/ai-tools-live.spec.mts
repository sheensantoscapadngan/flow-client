// Settings' AI tools and Models on the real engine: a Mac with Claude Code alone gets Codex and Gemini CLI from the app
// (the real setup-machine.sh and lib/flowsignin.py, with a stand-in npm, stand-in tools and a stand-in Google), and what
// the page then says runs where is what the engine starts: the model and the effort picked reach the tool's command.
// Run it with `npm run test:live`; it never touches this Mac's own flow, tools or accounts.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { screenshot } from '../helpers/screenshot.mts'

const root = join(import.meta.dirname, '..', '..')
const checkout = join(root, '..')
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'live')
const KEY = 'an-invented-gemini-key'
let S: string
let env: Record<string, string>
let app: ElectronApplication
let page: Page
let google: Server
const asked: { url: string; key: string | undefined }[] = []

const freePort = () =>
  new Promise<number>((ok) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      srv.close(() => ok(port))
    })
  })
/** Google's list of models, which answers a key it knows. */
const startGoogle = () =>
  new Promise<string>((ok) => {
    google = createHttpServer((req, res) => {
      const key = req.headers['x-goog-api-key'] as string | undefined
      asked.push({ url: req.url ?? '', key })
      res.writeHead(key === KEY ? 200 : 400, { 'Content-Type': 'application/json' }).end(key === KEY ? '{"models": []}' : '{"error": {"code": 400}}')
    }).listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(google.address() as { port: number }).port}`))
  })
const script = (path: string, text: string) => {
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}
const fake = (tool: string) => `#!/bin/sh\nexec /usr/bin/python3 ${join(checkout, 'tests', 'fake_agent.py')} ${tool} "$@"\n`
const home = (...p: string[]) => join(S, 'home', ...p)
const read = (...p: string[]) => readFileSync(join(S, ...p), 'utf8')

test.beforeAll(async () => {
  S = mkdtempSync(join(tmpdir(), 'flow-app-live-'))
  for (const d of ['bin', 'later', 'home/.config/flow', 'home/.local/bin', 'count', 'repo', 'user-data']) mkdirSync(join(S, d), { recursive: true })
  writeFileSync(home('.config/flow/config.json'), '{}\n')
  writeFileSync(home('.config/flow/machine.json'), JSON.stringify({ home_port: await freePort() }))
  writeFileSync(home('.gitconfig'), '[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n')
  for (const n of ['claude', 'gh', 'flow-stack']) script(join(S, 'bin', n), fake(n))
  // The rest of a Mac's setup, there already.
  script(join(S, 'bin', 'node'), '#!/bin/sh\necho v22.1.0\n')
  script(join(S, 'bin', 'npx'), '#!/bin/sh\nexit 0\n')
  script(join(S, 'bin', 'docker'), '#!/bin/sh\n[ "$1" = info ] && echo \'{"OperatingSystem":"OrbStack","MemTotal":8589934592}\'\nexit 0\n')
  // Codex signs in in the browser and says whether it is signed in; everything else is the stand-in agent.
  script(join(S, 'later', 'codex'), `#!/bin/sh
case "$1 $2" in
  "login status") [ -f "${S}/signed-in.codex" ] && { echo "Logged in using ChatGPT"; exit 0; }; echo "Not logged in"; exit 1 ;;
  "login ") echo "https://auth.openai.com/oauth/authorize?client_id=stand-in"; sleep 1; touch "${S}/signed-in.codex"; echo "Successfully logged in"; exit 0 ;;
esac
exec /usr/bin/python3 ${join(checkout, 'tests', 'fake_agent.py')} codex "$@"
`)
  script(join(S, 'later', 'gemini'), fake('gemini'))
  // npm keeps its tools in a folder only an administrator can write: Flow has them put in ~/.local instead.
  script(join(S, 'bin', 'npm'), `#!/bin/sh
echo "$*" >> "${S}/npm.log"
[ "$1" = prefix ] && { echo /usr; exit 0; }
case "$*" in
  *"--prefix ${home('.local')} @openai/codex") cp "${S}/later/codex" "${home('.local/bin/codex')}" ;;
  *"--prefix ${home('.local')} @google/gemini-cli") cp "${S}/later/gemini" "${home('.local/bin/gemini')}" ;;
  *) echo "npm error EACCES: permission denied" >&2; exit 243 ;;
esac
`)
  chmodSync(join(S, 'bin'), 0o555)
  env = {
    ...(process.env as Record<string, string>),
    HOME: home(), GIT_CONFIG_NOSYSTEM: '1', FLOW_NO_MERGE_HOOK: '1', FLOW_WORK_DIR: join(S, 'work'), FLOW_STACK_BIN: join(S, 'bin/flow-stack'),
    FAKE_COUNTER_DIR: join(S, 'count'), FLOW_GEMINI_API_URL: await startGoogle(),
    // Only the stand-ins and the system's own tools: this Mac's Codex and Gemini are not there.
    PATH: `${join(S, 'bin')}:${home('.local/bin')}:/usr/bin:/bin:/usr/sbin:/sbin`
  }
  for (const k of ['FLOW_CLAUDE_BIN', 'FLOW_CODEX_BIN', 'FLOW_GEMINI_BIN', 'FLOW_CONFIG_DIR', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_CLI_HOME']) delete env[k]
  const git = (...a: string[]) => execFileSync('git', a, { cwd: join(S, 'repo'), env })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(S, 'repo/calc.js'), 'a\nb\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  writeFileSync(join(S, 'user-data/settings.json'), JSON.stringify({ repos: [join(S, 'repo')] }))
  execFileSync('node', [join(root, 'scripts', 'bundle-engine.mjs'), join(S, 'bundle')])
  app = await electron.launch({
    args: [root], cwd: root,
    env: { ...env, FLOW_APP_BUNDLE: join(S, 'bundle'), FLOW_APP_USER_DATA: join(S, 'user-data'), FLOW_APP_INHERIT_ENV: '1', FLOW_APP_HIDDEN: '1' }
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 1100 })
})

test.afterAll(async () => {
  await app?.close()
  google?.close()
  if (!S) return
  try {
    const engine = readdirSync(join(S, 'user-data', 'engine')).find((n) => !n.startsWith('.'))
    if (engine) execFileSync('python3', [join(S, 'user-data', 'engine', engine, 'bin', 'flow'), 'home', 'stop'], { cwd: S, env })
  } catch {
    // not running
  }
  chmodSync(join(S, 'bin'), 0o755)
  if (!process.env.FLOW_APP_LIVE_KEEP) rmSync(S, { recursive: true, force: true })
  else console.log(`kept ${S}`)
})

test('Codex and Gemini CLI set up from Settings, then what is picked is what runs', async () => {
  test.setTimeout(240_000)
  // A new Mac is asked which AI tools it uses; the one it has comes ticked.
  const step = page.getByTestId('step-agents')
  await expect(step.locator('input:checked')).toHaveCount(1, { timeout: 60_000 })
  await expect(page.getByTestId('agent-tool-claude').locator('input')).toBeChecked()
  await step.getByTestId('setup-go').click()
  await page.getByTestId('setup-finish').click({ timeout: 30_000 })
  await expect(page.getByRole('heading', { name: 'Build' })).toBeVisible()
  await page.getByTestId('nav-settings').click()
  const tool = (id: string) => page.locator(`[data-testid=ai-tool][data-tool=${id}]`)
  const line = (id: string) => tool(id).getByTestId('ai-tool-line')
  await expect(line('claude')).toHaveText('Does the work · Checks the work · Small jobs', { timeout: 60_000 })
  await expect(line('codex')).toHaveText('Not set up. Uses your OpenAI account')
  await expect(line('gemini')).toHaveText('Not set up. Uses your Gemini API key')

  // Codex: installed where npm may write, signed in, then used: the checks go to it by Flow's own rule.
  await tool('codex').getByTestId('ai-tool-set-up').click()
  await expect(tool('codex').getByTestId('ai-tool-ready')).toBeVisible({ timeout: 60_000 })
  expect(read('npm.log')).toContain(`install -g --prefix ${home('.local')} @openai/codex`)
  await expect(line('codex')).toContainText('Checks the work')
  await expect(line('claude')).toHaveText('Does the work · Second look at bugs · Small jobs')

  // Gemini CLI: a key Google doesn't take is not kept; one it takes is, for this person only.
  await tool('gemini').getByTestId('ai-tool-set-up').click()
  const key = tool('gemini').getByTestId('gemini-key-field')
  await key.fill('another-invented-key', { timeout: 60_000 })
  await key.press('Enter')
  await expect(tool('gemini').getByTestId('ai-tool-error')).toContainText("Google didn't accept this key.", { timeout: 30_000 })
  expect(existsSync(home('.gemini', '.env'))).toBe(false)
  await key.fill(KEY)
  await key.press('Enter')
  await expect(tool('gemini').getByTestId('ai-tool-ready')).toBeVisible({ timeout: 60_000 })
  expect(asked.map((a) => a.key)).toEqual(['another-invented-key', KEY])
  expect(asked.every((a) => !a.url.includes('invented'))).toBe(true)
  expect(read('home', '.gemini', '.env')).toContain(`GEMINI_API_KEY=${KEY}`)
  expect(statSync(home('.gemini', '.env')).mode & 0o077).toBe(0)
  await expect(line('gemini')).toHaveText('Nothing runs on it yet: pick it below, under Models')
  expect(JSON.parse(read('home', '.config', 'flow', 'machine.json')).agent_tools).toEqual(['claude', 'codex', 'gemini'])

  // Models: the work on Opus at high effort, the small jobs on Gemini CLI.
  const row = (id: string) => page.locator(`[data-testid=models-role][data-role=${id}]`)
  const pick = async (id: string, option: string) => {
    await row(id).getByTestId('models-pick').click()
    await page.locator(`[data-testid=models-pick-option][data-key="${option}"]`).click()
  }
  await pick('default', 'claude:opus')
  await row('default').getByTestId('models-effort').selectOption('high')
  await row('code_review').getByTestId('models-effort').selectOption('medium')
  await pick('writeups', 'gemini')
  await expect(line('gemini')).toHaveText('Small jobs')
  await screenshot(page, join(shots, 'ai-tools.png'))
  await expect.poll(() => JSON.parse(read('home', '.config', 'flow', 'machine.json')).agents, { timeout: 20_000 })
    .toMatchObject({ default: { runner: 'claude', model: 'opus', effort: 'high' }, code_review: { effort: 'medium' }, writeups: { runner: 'gemini' } })

  // A change planned and its plan reviewed: Claude Code gets Opus at high, Codex its own model at medium.
  await page.getByTestId('nav-build').click()
  await page.getByRole('button', { name: 'New change' }).first().click()
  await page.getByRole('dialog').locator('textarea').fill('Make average handle empty lists')
  await page.getByRole('button', { name: 'Start planning' }).click()
  await expect(page.getByTestId('primary')).toHaveText('Answer it', { timeout: 60_000 })
  const planned = read('count', 'plan-turn-args').trim().split('\n')
  for (const argv of planned) expect(argv).toContain('--model opus --effort high')
  await page.getByTestId('primary').click()
  await page.getByRole('button', { name: 'Use Flow’s recommendation' }).click()
  await expect(page.getByText('Turn 2 of the plan conversation.')).toBeVisible({ timeout: 60_000 })
  await expect(page.getByTestId('primary')).toContainText('Send plan for review')
  // Every turn since, in the session Flow keeps open, runs the same.
  for (const argv of read('count', 'live-argv').trim().split('\n')) expect((JSON.parse(argv) as string[]).join(' ')).toContain('--model opus --effort high')
  await page.getByTestId('primary').click()
  await expect.poll(() => existsSync(join(S, 'count', 'plan-review-args')), { timeout: 60_000 }).toBe(true)
  const review = read('count', 'plan-review-args')
  expect(review).toMatch(/^exec /)
  expect(review).toContain('model_reasoning_effort="medium"')
  expect(review).not.toMatch(/ (-m|--model) /)
  // The small jobs on the way (is there a decision in that answer?) ran on Gemini CLI, and only those.
  expect(read('count', 'gemini-agent-steps').trim().split('\n').every((l) => l === 'other')).toBe(true)
  expect(read('count', 'draft-record-args')).not.toContain('--model opus')
})
