// The browser pane's logic: the engine's app state as the renderer sees it, the path-only address, where links go,
// the session per slot, the ⌘B layout, and when Claude is the one driving.
import { describe, expect, it } from 'vitest'
import {
  claudeDriving, liveBlank, testEntry, testingLine, testRuns, displayAddress, dragTo, elapsed, firstPage, fitPath, linkTarget, middle, escPane, PANE_SHEET, paneMayHave, paneNarrow, paneShape, stopNote, partitionFor, plainError, readMemory,
  resolveAddress, stepRows, toAppState, toggleDot, gaveWayLine
} from '../../src/shared/browser'
import { LocalResolver, toAppLine } from '../../src/main/preview.ts'
import { mayReload, MAX_RELOADS, RELOAD_WINDOW, unanswered } from '../../src/main/unanswered.ts'

describe('toAppState', () => {
  it('keeps what the pane needs and drops the URL, port and slot number', () => {
    const s = toAppState({ state: 'running', url: 'http://slot2.localhost:8202', api: 'http://localhost:8202', slot: 2, stack: 'acme', log: 'logs/x.log', reloads: true })
    expect(s).toEqual({ state: 'running', ready: true, error: null, hasLog: true, holders: [], step: null, changed: false, stack: 'acme', kind: 'web', tryCommands: [] })
    expect(JSON.stringify(s)).not.toMatch(/8202|slot2|localhost/)
  })
  it('reads an unknown or missing state as not running', () => {
    expect(toAppState({ state: 'exploded' }).state).toBe('none')
    expect(toAppState(null).state).toBe('none')
    expect(toAppState({ state: 'running' }).ready).toBe(false)
  })
  it('says code changed only for a stack that does not reload it', () => {
    expect(toAppState({ state: 'running', url: 'http://a', changed: true, reloads: true }).changed).toBe(false)
    expect(toAppState({ state: 'running', url: 'http://a', changed: true, reloads: false }).changed).toBe(true)
  })
  it('says an app gave way only while it is down, with whose app needed the room', () => {
    const gave = { at: '2026-01-05T10:00:00Z', to: 'Coupon codes for returning customers' }
    expect(toAppState({ state: 'stopped', gave_way: gave }).gaveWay).toEqual({ to: 'Coupon codes for returning customers' })
    expect(toAppState({ state: 'stopped', gave_way: { at: gave.at, to: ' ' } }).gaveWay).toEqual({ to: null })
    // Started again, by the person or by Flow's own work: nothing is said of the earlier stop.
    expect(toAppState({ state: 'running', url: 'http://a', gave_way: gave }).gaveWay).toBeUndefined()
    expect(toAppState({ state: 'starting', gave_way: gave }).gaveWay).toBeUndefined()
    expect(toAppState({ state: 'stopped' }).gaveWay).toBeUndefined()
    expect(gaveWayLine({ to: 'Coupon codes' })).toBe('Flow stopped it to make room for “Coupon codes”. Start it again whenever you need it.')
    expect(gaveWayLine({ to: null })).toBe('Flow stopped it to make room for another change. Start it again whenever you need it.')
  })
  it('keeps the error only when failed, and holders with their cards', () => {
    expect(toAppState({ state: 'stopped', error: 'old' }).error).toBeNull()
    const busy = toAppState({ state: 'busy', holders: [{ slot: 1, task: 't1', title: 'Export', kind: 'build' }, { slot: 2, task: null, title: null, kind: null }] })
    expect(busy.holders).toEqual([{ slot: 1, task: 't1', title: 'Export', kind: 'build' }, { slot: 2, task: null, title: null, kind: null }])
  })
})

describe('firstPage', () => {
  it("opens the profile's home page for an app with nothing at /, and only on the app's own origin", async () => {
    const url = 'http://slot1.localhost:8401'
    expect(firstPage({ url, home: `${url}/articles` })).toBe(`${url}/articles`)
    expect(firstPage({ url })).toBe(url)
    expect(firstPage({ url, home: 'http://elsewhere.example/articles' })).toBe(url)
    expect(firstPage({ url, home: 'not a url' })).toBe(url)
    expect(firstPage({ url: null, home: `${url}/articles` })).toBeNull()
    const r = await new LocalResolver().resolve({ state: 'running', url, home: `${url}/articles`, stack: 'go', slot: 1 })
    expect(r?.url).toBe(`${url}/articles`)
    expect(r?.partition).toBe((await new LocalResolver().resolve({ state: 'running', url, stack: 'go', slot: 1 }))?.partition)
  })
})

describe('plainError', () => {
  it('drops URLs and paths and keeps one short line', () => {
    expect(plainError('Could not reach http://localhost:8201/health from /Users/x/repo/thing\nmore')).toBe('Could not reach its address from')
    expect(plainError('x'.repeat(150))).toHaveLength(100)
    expect(plainError('')).toBe('Something stopped it. The log says what.')
  })
})

describe('stepRows', () => {
  it('marks done, current and to come; Building only when it happens', () => {
    expect(stepRows('starting', false).map((r) => [r.step, r.status])).toEqual([['restoring', 'done'], ['starting', 'current'], ['waiting', 'todo']])
    expect(stepRows('building', false).map((r) => r.status)).toEqual(['current', 'todo', 'todo', 'todo'])
    expect(stepRows('waiting', true).map((r) => r.status)).toEqual(['done', 'done', 'done', 'current'])
    expect(stepRows(null, false).every((r) => r.status === 'todo')).toBe(true)
  })
  it('counts minutes and seconds', () => {
    expect(elapsed(42_400)).toBe('0:42')
    expect(elapsed(125_000)).toBe('2:05')
  })
})

describe('addresses', () => {
  const base = 'http://slot1.localhost:8201/'
  it('shows the path only for the app, and the host for a page elsewhere', () => {
    expect(displayAddress('http://slot1.localhost:8201/settings/members?tab=2#x', base)).toEqual({ path: '/settings/members?tab=2#x', outside: null })
    expect(displayAddress('https://accounts.example.com/o/auth?x=1', base)).toEqual({ path: '/o/auth?x=1', outside: 'accounts.example.com' })
    expect(displayAddress('about:blank', base).path).toBe('')
  })
  it('resolves a typed path, or a pasted URL of the same app, and nothing else', () => {
    expect(resolveAddress('/settings', base)).toBe('http://slot1.localhost:8201/settings')
    expect(resolveAddress('settings/members', base)).toBe('http://slot1.localhost:8201/settings/members')
    expect(resolveAddress('http://slot1.localhost:8201/a?b=1', base)).toBe('http://slot1.localhost:8201/a?b=1')
    expect(resolveAddress('https://evil.example/a', base)).toBeNull()
    expect(resolveAddress('javascript:alert(1)', base)).toBeNull()
    expect(resolveAddress('  ', base)).toBeNull()
  })
  it('says what a Stop did, never "stopped" when it did not', () => {
    const end = (code: number, error: string | null, result?: 'stopped' | 'not running' | 'error') => ({ code, error, result })
    expect(stopNote(end(0, null, 'stopped'), null)).toEqual({ text: 'Stopped.', ok: true })
    expect(stopNote(end(0, null, 'not running'), null)).toEqual({ text: "It wasn't running.", ok: true })
    expect(stopNote(end(1, 'The slot would not stop', 'error'), null)).toEqual({ text: "Couldn't stop it: The slot would not stop", ok: false })
    expect(stopNote(null, 'the app is already stopping')).toEqual({ text: "Couldn't stop it: the app is already stopping", ok: false })
    // An older flow says no result: its exit code decides.
    expect(stopNote(end(0, null), null).ok).toBe(true)
    expect(stopNote(end(1, null), null)).toEqual({ text: "Couldn't stop it. Try again.", ok: false })
  })

  it('fits a real path to the field, keeping what names the page', () => {
    const p = '/organizations/cb85656a-b12b-494a-b38f-47b322849cc7/projects?type=knowledge-base&search=&page=1'
    expect(fitPath(p, 200)).toBe(p)
    expect(fitPath(p, 70)).toBe('/organizations/cb85…/projects?type=knowledge-base&search=&page=1')
    expect(fitPath(p, 40)).toBe('/organizations/cb85…/projects?…')
    expect(fitPath(p, 20)).toBe('/organizat…rojects?…')
    expect(fitPath('/admin/signup', 12)).toBe('/admin…ignup')
    // Words and short ids stay as they are.
    expect(fitPath('/settings/flow-proof-org-name-required/members', 40)).toBe('/settings/flow-proof…me-required/members')
  })

  it('truncates in the middle', () => {
    expect(middle('/a/very/long/path/that/goes/on', 12)).toBe('/a/ver…es/on')
    expect(middle('/short', 12)).toBe('/short')
  })
})

const DANGEROUS = ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'blob:x', 'chrome://settings', 'flow-file://task/x/y',
  'smb://attacker.example/share', 'afp://h/x', 'nfs://h/x', 'cifs://h/x', 'ftp://h/x', 'sftp://h/x', 'vnc://h', 'rdp://full%20address=s:them',
  'ssh://-oProxyCommand=x@h', 'telnet://h', 'x-man-page://ls', 'not a url']

describe('linkTarget', () => {
  it("on a PR's page (a review card): web pages in the pane, mailto:, tel: and sms: to the system, nothing else", () => {
    expect(linkTarget('https://accounts.google.com/o/oauth2', 'review')).toBe('pane')
    expect(linkTarget('mailto:help@example.com', 'review')).toBe('system')
    expect(linkTarget('tel:+15551234', 'review')).toBe('system')
    expect(linkTarget('sms:+15551234', 'review')).toBe('system')
    expect(linkTarget('MAILTO:help@example.com', 'review')).toBe('system')
    expect(linkTarget('slack://open', 'review')).toBe('block')
    expect(linkTarget('x-apple.systempreferences:com.apple.preference', 'review')).toBe('block')
    for (const u of DANGEROUS) expect(linkTarget(u, 'review'), u).toBe('block')
  })
  it("on the person's own app (a build card): other apps' schemes go to the system too, the dangerous ones nowhere", () => {
    expect(linkTarget('http://slot1.localhost:8201/x', 'own')).toBe('pane')
    expect(linkTarget('mailto:help@example.com', 'own')).toBe('system')
    for (const u of ['slack://open', 'zoommtg://zoom.us/join?confno=1', 'vscode://file/x', 'x-apple.systempreferences:com.apple.preference'])
      expect(linkTarget(u, 'own'), u).toBe('system')
    for (const u of DANGEROUS) expect(linkTarget(u, 'own'), u).toBe('block')
  })
})

describe('paneMayHave', () => {
  it("on a PR's page: what a tab needs without a prompt, never the clipboard, media, location, notifications or devices", () => {
    for (const p of ['fullscreen', 'pointerLock', 'clipboard-sanitized-write', 'storage-access', 'persistent-storage', 'fileSystem'])
      expect(paneMayHave(p, 'review'), p).toBe(true)
    for (const p of ['clipboard-read', 'media', 'geolocation', 'notifications', 'display-capture', 'midi', 'midiSysex', 'hid',
      'serial', 'usb', 'idle-detection', 'window-management', 'speaker-selection', 'local-network-access', 'unknown'])
      expect(paneMayHave(p, 'review'), p).toBe(false)
  })
  it("on the person's own app: what it asks for, as any browser tab", () => {
    for (const p of ['clipboard-read', 'media', 'geolocation', 'notifications', 'fullscreen', 'midi'])
      expect(paneMayHave(p, 'own'), p).toBe(true)
  })
  it('opens another app only where linkTarget sends that link to the system', () => {
    expect(paneMayHave('openExternal', 'own', 'slack://open')).toBe(true)
    expect(paneMayHave('openExternal', 'own', 'smb://attacker.example/share')).toBe(false)
    expect(paneMayHave('openExternal', 'review', 'slack://open')).toBe(false)
    expect(paneMayHave('openExternal', 'review', 'mailto:x@example.com')).toBe(true)
    expect(paneMayHave('openExternal', 'own')).toBe(false)
  })
})

describe('partitionFor', () => {
  it('is one persistent session per stack and slot', () => {
    expect(partitionFor('acme', 2)).toBe('persist:slot-acme-2')
    expect(partitionFor('my app!', '1')).toBe('persist:slot-my-app-1')
    expect(partitionFor(null, null, 'http://slot1.localhost:8201/')).toBe('persist:slot-slot1.localhost-8201')
    expect(partitionFor(null, null, null)).toBe('persist:slot-default')
    expect(partitionFor('acme', 2)).toMatch(/^persist:slot-[\w.-]+$/)
  })
})

describe('layout', () => {
  it('is a sheet in a small window, and wherever the card and the pane have no room side by side', () => {
    expect(paneNarrow(1134, 914)).toBe(true)
    expect(paneNarrow(1199, null)).toBe(true)
    expect(paneNarrow(1200, null)).toBe(false)
    expect(paneNarrow(1200, 980)).toBe(false)
    // A wide sidebar, or the list of chats beside a chat, takes the room both need.
    expect(paneNarrow(1200, 800)).toBe(true)
    expect(paneNarrow(1440, 919)).toBe(true)
    expect(paneNarrow(1440, 920)).toBe(false)
  })
  it('fills the window at any width, and only the pane beside the card becomes a sheet', () => {
    for (const narrow of [true, false]) {
      expect(paneShape('closed', narrow)).toBe('closed')
      expect(paneShape('full', narrow)).toBe('full')
    }
    expect(paneShape('split', true)).toBe('sheet')
    expect(paneShape('split', false)).toBe('split')
  })
  it('goes back one step on Esc: from the whole window to the card or the sheet, and a sheet closes', () => {
    expect(escPane('full')).toBe('split')
    expect(escPane('sheet')).toBe('closed')
    expect(escPane('split')).toBeNull()
    expect(escPane('closed')).toBeNull()
  })
  it('keeps a drag within both minimums and closes under 320 px', () => {
    expect(dragTo(200, 1200)).toEqual({ layout: 'closed', ratio: 0.5 })
    expect(dragTo(400, 1200).ratio).toBeCloseTo(480 / 1200)
    expect(dragTo(1000, 1200).ratio).toBeCloseTo(760 / 1200)
    expect(dragTo(600, 1200).ratio).toBeCloseTo(0.5)
  })
  it('drags the sheet the same way, leaving a strip of the card, and closes it under 320 px', () => {
    expect(dragTo(319, 914, PANE_SHEET).layout).toBe('closed')
    expect(dragTo(320, 914, PANE_SHEET)).toEqual({ layout: 'split', ratio: 440 / 914 })
    expect(dragTo(700, 914, PANE_SHEET).ratio).toBeCloseTo(700 / 914)
    expect(dragTo(914, 914, PANE_SHEET).ratio).toBeCloseTo((914 - 64) / 914)
  })
  it('remembers sanely', () => {
    expect(readMemory('{"layout":"split","ratio":0.4}')).toEqual({ layout: 'split', ratio: 0.4 })
    // A card left with the pane alone opens with the pane beside it: the card always shows.
    expect(readMemory('{"layout":"full","ratio":0.4}')).toEqual({ layout: 'split', ratio: 0.4 })
    expect(readMemory('{"layout":"sideways","ratio":7}')).toEqual({ layout: 'closed', ratio: 0.5 })
    expect(readMemory('nonsense')).toEqual({ layout: 'closed', ratio: 0.5 })
  })
})

describe('who drives', () => {
  const testing = { running: [{ lock: '.lock', command: 'test', pid: 1 }] }
  // A build's or a review's test step: the command is the build, and the engine reports the pass while it is alive.
  const pass = { only: null, progress: {} }
  const test = (status: string, running: typeof pass | null) => ({ status, skipped: null, failed: [], report: null, scenarios: [], running })
  const inRun = { running: [{ lock: '.lock', command: 'run', pid: 1 }], test: test('running', pass) }
  it('is Claude while a test runs in the agent browser', () => {
    expect(claudeDriving(testing, true)).toBe(true)
    expect(claudeDriving(testing, false)).toBe(false)
    expect(claudeDriving(inRun, true)).toBe(true)
    expect(claudeDriving({ running: [{ lock: '.lock', command: 'ui', pid: 1 }] }, true)).toBe(true)
    expect(claudeDriving({ running: [{ lock: '.lock', command: 'run', pid: 1 }] }, true)).toBe(false)
    expect(claudeDriving(null, true)).toBe(false)
  })
  it('is nobody when a test stage only says running: a pass killed part-way leaves it so, with no process', () => {
    // What an engine from before the stage's status was checked still sends: the stage "running", nothing alive.
    const dead = { running: [{ lock: 'chat', command: 'chat', pid: 7 }], stages: [{ name: 'test', status: 'running' }, { name: 'ui', status: 'running' }],
      test: test('running', null) }
    expect(testRuns(dead)).toBe(false)
    expect(claudeDriving(dead, true)).toBe(false)
    expect(testRuns({ running: [], test: test('stopped', null) })).toBe(false)
    expect(testRuns(inRun)).toBe(true)
  })
  it('says what the running test is on, from its progress', () => {
    const working = (detail: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
      command: 'test', phase: 'test', step: 1, of: 2, label: 'Try it end to end', steps: ['Try it end to end', 'Write it up'], state: 'running', detail, ...over })
    const items = [{ id: 'T1', name: 'Add a mug to the basket', state: 'pass' }, { id: 'T2', name: 'Pay for order 42', state: 'trying' }, { id: 'T3', name: 'Refund it', state: 'waiting' }]
    expect(testingLine({ working: working({ unit: 'scenarios', now: 'trying', listed: true, items }) })).toBe('Testing 2 of 3: Pay for order 42')
    // A pass that picks its scenarios as it goes has no "of".
    expect(testingLine({ working: working({ unit: 'scenarios', now: 'trying', listed: false, items }) })).toBe('Testing: Pay for order 42')
    expect(testingLine({ working: working({ unit: 'scenarios', now: 'setup', listed: true, items: [] }) })).toBe('Setting up the app and its data')
    expect(testingLine({ working: working({ unit: 'scenarios', now: 'report', listed: true, items }) })).toBe('Writing up what it found')
    // The test runs beside another command whose progress leads the card: its own entry's progress says it.
    expect(testingLine({ working: working({ unit: 'reviews', items: [] }, { command: 'doc' }),
      entries: [{ id: 'w-1', working: working({ unit: 'scenarios', now: 'trying', listed: true, items }) }] })).toBe('Testing 2 of 3: Pay for order 42')
    // Nothing known yet, no scenario named, or a pass that ended: the plain line.
    expect(testingLine(null)).toBe('Flow is trying it')
    expect(testingLine({ working: working({ unit: 'scenarios', now: 'trying', listed: true, items: [{ id: 'T1', name: null, state: 'trying' }] }) })).toBe('Flow is trying it')
    expect(testingLine({ working: working({ unit: 'scenarios', now: 'trying', listed: true, items }, { state: 'stopped' }) })).toBe('Flow is trying it')
  })
  it('finds the entry that tests, for Stop', () => {
    const entries = [{ id: 'w-1', what: { code: 'running.doc' } }, { id: 'w-2', what: { code: 'running.run.test' } }]
    expect(testEntry({ entries })?.id).toBe('w-2')
    expect(testEntry({ entries: [{ id: 'w-3', what: { code: 'running.test' } }] })?.id).toBe('w-3')
    expect(testEntry({ entries: [{ id: 'w-4', what: { code: 'running.review.test' } }] })?.id).toBe('w-4')
    expect(testEntry({ entries: [{ id: 'w-5', what: { code: 'running.test' }, pending: true }, { id: 'w-6', what: { code: 'running.run.implement' } }] })).toBeNull()
    expect(testEntry(null)).toBeNull()
  })
  it('knows a browser with no page open', () => {
    expect(liveBlank({ state: 'live', url: 'about:blank' })).toBe(true)
    expect(liveBlank({ state: 'live' })).toBe(true)
    expect(liveBlank({ state: 'live', url: 'http://localhost:3000/orders/42' })).toBe(false)
    expect(liveBlank({ state: 'connecting' })).toBe(false)
  })
  it('puts a dot on the closed toggle for running, starting or driving, and failed', () => {
    expect(toggleDot('running', false)).toBe('running')
    expect(toggleDot('starting', false)).toBe('starting')
    expect(toggleDot('running', true)).toBe('starting')
    expect(toggleDot('failed', false)).toBe('failed')
    expect(toggleDot('none', false)).toBeNull()
  })
})

describe('toAppLine', () => {
  it('turns the engine stream into steps, states and the end, never a URL', () => {
    expect(toAppLine({ type: 'flow', event: 'step', step: 'restoring' })).toEqual({ kind: 'step', step: 'restoring' })
    const end = toAppLine({ type: 'flow', event: 'exit', code: 1, error: 'boom', slot: { state: 'failed', error: 'Docker isn’t running.', url: 'http://slot1.localhost:1' } })
    expect(end).toMatchObject({ kind: 'exit', code: 1, error: 'Docker isn’t running.', state: { state: 'failed' } })
    expect(JSON.stringify(end)).not.toContain('localhost')
    expect(toAppLine({ type: 'assistant' })).toBeNull()
    expect(toAppLine({ type: 'flow', event: 'slot', repo: 'api', slot: { state: 'running' } })).toBeNull()
    expect(toAppLine({ type: 'flow', event: 'slot', slot: { state: 'starting' } })).toMatchObject({ kind: 'state', state: { state: 'starting' } })
  })
})

describe('a page whose server is not answering yet', () => {
  const page = 'http://slot1.localhost:8301/'
  it('is a gateway error on the page or on its own requests', () => {
    expect(unanswered({ statusCode: 502, resourceType: 'xhr', url: 'http://slot1.localhost:8301/api/status' }, page)).toBe(true)
    expect(unanswered({ statusCode: 503, resourceType: 'mainFrame', url: page }, page)).toBe(true)
    // Its API on another local port is still its own server.
    expect(unanswered({ statusCode: 504, resourceType: 'xhr', url: 'http://localhost:8080/api' }, page)).toBe(true)
  })
  it('is not the app saying no, another site, or an image', () => {
    expect(unanswered({ statusCode: 500, resourceType: 'xhr', url: 'http://slot1.localhost:8301/api/x' }, page)).toBe(false)
    expect(unanswered({ statusCode: 404, resourceType: 'mainFrame', url: page }, page)).toBe(false)
    expect(unanswered({ statusCode: 502, resourceType: 'xhr', url: 'https://api.example.com/x' }, page)).toBe(false)
    expect(unanswered({ statusCode: 502, resourceType: 'image', url: 'http://slot1.localhost:8301/a.png' }, page)).toBe(false)
  })
  it('reloads a few times at most, so a page that fails at once keeps its own error', () => {
    const now = 10 * RELOAD_WINDOW
    expect(mayReload([], now)).toBe(true)
    expect(mayReload(Array(MAX_RELOADS).fill(now - 1000), now)).toBe(false)
    expect(mayReload(Array(MAX_RELOADS).fill(now - RELOAD_WINDOW - 1), now)).toBe(true)
  })
})
