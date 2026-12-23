// The one place Flow shows a notification or a number on its icon (design.md "Notifications"). Everything goes through
// `Notifier`, so tests and the demo data never post a real one: they get RecordingNotifier (tests/unit/notice.test.ts
// fails if anything else makes an Electron Notification).
//
// What Electron says of permission (45.7, read from its source, shell/browser/notifications/mac). macOS asks the person
// the first time anything touches its notifications, making a Notification or asking whether they are supported
// included (NotificationPresenterMac's constructor), so nothing here does before the person said yes to Flow. The answer
// goes only to a debug log, and nothing else in 45.7 reads it. `failed` is macOS's own error for one it does not allow:
// notifications are off for Flow, or the build is unsigned. `show` is only that macOS gave no error, and it gives none
// while its question is not answered either: it drops the notification and says nothing (Chromium found the same,
// chrome/services/mac_notifications/mac_notification_service_un.mm). So one that says `show` is looked for among those
// delivered (`getHistory`), until one was there: found, they get through; not there, macOS is still asking. Once one got
// through, was refused or was clicked, the question is answered, for good (kept, noticewire.ts), and nothing is looked
// for again: a person who keeps Flow's out of Notification Centre has none there, though they see them. One it delivered
// may still be kept quiet by a Focus, which is its business. On Linux nobody is asked, and nothing says it was refused.
import { app, Notification } from 'electron'
import type { NoticeHealth, Words } from '../shared/notice'

export interface Notifier {
  /** There is something to be told about, and the person wants to be: macOS asks them now, if it never did. */
  prepare(): void
  /** Shows one, in the place of one shown before under the same id. */
  show(id: string, words: Words, opts: { sound: boolean; click: () => void }): void
  /** Takes one away: its need is gone. */
  remove(id: string): void
  /** The number on the app's icon; 0 clears it. */
  badge(n: number): void
  health(): NoticeHealth
}

/** How many shown ones stay: an object let go takes its notification away with it. */
const KEPT = 60
/** How long one macOS took is looked for among those delivered, before it counts as dropped. */
export const FIND_MS = 1_500
const FIND_EVERY_MS = 100

export class SystemNotifier implements Notifier {
  private live = new Map<string, { n: Notification; click: () => void }>()
  private state: NoticeHealth = 'unknown'
  private prepared: Notification | null = null

  /** `heard`: what became of one is known, the same as of the last one or not. `answered`: macOS's question was, in this
   * run or an earlier one. */
  constructor(private heard: () => void = () => {}, private answered: () => boolean = () => false, private mac = process.platform === 'darwin') {}

  prepare() {
    if (this.prepared || this.state === 'none') return
    if (!this.mac) {
      if (!Notification.isSupported()) this.say('none')
      return
    }
    // Made and never shown: macOS asks now, if it never did. What an earlier run left (it crashed) goes: nothing would
    // answer a click on it.
    this.prepared = new Notification({ title: 'Flow' })
    Notification.removeAll()
  }

  show(id: string, words: Words, { sound, click }: { sound: boolean; click: () => void }) {
    this.prepare()
    if (this.state === 'none') return
    this.remove(id)
    const n = new Notification({ title: words.title, body: words.body, silent: !sound })
    n.on('show', () => void this.taken(id, n))
    n.on('failed', () => {
      if (this.live.get(id)?.n === n) this.live.delete(id)
      this.say('refused')
    })
    n.on('click', () => this.clicked(n.id))
    this.live.set(id, { n, click })
    for (const old of [...this.live.keys()].slice(0, Math.max(0, this.live.size - KEPT))) this.remove(old)
    n.show()
  }

  remove(id: string) {
    const l = this.live.get(id)
    this.live.delete(id)
    l?.n.close()
  }

  badge(n: number) {
    app.setBadgeCount(n)
  }

  health() {
    return this.state
  }

  /** Quitting: a click on one would find nobody. */
  dispose() {
    for (const id of [...this.live.keys()]) this.remove(id)
  }

  /** The system gave no error for it: it is there, or macOS dropped it, its question not answered. Once that is, no
   * error is enough, as macOS says `failed` when the person switches them off. */
  private async taken(id: string, n: Notification) {
    for (const until = Date.now() + FIND_MS; this.mac && this.state !== 'shown' && !this.answered(); ) {
      const there = await Notification.getHistory().catch(() => null)
      // Taken away, clicked or sent again meanwhile: nothing is known of this one.
      if (this.live.get(id)?.n !== n) return
      if (!there) break
      // Each is an object of its own beside the one shown, and the click may come to either.
      for (const h of there) h.on('click', () => this.clicked(h.id))
      if (there.some((h) => h.id === n.id)) break
      if (Date.now() >= until) return this.say('dropped')
      await new Promise((ok) => setTimeout(ok, FIND_EVERY_MS))
      if (this.live.get(id)?.n !== n) return
    }
    this.say('shown')
  }

  /** The person clicked it, by the system's id for it: they saw it. */
  private clicked(id: string) {
    for (const [key, l] of this.live) {
      if (l.n.id !== id) continue
      this.live.delete(key)
      if (this.state !== 'shown') this.say('shown')
      return l.click()
    }
  }

  private say(s: NoticeHealth) {
    this.state = s
    this.heard()
  }
}

/** The demo data's and the tests': what would have been shown, kept to be read, and clicked. */
export class RecordingNotifier implements Notifier {
  readonly sent: { id: string; title: string; body: string; sound: boolean; gone: boolean }[] = []
  count = 0
  prepared = 0
  /** A test's: from now on the system refuses them, or is still asking the person and drops them. */
  refuse = false
  asking = false
  /** Every one handed to it, those that did not get through included. */
  tried = 0
  private clicks = new Map<string, () => void>()
  private state: NoticeHealth = 'unknown'

  constructor(private heard: () => void = () => {}) {}

  prepare() {
    this.prepared++
  }

  show(id: string, words: Words, { sound, click }: { sound: boolean; click: () => void }) {
    this.tried++
    this.state = this.refuse ? 'refused' : this.asking ? 'dropped' : 'shown'
    if (this.state === 'shown') {
      this.remove(id)
      this.sent.push({ id, ...words, sound, gone: false })
      this.clicks.set(id, click)
    }
    this.heard()
  }

  remove(id: string) {
    this.clicks.delete(id)
    for (const s of this.sent) if (s.id === id) s.gone = true
  }

  badge(n: number) {
    this.count = n
  }

  health() {
    return this.state
  }

  /** A click on the last one still there. */
  click(id = [...this.clicks.keys()].at(-1)) {
    const run = id && this.clicks.get(id)
    if (!run) return false
    this.remove(id)
    run()
    return true
  }
}
