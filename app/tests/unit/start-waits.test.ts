// A start that waits for a machine's Flow to be updated (design.md section 13, "Every machine on this Mac's Flow"): a
// change queued for that machine, a review started there from the inbox or New review. Every place that says so says
// it in the one shared line (shared/waiting.ts), with Cancel beside it; no view words it itself, so they can't drift.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { QueuedCard } from '../../src/shared/machines'
import { queuedLine, queuedTileLine } from '../../src/shared/machines'
import { updateWaitLine, updateWaitThen } from '../../src/shared/waiting'
import { apiError, plainError } from '../../src/shared/errors'
import REASONS from '../../../lib/flowreasons.json'

vi.mock('../../src/renderer/src/api', () => ({ flow: () => ({}), usePoll: () => [[], () => {}] }))
const { QueuedTile } = await import('../../src/renderer/src/components/Queue')
const { DemoInbox } = await import('../../src/main/fixtures-inbox')
const { DemoMachines } = await import('../../src/main/fixtures-machines')

const SRC = join(import.meta.dirname, '../../src')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []))
const sources = files(SRC).filter((f) => f !== join(SRC, 'shared/waiting.ts')).map((f) => [relative(SRC, f), readFileSync(f, 'utf8')] as const)
const read = (f: string) => readFileSync(join(SRC, f), 'utf8')
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

const UPDATING = 'build-box is updating its Flow to 0.5.8'

describe('a start that waits for its machine’s Flow update', () => {
  it('is said in one line, short on a tile and with what happens then where there is room', () => {
    expect(updateWaitLine('build-box')).toBe('Waiting for build-box to finish updating Flow.')
    expect(updateWaitThen('build-box')).toBe('Waiting for build-box to finish updating Flow. It starts there by itself then.')
    // A change queued for that machine, or for the only one placement could pick: on its page and on its tile.
    for (const reason of [UPDATING, 'No machine has room: build-box (updating its Flow to 0.5.8)']) {
      expect(queuedLine(reason)).toBe(updateWaitThen('build-box'))
      expect(queuedTileLine({ reason, position: 2 })).toBe(updateWaitLine('build-box'))
    }
  })

  it('guard: no view words it itself', () => {
    // The sentence's own words: the wait ("to finish updating Flow") and what follows it ("starts there by itself").
    expect(sources.filter(([, text]) => /finish(?:es)? updating|starts there by itself/i.test(text)).map(([f]) => f)).toEqual([])
  })

  it('guard: every place that says it reads the shared line', () => {
    const uses: [string, RegExp[]][] = [
      // The Build board's tile and New change's page, for a queued change.
      ['renderer/src/components/Queue.tsx', [/queuedTileLine\(c\)/]],
      ['renderer/src/components/NewCard.tsx', [/queuedLine\(queued\.reason/]],
      // The inbox's tile and preview, and New review, for a review's start.
      ['renderer/src/components/Inbox.tsx', [/updateWaitLine\(pr\.startWaits/, /updateWaitThen\(pr\.startWaits\)/]],
      ['renderer/src/components/NewReview.tsx', [/updateWaitThen\(l\.machine\)/]]
    ]
    for (const [f, res] of uses) for (const re of res) expect(read(f), `${f} reads ${re}`).toMatch(re)
  })

  it('the Build board’s tile says it, with Cancel beside it', () => {
    const c: QueuedCard = { id: 'Q1', state: 'queued', reason: UPDATING, repos: ['shop'], queued_at: null, machine: null, task: null, error: null,
      ticket: null, notes: 'Archive old orders', on: 'build-box', position: 1 }
    const html = renderToStaticMarkup(createElement(QueuedTile, { c, onChange: () => {} }))
    expect(words(html)).toContain(`${updateWaitLine('build-box')} Queued Cancel`)
    expect(html).toMatch(/<button[^>]*data-testid="queued-cancel"/)
  })
})

describe('Runs on changed while a start waits', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const demoWith = (updating: Set<string>, made: string[], speed = 50) =>
    Object.assign(new DemoInbox('prs', speed, async (url) => (made.push(url), 'review-x')), { updatingNow: (m: string) => updating.has(m) })

  it('moves the start there: waiting there if that machine is updated too, else at once (flow home does the same)', async () => {
    const made: string[] = []
    const demo = demoWith(new Set(['build-box', 'mini']), made)
    const [pr] = (await demo.inbox()).prs
    const waits = async () => (await demo.inbox()).prs.find((p) => p.key === pr.key)!.startWaits
    await demo.startReview(pr.key, 'build-box')
    await sleep(50)
    expect(await waits()).toBe('build-box')
    expect(await demo.startReview(pr.key, 'mini')).toEqual({ card: null })
    await sleep(250)
    expect(await waits()).toBe('mini')
    expect(made).toEqual([])
    // A machine with room: made there now, though both updates still run.
    await demo.startReview(pr.key, 'local')
    await sleep(400)
    expect(made).toEqual([pr.url])
  })

  it('once handed over it stays, and says where it is being made', async () => {
    const demo = demoWith(new Set(), [], 1)
    const [pr] = (await demo.inbox()).prs
    await demo.startReview(pr.key, 'local')
    await sleep(10)
    expect(await demo.startReview(pr.key, 'local')).toEqual({ card: null })
    await expect(demo.startReview(pr.key, 'build-box')).rejects.toThrow('it is already being made on this Mac')
    await expect(demo.cancelStart(pr.key)).rejects.toThrow("it is being made there already, so it can't be taken back now")
  })

  it('guard: every Runs on picker of a start that can wait moves the start', () => {
    // The views that use the picker (components/RunsOn.tsx), not the lanes' `RunsOn` type (shared/lanes.ts).
    const pickers = sources.filter(([f, text]) => f.startsWith('renderer/') && /from '[./]*(components\/)?RunsOn'/.test(text)).map(([f]) => f)
    // New change's picker closes with its form when the change starts; it then waits on its own page and its Build
    // board tile, with Cancel. Every other picker is a review's start, which Runs on moves (Inbox.tsx useStartMachine).
    const starts = pickers.filter((f) => f !== 'renderer/src/components/NewCard.tsx')
    expect(starts.sort()).toEqual(['renderer/src/components/Inbox.tsx', 'renderer/src/components/NewReview.tsx'])
    for (const f of starts) {
      expect(read(f), f).toMatch(/\[machine, pickMachine\] = useStartMachine\(/)
      expect(read(f), f).toMatch(/<RunsOn [^>]*value=\{machine\} onChange=\{pickMachine\}/)
    }
  })
})

describe('a Cancel on a waiting change that Flow refuses', () => {
  const STARTED = 'It already started, so it can’t be cancelled from the queue. Stop it or delete it from its card on the Build board.'
  const GONE = 'It isn’t in the queue any more, so there is nothing to cancel.'
  const ID = /\bQ\d+\b/

  it('says why, and what to do instead, in plain words, never the queue’s id', async () => {
    // flow home's answers (lib/flowmachines.py Queue.cancel), as its tile and New change's page show them.
    const answer = (status: number, reason: 'failed.queue_started' | 'failed.queue_gone') =>
      plainError(apiError(status, JSON.stringify({ error: REASONS[reason].terminal, reason })))
    const said = [answer(409, 'failed.queue_started'), answer(409, 'failed.queue_gone'), answer(404, 'failed.queue_gone')]
    expect(said).toEqual([STARTED, GONE, GONE])
    // The demo's queue refuses the same way: one that started, one cancelled already, one never queued.
    vi.stubEnv('FLOW_APP_DEMO_FREE_MS', '1')
    try {
      const demo = new DemoMachines('full', 50, async () => 'archive-old-orders', async () => [])
      for (const description of ['Archive old orders', 'Rename teams'])
        await demo.create({ repo: '/src/shop', github: 'acme/shop', description, machine: 'auto' } as never, () => {})
      await new Promise((r) => setTimeout(r, 5))
      const [first, second] = await demo.queue()
      expect([first.state, second.state]).toEqual(['starting', 'queued'])
      const refused = (id: string) => demo.cancel(id).then(() => null, (e: Error) => plainError(e.message))
      expect(await refused(first.id)).toBe(STARTED)
      expect(await refused(second.id)).toBeNull()
      expect(await refused(second.id)).toBe(GONE)
      expect(await refused('Q9')).toBe(GONE)
      expect([...said, STARTED, GONE].filter((t) => ID.test(t))).toEqual([])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('guard: its tile and New change’s page show Flow’s reason as said, never the raw answer', () => {
    for (const f of ['renderer/src/components/Queue.tsx', 'renderer/src/components/NewCard.tsx']) {
      expect(read(f), f).toMatch(/flow\(\)\.machines\.cancel\(/)
      expect(read(f), f).toMatch(/Error\(plainError\(r\.error\)\)/)
      expect(read(f), f).not.toMatch(/\$\{r\.error\}|couldnt\('cancel/)
    }
  })
})
