// A chat on another machine (design.md section 37, "On another machine"): New chat says where the chat runs, this
// computer unless the person picks one of their other machines; a chat started on a machine is that machine's Flow's
// (its messages, its answers, the repositories it reads, which it knows by their GitHub names), and it sits in the one
// list of chats with its machine named. A repository that is only a folder on this computer is refused for a machine
// in plain words, the terminal button in such a chat is a terminal on its machine, and a machine that can't be reached
// keeps its chats listed as they last were and says so.
//
// Three machines beside this one, as the demo lists them (FLOW_APP_DEMO_MACHINES): mini is reached the way a real one
// is, through the stand-in ssh (tests/helpers/fake-ssh), with a small flow home here on a port only the "machine" has,
// which keeps chats; inference-2 and build-box are the demo's own. No real host, nothing in ~/.ssh.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { join } from 'node:path'
import { closeApp } from '../helpers/close-app.mts'
import { expectWhole } from '../helpers/whole.mts'

const root = join(import.meta.dirname, '..', '..')
const fakeSsh = join(root, 'tests', 'helpers', 'fake-ssh')
const shots = join(root, 'docs', 'ux')
const HOST = 'mini'
const TOKEN = 'tok-chat'
// Only the machine has this port: nothing listens on it on this computer.
const REMOTE_PORT = 8392
const TMP = '/tmp/flow-e2e'

interface There {
  id: string
  title: string
  repos: { name: string; repo: string | null; github: string | null; branch: string | null; pr: null }[]
  created: string
  updated: string
  turns: number
  running: boolean
  closed: boolean
  cards: never[]
  proposal: null
}

let dir: string
let server: Server
let app: ElectronApplication
let page: Page
/** What the machine's Flow was asked, in order: `POST /api/chats {…}`. */
const asked: string[] = []
/** The machine's chats and what was said in each. */
const chats: There[] = []
const said = new Map<string, unknown[]>()

/** A picture the machine's chat made: six bars, as a PNG. */
const CHART = (() => {
  const [w, h, bars] = [360, 160, [40, 72, 56, 104, 88, 132]]
  const rows = Buffer.alloc(h * (1 + w * 3), 0xff)
  for (let y = 0; y < h; y++) {
    rows[y * (1 + w * 3)] = 0
    for (let x = 0; x < w; x++) {
      const bar = bars[Math.floor(x / 60)]
      if (x % 60 >= 12 && x % 60 < 48 && h - y <= bar) rows.set([37, 99, 235], y * (1 + w * 3) + 1 + x * 3)
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [len, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    len.writeUInt32BE(data.length)
    sum.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
})()

const exchange = (at: string, question: string, answer: string) => {
  const id = `msg_there_${at.replace(/\W/g, '')}`
  return [
    { type: 'flow', event: 'turn_start', at, text: question },
    { type: 'stream_event', event: { type: 'message_start', message: { id } } },
    { type: 'assistant', message: { id, content: [{ type: 'text', text: answer }] } },
    { type: 'result', subtype: 'success', duration_ms: 1200 },
    { type: 'flow', event: 'turn_end', code: 0, at }
  ]
}

test.beforeAll(async () => {
  mkdirSync(TMP, { recursive: true })
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'flow-app-chat-machines-')))
  for (const d of ['ssh', 'cm', 'engine/bin', 'user-data', 'home', 'mini-home']) mkdirSync(join(dir, d), { recursive: true })
  writeFileSync(join(dir, 'home', '.profile'), "PS1='$ '; export PS1\n")
  writeFileSync(join(dir, 'mini-home', '.profile'), "PS1='mini$ '; export PS1\n")
  writeFileSync(join(dir, 'ssh', `env-${HOST}`), [`HOME=${join(dir, 'mini-home')}`, 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'SHELL=/bin/sh', 'ENV=', 'LANG=C'].join('\n'))
  // Two repositories on this computer: one that is on GitHub, and one that is only a folder here.
  writeFileSync(join(dir, 'user-data', 'settings.json'), JSON.stringify({ repos: ['/fixture/repo', '/fixture/notes'] }))

  // The machine already has a chat of its own, from before.
  chats.push({ id: 'rc-nightly', title: 'How does the nightly export pick its batch size?', repos: [{ name: 'api', repo: '/srv/acme/api', github: 'acme/api', branch: null, pr: null }],
    created: '2026-12-29T08:00:00Z', updated: '2026-12-29T08:05:00Z', turns: 1, running: false, closed: false, cards: [], proposal: null })
  said.set('rc-nightly', exchange('2026-12-29T08:05:00Z', 'How does the nightly export pick its batch size?', 'It reads EXPORT_BATCH, 500 unless it is set.'))

  // The machine's flow home: no cards, and its chats (GET/POST /api/chats, a chat with its lines, a turn, branches).
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' })
      res.end(JSON.stringify(body))
    }
    const body = (then: (v: Record<string, unknown>) => void) => {
      const chunks: Buffer[] = []
      req.on('data', (d: Buffer) => chunks.push(d))
      req.on('end', () => then(JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>))
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: 'unauthorized' })
    if (url.pathname === '/api/machine') return send(200, { flow: { commit: 'chat' } })
    if (url.pathname === '/api/tasks') return send(200, [])
    if (url.pathname === '/api/queue') return send(200, { cards: [] })
    if (url.pathname === '/api/chats' && req.method === 'GET') return send(200, { chats })
    if (url.pathname === '/api/chats' && req.method === 'POST') {
      return body((v) => {
        asked.push(`POST /api/chats ${JSON.stringify(v)}`)
        const repos = (Array.isArray(v.repos) ? v.repos : []) as { repo?: string; github?: string; branch?: string }[]
        // The machine knows a repository by its GitHub name, and has its own copy of it.
        if (repos.some((r) => !r.github)) return send(400, { error: 'no such repository on this machine' })
        const at = new Date().toISOString()
        const chat: There = { id: `rc-${chats.length + 1}`, title: '', repos: repos.map((r) => ({ name: r.github!.split('/').pop()!, repo: `/srv/${r.github}`, github: r.github!, branch: r.branch ?? null, pr: null })),
          created: at, updated: at, turns: 0, running: false, closed: false, cards: [], proposal: null }
        chats.unshift(chat)
        said.set(chat.id, [])
        send(201, chat)
      })
    }
    if (url.pathname === '/api/chats/branches') {
      asked.push(`GET /api/chats/branches ${url.searchParams.get('repo')}`)
      return send(200, { default_branch: 'main', checked_out: 'main', branches: [{ name: 'main', committed_at: '2026-12-29T07:00:00Z', local: true }, { name: 'there/only-on-mini', committed_at: '2026-12-28T07:00:00Z', local: true }] })
    }
    const file = /^\/api\/chats\/([^/]+)\/files\/(.+)$/.exec(url.pathname)
    if (file) {
      asked.push(`GET file ${decodeURIComponent(file[1])} ${file[2]}`)
      if (!chats.some((c) => c.id === decodeURIComponent(file[1])) || file[2] !== 'chart.png') return send(404, { error: 'no such file' })
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': CHART.length, Connection: 'close' })
      return res.end(CHART)
    }
    const one = /^\/api\/chats\/([^/]+)(\/[a-z]+)?$/.exec(url.pathname)
    const chat = one && chats.find((c) => c.id === decodeURIComponent(one[1]))
    if (one && !chat) return send(404, { error: 'no such chat' })
    if (chat && !one![2]) return send(200, { chat, lines: said.get(chat.id) ?? [] })
    if (chat && one![2] === '/warm' && req.method === 'POST') {
      asked.push(`POST /api/chats/${chat.id}/warm`)
      return send(200, {})
    }
    if (chat && one![2] === '/turn' && req.method === 'POST') {
      return body((v) => {
        const message = String(v.message ?? '')
        asked.push(`POST /api/chats/${chat.id}/turn ${message}`)
        // Asked for a chart, its agent makes one in the chat's own folder there and shows it.
        const answer = /chart/.test(message) ? `Here it is: ![Numbers by month](/home/tester/work/.chats/${chat.id}/files/chart.png)`
          : `mini here: ${chat.repos.map((r) => r.repo).join(', ') || 'no repository'}.`
        const lines = exchange(new Date().toISOString(), message, answer)
        said.get(chat.id)!.push(...lines)
        if (!chat.title) chat.title = message
        chat.turns += 1
        chat.updated = new Date().toISOString()
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson', Connection: 'close' })
        res.end(lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
      })
    }
    // Anything newer than this stand-in: a Flow from before it, as the app reads one.
    send(404, { error: 'no such endpoint' })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as { port: number }).port

  // `flow machine home <host> --json`, as the engine answers it.
  const flow = join(dir, 'engine', 'bin', 'flow')
  writeFileSync(flow, `#!/bin/sh\n[ "$1 $2 $4" = "machine home --json" ] || exit 2\n` +
    `echo '{"host": "'$3'", "remote_port": ${REMOTE_PORT}, "token": "${TOKEN}", "version": "chat"}'\n`)
  chmodSync(flow, 0o755)
  chmodSync(join(fakeSsh, 'ssh'), 0o755)

  app = await electron.launch({
    args: [process.env.FLOW_APP_E2E_APP || root],
    cwd: root,
    env: {
      ...process.env, FLOW_APP_DATA: 'fixtures', FLOW_APP_HIDDEN: '1', FLOW_APP_USER_DATA: join(dir, 'user-data'), FLOW_APP_SPEED: '20', FLOW_APP_DEMO_SPEED: '3',
      FLOW_APP_INHERIT_ENV: '1', SHELL: '/bin/sh', HOME: join(dir, 'home'), ENV: '', BASH_ENV: '', TMPDIR: TMP,
      FLOW_APP_DEMO_MACHINES: '1', FLOW_APP_MACHINES: HOST, FLOW_APP_ENGINE: join(dir, 'engine'), FLOW_APP_SSH_CONTROL: join(dir, 'cm', '%h'),
      PATH: `${fakeSsh}:${process.env.PATH}`, FAKE_SSH_DIR: join(dir, 'ssh'), FAKE_SSH_PORTMAP: `${REMOTE_PORT}=${port}`
    } as Record<string, string>
  })
  await app.evaluate(({ shell }) => {
    shell.openExternal = async () => {}
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log('pageerror:', (e.stack ?? e.message).slice(0, 1500)))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.evaluate(() => localStorage.clear())
})

test.afterAll(async () => {
  await closeApp(app)
  server?.close()
  rmSync(dir, { recursive: true, force: true })
})

test.describe.configure({ mode: 'serial' })

async function shot(name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.waitForTimeout(250)
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))
    writeFileSync(join(shots, `chat-machines-${name}-${theme}.png`), Buffer.from(png, 'base64'))
  }
  await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = 'light'))
  await page.emulateMedia({ colorScheme: 'light' })
}

const rows = () => page.getByTestId('repo-chat-row')
const box = () => page.getByTestId('composer-input')
const dialog = () => page.getByTestId('new-chat')
const on = () => page.getByTestId('chat-on-value')
const choices = () => page.getByTestId('chat-on-machine')
const pickMachine = async (id: string) => {
  await page.getByTestId('chat-on-button').click()
  await page.locator(`[data-testid=chat-on-machine][data-machine="${id}"]`).click()
  await expect(page.getByTestId('chat-on-menu')).toHaveCount(0)
}
const pickRepo = async (name: string) => {
  await page.getByTestId('chat-repo').click()
  await page.getByTestId('chat-repo-search').fill(name)
  await page.getByTestId('chat-repo-option').filter({ hasText: name }).first().click()
}
const newChat = async () => {
  await page.getByTestId('nav-chat').click()
  await page.getByTestId('repo-chat-new').click()
  await expect(dialog()).toBeVisible()
}

test('one list of chats: a machine’s chats sit with this computer’s, each saying its machine', async () => {
  await page.getByTestId('nav-chat').click()
  await expect(page.getByTestId('chats-page')).toBeVisible()
  // This computer's two open chats, and the one mini has from before.
  await expect(rows()).toHaveCount(3)
  const there = rows().filter({ hasText: 'How does the nightly export pick its batch size?' })
  await expect(there.getByTestId('repo-chat-row-machine')).toHaveText(HOST)
  await expect(rows().filter({ hasText: 'Could people download their invoices as PDFs?' }).getByTestId('repo-chat-row-machine')).toHaveCount(0)
  // Opened, it is the machine's conversation, and its header names the machine.
  await there.click()
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('How does the nightly export pick its batch size?')
  await expect(page.getByTestId('repo-chat-machine')).toHaveText(HOST)
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['acme/api'])
  await expect(page.getByTestId('turn')).toHaveCount(1)
  await expect(page.getByTestId('chat')).toContainText('It reads EXPORT_BATCH, 500 unless it is set.')
  await expect(page.getByTestId('repo-chat-offline')).toHaveCount(0)
})

test('New chat runs on this computer unless another machine is picked, and lists them all', async () => {
  await newChat()
  await expect(on()).toHaveText('Runs on this Mac')
  expect(await on().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await expect(page.getByTestId('chat-on-note')).toHaveCount(0)
  await page.getByTestId('chat-on-button').click()
  await expectWhole(page.getByTestId('chat-on-menu'))
  await expect(choices()).toHaveText(['This Mac', 'inference-2', 'mini', 'build-boxnot reachable'])
  await expect(page.locator('[data-testid=chat-on-machine][data-machine="local"]')).toHaveAttribute('aria-checked', 'true')
  await shot('pick')
  await page.locator(`[data-testid=chat-on-machine][data-machine="${HOST}"]`).click()
  await expect(on()).toHaveText('Runs on mini')
  // The line has its words whole, whichever machine it names.
  expect(await on().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await expect(page.getByTestId('chat-on-note')).toHaveText('mini reads each repository as it is on GitHub, not this Mac’s copy.')
  // And back: nothing is said about GitHub for a chat here.
  await pickMachine('local')
  await expect(on()).toHaveText('Runs on this Mac')
  await expect(page.getByTestId('chat-on-note')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog()).toHaveCount(0)
})

test('a chat started on a machine is that machine’s: it gets the GitHub name, answers there, and says where it is', async () => {
  await newChat()
  await pickRepo('acme/app')
  await pickMachine(HOST)
  // The branches offered are the machine's, asked of it by the GitHub name.
  await page.getByTestId('chat-branch').click()
  await expect(page.getByTestId('chat-branch-option').filter({ hasText: 'there/only-on-mini' })).toBeVisible()
  expect(asked).toContain('GET /api/chats/branches acme/app')
  await page.keyboard.press('Escape')
  await shot('new')
  await page.getByTestId('chat-start').click()
  await expect(dialog()).toHaveCount(0)
  // The machine was asked by the GitHub name alone: this computer's folder means nothing there.
  expect(asked).toContain('POST /api/chats {"repos":[{"github":"acme/app"}]}')
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('New chat')
  await expect(page.getByTestId('repo-chat-machine')).toHaveText(HOST)
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['acme/app'])

  // A message goes to the machine, which answers from its own copy; the box in use already had it get ready there.
  await box().fill('Where do invoices get their numbers?')
  await expect.poll(() => asked).toContain('POST /api/chats/rc-2/warm')
  await box().press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(page.getByTestId('chat')).toContainText('mini here: /srv/acme/app.')
  expect(asked).toContain('POST /api/chats/rc-2/turn Where do invoices get their numbers?')
  await expect(page.getByTestId('repo-chat-heading')).toHaveText('Where do invoices get their numbers?')
  const row = rows().filter({ hasText: 'Where do invoices get their numbers?' })
  await expect(row.getByTestId('repo-chat-row-machine')).toHaveText(HOST)
  await expect(rows()).toHaveCount(4)
  await shot('open')

  // Kept there: the app opened again reads the same conversation from the machine.
  await page.reload()
  await page.getByTestId('nav-chat').click()
  await rows().filter({ hasText: 'Where do invoices get their numbers?' }).click()
  await expect(page.getByTestId('chat')).toContainText('mini here: /srv/acme/app.')
  await expect(page.getByTestId('repo-chat-machine')).toHaveText(HOST)
})

test('the machine named in a chat opens that machine’s page', async () => {
  await page.getByTestId('nav-chat').click()
  await rows().filter({ hasText: 'Where do invoices get their numbers?' }).click()
  await page.getByTestId('repo-chat-machine').click()
  await expect(page.getByTestId('machine-detail')).toHaveAttribute('data-machine', HOST)
})

test('a repository that is only a folder here can’t be chatted about on a machine, and the dialog says what to do', async () => {
  await newChat()
  await pickRepo('notes')
  await pickMachine(HOST)
  const before = asked.length
  await page.getByTestId('chat-start').click()
  await expect(dialog().getByRole('alert')).toHaveText('notes is only on this Mac, so mini can’t read it. Put it on GitHub first, or chat on this Mac.')
  expect(asked.slice(before).filter((a) => a.startsWith('POST'))).toEqual([])
  // On this computer it starts as it always did.
  await pickMachine('local')
  await expect(dialog().getByRole('alert')).toHaveCount(0)
  await page.getByTestId('chat-start').click()
  await expect(dialog()).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-machine')).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-repo')).toHaveText(['notes'])
})

test('the terminal button in a machine’s chat is a terminal on that machine', async () => {
  await page.getByTestId('nav-chat').click()
  await rows().filter({ hasText: 'Where do invoices get their numbers?' }).click()
  await expect(page.getByTestId('terminal-button')).toHaveAttribute('title', /^Terminal on mini \(/)
  // A chat here keeps this computer's.
  await rows().filter({ hasText: 'Could people download their invoices as PDFs?' }).click()
  await expect(page.getByTestId('terminal-button')).not.toHaveAttribute('title', /mini/)
})

test('a picture a machine’s chat made shows in its reply, read from that machine', async () => {
  await page.getByTestId('nav-chat').click()
  await rows().filter({ hasText: 'Where do invoices get their numbers?' }).click()
  await box().fill('Draw a chart of them by month.')
  await box().press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  const image = page.getByTestId('chat-image')
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(360)
  expect(asked).toContain('GET file rc-2 chart.png')
})

test('a chat on a demo machine works too, and says its machine', async () => {
  await newChat()
  await pickMachine('inference-2')
  await page.getByTestId('chat-start').click()
  await expect(dialog()).toHaveCount(0)
  await expect(page.getByTestId('repo-chat-machine')).toHaveText('inference-2')
  await box().fill('What would it take to add dark mode?')
  await box().press('Enter')
  await expect(page.getByTestId('turn').last()).toHaveAttribute('data-state', 'done', { timeout: 20_000 })
  await expect(rows().filter({ hasText: 'What would it take to add dark mode?' }).getByTestId('repo-chat-row-machine')).toHaveText('inference-2')
  // Nothing of it went to mini.
  expect(asked.filter((a) => a.includes('dark mode'))).toEqual([])
})

test('a machine that can’t be reached keeps its chats listed as they last were, says so, and comes back', async () => {
  await page.getByTestId('nav-chat').click()
  const row = rows().filter({ hasText: 'Where do invoices get their numbers?' })
  await row.click()
  writeFileSync(join(dir, 'ssh', `down-${HOST}`), '')
  await expect(row.getByTestId('repo-chat-row-offline')).toHaveText('not reachable', { timeout: 60_000 })
  await expect(page.getByTestId('repo-chat-offline')).toHaveText('Can’t reach mini right now. This is the chat as it last was.')
  // This computer's chats are as they were.
  await expect(rows().filter({ hasText: 'Could people download their invoices as PDFs?' })).toHaveCount(1)
  await expect(rows().filter({ hasText: 'How does the nightly export pick its batch size?' }).getByTestId('repo-chat-row-offline')).toHaveText('not reachable')
  await shot('offline')
  // A message sent meanwhile never reached the machine: it is back in the box with why, and nothing shows as running.
  const before = asked.length
  const turns = await page.getByTestId('turn').count()
  await box().fill('Still there?')
  await box().press('Enter')
  await expect(page.getByTestId('chat-error')).toBeVisible()
  await expect(box()).toHaveValue('Still there?')
  await expect(page.getByTestId('stop-turn')).toHaveCount(0)
  await expect(page.getByTestId('turn')).toHaveCount(turns)
  expect(asked.slice(before).filter((a) => a.includes('Still there?'))).toEqual([])
  await box().fill('')
  rmSync(join(dir, 'ssh', `down-${HOST}`))
  await expect(row.getByTestId('repo-chat-row-offline')).toHaveCount(0, { timeout: 90_000 })
  await expect(page.getByTestId('repo-chat-offline')).toHaveCount(0)
  await expect(row.getByTestId('repo-chat-row-machine')).toHaveText(HOST)
})
