// Which of a page's Ask hosts (InlineAsk) a page-wide key is for. A card has two (the tabs', and the Next panel's for
// Fix it with Flow), and each keeps its own minimized threads: ⌘. reopens the thread minimized last, so only the host
// that minimized one most recently answers it. No DOM: unit-tested.

export class AskHosts {
  private order: object[] = []

  /** `host` minimized a thread just now: ⌘. is its own until another host minimizes one. */
  docked(host: object) {
    this.order = [...this.order.filter((h) => h !== host), host]
  }

  /** `host` has no minimized thread left, or is gone. */
  empty(host: object) {
    this.order = this.order.filter((h) => h !== host)
  }

  /** Whether ⌘. is `host`'s to answer. */
  owns(host: object): boolean {
    return this.order[this.order.length - 1] === host
  }
}

/** The app's one list: hosts on the page at the same time share it. */
export const askHosts = new AskHosts()
