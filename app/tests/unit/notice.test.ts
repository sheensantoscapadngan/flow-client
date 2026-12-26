// What a notification says and where it leads (shared/notice.ts, design.md "Notifications"): for every demo card, the
// sentence its own Next panel shows, and what it asks under keys that hold while words change; plain words for the rest.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionKind } from '../../src/main/datasource'
import { FixtureSource } from '../../src/main/fixtures'
import type { Asked } from '@shared/askdock'
import { toWalkthrough } from '@shared/behaviour'
import { displayText } from '@shared/display'
import { changeContext, choicesLeft, plainStop } from '@shared/nextcontext'
import { cardAsk, cardWords, manyWords, newAsks, NOTICE_DEFAULTS, noticeSettings, placeOfNext, prWords, replyTo, replyWords, type ReplyTo } from '@shared/notice'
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
    const line = { text: '1 behavior needs you to try it', tab: 'behaviour', needs: true } as const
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
    // Where Flow asks first, nothing kept is no answer yet; anything kept of it is one.
    expect(noticeSettings(undefined, true)).toEqual({ ...NOTICE_DEFAULTS, on: null })
    expect(noticeSettings({ on: true, sound: false }, true)).toEqual({ ...NOTICE_DEFAULTS, sound: false })
    expect(noticeSettings({ on: true, hushed: true, macAnswered: true }, true)).toEqual({ ...NOTICE_DEFAULTS, hushed: true, macAnswered: true })
  })
})

describe('a reply leads to the conversation it is in', () => {
  const asked = (session: string): Asked => ({ ask: { key: session.slice('thread:'.length), task: 'cart', quote: { text: 'Tax has its own line', where: 'Decisions' } },
    place: { view: 'card', name: 'cart', tab: 'decisions', label: 'Decisions' } })

  // A kind of session added to the app does not typecheck here until it says where its reply is.
  const EVERY: Record<Exclude<SessionKind, `chat:${string}`> | 'chat:c2' | 'thread:cart/D1' | 'thread:ask:abc123' | 'thread:step:T4', (name: string, session: string) => ReplyTo | null> = {
    plan: (card, session) => ({ card, session, asked: null }),
    discuss: (card, session) => ({ card, session, asked: null }),
    'chat:c2': (card, session) => ({ card, session, asked: null }),
    'thread:cart/D1': (card, session) => ({ card, session, asked: asked(session) }),
    'thread:ask:abc123': (card, session) => ({ card, session, asked: asked(session) }),
    'thread:step:T4': (card, session) => ({ card, session, asked: asked(session) }),
    repo: (chat) => ({ chat }),
    // On a page of their own, and never told.
    repair: () => null,
    'stack-init': () => null
  }

  it('guard: every kind of session a turn can have says its own conversation, or is never told', () => {
    for (const [session, where] of Object.entries(EVERY))
      expect(replyTo('cart', session, session.startsWith('thread:') ? asked(session) : null), session).toEqual(where('cart', session))
  })

  it('a thread whose place is another’s, or unknown, never opens the wrong one', () => {
    expect(replyTo('cart', 'thread:cart/D1', asked('thread:cart/D2'))).toEqual({ card: 'cart', session: 'thread:cart/D1', asked: null })
    expect(replyTo('cart', 'thread:cart/D1')).toEqual({ card: 'cart', session: 'thread:cart/D1', asked: null })
  })

  it('guard: every view that shows a thread says where it is, so a reply in it can be opened there', () => {
    const src = join(ROOT, 'src', 'renderer', 'src')
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))
    const shows = files.filter((f) => /<Chat\b[^>]*session=\{[^}]*`thread:/.test(readFileSync(join(src, f), 'utf8')))
    expect(shows.map((f) => f.split('/').at(-1)).sort()).toEqual(['Findings.tsx', 'PlanReviewRows.tsx', 'Side.tsx', 'panels.tsx'])
    for (const f of shows) expect(readFileSync(join(src, f), 'utf8'), f).toMatch(/useAskedHere\(/)
  })

  it('says what a thread is about in its first words, plain and short, and only that Flow replied in a chat', () => {
    const about = (text: string): Asked => ({ ...asked('thread:x'), ask: { key: 'x', task: 'cart', quote: { text, where: 'A decision' } } })
    expect(replyWords('Faster checkout', true)).toEqual({ title: 'Faster checkout', body: 'Flow replied in the chat.' })
    expect(replyWords('Faster checkout', true, about('How is **tax** shown?\n→ In its own line')).body).toBe('Flow replied about “How is tax shown?”.')
    expect(replyWords('Faster checkout', false, about('Tax has its own line')).body).toBe("Flow couldn't finish its reply about “Tax has its own line”.")
    const long = replyWords('Faster checkout', true, about('The basket keeps '.repeat(20))).body
    expect(long.length).toBeLessThan(120)
    expect(long).toMatch(/…”\.$/)
    expect(replyWords('Faster checkout', true, about('  ')).body).toBe('Flow replied in the chat.')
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
    expect(code('main/noticewire.ts')).toMatch(/o\.record \? new RecordingNotifier\(hear\) : new SystemNotifier\(hear, /)
    expect(code('main/index.ts')).toMatch(/record: demo\(\) \|\| testRun/)
    for (const env of ["FLOW_APP_DATA === 'fixtures'", 'FLOW_APP_USER_DATA', "FLOW_APP_HIDDEN === '1'"])
      expect(code('main/index.ts').match(/const testRun = .*/)![0]).toContain(env)
    // They count as answered, so no bar moves another test's page, unless a test asks for the question.
    expect(code('main/index.ts')).toMatch(/asks: process\.platform === 'darwin' && \(asked \|\| !\(demo\(\) \|\| testRun\)\)/)
  })
})

describe('the notifier', () => {
  interface Made { id: string; opts: unknown; on: Map<string, () => void>; shown: number; closed: number }
  /** Electron's Notification as macOS has it: `there` are the ones delivered, by its ids. */
  async function system(mac: boolean, answered = false) {
    const made: Made[] = []
    const e = { made, cleared: 0, badge: -1, there: new Set<string>(), looked: 0, objects: [] as { id: string; on: Map<string, () => void> }[], heard: 0 }
    vi.resetModules()
    vi.doMock('electron', () => ({
      app: { setBadgeCount: (n: number) => void (e.badge = n) },
      Notification: class {
        me: Made
        id: string
        constructor(opts: unknown) {
          this.id = `n${made.length}`
          made.push((this.me = { id: this.id, opts, on: new Map(), shown: 0, closed: 0 }))
        }
        static removeAll = () => void e.cleared++
        static isSupported = () => false
        static getHistory = async () => {
          e.looked++
          return [...e.there].map((id) => {
            const o = { id, on: new Map<string, () => void>() }
            e.objects.push(o)
            return { id, on: (name: string, f: () => void) => void o.on.set(name, f) }
          })
        }
        on(name: string, f: () => void) {
          this.me.on.set(name, f)
        }
        show() {
          this.me.shown++
        }
        close() {
          this.me.closed++
        }
      }
    }))
    const { SystemNotifier, FIND_MS } = await import('../../src/main/notifier')
    return Object.assign(e, { n: new SystemNotifier(() => void e.heard++, () => answered, mac), FIND_MS })
  }
  const say = (body: string) => ({ title: 'Cart', body })
  const quiet = { sound: false, click: () => {} }
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => {
    vi.useRealTimers()
    vi.doUnmock('electron')
  })

  it('touches nothing of the system’s before there is something to tell, and says only what became of the last one', async () => {
    const at = await system(true)
    at.n.badge(3)
    expect([at.made.length, at.cleared, at.badge, at.looked]).toEqual([0, 0, 3, 0])
    at.n.prepare()
    at.n.prepare()
    expect([at.made.length, at.made[0].shown, at.cleared]).toEqual([1, 0, 1])
    let clicks = 0
    at.n.show('card:cart', say('A.'), { sound: false, click: () => void clicks++ })
    expect(at.made[1]).toMatchObject({ opts: { title: 'Cart', body: 'A.', silent: true }, shown: 1 })
    expect(at.n.health()).toBe('unknown')
    at.there.add('n1')
    at.made[1].on.get('show')!()
    await vi.advanceTimersByTimeAsync(0)
    expect(at.n.health()).toBe('shown')
    // Said again in its place, refused by the system, and taken away.
    at.n.show('card:cart', say('B.'), quiet)
    expect(at.made[1].closed).toBe(1)
    at.made[2].on.get('failed')!()
    expect(at.n.health()).toBe('refused')
    at.n.show('card:cart', say('C.'), { sound: true, click: () => void clicks++ })
    at.made[3].on.get('click')!()
    at.n.remove('card:cart')
    expect([clicks, at.made[3].closed, at.n.health()]).toEqual([1, 0, 'shown'])
  })

  it('one macOS took without an error is dropped, not shown, when it is not among those delivered', async () => {
    const { n, made, there, FIND_MS } = await system(true)
    n.show('test', say('A.'), quiet)
    made[1].on.get('show')!()
    await vi.advanceTimersByTimeAsync(FIND_MS - 200)
    expect(n.health()).toBe('unknown')
    await vi.advanceTimersByTimeAsync(400)
    expect(n.health()).toBe('dropped')
    // Sent again in its place once they said yes: there a moment later, and the next ones are taken at their word.
    n.show('test', say('B.'), quiet)
    made[2].on.get('show')!()
    await vi.advanceTimersByTimeAsync(300)
    there.add('n2')
    await vi.advanceTimersByTimeAsync(200)
    expect(n.health()).toBe('shown')
  })

  it('one taken away or sent again while it is looked for says nothing of the permission', async () => {
    const at = await system(true)
    at.n.show('card:cart', say('A.'), quiet)
    at.made[1].on.get('show')!()
    await vi.advanceTimersByTimeAsync(300)
    at.n.remove('card:cart')
    await vi.advanceTimersByTimeAsync(at.FIND_MS * 2)
    expect([at.n.health(), at.heard]).toEqual(['unknown', 0])
  })

  it('once one got through nothing is looked for again', async () => {
    const at = await system(true)
    at.there.add('n1')
    at.n.show('a', say('A.'), quiet)
    at.made[1].on.get('show')!()
    await vi.advanceTimersByTimeAsync(0)
    const looked = at.looked
    at.n.show('b', say('B.'), quiet)
    at.made[2].on.get('show')!()
    await vi.advanceTimersByTimeAsync(at.FIND_MS * 2)
    expect([at.looked, at.n.health(), at.heard]).toEqual([looked, 'shown', 2])
  })

  it('macOS’s question answered in an earlier run, it is taken at its word: nothing is looked for, and a no is still one', async () => {
    const at = await system(true, true)
    at.n.show('a', say('A.'), quiet)
    at.made[1].on.get('show')!()
    expect([at.n.health(), at.looked]).toEqual(['shown', 0])
    at.n.show('b', say('B.'), quiet)
    at.made[2].on.get('failed')!()
    expect(at.n.health()).toBe('refused')
    // Allowed again in System Settings.
    at.n.show('c', say('C.'), quiet)
    at.made[3].on.get('show')!()
    expect([at.n.health(), at.looked]).toEqual(['shown', 0])
  })

  it('a click that comes to the object the look made is the notification’s, once', async () => {
    const at = await system(true)
    let clicks = 0
    at.there.add('n1')
    at.n.show('a', say('A.'), { sound: false, click: () => void clicks++ })
    at.made[1].on.get('show')!()
    await vi.advanceTimersByTimeAsync(0)
    at.objects[0].on.get('click')!()
    at.made[1].on.get('click')!()
    expect(clicks).toBe(1)
  })

  it('a Linux desktop with nothing to show them with says so, once something would be told', async () => {
    const at = await system(false)
    at.n.show('x', say('A.'), quiet)
    expect([at.n.health(), at.made.length, at.looked]).toEqual(['none', 0, 0])
  })
})
