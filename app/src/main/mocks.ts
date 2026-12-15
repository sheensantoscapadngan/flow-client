// What a card's mocks received, for the browser pane's "Mocks" (GET /api/tasks/<id>/app/mocks), and the screenshots
// "Add as evidence" keeps: an email's own page, or a card of the line for anything else, both rendered off screen
// (a window's own capture comes back white while the window is hidden or covered).
//
// A card on another machine: what its mocks received comes from that machine's flow home (homes.ts routes appMocks
// by the card's key), and their pages (the inbox, an email) load in the card's own session, through the same loopback
// proxy and per-run credential as its app's pages (preview-ssh.ts). The mock's port joins the ports that proxy
// reaches, so the person can't tell a mock on another machine from one on this Mac.
import { BrowserWindow, ipcMain } from 'electron'
import type { EngineSlot } from '../shared/browser'
import { toMocks, type MockReport } from '../shared/mocks'
import { appSlot } from '../shared/multi'
import type { DataSource } from './datasource'
import { parseKey } from './homes'
import type { PreviewResolver } from './preview'

type Result<T> = Promise<{ ok: boolean; error?: string; value?: T }>

async function result<T>(run: () => Promise<T>): Result<T> {
  try {
    return { ok: true, value: await run() }
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) }
  }
}

/** A mock's page on this Mac: http on loopback or a *.localhost name, as every mock answers. */
export function mockPage(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname.endsWith('.localhost'))
  } catch {
    return false
  }
}

export interface MockSession {
  url: string
  /** The card's session on another machine; null on this Mac, where the page loads as it is. */
  partition: string | null
}

/**
 * Where one of a card's mock pages loads. On this Mac, as it is. For a card on another machine, in the card's own
 * session: the resolver resolves the card's slot with the mock's URL as one more of its ports, so the card's proxy
 * forwards it over the machine's SSH connection, and only it (the machine's other ports stay refused).
 */
export async function mockSession(source: DataSource, resolver: PreviewResolver | null, task: string, url: string, repo?: string | null): Promise<MockSession> {
  if (!mockPage(url)) throw new Error("That page isn't one of the app's mocks.")
  // This Mac's cards load their mocks as they are.
  if (!parseKey(task).machine || !source.app || !resolver) return { url, partition: null }
  const raw = await source.app(task)
  const slot: EngineSlot = (repo ? (appSlot(raw, repo) as EngineSlot | null) : null) ?? raw
  if (!slot.machine) return { url, partition: null }
  // The app's own ports first (as the pane resolves them), then the mock's beside them.
  await resolver.resolve(slot)
  const r = await resolver.resolve({ ...slot, api: url })
  if (!r) throw new Error("The app isn't running.")
  return { url, partition: r.partition }
}

/** A page rendered off screen, as a PNG: an email as its recipient would see it, in the card's session when the
 * card is on another machine. */
async function pageShot(at: MockSession): Promise<Uint8Array> {
  const win = new BrowserWindow({
    show: false, width: 820, height: 900,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, partition: at.partition ?? 'mock-shots' }
  })
  try {
    await win.loadURL(at.url)
    await new Promise((r) => setTimeout(r, 300))
    return new Uint8Array((await win.webContents.capturePage()).toPNG())
  } finally {
    win.destroy()
  }
}

/** What "Add as evidence" shows for a line that has no page of its own: the mock, then the line as the pane says it. */
export interface MockLine {
  mock: string
  title: string
  detail?: string | null
  /** Which line is a request or a name, shown in mono. */
  code?: 'title' | 'detail'
}

const esc = (t: unknown) => String(t ?? '').slice(0, 300).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The line as a small card, sized for the evidence thumbnails (2:1, the text large enough to read there). */
export function lineCard(l: MockLine): string {
  return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#f7f7f8}
body{display:flex;align-items:center;padding:0 32px;font:24px -apple-system,system-ui,sans-serif;color:#1d1d1f}
.k{font-size:18px;color:#6b6b70;margin-bottom:8px}.t{font-weight:600;word-break:break-all}.t.c{font:600 24px ui-monospace,Menlo,monospace}
.d{margin-top:8px;color:#45454a}.d.c{font:18px ui-monospace,Menlo,monospace}</style><div><div class="k">${esc(l.mock)}</div><div class="t${l.code === 'title' ? ' c' : ''}">${esc(l.title)}</div>${
  l.detail ? `<div class="d${l.code === 'detail' ? ' c' : ''}">${esc(l.detail)}</div>` : ''}</div>`
}

async function lineShot(l: MockLine): Promise<Uint8Array> {
  if (!l || !String(l.title ?? '').trim()) throw new Error('Nothing to capture.')
  const win = new BrowserWindow({
    show: false, width: 440, height: 220,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: 'mock-shots' }
  })
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(lineCard(l))}`)
    await new Promise((r) => setTimeout(r, 150))
    return new Uint8Array((await win.webContents.capturePage()).toPNG())
  } finally {
    win.destroy()
  }
}

export function registerMocksIpc(ds: () => Promise<DataSource>, resolver: PreviewResolver | null = null) {
  const at = async (task: unknown, url: unknown, repo: unknown) =>
    mockSession(await ds(), resolver, String(task ?? ''), String(url ?? ''), typeof repo === 'string' && repo ? repo : null)
  ipcMain.handle('app-mocks', (_e, task: unknown) =>
    result(async (): Promise<MockReport[]> => {
      const s = await ds()
      return typeof s.appMocks === 'function' ? toMocks(await s.appMocks(String(task ?? ''))) : []
    }))
  ipcMain.handle('mock-open', (_e, task: unknown, url: unknown, repo: unknown) => result(() => at(task, url, repo)))
  ipcMain.handle('mock-page-shot', (_e, task: unknown, url: unknown, repo: unknown) => result(async () => pageShot(await at(task, url, repo))))
  ipcMain.handle('mock-line-shot', (_e, line: unknown) => result(() => lineShot(line as MockLine)))
}
