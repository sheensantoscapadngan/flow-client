// How a card opens New change with words to start from (App sets the opener): Start a new card, for a change decided
// after the build that changes what the change is for (design.md section 25). The words go in New change's box.
// `made` runs once the new card exists (never when New change is cancelled, or the card could not be made), so the
// change leaves this card only when it has somewhere to go.
let opener: ((text: string, made?: () => void) => void) | null = null

export function setNewCardOpener(fn: ((text: string, made?: () => void) => void) | null) {
  opener = fn
}

export function openNewCard(text: string, made?: () => void) {
  opener?.(text, made)
}

/** The `made` of the New change opened last, until it is started (it goes with that card) or cancelled (dropped). */
export class PendingMade {
  private fn: (() => void) | null = null
  set(fn: (() => void) | null | undefined) {
    this.fn = fn ?? null
  }
  /** Taken by the card being started: it runs once that card exists. */
  take(): (() => void) | null {
    const fn = this.fn
    this.fn = null
    return fn
  }
}
