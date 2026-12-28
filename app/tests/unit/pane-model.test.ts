// The browser pane's tab strip: which pane a request goes to, what a typed address opens, what "+" offers, the mail
// tab's count, which tab shows after one closes, and which webviews may attach in which profile.
import { describe, expect, it } from 'vitest'
import {
  afterClose, appName, chatKey, fileName, fileOf, fullAddress, mailBadge, pageAsked, pageAt, pageTabs, paneFor, paneOf, pathOf, readRecent,
  rememberFile, routeTyped, seenMail, suggest, targetKey, toRequest, typedUrl, unseenMail, webName, RECENT_MAX
} from '../../src/shared/pane-model'
import { FILES_PARTITION, WEB_PARTITION, toStackPages, type StackPage } from '../../src/shared/pane-tabs'
import { fileUrl as fileAt, READ_EACH_TIME } from '../../src/renderer/src/api'
import { toAppState } from '../../src/shared/browser'
import { attachable } from '../../src/main/preview.ts'

const ADMIN: StackPage = { id: 'admin', name: 'Admin', kind: 'tool', url: 'http://admin.slot1.localhost:8300/' }
const MAIL: StackPage = { id: 'mail', name: 'Mail inbox', kind: 'mail', url: 'http://mail.slot1.localhost:8300/', count: 2 }
const SHOP: StackPage = { id: 'shop', name: 'Shop', kind: 'app', url: 'http://slot1.localhost:8200/' }
const APP = 'http://slot1.localhost:8200/'

describe('requests', () => {
  it('reads the older path form and the newer target form', () => {
    expect(toRequest({ task: 'acme-1', path: '/orders/42' })).toEqual({ kind: 'path', path: '/orders/42' })
    expect(toRequest({ task: 'acme-1' })).toEqual({ kind: 'path', path: '' })
    expect(toRequest({ task: 'acme-1', target: { kind: 'page', id: 'mail' } })).toEqual({ kind: 'page', id: 'mail' })
  })

  it("sends a chat's file to the pane of the chat that made it", () => {
    expect(paneOf('acme-1/chat:c2')).toBe('acme-1')
    expect(paneOf('repo-chat:rc-1')).toBe('repo-chat:rc-1')
    expect(paneFor('anything', { kind: 'file', chat: 'acme-1/chat:c2', path: 'out/report.html' })).toBe('acme-1')
    expect(paneFor('anything', { kind: 'file', chat: 'repo-chat:rc-1', path: 'a.svg' })).toBe('repo-chat:rc-1')
    expect(paneFor('repo-chat:rc-1', { kind: 'url', url: 'https://example.com/' })).toBe('repo-chat:rc-1')
    expect(paneFor('acme-1', { kind: 'path', path: '/' })).toBe('acme-1')
  })

  it('takes a repository chat by its id or its folder key', () => {
    expect(chatKey('rc-1')).toBe('repo-chat:rc-1')
    expect(chatKey('repo-chat:rc-1')).toBe('repo-chat:rc-1')
  })
})

describe('typed addresses', () => {
  it('turns what looks like an address into one, and nothing else', () => {
    expect(typedUrl('example.com')).toBe('https://example.com/')
    expect(typedUrl('example.com/docs?q=1')).toBe('https://example.com/docs?q=1')
    expect(typedUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(typedUrl('localhost:3000/orders/42')).toBe('http://localhost:3000/orders/42')
    expect(typedUrl('mail.slot1.localhost:8300')).toBe('http://mail.slot1.localhost:8300/')
    expect(typedUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080/')
    for (const no of ['', 'settings', '/settings/members', 'how do I export', 'javascript:alert(1)', 'file:///etc/hosts', 'mailto:tester@example.com', 'flow-file://x/y'])
      expect(typedUrl(no)).toBeNull()
  })

  const ctx = { apps: [{ repo: undefined, url: APP }], pages: [ADMIN, MAIL] }

  it("keeps a path in the app's tab, and opens the stack's own addresses as their named tabs", () => {
    expect(routeTyped('/settings/members', { ...ctx, inApp: true })).toEqual({ to: 'here', path: '/settings/members' })
    expect(routeTyped('settings', { ...ctx, inApp: true })).toEqual({ to: 'here', path: '/settings' })
    expect(routeTyped('http://slot1.localhost:8200/orders/42', { ...ctx, inApp: false })).toEqual({ to: 'app', repo: undefined, path: '/orders/42' })
    expect(routeTyped('mail.slot1.localhost:8300/messages/1', { ...ctx, inApp: true })).toEqual({ to: 'page', id: 'mail', path: '/messages/1' })
    expect(routeTyped('http://admin.slot1.localhost:8300', { ...ctx, inApp: false })).toEqual({ to: 'page', id: 'admin', path: '/' })
  })

  it('opens any other address on its own, and refuses what is not one', () => {
    expect(routeTyped('example.com/docs', { ...ctx, inApp: true })).toEqual({ to: 'web', url: 'https://example.com/docs' })
    expect(routeTyped('example.com', { ...ctx, inApp: false })).toEqual({ to: 'web', url: 'https://example.com/' })
    // Another port of this computer is not the app.
    expect(routeTyped('slot1.localhost:9999', { ...ctx, inApp: false })).toEqual({ to: 'web', url: 'http://slot1.localhost:9999/' })
    expect(routeTyped('settings', { ...ctx, inApp: false })).toBeNull()
    expect(routeTyped('javascript:alert(1)', { ...ctx, inApp: true })).toBeNull()
    expect(routeTyped('   ', { ...ctx, inApp: true })).toBeNull()
  })

  it('shows a web address in full, and names a web tab by its title or its host', () => {
    expect(fullAddress('https://example.com/')).toBe('https://example.com')
    expect(fullAddress('https://example.com/docs?a=1#b')).toBe('https://example.com/docs?a=1#b')
    expect(fullAddress('about:blank')).toBe('')
    expect(webName('Example Domain', 'https://example.com/')).toBe('Example Domain')
    expect(webName('  ', 'https://example.com/docs')).toBe('example.com')
    expect(pathOf('http://mail.slot1.localhost:8300')).toBe('/')
    expect(pageAt('http://mail.slot1.localhost:8300/messages/2', [ADMIN, MAIL])?.id).toBe('mail')
    expect(pageAt('https://example.com/', [ADMIN, MAIL])).toBeNull()
  })
})

describe('tabs', () => {
  it('has one key per thing, so asking again switches to it', () => {
    expect(targetKey({ kind: 'page', id: 'mail' })).toBe('page:mail')
    expect(targetKey({ kind: 'file', chat: 'repo-chat:rc-1', path: '/out/a.html' })).toBe(targetKey({ kind: 'file', chat: 'repo-chat:rc-1', path: 'out/a.html' }))
    expect(targetKey({ kind: 'url', url: 'https://example.com/' })).toBe(targetKey({ kind: 'url', url: 'https://example.com' }))
    expect(targetKey({ kind: 'url', url: 'https://example.com/a' })).not.toBe(targetKey({ kind: 'url', url: 'https://example.com/b' }))
  })

  it('shows the tab shown before the one that closed, else the one before it in the strip, else the one after it', () => {
    const tabs = [{ id: 1 }, { id: 2 }, { id: 3 }]
    expect(afterClose(tabs, 2, 2)).toBe(1)
    expect(afterClose(tabs, 1, 1)).toBe(2)
    expect(afterClose(tabs, 3, 1)).toBe(1)
    expect(afterClose([{ id: 7 }], 7, 7)).toBeNull()
    // The one shown before it comes back, as a browser does.
    expect(afterClose(tabs, 3, 3, [3, 1, 2])).toBe(1)
    expect(afterClose(tabs, 3, 3, [3, 9])).toBe(2)
  })

  it("lists each page once and not the card's own app, which is its first tab and takes the stack's name", () => {
    expect(pageTabs([SHOP, ADMIN, MAIL, { ...ADMIN }], [APP]).map((p) => p.id)).toEqual(['admin', 'mail'])
    // Until the app's address is known, a page of the app kind waits, so the app never shows twice.
    expect(pageTabs([SHOP, ADMIN], [null]).map((p) => p.id)).toEqual(['admin'])
    // Another web app of the change is a page of its own.
    expect(pageTabs([{ ...SHOP, url: 'http://admin.slot1.localhost:8200/' }], [APP]).map((p) => p.id)).toEqual(['shop'])
    expect(appName(null, [SHOP, ADMIN], 'http://slot1.localhost:8200/orders')).toBe('Shop')
    expect(appName('app', [ADMIN], APP)).toBe('app')
    expect(appName(undefined, [], null)).toBe('App')
  })

  it('keeps a page asked for before its tab can be there, and says so only when it is not coming', () => {
    const asked = (id: string, at: Partial<Parameters<typeof pageAsked>[1]> = {}) => pageAsked(id, { running: true, listed: [SHOP, ADMIN, MAIL], appUrls: [APP], ...at })
    // The app starts, or runs and hasn't said its pages yet: it waits, whatever was asked for.
    for (const id of ['admin', 'shop', 'nothing']) {
      expect(asked(id, { running: false, listed: null, appUrls: [null] })).toBe('wait')
      expect(asked(id, { listed: null })).toBe('wait')
    }
    expect(asked('admin')).toBe('page')
    expect(asked('mail', { appUrls: [null] })).toBe('page')
    // Another web app of the change waits for the card's own app's address (pageTabs), then has its tab.
    const back: StackPage = { ...SHOP, id: 'back-office', url: 'http://back.slot1.localhost:8200/' }
    expect(asked('back-office', { listed: [SHOP, back], appUrls: [null] })).toBe('wait')
    expect(asked('back-office', { listed: [SHOP, back] })).toBe('page')
    // The card's own app, by the stack's name for it.
    expect(asked('shop', { appUrls: [null] })).toBe('wait')
    expect(asked('shop')).toBe('app')
    // Not there: said once the whole card runs, as one of its apps still starting may bring it.
    expect(asked('nothing', { running: false })).toBe('wait')
    expect(asked('nothing')).toBe('none')
    expect(asked('nothing', { listed: [] })).toBe('none')
  })

  it('reads the engine pages tolerantly', () => {
    expect(toStackPages([ADMIN, { id: 'x' }, null, { id: 'q', name: 'Queue dashboard', kind: 'odd', url: 'http://q.localhost:1/', count: -1, repo: '' }, 'no']))
      .toEqual([ADMIN, { id: 'q', name: 'Queue dashboard', kind: 'tool', url: 'http://q.localhost:1/' }])
    expect(toStackPages(undefined)).toEqual([])
    expect(toAppState({ state: 'running', url: APP, pages: [MAIL] }).pages).toEqual([MAIL])
    expect(toAppState({ state: 'running', url: APP })).not.toHaveProperty('pages')
  })

  it("names a file's tab by its name, and reads a file's address back", () => {
    expect(fileName('out/report.html')).toBe('report.html')
    expect(fileName('a.svg')).toBe('a.svg')
    expect(fileOf(fileAt({ chat: 'repo-chat:rc-1' }, 'out/my report.html', READ_EACH_TIME))).toEqual({ chat: 'repo-chat:rc-1', path: 'out/my report.html' })
    expect(fileOf('https://example.com/')).toBeNull()
  })
})

describe('the mail tab', () => {
  it('counts what arrived since the person last looked, and nothing while they look', () => {
    expect(unseenMail(5, 2)).toBe(3)
    expect(unseenMail(undefined, 0)).toBe(0)
    expect(unseenMail(1, 4)).toBe(0)
    expect(seenMail(5, 2, true)).toBe(5)
    expect(seenMail(5, 2, false)).toBe(2)
    // A restarted stack's inbox starts empty again: what was seen is never more than it holds.
    expect(seenMail(0, 4, false)).toBe(0)
    expect(mailBadge(0)).toBeNull()
    expect(mailBadge(3)).toBe('3')
    expect(mailBadge(140)).toBe('99+')
  })
})

describe('"+"', () => {
  const recent = [
    { chat: 'acme-1/chat:c1', path: 'out/report.html', at: 3 },
    { chat: 'repo-chat:rc-1', path: 'diagram.svg', at: 2 },
    { chat: 'acme-1', path: 'notes.md', at: 1 }
  ]
  const ctx = { apps: [{ repo: undefined, name: 'Shop' }], pages: [ADMIN, MAIL], recent, pane: 'acme-1' }

  it("offers the app, the stack's pages and this pane's own recent files before anything is typed", () => {
    expect(suggest('', ctx).map((s) => s.kind === 'go' ? s.url : s.name)).toEqual(['Shop', 'Admin', 'Mail inbox', 'report.html', 'notes.md'])
    expect(suggest('', { ...ctx, pane: 'repo-chat:rc-1' }).filter((s) => s.kind === 'file').map((s) => s.kind === 'file' && s.path)).toEqual(['diagram.svg'])
  })

  it("offers New terminal last in a card's pane, by its name or as a shell, never for an address", () => {
    expect(suggest('', { ...ctx, terminal: true }).map((s) => (s.kind === 'go' ? s.url : s.name)).at(-1)).toBe('New terminal')
    expect(suggest('', ctx).some((s) => s.kind === 'terminal')).toBe(false)
    expect(suggest('shell', { ...ctx, terminal: true })).toEqual([{ kind: 'terminal', name: 'New terminal' }])
    expect(suggest('example.com', { ...ctx, terminal: true }).some((s) => s.kind === 'terminal')).toBe(false)
    // A full list still has room for it.
    const many = Array.from({ length: 12 }, (_, i) => ({ chat: 'acme-1', path: `f${i}.md`, at: i }))
    expect(suggest('', { ...ctx, recent: many, terminal: true }).at(-1)?.kind).toBe('terminal')
  })

  it('narrows to what matches the words typed, and offers an address first', () => {
    expect(suggest('mail', ctx).map((s) => s.kind)).toEqual(['page'])
    expect(suggest('REPORT', ctx).map((s) => s.kind === 'file' && s.name)).toEqual(['report.html'])
    expect(suggest('example.com', ctx)[0]).toEqual({ kind: 'go', url: 'https://example.com/' })
    // The stack's own address is its page, not an address to go to.
    expect(suggest('mail.slot1.localhost:8300', ctx)).toEqual([{ kind: 'page', id: 'mail', name: 'Mail inbox', icon: 'mail' }])
    expect(suggest('nothing like it', ctx)).toEqual([])
  })

  it('remembers files opened lately, each once, the latest first', () => {
    let list = rememberFile([], { chat: 'c', path: 'a.html' }, 1)
    list = rememberFile(list, { chat: 'c', path: 'b.html' }, 2)
    list = rememberFile(list, { chat: 'c', path: 'a.html' }, 3)
    expect(list.map((r) => r.path)).toEqual(['a.html', 'b.html'])
    for (let i = 0; i < 20; i++) list = rememberFile(list, { chat: 'c', path: `${i}.md` }, 10 + i)
    expect(list).toHaveLength(RECENT_MAX)
    expect(readRecent(JSON.stringify(list))).toEqual(list)
    expect(readRecent('{bad')).toEqual([])
    expect(readRecent(JSON.stringify([{ chat: 1 }, { chat: 'c', path: 'x', at: 1 }]))).toEqual([{ chat: 'c', path: 'x', at: 1 }])
  })
})

describe('which webviews attach', () => {
  it("lets a slot's session and the web profile load web pages, and the files profile a chat's file only", () => {
    expect(attachable('persist:slot-acme-1', 'http://slot1.localhost:8200/')).toBe(true)
    expect(attachable(WEB_PARTITION, 'https://example.com/')).toBe(true)
    expect(attachable(WEB_PARTITION, 'about:blank')).toBe(true)
    expect(attachable(FILES_PARTITION, fileAt({ chat: 'repo-chat:rc-1' }, 'a.html', READ_EACH_TIME))).toBe(true)
    // A file never loads in a profile with sign-ins, and the files profile never loads the web.
    expect(attachable(WEB_PARTITION, fileAt({ chat: 'repo-chat:rc-1' }, 'a.html', READ_EACH_TIME))).toBe(false)
    expect(attachable('persist:slot-acme-1', fileAt({ chat: 'repo-chat:rc-1' }, 'a.html', READ_EACH_TIME))).toBe(false)
    expect(attachable(FILES_PARTITION, 'https://example.com/')).toBe(false)
    expect(attachable(FILES_PARTITION, 'about:blank')).toBe(false)
    // Nothing else: another profile, the app's own, local files.
    expect(attachable('persist:other', 'https://example.com/')).toBe(false)
    expect(attachable(undefined, 'https://example.com/')).toBe(false)
    expect(attachable('persist:slot-acme-1', 'file:///etc/hosts')).toBe(false)
  })
})
