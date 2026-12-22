// A card across two or three repositories in the packaged app, on the real engine (design.md section 20).
// tests/multi_live.py [--three] takes the card through `flow home` first (`--keep DIR`, with the package's own engine);
// this opens the app at that home and looks at each view: the board, the card's repositories and PRs, Behaviour's
// cross-repo contracts, the decision, the evidence with the apps each scenario ran against, and the Record of each
// repository. With --three, a second card is left with its apps running, and the browser pane shows a tab per app.
// With --machine, both cards ran on another machine ("box", reached through tests/multi_live.py's stand-in ssh): the
// tile and head say so, the pane's tabs go through that machine's connection and proxy, and the Record, which this
// Mac's home alone does not have, comes from box's store.
//   FLOW_MULTI_LIVE=DIR FLOW_APP_EXECUTABLE=release/next/mac-arm64/Flow.app/Contents/MacOS/Flow \
//     npx playwright test -c playwright.live.config.mts multi-live
// The app gets a user-data folder of its own and is the only instance this closes. Screenshots go to DIR/shots.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { screenshot } from '../helpers/screenshot.mts'

const dir = process.env.FLOW_MULTI_LIVE ?? ''
test.skip(!dir, 'FLOW_MULTI_LIVE names a folder tests/multi_live.py --keep left')
const root = join(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let task = ''
const shots = join(dir, 'shots')
/** The card's repositories, in its order (DIR/repos, one per line), and every pair of them. */
const names = dir && existsSync(join(dir, 'repos')) ? readFileSync(join(dir, 'repos'), 'utf8').split('\n').filter(Boolean) : ['core', 'cli']
const pairs = names.flatMap((a, i) => names.slice(i + 1).map((b) => [a, b]))
/** The machine the cards ran on (DIR/machine, with --machine); empty when they ran on this Mac. */
const machine = dir && existsSync(join(dir, 'machine')) ? readFileSync(join(dir, 'machine'), 'utf8').trim() : ''
const prefix = machine ? 'machine-' : names.length > 2 ? 'three-' : ''

/** The window in light and dark. */
async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(300)
    await screenshot(page, join(shots, `${prefix}${name}-${theme}.png`))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

test.beforeAll(async () => {
  if (!dir) return
  task = readFileSync(join(dir, 'task'), 'utf8').trim()
  mkdirSync(shots, { recursive: true })
  const env = JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')) as Record<string, string>
  // Fresh user data each run, so no card or pane an earlier run left open comes back.
  const userData = join(dir, 'user-data')
  rmSync(userData, { recursive: true, force: true })
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'settings.json'), JSON.stringify({ repos: names.map((n) => join(dir, 'src', n)) }))
  const executable = process.env.FLOW_APP_EXECUTABLE
  app = await electron.launch({
    ...(executable ? { executablePath: executable, args: [] } : { args: [root], cwd: root }),
    env: { ...env, FLOW_APP_USER_DATA: userData, FLOW_APP_INHERIT_ENV: '1', FLOW_APP_SETUP: '0', ...remote() }
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 60_000 })
})

/** With --machine: the app's SSH connections in a short temporary folder (a socket path has a length limit), never
 * ~/.ssh. */
function remote(): Record<string, string> {
  if (!machine) return {}
  const ssh = mkdtempSync(join(tmpdir(), 'fml-'))
  mkdirSync(join(ssh, 'cm'))
  return { FLOW_APP_SSH_CONTROL: join(ssh, 'cm', '%h'), FAKE_SSH_DIR: ssh }
}

test.afterAll(async () => {
  await app?.close()
})

const tile = () => page.getByTestId('tile').filter({ hasText: 'Sign in from the CLI' })
const tab = (id: string) => page.getByTestId(`tab-${id}`)

test('a card across the repositories, view by view', async () => {
  test.setTimeout(180_000)
  // The board: a chip per repository.
  await page.getByTestId('nav-build').click()
  await expect(tile()).toBeVisible({ timeout: 30_000 })
  // One row: two chips (those with a PR first; here every repository has one), then "+N".
  await expect(tile().getByTestId('repo-chip')).toHaveText(names.slice(0, 2).map((n) => new RegExp(`^${n}`)))
  if (names.length > 2) await expect(tile().getByTestId('repo-chips-more')).toHaveText(`+${names.length - 2}`)
  if (machine) await expect(tile().getByTestId('tile-meta')).toContainText(machine)
  await shot('board')

  await tile().locator('.tile-title').click()
  const head = page.getByTestId('head-row')
  await expect(head).toBeVisible({ timeout: 60_000 })
  await expect(head.getByTestId('repo-chip')).toHaveCount(names.length)
  if (machine) await expect(head.getByTestId('machine-label')).toHaveText(machine)

  // Behaviour: the contracts between the repositories, under Rules.
  await tab('behaviour').click()
  const rules = page.getByTestId('behaviour').getByTestId('q-rules')
  await expect(rules).toBeVisible({ timeout: 30_000 })
  const fold = rules.getByTestId('contracts').getByTestId('show-row').first()
  if ((await fold.count()) && (await fold.getAttribute('aria-expanded')) !== 'true') await fold.click()
  const across = rules.getByTestId('cross-repo-contracts')
  // The stand-in's ledger: every pair agrees on the request, and the first pair's response is a mismatch.
  await expect(across.getByTestId('cross-repo-contract')).toHaveCount(pairs.length + 1)
  await expect(across.getByTestId('repo-tag').first()).toHaveText('core')
  // Each row is a sentence naming both sides; the disagreement says what disagrees (its finding's title), never its key.
  await expect(across.getByTestId('seam-what').first()).toHaveText(`What ${names[1]} sends to start a sign-in is what ${names[0]} accepts`)
  const bad = across.locator('[data-ok=false]')
  await expect(bad).toHaveCount(1)
  await expect(bad.getByTestId('seam-finding')).toHaveText(`Sign-in codes last minutes on ${names[0]}; ${names[1]} reads expires_in as seconds`)
  await expect(bad.getByTestId('seam-finding').locator('code')).toHaveText('expires_in')
  await expect(across).not.toContainText('XR-1')
  await across.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot('behaviour-contracts')

  // Decisions: the one recorded through the API.
  await tab('decisions').click()
  await expect(page.getByTestId('decisions-view')).toContainText('Which side polls?')
  await shot('decisions')

  // Evidence: each test names the apps it ran against.
  await tab('evidence').click()
  const evidence = page.getByTestId('evidence-view')
  await expect(evidence.getByTestId('ran-against').first()).toBeVisible()
  await expect(evidence.getByTestId('ran-against').first().getByTestId('repo-tag')).toHaveText(names)
  await shot('evidence')

  // The PR tab: a row per repository.
  await tab('pr').click()
  const rows = page.getByTestId('repo-pr-strip').getByTestId('repo-pr-row')
  await expect(rows).toHaveCount(names.length)
  // A PR each, with its own number, and one description at a time, picked by repository.
  const numbers = await rows.getByTestId('pr-chip').allInnerTexts()
  expect(new Set(numbers.map((n) => n.trim())).size).toBe(names.length)
  await expect(page.getByTestId('repo-pr-pick').getByRole('tab')).toHaveText(names)
  await expect(page.getByTestId('repo-pr-details')).not.toContainText('No description')
  await shot('pr')
  await page.getByTestId('repo-pr-pick').getByRole('tab', { name: names[1] }).click()
  await expect(page.getByTestId('repo-pr-details')).toHaveAttribute('data-repo', names[1])
  await expect(page.getByTestId('repo-pr-details')).not.toContainText('No description')
  await shot('pr-second')

  // The change keeps its record: the decision is on its Decisions tab (no Record page since design.md section 24).
  await page.getByTestId('tab-decisions').click()
  await expect(page.getByTestId('decisions-view')).toContainText('Which side polls?', { timeout: 30_000 })
  await shot('decisions')
  expect(task).not.toBe('')
})

test('the second card runs its apps: a pane tab per app, the CLI none', async () => {
  test.skip(!existsSync(join(dir, 'task-running')), 'only with --three')
  const other = readFileSync(join(dir, 'task-running'), 'utf8').trim()
  expect(other).not.toBe('')
  await page.getByTestId('nav-build').click()
  const card = page.getByTestId('tile').filter({ hasText: 'Email the CLI' })
  await expect(card).toBeVisible({ timeout: 30_000 })
  await card.locator('.tile-title').click()
  await expect(page.getByRole('heading', { level: 1, name: /Email the CLI/ })).toBeVisible({ timeout: 60_000 })
  const toggle = page.getByTestId('try-it-header')
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click()
  const pane = page.getByTestId('browser-pane')
  await expect(pane).toHaveAttribute('data-state', 'running', { timeout: 60_000 })
  const tabs = pane.getByTestId('app-tab')
  const apps = names.filter((n) => n !== 'cli')
  await expect(tabs).toHaveText(apps)
  for (const t of await tabs.all()) await expect(t).toHaveAttribute('data-state', 'running')
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true')
  const first = await pane.getByTestId('browser-view').getAttribute('partition')
  if (machine) {
    // Each tab's session is the machine's, and its pages go through that machine's proxy (preview-ssh.ts): the
    // stand-in app's page loads there.
    expect(first).toMatch(new RegExp(`^persist:slot-${machine}-`))
    const url = await pane.getByTestId('browser-view').getAttribute('src')
    const proxy = await app.evaluate(({ session }, [p, u]) => session.fromPartition(p).resolveProxy(u), [first!, url!] as const)
    expect(proxy).toMatch(/^PROXY 127\.0\.0\.1:\d+$/)
    await expect.poll(() => pane.getByTestId('browser-view').evaluate((el) => (el as unknown as { getTitle(): string }).getTitle()),
      { timeout: 30_000 }).toMatch(/^(Acme|Members)$/)
  }
  await shot('pane-tabs')
  await tabs.nth(1).click()
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(pane.getByTestId('browser-view')).not.toHaveAttribute('partition', first ?? '')
  await shot('pane-tabs-second')
  await toggle.click()
})
