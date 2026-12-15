// The live pane's CDP client against a real headless Chrome on a local page: frames arrive, input is ignored until
// the person takes over, clicks and typing reach the page while they have it, and handing back stops them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LiveBrowser, pickTarget, type LiveFrame, type LiveStatus } from '../../src/main/cdp'
import { findChrome, launchChrome, serveTestPage, type TestChrome } from '../helpers/chrome.mts'

const exe = findChrome()

describe('pickTarget', () => {
  it('takes the most recent real page and skips devtools and workers', () => {
    const t = (id: string, type: string, url: string) => ({ id, type, url, title: id, webSocketDebuggerUrl: `ws://x/${id}` })
    expect(pickTarget([t('w', 'service_worker', 'https://a'), t('d', 'page', 'devtools://x'), t('p', 'page', 'https://app'), t('q', 'page', 'about:blank')])?.id).toBe('p')
    expect(pickTarget([t('w', 'worker', 'x')])).toBeNull()
  })
})

// A test may wait on until() up to three times (10 s each), so the limit covers all of them, not vitest's 5 s.
describe.skipIf(!exe)('live browser against headless Chrome', { timeout: 40_000 }, () => {
  let chrome: TestChrome
  let page: { url: string; close: () => void }
  let live: LiveBrowser
  const frames: LiveFrame[] = []
  const statuses: LiveStatus[] = []

  const title = async () => {
    const list = (await (await fetch(`${chrome.endpoint}/json/list`)).json()) as { type: string; title: string }[]
    return list.find((t) => t.type === 'page')?.title
  }
  const until = async (check: () => Promise<boolean> | boolean, ms = 10_000) => {
    const end = Date.now() + ms
    while (!(await check())) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  beforeAll(async () => {
    page = await serveTestPage()
    chrome = await launchChrome(exe!, page.url)
    await until(async () => (await title()) === 'start')
    live = new LiveBrowser(chrome.endpoint, (f) => frames.push(f), (s) => statuses.push(s), { maxWidth: 800, maxHeight: 600 })
    await live.start()
  }, 30_000)

  afterAll(async () => {
    await live?.stop()
    chrome?.close()
    page?.close()
  })

  it('streams screencast frames of the agent page', async () => {
    expect(statuses.at(-1)).toMatchObject({ state: 'live', url: page.url, takenOver: false })
    await until(() => frames.length > 0)
    expect(frames[0].data.length).toBeGreaterThan(100)
    expect(frames[0].width).toBeGreaterThan(0)
  })

  it('ignores input until the person takes over', async () => {
    expect(await live.input({ kind: 'mouse', type: 'down', x: 0.1, y: 0.1 })).toBe(false)
    expect(await title()).toBe('start')
  })

  it('forwards clicks and typing while taken over', async () => {
    live.setTakeOver(true)
    expect(statuses.at(-1)!.takenOver).toBe(true)
    const f = frames.at(-1)!
    const at = (x: number, y: number) => ({ x: x / f.width, y: y / f.height })
    await live.input({ kind: 'mouse', type: 'down', ...at(140, 70) })
    await live.input({ kind: 'mouse', type: 'up', ...at(140, 70) })
    await until(async () => (await title()) === 'clicked')
    await live.input({ kind: 'mouse', type: 'down', ...at(190, 185) })
    await live.input({ kind: 'mouse', type: 'up', ...at(190, 185) })
    for (const ch of 'hi') {
      await live.input({ kind: 'key', type: 'down', key: ch, code: `Key${ch.toUpperCase()}` })
      await live.input({ kind: 'key', type: 'up', key: ch, code: `Key${ch.toUpperCase()}` })
    }
    await until(async () => (await title()) === 'typed:hi')
  })

  it('stops forwarding when handed back', async () => {
    live.setTakeOver(false)
    expect(await live.input({ kind: 'key', type: 'down', key: 'x', code: 'KeyX' })).toBe(false)
    await new Promise((r) => setTimeout(r, 200))
    expect(await title()).toBe('typed:hi')
  })

  it('follows Claude to a tab it opens, and back when it closes it', async () => {
    const second = `${page.url}${page.url.includes('?') ? '&' : '?'}tab=2`
    const tab = (await (await fetch(`${chrome.endpoint}/json/new?${second}`, { method: 'PUT' })).json()) as { id: string }
    await until(() => statuses.at(-1)?.state === 'live' && statuses.at(-1)?.url === second)
    await fetch(`${chrome.endpoint}/json/close/${tab.id}`)
    await until(() => statuses.at(-1)?.state === 'live' && statuses.at(-1)?.url === page.url)
    const shown = frames.length
    await until(() => frames.length > shown)
  })
})
