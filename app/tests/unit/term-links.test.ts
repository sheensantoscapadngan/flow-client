// Links in a terminal (design.md, "Terminals"): where a click goes by the link's kind and its target, the same for a
// link a program marked and a web address in plain text (one rule, shared/terminal.ts termLink, over the app's
// linkTarget); and a guard that every terminal the app draws takes its links from that rule, so none is left with the
// library's own handler.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { linkTarget } from '../../src/shared/browser'
import { linkHint, ownPages, refusedLine, termLink, type TermLinkAt } from '../../src/shared/terminal'

const own = ownPages({ pr: { url: 'https://github.com/acme/shop/pull/42' } })
const card: TermLinkAt = { card: true, own, mod: false }

describe('where a link in a terminal goes', () => {
  it('a web page opens beside the card, http and https alike', () => {
    expect(termLink('https://example.com/orders/42', card)).toEqual({ to: 'pane', url: 'https://example.com/orders/42' })
    expect(termLink('http://localhost:3000/orders/42?tab=items#notes', card)).toEqual({ to: 'pane', url: 'http://localhost:3000/orders/42?tab=items#notes' })
    expect(termLink('HTTPS://EXAMPLE.COM/orders', card).to).toBe('pane')
  })

  it("the card's own PR or repository opens in the person's browser", () => {
    for (const url of [
      'https://github.com/acme/shop/pull/42', 'https://github.com/acme/shop/pull/42/files#diff-1', 'https://github.com/acme/shop',
      'https://github.com/acme/shop/issues/7', 'https://github.com/Acme/Shop/actions/runs/9', 'https://github.com/acme/shop/pull/new/orders-export'
    ]) expect(termLink(url, card), url).toEqual({ to: 'browser', url })
  })

  it('another repository, a name that only starts the same, and the same path on another site open beside the card', () => {
    for (const url of ['https://github.com/acme/tools/pull/3', 'https://github.com/acme/shop-admin', 'https://github.com/acme', 'https://example.com/acme/shop/pull/42'])
      expect(termLink(url, card).to, url).toBe('pane')
  })

  it('with ⌘ held, and in a terminal outside any card, a web page opens in the browser', () => {
    expect(termLink('https://example.com/orders/42', { ...card, mod: true })).toEqual({ to: 'browser', url: 'https://example.com/orders/42' })
    expect(termLink('https://example.com/orders/42', { card: false, own: [], mod: false })).toEqual({ to: 'browser', url: 'https://example.com/orders/42' })
  })

  it('anything that is not a web page is not opened, wherever it was clicked and whatever is held, and says why', () => {
    for (const url of ['file:///home/tester/notes.txt', 'mailto:tester@example.com', 'vscode://file/orders.ts:42', 'ssh://build-box/srv', 'javascript:alert(1)', 'data:text/html,hello']) {
      for (const at of [card, { ...card, mod: true }, { card: false, own: [], mod: false }]) {
        const link = termLink(url, at)
        expect(link.to, url).toBe('none')
        expect(link).toEqual({ to: 'none', why: `Flow opens only web links (http and https) from a terminal, not “${new URL(url).protocol}” links.` })
      }
    }
    expect(termLink('orders/42', card)).toEqual({ to: 'none', why: 'Flow opens only web links (http and https) from a terminal, and this isn’t one.' })
    expect(termLink('', card).to).toBe('none')
  })

  it("opens exactly what the app's one rule for links sends to a pane", () => {
    for (const url of ['https://example.com/', 'http://127.0.0.1:8080/', 'mailto:tester@example.com', 'tel:+15550100', 'file:///tmp/x', 'acme-app://open', 'about:blank', 'nonsense'])
      expect(termLink(url, card).to !== 'none', url).toBe(linkTarget(url, 'review') === 'pane')
  })

  it('a scheme of any length is named shortly', () => {
    const link = termLink(`${'x'.repeat(200)}:whatever`, card)
    expect(link.to === 'none' && link.why.length).toBeLessThan(120)
  })
})

describe("the card's own pages", () => {
  it("come from its PR and from each of its repositories, once each", () => {
    expect(own).toEqual(['https://github.com/acme/shop'])
    expect(ownPages({
      pr: { url: 'https://github.com/acme/shop/pull/42' },
      repos: [
        { name: 'shop', repo: 'acme/shop', worktree: '/work/shop', pr: { url: 'https://github.com/acme/shop/pull/42', title: null } },
        { name: 'cli', repo: 'acme/shop-cli', worktree: '/work/shop-cli', pr: null },
        { name: 'docs', worktree: '/work/docs', pr: { url: 'https://github.com/Acme/Docs/pull/5', title: null } }
      ]
    })).toEqual(['https://github.com/acme/shop', 'https://github.com/acme/docs', 'https://github.com/acme/shop-cli'])
  })

  it('a card with no PR and no repository on GitHub has none, so nothing of GitHub is its own', () => {
    expect(ownPages(null)).toEqual([])
    expect(ownPages({ pr: null, repos: [{ name: 'shop', worktree: '/work/shop' }] })).toEqual([])
    expect(ownPages({ pr: { url: 'not an address' } })).toEqual([])
    expect(termLink('https://github.com/acme/shop/pull/42', { card: true, own: [], mod: false }).to).toBe('pane')
  })
})

describe('what a link says', () => {
  it('where a click opens it, before the click', () => {
    expect(linkHint({ to: 'pane', url: 'https://example.com/' }, '⌘-click')).toBe('Opens beside the card. ⌘-click to open it in your browser.')
    expect(linkHint({ to: 'pane', url: 'https://example.com/' }, 'Ctrl-click')).toBe('Opens beside the card. Ctrl-click to open it in your browser.')
    expect(linkHint({ to: 'browser', url: 'https://example.com/' }, '⌘-click')).toBe('Opens in your browser.')
    expect(linkHint({ to: 'none', why: 'Why not.' }, '⌘-click')).toBe('Why not.')
  })

  it('that it was not opened, after a click on one that does not open', () => {
    expect(refusedLine('Why not.')).toBe('Not opened. Why not.')
  })
})

describe('every terminal the app draws', () => {
  const src = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => ({ f, text: readFileSync(join(src, f), 'utf8') }))
  const count = (text: string, re: RegExp) => (text.match(re) ?? []).length

  it('gets its links from the shared handler: an xterm is never made without them', () => {
    const made = files.filter((x) => /new XTerm\(/.test(x.text))
    expect(made.map((x) => x.f).sort()).toEqual(['components/Terminal.tsx', 'components/behaviour/page/CastPlayer.tsx'])
    for (const x of made) {
      expect(x.text, x.f).toMatch(/useTermLinks\(/)
      expect(count(x.text, /\blinkUp\(/g), x.f).toBe(count(x.text, /new XTerm\(/g))
    }
    // xterm only ever under the name the guard looks for.
    for (const x of files) if (/from '@xterm\/xterm'/.test(x.text) && /\bnew \w+\(/.test(x.text)) expect(x.text, x.f).not.toMatch(/new Terminal\(/)
  })

  it('and only that handler decides what a link does', () => {
    const own = files.filter((x) => /WebLinksAddon|linkHandler/.test(x.text)).map((x) => x.f)
    expect(own).toEqual(['components/TermLinks.tsx'])
  })
})
