// Notifications put together in the app (design.md "Notifications"): when to tell (notices.ts), what it goes by
// (noticewatch.ts), whether the person lets it (noticeask.ts) and how it shows (notifier.ts), with the windows: what each
// one shows, the click that brings one forward at a place, the bar at the top and Settings' Notifications section.
import { app, BrowserWindow, ipcMain, shell, type WebContents } from 'electron'
import { hasWalkthrough, toWalkthrough } from '../shared/behaviour'
import type { Asked } from '../shared/askdock'
import { cardAsk, NOTICE_DEFAULTS, noticeSettings, replyTo, type InFront, type NoticePlace, type NoticeSettings } from '../shared/notice'
import { openOf } from '../shared/open'
import type { StreamLine, TaskSummary } from '../shared/types'
import type { DataSource } from './datasource'
import { NoticeAsk } from './noticeask'
import { NoticeWatch, type WatchOptions } from './noticewatch'
import { Notices, type NoticeTimes } from './notices'
import { RecordingNotifier, SystemNotifier } from './notifier'

/** Flow's own page in System Settings > Notifications. */
const MAC_SETTINGS = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=dev.flow.desktop'
/** How long Send a test waits to hear what became of it. */
const TEST_MS = 3_000

export interface NoticeWire {
  /** Never a real one: the demo data, and every test run. */
  record: boolean
  /** The boards are watched (a test on the demo data asks for it, so the others' counts of what was read stand). */
  watch: boolean
  /** A Mac where Flow asks the person before it touches macOS's notifications. */
  asks: boolean
  times?: Partial<NoticeTimes> & { soon?: number; again?: number[] }
  ds: () => Promise<DataSource>
  feed: WatchOptions['feed']
  machines: () => string[]
  settings: { read: () => unknown; write: (s: NoticeSettings) => void }
  openWindow: () => unknown
  /** The small window over other apps (overlay.ts): the person is in another app, and no click brings it forward. */
  aside: (w: BrowserWindow) => boolean
  /** Whether the person has this chat in front of them there. */
  watching: (chat: string) => boolean
}

export type WiredNotices = ReturnType<typeof wireNotices>

export function wireNotices(o: NoticeWire) {
  const toWindows = (channel: string, v?: unknown) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, v)
  }
  const settings = () => noticeSettings(o.settings.read(), o.asks)
  /** How many were heard of: Send a test waits for its own. */
  let heard = 0
  const hear = () => {
    heard++
    // It said no, or one got through: macOS's question is answered.
    if (process.platform === 'darwin' && ['shown', 'refused'].includes(notifier.health()) && !settings().macAnswered) o.settings.write({ ...settings(), macAnswered: true })
    ask.heard()
    changed()
  }
  const notifier = o.record ? new RecordingNotifier(hear) : new SystemNotifier(hear, () => settings().macAnswered === true)
  // One state for the bar of every window and for Settings.
  const changed = () => toWindows('notices-changed', ask.view())
  const ask = new NoticeAsk({ mac: process.platform === 'darwin', settings, health: () => notifier.health(), confirm: () => notices.test(), changed, again: o.times?.again })

  // What each window shows, as it says; a page that reloads says it again.
  const shows = new Map<number, InFront>()
  const front = (): InFront | null => {
    const w = BrowserWindow.getFocusedWindow()
    return w && !w.isDestroyed() && !o.aside(w) ? shows.get(w.webContents.id) ?? { at: 'other' } : null
  }

  // Where a click leads, until a window takes it: one made for it asks once its page is there.
  let wanted: NoticePlace | null = null
  const open = (place: NoticePlace | null) => {
    wanted = place
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && !o.aside(w))
    if (!win) return void o.openWindow()
    if (process.env.FLOW_APP_HIDDEN !== '1') {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      if (process.platform === 'darwin') app.focus({ steal: true })
    }
    if (place) win.webContents.send('open-place')
  }

  /** The offline stand-in has no cards: that is not a list with none on it. */
  const live = async () => {
    const d = await o.ds()
    if (d.kind === 'none') throw new Error('Flow is not running here.')
    return d
  }
  const read = async (t: TaskSummary, comments: number) => {
    const d = await live()
    const s = await d.task(t.name)
    // The walkthrough only where its choices count and the engine's list leaves them to the app.
    const wants = hasWalkthrough(s) !== false && (t.kind === 'review' || !openOf(s)?.choices_listed)
    const w = wants ? toWalkthrough(await d.walkthrough(t.name).catch(() => null)) : null
    return cardAsk(s, { walkthrough: w, comments, elsewhere: t.machine ?? null })
  }

  const notices = new Notices({ read, notifier, settings, front, open, counted: (needs) => ask.waiting({ needs }), times: o.times })
  const watch = new NoticeWatch({
    feed: o.feed, machines: o.machines, soon: o.times?.soon,
    tasks: async () => (await live()).tasks(),
    inbox: async (after, wait, signal) => {
      const d = await live()
      return d.inbox ? d.inbox({ after, wait, signal }) : null
    },
    listed: (t) => notices.listed(t), inboxRead: (i) => notices.inboxRead(i)
  })
  // Off costs nothing: nothing is watched. Not answered yet is not off: the icon says how many, and the first one that
  // needs them brings the question.
  const follow = () => (o.watch && settings().on !== false ? watch.start() : watch.stop())

  ipcMain.handle('notices', () => ask.view())
  ipcMain.handle('set-notices', (_e, patch: unknown) => {
    const now = settings()
    const asked = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
    for (const k of [...Object.keys(NOTICE_DEFAULTS), 'hushed'] as (keyof NoticeSettings)[]) if (typeof asked[k] === 'boolean') now[k] = asked[k]
    // They moved the switch themselves: what macOS holds back from now on is said again.
    if (typeof asked.on === 'boolean') delete now.hushed
    o.settings.write(now)
    notices.settingsChanged()
    follow()
    if (typeof asked.on === 'boolean') ask.switched(asked.on)
    changed()
    return ask.view()
  })
  ipcMain.handle('notices-test', async () => {
    if (!settings().on) return ask.view()
    const before = heard
    notices.test()
    // What became of it is said a moment later, or not at all.
    for (const until = Date.now() + TEST_MS; Date.now() < until && heard === before;) await new Promise((ok) => setTimeout(ok, 100))
    return ask.view()
  })
  ipcMain.handle('notices-system', () => {
    if (!o.record && process.platform === 'darwin') void shell.openExternal(MAC_SETTINGS)
  })
  const known = new Set<number>()
  ipcMain.on('in-front', (e, at: InFront) => {
    const wc: WebContents = e.sender
    if (!known.has(wc.id)) {
      known.add(wc.id)
      wc.once('destroyed', () => (known.delete(wc.id), shows.delete(wc.id)))
    }
    shows.set(wc.id, at)
    notices.fronted()
  })
  ipcMain.handle('open-place', () => {
    const p = wanted
    wanted = null
    return p
  })
  app.on('browser-window-focus', () => (notices.fronted(), ask.back()))
  app.on('before-quit', () => {
    watch.stop()
    ask.stop()
    notices.dispose()
    if (notifier instanceof SystemNotifier) notifier.dispose()
  })
  // The tests read what would have been shown, and click it.
  if (o.record) (globalThis as { __flowNotified?: unknown }).__flowNotified = notifier
  follow()

  return {
    open,
    windowListed: (tasks: TaskSummary[], asked: number) => watch.windowListed(tasks, asked),
    windowInbox: (i: Parameters<NoticeWatch['windowInbox']>[0]) => watch.windowInbox(i),
    /** This computer is set up, or not: nothing is asked of the person before. */
    setUp: (done: boolean) => ask.waiting({ setUp: done }),
    clicked: notices.clicked.bind(notices),
    woke: () => (notices.woke(), watch.woke()),
    /** A message the person sent in a conversation (`asked`: where its thread is): its lines are read for how the
     * reply ended. */
    turn(name: string, session: string, asked: Asked | null) {
      const to = replyTo(name, session, asked)
      if (to) notices.asked(to)
      let how: 'ok' | 'failed' | 'stopped' = 'ok'
      return {
        line(l: StreamLine) {
          if (l.type !== 'flow' || how === 'stopped') return
          if (l.event === 'exit' && l.stopped) how = 'stopped'
          else if (l.event === 'error' || ((l.event === 'exit' || l.event === 'turn_end') && Number(l.code ?? 0))) how = 'failed'
        },
        async end(ok: boolean) {
          if (!to || how === 'stopped' || front()) return
          const good = ok && how === 'ok'
          if ('card' in to) return notices.replied(to, good)
          if (o.watching(to.chat)) return
          const chats = await o.ds().then((d) => d.repoChats?.()).catch(() => null)
          notices.replied({ chat: to.chat, title: chats?.find((c) => c.id === to.chat)?.title || 'Chat' }, good)
        }
      }
    }
  }
}
