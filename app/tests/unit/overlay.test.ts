import { describe, expect, it } from 'vitest'
import { asksOfWindow, cleanShortcut, goesOn, MAX_QUOTE, NOTHING, overlaySettings, pressed, readQuotes, shortcutLabel, toBrought, withQuotes } from '../../src/shared/overlay'
import { TurnSharer } from '../../src/main/turnshare'
import type { StreamLine } from '../../src/shared/types'

const key = (code: string, mods: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) =>
  ({ code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods })

describe('the shortcut', () => {
  it('is ⌥Space, and on, until the person says otherwise', () => {
    expect(overlaySettings(undefined)).toEqual({ on: true, shortcut: 'Alt+Space', screenshots: true })
    expect(overlaySettings({ on: false, shortcut: 'rm -rf', screenshots: false })).toEqual({ on: false, shortcut: 'Alt+Space', screenshots: false })
    expect(shortcutLabel('Alt+Space')).toBe('⌥Space')
  })
  it('is read from the key\'s place, whatever ⌥ makes it type, in one order', () => {
    expect(pressed(key('KeyK', { altKey: true }))).toBe('Alt+K')
    expect(pressed(key('Space', { metaKey: true, ctrlKey: true }))).toBe('Control+Command+Space')
    expect(pressed(key('F5'))).toBe('F5')
    expect(cleanShortcut('Command+Alt+J')).toBe('Alt+Command+J')
  })
  it('is never one every app needs: a letter, a capital, or ⌘ with one key', () => {
    for (const e of [key('KeyK'), key('KeyK', { shiftKey: true }), key('KeyC', { metaKey: true }), key('AltLeft', { altKey: true })]) expect(pressed(e)).toBeNull()
  })
})

describe('the window the person was at', () => {
  const said = { app: 'Notes', text: '', allowed: true, window: 42, pictures: true }
  const brought = (o: object) => toBrought(JSON.stringify({ ...said, ...o }))
  it('is what they ask about when nothing was highlighted, with or without macOS\'s permissions', () => {
    expect(brought({})).toEqual({ quote: null, blocked: false, window: { id: 42, app: 'Notes' }, pictures: true })
    expect(asksOfWindow(brought({}))).toBe(true)
    expect(asksOfWindow(brought({ pictures: false }))).toBe(true)
    expect(asksOfWindow(brought({ allowed: false }))).toBe(true)
    expect(asksOfWindow(brought({ text: 'Orders ship free.' }))).toBe(false)
  })
  it('is none when the app in front has no window', () => {
    expect(brought({ window: 0 }).window).toBeNull()
    expect(asksOfWindow(brought({ window: 0 }))).toBe(false)
  })
})

describe('what a press opens', () => {
  const at = (o: Partial<Parameters<typeof goesOn>[0]>) => goesOn({ fresh: true, typed: false, busy: false, ended: null, hidden: 1000, ...o })
  it('is a new chat, once the person is done with the last one', () => {
    expect(at({})).toBe(false)
    // The answer was there before they hid the window.
    expect(at({ ended: 900 })).toBe(false)
  })
  it('is where they were while the window shows, and in the middle of something', () => {
    expect(at({ fresh: false })).toBe(true)
    expect(at({ typed: true })).toBe(true)
    expect(at({ busy: true })).toBe(true)
    expect(at({ ended: 1200 })).toBe(true)
  })
})

describe('the highlighted text', () => {
  const toQuote = (out: string) => toBrought(out).quote
  it('is none when nothing was highlighted, or the helper said nothing it can read', () => {
    for (const out of ['', 'nope', '{"app":"Notes","text":""}', '{"app":"Notes","text":" \\n "}']) expect(toQuote(out)).toBeNull()
    expect(toBrought('nope')).toEqual(NOTHING)
  })
  it('keeps its lines, and a very long one says it was cut', () => {
    expect(toQuote('{"app":"Notes","text":"\\none\\r\\n  two\\n"}')).toEqual({ app: 'Notes', text: 'one\n  two' })
    const long = toQuote(JSON.stringify({ app: 'Notes', text: 'a'.repeat(MAX_QUOTE + 1) }))!
    expect(long.cut).toBe(true)
    expect(long.text).toHaveLength(MAX_QUOTE)
  })
  it('goes into the message as a quote that says where it is from, after the words that title the chat', () => {
    expect(withQuotes([{ app: 'Notes', text: 'one\n\ntwo' }], ' Is this right? ')).toBe('Is this right?\n\nFrom Notes:\n\n> one\n>\n> two')
    expect(withQuotes([{ app: '', text: 'one' }], '')).toBe('Highlighted text:\n\n> one')
    expect(withQuotes([], 'Hello')).toBe('Hello')
  })
  it('reads back as it was put in, so the message shows it as a quote', () => {
    const quotes = [{ app: 'Notes', text: 'one\n\n  two\n> three\nFrom Mail:' }, { app: '', text: 'four' }, { app: 'Mail: Inbox', text: 'five' }]
    for (const text of ['Is this right?', 'First:\n\n> mine\n\nthen this', ''])
      for (const some of [quotes, quotes.slice(0, 1), quotes.slice(1)]) expect(readQuotes(withQuotes(some, text))).toEqual({ text, quotes: some })
  })
  it('leaves every other message as it is', () => {
    for (const text of ['Hello', 'From here on:\n\nno quote', '> quoted by hand', 'From Notes:\n\n> one\n\nand then my words', '']) expect(readQuotes(text)).toEqual({ text, quotes: [] })
  })
})

describe('a turn in two windows', () => {
  const setup = () => {
    const heard: [number, unknown][] = []
    const peer = (id: number) => ({ id, send: (_c: string, v: unknown) => void heard.push([id, v]) })
    return { heard, share: new TurnSharer(() => [peer(1), peer(2)]) }
  }
  const turn = (id: string, session = 'repo') => ({ id, name: 'c1', session })
  const line = { type: 'flow', event: 'answered' } as StreamLine

  it('tells the other window its start, lines and end, and the one that sent it only its end', async () => {
    const { heard, share } = setup()
    const own: StreamLine[] = []
    await share.run(1, turn('t1'), { text: 'Hi', files: [] }, (l) => own.push(l), async (on) => on(line))
    expect(own).toEqual([line])
    const kinds = (w: number) => heard.filter(([id]) => id === w).map(([, v]) => Object.keys(v as object).pop())
    expect(kinds(2)).toEqual(['start', 'line', 'end'])
    // Its page may have been loaded again while the turn ran: then it follows its own turn, and must hear it is over.
    expect(kinds(1)).toEqual(['end'])
    expect(share.now()).toEqual([])
  })
  it('runs two messages to one chat one after the other, the second after a failed first too', async () => {
    const { heard, share } = setup()
    let fail!: (e: Error) => void
    const order: string[] = []
    const first = share.run(1, turn('t1'), { text: 'a', files: [] }, () => {}, () => new Promise<void>((_, no) => (order.push('a'), (fail = no))))
    const second = share.run(2, turn('t2'), { text: 'b', files: [] }, () => {}, async () => void order.push('b'))
    await new Promise((r) => setTimeout(r, 10))
    expect(order).toEqual(['a'])
    expect(share.now().map((t) => t.id)).toEqual(['t1'])
    fail(new Error('no'))
    await expect(first).rejects.toThrow('no')
    await second
    expect(order).toEqual(['a', 'b'])
    expect(heard).toContainEqual([2, { ...turn('t1'), end: { ok: false, error: 'no' } }])
  })
  it('tells the other window of Stop before it is sent, and takes it back when nothing stopped', async () => {
    const { heard, share } = setup()
    await share.stop(1, 'c1', 'repo', async () => void expect(heard).toEqual([[2, { name: 'c1', session: 'repo', stop: true }]]))
    await expect(share.stop(2, 'c1', 'repo', async () => { throw new Error('no') })).rejects.toThrow('no')
    expect(heard.slice(1)).toEqual([[1, { name: 'c1', session: 'repo', stop: true }], [1, { name: 'c1', session: 'repo', stop: false }]])
  })
  it('on Stop gives back a message that still waits, and leaves the other window\'s answer running', async () => {
    const { heard, share } = setup()
    let done!: () => void
    const order: string[] = []
    const first = share.run(1, turn('t1'), { text: 'a', files: [] }, () => {}, () => new Promise<void>((yes) => (order.push('a'), (done = yes))))
    const second = share.run(2, turn('t2'), { text: 'b', files: [] }, () => {}, async () => void order.push('b'))
    await new Promise((r) => setTimeout(r, 5))
    let asked = false
    await share.stop(2, 'c1', 'repo', async () => void (asked = true))
    expect(await second).toEqual({ unsent: true })
    expect([asked, share.now().map((t) => t.id)]).toEqual([false, ['t1']])
    expect(heard.some(([, v]) => 'stop' in (v as object))).toBe(false)
    // What is sent next still waits for the answer that runs.
    const third = share.run(2, turn('t3'), { text: 'c', files: [] }, () => {}, async () => void order.push('c'))
    await new Promise((r) => setTimeout(r, 5))
    expect(order).toEqual(['a'])
    done()
    await Promise.all([first, third])
    expect(order).toEqual(['a', 'c'])
    // With nothing of its own waiting, Stop is for the answer that runs.
    await share.stop(2, 'c1', 'repo', async () => void (asked = true))
    expect(asked).toBe(true)
  })
  it('on Stop does not tell a window whose own message waits: that one goes out next', async () => {
    const { heard, share } = setup()
    let done!: () => void
    const first = share.run(1, turn('t1'), { text: 'a', files: [] }, () => {}, () => new Promise<void>((yes) => (done = yes)))
    const second = share.run(2, turn('t2'), { text: 'b', files: [] }, () => {}, async () => 'sent')
    await new Promise((r) => setTimeout(r, 5))
    await share.stop(1, 'c1', 'repo', async () => done())
    expect(heard.some(([, v]) => 'stop' in (v as object))).toBe(false)
    await first
    expect(await second).toBe('sent')
  })
  it('a window loaded again hears of the message it had waiting as the others do, and Stop there is for what runs', async () => {
    const { heard, share } = setup()
    let done!: () => void
    const first = share.run(1, turn('t1'), { text: 'a', files: [] }, () => {}, () => new Promise<void>((yes) => (done = yes)))
    const second = share.run(2, turn('t2'), { text: 'b', files: [] }, () => {}, async () => 'sent')
    await new Promise((r) => setTimeout(r, 5))
    share.left(2)
    let asked = false
    await share.stop(2, 'c1', 'repo', async () => void (asked = true))
    expect(asked).toBe(true)
    done()
    await first
    expect(await second).toBe('sent')
    expect(heard.filter(([id, v]) => id === 2 && (v as { id?: string }).id === 't2').map(([, v]) => Object.keys(v as object).pop())).toEqual(['start', 'end'])
  })
  it('leaves a card\'s own conversations as they were', async () => {
    const { heard, share } = setup()
    await share.run(1, turn('t1', 'discuss'), { text: 'a', files: [] }, () => {}, async (on) => on(line))
    await share.stop(1, 'c1', 'discuss', async () => {})
    expect(heard).toEqual([])
  })
})
