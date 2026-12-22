// The one place Flow shows a notification or a number on its icon (design.md "Notifications"). Everything goes through
// `Notifier`, so tests and the demo data never post a real one: they get RecordingNotifier (tests/unit/notice.test.ts
// fails if anything else makes an Electron Notification).
//
// What Electron says of permission (45.7, read from its source): macOS asks the person the first time anything touches
// its notifications, making a Notification or asking whether they are supported included, so nothing here does before
// `prepare`. There is no way to read the answer. A notification that the system took says `show`, one it refused
// (notifications off for Flow, or an unsigned build) says `failed`, with words in the system's language; so what is
// known is what became of the last one. One the system took may still be kept quiet by a Focus, which is its business.
// On Linux nobody is asked, and nothing says it was refused.
import { app, Notification } from 'electron'
import type { NoticeHealth, Words } from '../shared/notice'

export interface Notifier {
  /** There is something to be told about: the system asks the person now, once (macOS). */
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

export class SystemNotifier implements Notifier {
  private live = new Map<string, Notification>()
  private state: NoticeHealth = 'unknown'
  private prepared: Notification | null = null

  /** `changed`: what is known of the system's answer moved. */
  constructor(private changed: () => void = () => {}, private mac = process.platform === 'darwin') {}

  prepare() {
    if (this.prepared || this.state === 'none') return
    if (!this.mac) {
      if (!Notification.isSupported()) this.say('none')
      return
    }
    // Made and never shown: macOS asks now, so the first one is not lost behind the question. What an earlier run left
    // (it crashed) goes: nothing would answer a click on it.
    this.prepared = new Notification({ title: 'Flow' })
    Notification.removeAll()
  }

  show(id: string, words: Words, { sound, click }: { sound: boolean; click: () => void }) {
    this.prepare()
    if (this.state === 'none') return
    this.remove(id)
    const n = new Notification({ title: words.title, body: words.body, silent: !sound })
    n.on('show', () => this.say('shown'))
    n.on('failed', () => {
      if (this.live.get(id) === n) this.live.delete(id)
      this.say('refused')
    })
    n.on('click', () => {
      this.live.delete(id)
      click()
    })
    this.live.set(id, n)
    for (const old of [...this.live.keys()].slice(0, Math.max(0, this.live.size - KEPT))) this.remove(old)
    n.show()
  }

  remove(id: string) {
    const n = this.live.get(id)
    this.live.delete(id)
    n?.close()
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

  private say(s: NoticeHealth) {
    if (this.state === s) return
    this.state = s
    this.changed()
  }
}

/** The demo data's and the tests': what would have been shown, kept to be read, and clicked. */
export class RecordingNotifier implements Notifier {
  readonly sent: { id: string; title: string; body: string; sound: boolean; gone: boolean }[] = []
  count = 0
  prepared = 0
  /** A test's: the system refuses them from now on. */
  refuse = false
  private clicks = new Map<string, () => void>()
  private state: NoticeHealth = 'unknown'

  constructor(private changed: () => void = () => {}) {}

  prepare() {
    this.prepared++
  }

  show(id: string, words: Words, { sound, click }: { sound: boolean; click: () => void }) {
    this.state = this.refuse ? 'refused' : 'shown'
    if (!this.refuse) {
      this.remove(id)
      this.sent.push({ id, ...words, sound, gone: false })
      this.clicks.set(id, click)
    }
    this.changed()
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
