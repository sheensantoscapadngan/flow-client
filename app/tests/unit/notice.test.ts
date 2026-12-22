// What a notification says and where it leads (shared/notice.ts, design.md "Notifications"): for every demo card, the
// sentence its own Next panel shows, and what it asks under keys that hold while words change; plain words for the rest.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FixtureSource } from '../../src/main/fixtures'
import { toWalkthrough } from '@shared/behaviour'
import { displayText } from '@shared/display'
import { changeContext, choicesLeft, plainStop } from '@shared/nextcontext'
import { cardAsk, cardWords, manyWords, newAsks, NOTICE_DEFAULTS, noticeSettings, placeOfNext, prWords } from '@shared/notice'
import type { OpenItem, OpenView } from '@shared/open'
import { cardRecord } from '@shared/record'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'

const ROOT = join(import.meta.dirname, '..', '..')
const demo = new FixtureSource(join(ROOT, 'fixtures'), 1)
const cards = async () => Promise.all((await demo.tasks()).map(async (t) => ({ t, s: await demo.task(t.name), w: toWalkthrough(await demo.walkthrough(t.name).catch(() => null)) })))
const byName = async (name: string) => (await cards()).find((c) => c.t.name === name)!

const withOpen = (s: TaskStatus, items: Partial<OpenItem>[]): TaskStatus => ({ ...s, open: {
  items: items.map((i) => ({ title: '', tab: 'decisions', source: 'current', needs: true, blocks: [], ...i })) as OpenItem[],
  counts: { tabs: { decisions: items.length }, needs: items.length, look: 0, kinds: {}, blocks: {} }, choices_listed: true
} as OpenView })

describe('what a card asks', () => {
  it('is what its Next panel says, for every demo change that asks something, and nothing for the rest', async () => {
    const said: Record<string, string | null> = {}
    for (const { t, s, w } of await cards()) {
      const ask = cardAsk(s, { walkthrough: w })
      said[t.name] = ask?.says ?? null
      if (t.kind === 'review' || !ask) continue
      const record = cardRecord(s)
      expect(ask.says, t.name).toBe(nextView(s, { ...changeContext(s, record, { choices: choicesLeft(w, record, 'build') }), plainError: plainStop }).says)
      expect(ask.asks.length, t.name).toBeGreaterThan(0)
    }
    expect(said).toMatchObject({
      'webhook-retries': 'The plan is ready. Read it, then approve it to start the build.',
      'members-csv': 'Built and tested by Flow. Try it, ask about it, then open the pull request.',
      'review-billing-retries': '3 drafted comments to look at.',
      // Building, waiting on its author, its pull request open: nothing is asked.
      'login-rate-limit': null, 'review-csv-import': null, 'report-timezones': null
    })
  })

  it('no id, code or command is in any of the words', async () => {
    for (const { t, s, w } of await cards()) {
      const ask = cardAsk(s, { walkthrough: w })
      if (ask) expect(displayText(ask.says), t.name).toBe(ask.says)
      expect(ask?.says ?? '').not.toMatch(/`|\bflow [a-z]+\b|@[0-9a-f]{6}/)
    }
  })

  it('names each thing in the engine’s one list; a step is asked again once its test ran again', async () => {
    const { s } = await byName('average-empty-lists')
    const at = (ran_at: string) => withOpen({ ...s, needs_you: [{ code: 'test_needs_you', title: 'Your step', scenarios: ['T4'] }] as unknown as TaskStatus['needs_you'],
      test: { ...s.test, scenarios: [{ id: 'T4', name: 'Paste the code', result: 'needs-you', ran_at }] } as unknown as TaskStatus['test'] }, [{ kind: 'step', key: 'T4', title: 'Paste the code' }])
    const one = cardAsk(at('2026-12-01T10:00:00Z'))!
    expect(one).toMatchObject({ state: 'needs_you', says: 'Flow needs you to finish a test.' })
    expect(newAsks(cardAsk(at('2026-12-01T10:00:00Z'))!.asks, one.asks)).toEqual([])
    expect(newAsks(cardAsk(at('2026-12-01T12:00:00Z'))!.asks, one.asks)).toHaveLength(1)
  })

  it('a run that stopped is asked about once for each attempt', async () => {
    const { s } = await byName('login-rate-limit')
    const at = (commandStarted: string) => cardAsk({ ...s, running: [], working: { command: 'run', command_started: commandStarted, state: 'stopped', steps: ['a'], step: 1, of: 1 } as unknown as TaskStatus['working'],
      next: { action: 'run', why: '', state: 'stopped', stopped: { command: 'run', why: 'interrupted', error: null, action: 'run' } } as unknown as TaskStatus['next'] })!
    expect(at('2026-12-01T10:00:00Z').says).toMatch(/stopped before finishing\.$/)
    expect(newAsks(at('2026-12-01T10:00:00Z').asks, at('2026-12-01T10:00:00Z').asks)).toEqual([])
    expect(newAsks(at('2026-12-01T11:00:00Z').asks, at('2026-12-01T10:00:00Z').asks)).toHaveLength(1)
  })

  it('one said in other words is the one told before; a different one is not', () => {
    const told = [{ key: 'finding:BUG-1@aa', words: 'The cart total is wrong with an empty coupon' }]
    expect(newAsks([{ key: 'finding:BUG-4@dd', words: 'Wrong cart total when the coupon is empty' }], told)).toEqual([])
    expect(newAsks([{ key: 'finding:BUG-4@dd', words: 'Orders export without a header row' }], told)).toHaveLength(1)
    // The old one is still there: the new one is another, however alike.
    expect(newAsks([...told, { key: 'finding:BUG-4@dd', words: 'Wrong cart total when the coupon is empty' }], told)).toHaveLength(1)
    expect(newAsks([{ key: 'question:Q1', words: 'The cart total is wrong with an empty coupon' }], told)).toHaveLength(1)
  })
})

describe('where a click leads', () => {
  it('goes where the panel’s button goes when that is a place, and never does anything', () => {
    const tab = { kind: 'tab', label: 'Decide', tab: 'decisions' } as const
    expect(placeOfNext({ state: 'needs_you', primary: tab, notes: [] })).toEqual({ act: tab })
    expect(placeOfNext({ state: 'needs_you', primary: { kind: 'step', label: 'See what it needs' }, notes: [] })).toMatchObject({ act: { kind: 'step' } })
    expect(placeOfNext({ state: 'needs_you', primary: { kind: 'follow', label: 'Fix the code', decision: 'D3' }, notes: [] })).toMatchObject({ note: { tab: 'decisions', focus: 'D3' } })
    for (const action of ['approve', 'run', 'review', 'finish'] as const)
      expect(placeOfNext({ state: 'needs_you', primary: { kind: 'action', label: 'Go', action }, notes: [] })).toBeNull()
    // Ready, with a line that needs them beside it: there, unless the line's button starts something.
    const line = { text: '1 behaviour needs you to try it', tab: 'behaviour', needs: true } as const
    expect(placeOfNext({ state: 'ready', primary: { kind: 'action', label: 'Open the pull request', action: 'finish' }, notes: [line] })).toEqual({ note: line })
    expect(placeOfNext({ state: 'ready', primary: null, notes: [{ ...line, act: { kind: 'action', label: 'Check the merge', action: 'merge-check' } }] })).toBeNull()
  })
})

describe('the other words', () => {
  it('a pull request says what is new about it', () => {
    const p = { title: 'Export members as CSV', author: 'robin', newCommits: 0, reRequested: false }
    expect(prWords(p)).toEqual({ title: 'Export members as CSV', body: "robin's pull request waits for your review." })
    expect(prWords({ ...p, newCommits: 1 }).body).toBe('1 new commit since your review.')
    expect(prWords({ ...p, reRequested: true }).body).toBe('Your review is asked again.')
  })

  it('several say how many of what, and stay short', () => {
    const c = (title: string) => ({ kind: 'cards' as const, title })
    expect(manyWords([c('Cart'), c('Export')])).toEqual({ title: '2 cards need you', body: 'Cart and Export' })
    expect(manyWords([c('Cart'), c('Export'), c('Login')]).body).toBe('Cart, Export and Login')
    expect(manyWords([{ kind: 'prs', title: 'A' }, { kind: 'prs', title: 'B' }]).title).toBe('2 pull requests wait for your review')
    expect(manyWords([c('Cart'), { kind: 'prs', title: 'B' }]).title).toBe('2 things need you')
    const long = cardWords('word '.repeat(80), 'sentence '.repeat(80))
    expect(Buffer.byteLength(long.title + long.body)).toBeLessThan(270)
    expect(long.body).toMatch(/sentence…$/)
  })

  it('the switches are on until turned off, whatever the file holds', () => {
    expect(noticeSettings(undefined)).toEqual(NOTICE_DEFAULTS)
    expect(noticeSettings({ on: false, sound: 'no', other: true })).toEqual({ ...NOTICE_DEFAULTS, on: false })
  })
})

describe('guard: only the notifier shows a notification', () => {
  const src = join(ROOT, 'src')
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
  const code = (f: string) => readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')

  it('nothing else makes an Electron or a web Notification, or sets the icon’s number', () => {
    const makes = files.filter((f) => /\bNotification\s*[(.]|\bNotification\s*[,}][^\n]*from 'electron'|setBadgeCount|\bdock\??\.setBadge/.test(code(f)))
    expect(makes).toEqual([join('main', 'notifier.ts')])
  })

  it('the demo data and every test run get the recording one, and only the app’s wiring picks', () => {
    expect(files.filter((f) => /new SystemNotifier\(/.test(code(f)))).toEqual([join('main', 'noticewire.ts')])
    expect(code('main/noticewire.ts')).toMatch(/o\.record \? new RecordingNotifier\(changed\) : new SystemNotifier\(changed\)/)
    expect(code('main/index.ts')).toMatch(/record: demo\(\) \|\| testRun/)
    for (const env of ["FLOW_APP_DATA === 'fixtures'", 'FLOW_APP_USER_DATA', "FLOW_APP_HIDDEN === '1'"])
      expect(code('main/index.ts').match(/const testRun = .*/)![0]).toContain(env)
  })
})

describe('the notifier', () => {
  it('touches nothing of the system’s before there is something to tell, and says only what became of the last one', async () => {
    const made: { opts: unknown; on: Map<string, () => void>; shown: number; closed: number }[] = []
    let cleared = 0
    let badge = -1
    vi.doMock('electron', () => ({
      app: { setBadgeCount: (n: number) => void (badge = n) },
      Notification: class {
        me = { opts: null as unknown, on: new Map<string, () => void>(), shown: 0, closed: 0 }
        constructor(opts: unknown) {
          this.me.opts = opts
          made.push(this.me)
        }
        static removeAll = () => void cleared++
        static isSupported = () => false
        on(e: string, f: () => void) {
          this.me.on.set(e, f)
        }
        show() {
          this.me.shown++
        }
        close() {
          this.me.closed++
        }
      }
    }))
    const { SystemNotifier } = await import('../../src/main/notifier')
    const n = new SystemNotifier(() => {}, true)
    n.badge(3)
    expect([made.length, cleared, badge]).toEqual([0, 0, 3])
    n.prepare()
    n.prepare()
    expect([made.length, made[0].shown, cleared]).toEqual([1, 0, 1])
    let clicks = 0
    n.show('card:cart', { title: 'Cart', body: 'A.' }, { sound: false, click: () => void clicks++ })
    expect(made[1]).toMatchObject({ opts: { title: 'Cart', body: 'A.', silent: true }, shown: 1 })
    expect(n.health()).toBe('unknown')
    made[1].on.get('show')!()
    expect(n.health()).toBe('shown')
    // Said again in its place, refused by the system, and taken away.
    n.show('card:cart', { title: 'Cart', body: 'B.' }, { sound: true, click: () => {} })
    expect(made[1].closed).toBe(1)
    made[2].on.get('failed')!()
    expect(n.health()).toBe('refused')
    n.show('card:cart', { title: 'Cart', body: 'C.' }, { sound: true, click: () => void clicks++ })
    made[3].on.get('click')!()
    n.remove('card:cart')
    expect([clicks, made[3].closed]).toEqual([1, 0])
    // A Linux desktop with nothing to show them with says so, once something would be told.
    const linux = new SystemNotifier(() => {}, false)
    linux.show('x', { title: 'Cart', body: 'A.' }, { sound: true, click: () => {} })
    expect([linux.health(), made.length]).toEqual(['none', 4])
    vi.doUnmock('electron')
  })
})
