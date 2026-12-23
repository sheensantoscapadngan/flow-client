// Whether the person lets Flow notify them on a Mac, and what the bar at the top says of it (design.md "Notifications").
// Never answered, Flow asks first, once something needs them: until then nothing touches macOS's notifications, whose
// own question comes with the first touch. Turned on, a confirmation is sent; while macOS is asking it drops that one
// (main/notifier.ts), so it is sent again now and then, in the same one's place, until one is there, or for a minute.
// Refused, or never answered in that minute, the bar says so, until one gets through or the person says Not now. All
// that is kept is the switch and that Not now (shared/notice.ts NoticeSettings). Linux asks nobody: nothing is ever
// held there, and no bar shows. No Electron: unit-tested with a fake clock.
import { heldAtFirst, type NoticeHealth, type NoticeHeld, type NoticeSettings, type NoticeView } from '../shared/notice'

/** The waits between the confirmations while macOS is asking; after the last, it counts as blocked. A minute. */
export const AGAIN_MS = [3_000, 4_000, 5_000, 8_000, 10_000, 15_000, 15_000]
/** How long one has to say what became of it, before coming back to Flow sends another. */
const ANSWER_MS = 2_000

export interface NoticeAskOptions {
  mac: boolean
  settings: () => NoticeSettings
  health: () => NoticeHealth
  /** Sends the confirmation, in the place of the one before; `heard` follows. */
  confirm: () => void
  changed: () => void
  again?: number[]
}

export class NoticeAsk {
  private held: NoticeHeld | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private sent = 0
  private needs = 0
  private setUp = false
  /** Something needed them with setup done: asked from then on, though it is settled meanwhile. */
  private due = false

  constructor(private o: NoticeAskOptions) {}

  view(): NoticeView {
    const settings = this.o.settings()
    const held = settings.on ? this.held : null
    return { settings, health: this.o.health(), held, bar: settings.on === null ? (this.due ? 'ask' : null) : settings.hushed ? null : held }
  }

  /** How much needs the person, as the sidebar counts it, and whether this computer is set up. */
  waiting(now: { needs?: number; setUp?: boolean }) {
    this.needs = now.needs ?? this.needs
    this.setUp = now.setUp ?? this.setUp
    if (this.due || !this.setUp || !this.needs) return
    this.due = true
    if (this.o.settings().on === null) this.o.changed()
  }

  /** The person switched them on (the bar's Turn on, or the switch), or off; it is kept already. */
  switched(on: boolean) {
    this.stop()
    this.held = on && this.o.mac ? heldAtFirst(this.o.health()) : null
    if (!on || !this.o.mac) return
    if (this.held === 'asking') this.again()
    this.confirm()
  }

  /** What became of a notification, any of them, is known. */
  heard() {
    this.sent = 0
    const health = this.o.health()
    if (!this.o.mac || !this.o.settings().on) return
    if (health === 'dropped') {
      if (this.held) return
      // Nothing is asked of who said Not now: it is only true that they don't get through.
      this.held = this.o.settings().hushed ? 'blocked' : 'asking'
      if (this.held === 'asking') this.again()
      return
    }
    this.stop()
    this.held = health === 'refused' ? 'blocked' : null
  }

  /** The person is back in Flow, perhaps from System Settings or macOS's question. */
  back() {
    const bar = this.view().bar
    if (bar !== 'asking' && bar !== 'blocked') return
    if (Date.now() - this.sent >= ANSWER_MS) this.confirm()
  }

  stop() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private confirm() {
    this.sent = Date.now()
    this.o.confirm()
  }

  private again(n = 0) {
    const waits = this.o.again ?? AGAIN_MS
    this.timer = setTimeout(() => {
      this.timer = null
      if (n + 1 < waits.length) {
        this.again(n + 1)
        return this.confirm()
      }
      this.held = 'blocked'
      this.o.changed()
    }, waits[n])
  }
}
