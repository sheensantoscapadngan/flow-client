// The app on the real engine as it ships: this checkout bundled the way `npm run package` bundles it
// (scripts/bundle-engine.mjs), copied by the app into its engine folder, and `flow home` run from that copy, with the
// stand-in agents (tests/fake_agent.py) in a throwaway HOME, on a port of its own. One build card goes from a new card to its PR, one review card from the
// waiting list to the follow-up, and one build card starts from a ticket in a stand-in Linear (FLOW_LINEAR_API). Run it with `npm run test:live`; it
// never touches this Mac's own flow, gh, agents or tracker.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..')
const checkout = join(root, '..')
let flow: string
const shots = join(process.env.FLOW_APP_SHOTS || join(root, 'test-results', 'shots'), 'live')
let S: string
let env: Record<string, string>
let app: ElectronApplication
let page: Page
let linear: Server
const linearCalls: { path: string; auth: string | undefined; body: string }[] = []

// Linear's GraphQL endpoint as far as flow uses it (the same as the engine's own stand-in in tests/run.py): the viewer,
// and issues by identifier, behind a personal API key sent as the Authorization header.
const LINEAR_KEY = 'lin_api_live_0123456789'
const ISSUES: Record<string, object> = {
  'ENG-123': {
    id: 'uuid-123', identifier: 'ENG-123', title: 'Fix the login', description: 'Users get logged out after **one minute**.',
    url: 'https://linear.app/acme/issue/ENG-123/fix-the-login', branchName: 'eng-123-fix-the-login', state: { name: 'In Progress' },
    team: { name: 'Engineering' }, assignee: { name: 'Sam Example' }, labels: { nodes: [{ name: 'bug' }] }
  }
}
const startLinear = () =>
  new Promise<string>((ok) => {
    linear = createHttpServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        linearCalls.push({ path: req.url ?? '', auth: req.headers.authorization, body })
        const answer = (code: number, obj: object) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj))
        if (req.headers.authorization !== LINEAR_KEY)
          return answer(400, { errors: [{ message: 'Authentication required, not authenticated', extensions: { code: 'AUTHENTICATION_ERROR' } }] })
        const q = JSON.parse(body || '{}')
        if (String(q.query ?? '').includes('viewer')) return answer(200, { data: { viewer: { name: 'Sam Example', email: 'sam@example.com' } } })
        const issue = ISSUES[q.variables?.id]
        if (!issue) return answer(200, { data: null, errors: [{ message: 'Entity not found: Issue' }] })
        answer(200, { data: { issue } })
      })
    }).listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(linear.address() as { port: number }).port}/graphql`))
  })

const freePort = () =>
  new Promise<number>((ok) => {
    const srv = createServer().listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port
      srv.close(() => ok(port))
    })
  })

const sh = (cmd: string, args: string[], cwd = join(S, 'repo')) => execFileSync(cmd, args, { cwd, env, encoding: 'utf8' }).trim()
const shot = (name: string) => page.screenshot({ path: join(shots, `${name}.png`) })

test.beforeAll(async () => {
  S = mkdtempSync(join(tmpdir(), 'flow-app-live-'))
  for (const d of ['bin', 'home/.config/flow', 'count', 'repo', 'user-data']) mkdirSync(join(S, d), { recursive: true })
  copyFileSync(join(checkout, 'tests', 'fixtures', 'config.json'), join(S, 'home/.config/flow/config.json'))
  writeFileSync(join(S, 'home/.config/flow/machine.json'), JSON.stringify({ home_port: await freePort(), autopilot: true }))
  writeFileSync(join(S, 'home/.gitconfig'), '[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n')
  for (const n of ['claude', 'codex', 'gh', 'flow-stack', 'curl', 'pbcopy', 'chrome']) {
    writeFileSync(join(S, 'bin', n), `#!/bin/sh\nexec /usr/bin/python3 ${join(checkout, 'tests', 'fake_agent.py')} ${n} "$@"\n`)
    chmodSync(join(S, 'bin', n), 0o755)
  }
  env = {
    ...(process.env as Record<string, string>),
    HOME: join(S, 'home'), GIT_CONFIG_NOSYSTEM: '1', FLOW_NO_MERGE_HOOK: '1', FLOW_CLAUDE_BIN: join(S, 'bin/claude'),
    FLOW_CODEX_BIN: join(S, 'bin/codex'), FLOW_WORK_DIR: join(S, 'work'), FLOW_STACK_BIN: join(S, 'bin/flow-stack'),
    FAKE_COUNTER_DIR: join(S, 'count'), FLOW_NO_NOTIFY: '1', FLOW_SETUP: '0', PATH: `${join(S, 'bin')}:${process.env.PATH}`,
    FAKE_PR_BRANCH: 'feature', FAKE_PR_AUTHOR: 'priya', FAKE_THREADS: join(S, 'threads.json'), FLOW_LINEAR_API: await startLinear()
  }
  writeFileSync(join(S, 'threads.json'), '[]')
  // A repo with a teammate's PR (#7, branch feature) waiting for review.
  sh('git', ['init', '-q', '-b', 'main'])
  writeFileSync(join(S, 'repo/calc.js'), 'a\nb\nc\nd\n')
  sh('git', ['add', '.'])
  sh('git', ['commit', '-qm', 'init'])
  sh('git', ['checkout', '-qb', 'feature'])
  writeFileSync(join(S, 'repo/calc.js'), 'a\nB\nc\nd\n')
  sh('git', ['commit', '-qam', 'fix average'])
  sh('git', ['checkout', '-q', 'main'])
  // An origin to push to, as GitHub would be.
  sh('git', ['init', '-q', '--bare', join(S, 'origin.git')], S)
  sh('git', ['remote', 'add', 'origin', join(S, 'origin.git')])
  sh('git', ['push', '-q', 'origin', 'main', 'feature'])

  writeFileSync(join(S, 'user-data/settings.json'), JSON.stringify({ repos: [join(S, 'repo')] }))
  execFileSync('node', [join(root, 'scripts', 'bundle-engine.mjs'), join(S, 'bundle')])
  app = await electron.launch({
    args: [root],
    cwd: root,
    env: { ...env, FLOW_APP_BUNDLE: join(S, 'bundle'), FLOW_APP_USER_DATA: join(S, 'user-data'), FLOW_APP_INHERIT_ENV: '1', FLOW_APP_SETUP: '0', FLOW_APP_HIDDEN: '1' }
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  await page.setViewportSize({ width: 1360, height: 880 })
  // The app runs the copy it made, never the checkout.
  await expect(page.getByTestId('board')).toBeVisible({ timeout: 30_000 })
  const copies = readdirSync(join(S, 'user-data', 'engine')).filter((n) => !n.startsWith('.'))
  expect(copies).toHaveLength(1)
  flow = join(S, 'user-data', 'engine', copies[0], 'bin', 'flow')
  expect(existsSync(flow)).toBe(true)
  // flow home, started by the app, runs from that copy.
  expect(execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(join(S, 'user-data', 'engine', copies[0])) && / home /.test(l))).not.toEqual([])
})

test.afterAll(async () => {
  await app?.close()
  linear?.close()
  if (S) {
    try {
      if (flow) sh('python3', [flow, 'home', 'stop'], S)
    } catch {
      // not running
    }
    if (!process.env.FLOW_APP_LIVE_KEEP) rmSync(S, { recursive: true, force: true })
    else console.log(`kept ${S}`)
  }
})

const primary = () => page.getByTestId('primary')

test('a build card from a new card to its PR', async () => {
  test.setTimeout(240_000)
  await expect(page.getByTestId('board')).toBeVisible()
  await expect(page.getByTestId('source-note')).toHaveCount(0)
  await page.getByRole('button', { name: 'New change' }).click()
  await page.getByRole('dialog').locator('textarea').fill('Make average handle empty lists')
  await shot('b1-new-card')
  await page.getByRole('button', { name: 'Start planning' }).click()
  await expect(page.getByTestId('stop')).toContainText('Round?', { timeout: 60_000 })
  await shot('b2-planning-open-decision')

  // The open decision: answer it in the planning conversation.
  await page.locator('.stop').getByRole('button', { name: /^Use “round half up”/ }).click()
  await expect(primary()).toHaveText('Send to plan review', { timeout: 60_000 })
  await shot('b3-answered')
  // From here the card walks itself; record each step the app offers and take it.
  const seen: string[] = []
  for (let step = 0; step < 40; step++) {
    await page.waitForTimeout(2500)
    const label = (await primary().textContent())?.trim() ?? ''
    seen.push(label)
    await shot(`b-step${String(step).padStart(2, '0')}-${label.replace(/[^a-z]+/gi, '-').toLowerCase()}`)
    if (label === 'Open the PR' || label === 'Ready to commit') break
    if (await primary().isDisabled()) continue
    if (label === 'Stop the run') continue
    if (label === 'Decide the findings') {
      await primary().click()
      const fix = page.getByRole('button', { name: /^(Fix|Fix it)$/ }).first()
      if (await fix.count()) await fix.click()
      continue
    }
    await primary().click()
    // A step that opens a conversation with a message ready: send it.
    const send = page.locator('.convo').getByRole('button', { name: 'Send' })
    if (/fixes|Back to the conversation/.test(label) && (await send.count()) && (await send.isEnabled())) await send.click()
  }
  test.info().annotations.push({ type: 'steps', description: seen.join(' → ') })
  // The steps a person sees, in order (each may repeat while it runs).
  const steps = seen.filter((l, i) => l !== seen[i - 1])
  // (A run can resume by itself after the fixes, or finish between two looks, so only these always show.)
  const want = ['Send to plan review', 'Decide the findings', 'Make the fixes you decided', 'Finish and open the PR', 'Open the PR']
  expect(want.filter((w) => steps.includes(w)), seen.join(' → ')).toEqual(want)
  expect(steps.indexOf('Open the PR')).toBeGreaterThan(steps.indexOf('Finish and open the PR'))
  await expect(page.locator('.card-head').getByTestId('pr-chip')).toHaveText('#42')
  await page.getByTestId('back').click()
  await expect(page.getByTestId('column-in_review').getByTestId('tile')).toHaveCount(1)
  await shot('b9-board-finished')
})

test('a review card from the waiting list to the follow-up', async () => {
  test.setTimeout(240_000)
  await page.getByTestId('nav-review').click()
  await page.getByTestId('new').click()
  const waiting = page.getByTestId('waiting-pr')
  await expect(waiting).toHaveCount(1, { timeout: 30_000 })
  await expect(waiting).toContainText('Fix average')
  await shot('r1-waiting')
  await waiting.click()
  await expect(page.getByTestId('page-header').locator('h1')).toHaveText('Fix average', { timeout: 60_000 })
  await shot('r2-started')
  await expect(primary()).toHaveText('Stop the review')
  await expect(primary()).toHaveText('Read the change', { timeout: 60_000 })
  await shot('r2b-ready-to-read')
  await page.getByTestId('start-triage').click()
  await page.waitForTimeout(3000)
  await shot('r3-triage')
  // Raise the two serious ones, drop the rest.
  const defects = page.getByTestId('defects')
  await expect(defects.getByTestId('pick')).toHaveCount(8)
  for (const box of await defects.locator('input[type=checkbox]').all()) {
    const row = box.locator('xpath=ancestor::*[@data-testid="pick"][1]')
    if (/low/.test((await row.textContent()) ?? '')) await box.uncheck()
  }
  await expect(defects.getByTestId('apply')).toHaveText('Raise 2, drop 6')
  await shot('r4-triage-picked')
  await defects.getByTestId('apply').click()
  await expect(primary()).toHaveText('Draft the comments', { timeout: 30_000 })
  await shot('r5-to-draft')
  await primary().click()
  await expect(primary()).toHaveText('Post review', { timeout: 60_000 })
  const drafts = page.getByTestId('comments').getByTestId('draft')
  await expect(drafts).toHaveCount(2)
  await expect(page.getByTestId('hold')).toHaveCount(0) // flow posts every draft
  await shot('r6-drafts')
  await page.getByTestId('post').click()
  await expect(page.getByTestId('post-confirm')).toContainText('Post 2 comments to #7?')
  await shot('r7-post-confirm')
  await page.getByTestId('post-confirm-go').click()
  await expect(primary()).toHaveText('Waiting on priya', { timeout: 60_000 })
  await shot('r8-waiting')

  // priya answers on GitHub and pushes a fix.
  const url = 'https://github.com/acme/app/pull/7'
  writeFileSync(join(S, 'threads.json'), JSON.stringify([[1, 2, 'off by one', 'Good catch, fixed.'], [2, 2, 'empty input', 'Keeping it.']]
    .map(([n, line, body, reply]) => ({ id: `PRRT_${n}`, isResolved: false, isOutdated: false, path: 'calc.js', line, originalLine: line,
      comments: { nodes: [
        { databaseId: Number(n) * 100, author: { login: 'me' }, body, url: `${url}#discussion_r${Number(n) * 100}`, createdAt: '2026-12-11T10:00:00Z', diffHunk: '' },
        { databaseId: Number(n) * 100 + 1, author: { login: 'priya' }, body: reply, url: `${url}#discussion_r${Number(n) * 100 + 1}`, createdAt: '2026-12-11T12:00:00Z', diffHunk: '' }
      ] } }))))
  const wt = join(S, 'repo-worktrees', 'review-7')
  writeFileSync(join(wt, 'calc.js'), 'a\nB (guard empty lists)\nc\nd\n')
  sh('git', ['commit', '-qam', 'Guard empty lists'], wt)
  // Opening the card asks flow to look at the PR again.
  await page.getByTestId('back').click()
  await page.getByTestId('tile').filter({ hasText: 'Fix average' }).locator('.tile-title').click()
  await expect(primary()).toHaveText('Run follow-up', { timeout: 30_000 })
  await expect(page.locator('.card-head .pill').first()).toHaveText('New round')
  await shot('r9-author-pushed')
  await primary().click()
  await expect(page.getByTestId('thread')).toHaveCount(2, { timeout: 60_000 })
  await expect(primary()).toHaveText('Waiting on priya', { timeout: 30_000 })
  await shot('r10-followup')
  await expect(page.locator('.card-head .pill').first()).toHaveText('Waiting on author')
  await page.getByTestId('back').click()
  await expect(page.getByTestId('column-waiting_on_author').getByTestId('tile')).toHaveCount(1)
  await shot('r11-review-board')
})

test('a build card from a ticket, after connecting its tracker on This Mac', async () => {
  test.setTimeout(180_000)
  // In dark, the way the tickets e2e shots are taken.
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark'
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  // Not connected yet: the ticket is named, and the hint says which source to connect.
  await page.getByTestId('nav-build').click()
  await page.getByRole('button', { name: 'New change' }).click()
  await expect(page.getByTestId('ticket-hint')).toContainText('No tracker connected.', { timeout: 30_000 })
  await page.getByTestId('ticket-button').click()
  await page.getByTestId('ticket-search').fill('ENG-123')
  await expect(page.getByTestId('ticket-list')).toContainText('Connect Linear to use this ticket.', { timeout: 30_000 })
  await shot('t1-not-connected')
  await page.getByTestId('ticket-search').press('Escape')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  // Connect with a key: one Linear turns down, then the right one.
  await page.getByTestId('nav-machine').click()
  const row = page.locator('[data-testid=connection][data-source=linear]')
  await expect(row).toHaveAttribute('data-connected', 'false', { timeout: 30_000 })
  await row.getByTestId('connection-connect').click()
  await row.getByTestId('connection-key').fill('lin_api_wrong_key')
  await row.getByTestId('connection-save').click()
  await expect(row.getByTestId('connection-error')).toBeVisible({ timeout: 30_000 })
  await expect(row.getByTestId('connection-error')).not.toContainText('lin_api_wrong_key')
  await shot('t2-key-refused')
  await row.getByTestId('connection-key').fill(LINEAR_KEY)
  await row.getByTestId('connection-save').click()
  await expect(row).toHaveAttribute('data-connected', 'true', { timeout: 30_000 })
  await expect(row.getByTestId('connection-account')).toHaveText('Connected as Sam Example')
  await expect(page.locator('body')).not.toContainText(LINEAR_KEY)
  await shot('t3-connected')

  // The ticket shows under the box, with the branch Flow will use.
  await page.getByTestId('nav-build').click()
  await page.getByRole('button', { name: 'New change' }).click()
  await page.getByTestId('ticket-button').click()
  await page.getByTestId('ticket-search').fill('ENG-123')
  await expect(page.locator('[data-testid=ticket-list] [data-title="From the link"]')).toContainText('Fix the login', { timeout: 30_000 })
  await page.getByTestId('ticket-search').press('Enter')
  const preview = page.getByTestId('ticket-card')
  await expect(preview).toContainText('Fix the login')
  await expect(preview.getByTestId('ticket-state')).toHaveText('In Progress')
  await expect(page.getByTestId('summary')).toContainText('branch eng-123-fix-the-login')
  await shot('t4-ticket-preview')
  await page.getByTestId('start').click()

  // The card takes the ticket's title and shows its key; flow made Linear's branch and read the ticket into the plan.
  await expect(page.getByTestId('change-title')).toHaveText('Fix the login', { timeout: 60_000 })
  await expect(page.locator('.card-head').getByTestId('ticket-chip')).toHaveText('ENG-123', { timeout: 60_000 })
  await shot('t5-card')
  expect(sh('git', ['branch', '--list', 'eng-123-fix-the-login'])).toContain('eng-123-fix-the-login')
  const ticketMd = readdirSync(join(S, 'work'), { recursive: true, encoding: 'utf8' }).filter((p) => p.endsWith('ticket.md')).map((p) => join(S, 'work', p))
  expect(ticketMd).toHaveLength(1)
  expect(readFileSync(ticketMd[0], 'utf8')).toContain('one minute')
  // Planning runs from it, as from words.
  await expect(page.getByTestId('stop')).toContainText('Round?', { timeout: 60_000 })
  await shot('t6-planning')
  // The key went to Linear only, and only in the Authorization header.
  expect(linearCalls.length).toBeGreaterThan(0)
  expect(linearCalls.every((c) => c.path === '/graphql' && !c.body.includes(LINEAR_KEY) && !c.body.includes('lin_api_wrong_key'))).toBe(true)
  expect(new Set(linearCalls.map((c) => c.auth))).toEqual(new Set([LINEAR_KEY, 'lin_api_wrong_key']))
})

test('the chat on the real engine: a pasted screenshot reaches the agent as an image block; Stop, then carry on', async () => {
  test.setTimeout(180_000)
  // The ticket's card, in planning: its planning chat.
  await page.getByRole('button', { name: 'Conversation', exact: true }).click()
  const box = page.getByTestId('composer-input')
  await expect(box).toBeVisible()
  const before = await page.getByTestId('turn').count()
  await box.click()
  await box.evaluate(async (el) => {
    const c = document.createElement('canvas')
    c.width = 3136
    c.height = 1200
    const g = c.getContext('2d')!
    g.fillStyle = '#3b82f6'
    g.fillRect(0, 0, c.width, c.height)
    const blob = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  // Uploaded to the engine: the chip is ready only once flow kept the file.
  await expect(page.getByTestId('attachment-chip')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
  await box.fill('The login page looks like this after a minute.')
  await shot('c1-attached')
  await box.press('Enter')
  await expect(page.getByTestId('turn')).toHaveCount(before + 1, { timeout: 30_000 })
  const turn = page.getByTestId('turn').last()
  await expect(turn).toHaveAttribute('data-state', 'done', { timeout: 60_000 })
  // The message shows its thumbnail, read back from the task's attachments folder.
  const thumb = turn.getByTestId('sent-image').locator('img')
  await expect(thumb).toBeVisible()
  expect(await thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(1568)
  await shot('c2-sent')

  // The stand-in Claude got one stream-json user message: the picture as an image block (the app's PNG) and the words.
  const inputs = readFileSync(join(S, 'count', 'stream-input.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  expect(inputs).toHaveLength(1)
  expect(inputs[0]).toMatchObject({ type: 'user', role: 'user' })
  const blocks = inputs[0].content as { type: string; text?: string }[]
  expect(blocks.map((b) => b.type).sort()).toEqual(['image', 'text'])
  expect(blocks.find((b) => b.type === 'image')).toMatchObject({ source_type: 'base64', media_type: 'image/png', head: '89504e470d0a1a0a' })
  expect(blocks.find((b) => b.type === 'text')!.text).toContain('The login page looks like this after a minute.')
  // flow kept the file in the task's attachments folder.
  const kept = readdirSync(join(S, 'work'), { recursive: true, encoding: 'utf8' }).filter((p) => /attachments\/[^/]+\.png$/.test(p))
  expect(kept).toHaveLength(1)

  // Stop: a turn that would run for a minute ends at Esc, through flow, and the session carries on.
  writeFileSync(join(S, 'count', 'turn-sleep'), '60')
  await box.fill('Check every page that logs out')
  await box.press('Enter')
  await expect(page.getByTestId('stop-turn')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'running', { timeout: 30_000 })
  await page.waitForTimeout(1500)
  await shot('c3-working')
  const stoppedAt = Date.now()
  await box.press('Escape')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'stopped', { timeout: 30_000 })
  expect(Date.now() - stoppedAt).toBeLessThan(20_000)
  await expect(page.getByTestId('turn-stopped').last()).toHaveText('Stopped')
  await expect(page.getByTestId('stop-turn')).toHaveCount(0)
  await expect(page.getByTestId('chat-error')).toHaveCount(0)
  await shot('c4-stopped')
  rmSync(join(S, 'count', 'turn-sleep'))
  await box.fill('Only the login page, then')
  await box.press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 60_000 })
  await expect(page.getByTestId('user-message').last()).toContainText('Only the login page, then')
  await shot('c5-carried-on')
})
