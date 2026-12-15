// Asking the main process (and so flow) for something again and again, without piling up: a run starts only after
// the last one ended, a slow or failing run makes the next one wait longer, and a tick while `active()` says no is
// skipped. An interval that fires regardless (setInterval) stacks its calls once each takes longer than the interval,
// which on a loaded Mac makes every call slower still (the 2026-12-14 load incident: 53 doctor runs at once).

export interface PollOptions {
  /** The wait between the end of one run and the start of the next, while runs go well and quickly (ms). */
  every: number
  /** The longest wait the backoff reaches after failures or slow runs (ms); default 8× `every`, at least a minute. */
  max?: number
  /** Whether to run on this tick (the window is visible, the card is open); a tick it skips costs nothing. */
  active?: () => boolean
  /** Run once at the start (default), or only after the first wait. */
  immediate?: boolean
}

export interface Poll {
  /** Runs at once, or, while a run is in flight, once more right after it. */
  now(): void
  stop(): void
}

/** The wait before the next run: `every` after a good quick run; after a slow one (longer than `every`), twice what
 * it took; after `failures` failures in a row, `every` doubled that many times; never more than `max`. */
export function nextWait(every: number, max: number, took: number, failures: number): number {
  const slow = took > every ? took * 2 : every
  const failed = failures > 0 ? every * 2 ** failures : every
  return Math.min(max, Math.max(slow, failed))
}

export function startPoll(run: () => Promise<unknown>, opts: PollOptions): Poll {
  const max = opts.max ?? Math.max(opts.every * 8, 60_000)
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let again = false
  let stopped = false
  let failures = 0

  const schedule = (wait: number) => {
    if (stopped) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(tick, wait)
  }

  function tick() {
    timer = null
    if (stopped) return
    if (opts.active && !opts.active()) return schedule(opts.every)
    go()
  }

  function go() {
    if (running) {
      again = true
      return
    }
    running = true
    again = false
    const began = Date.now()
    let p: Promise<unknown>
    try {
      p = Promise.resolve(run())
    } catch (e) {
      p = Promise.reject(e)
    }
    p.then(
      () => (failures = 0),
      () => (failures = Math.min(failures + 1, 16))
    ).finally(() => {
      running = false
      if (stopped) return
      if (again) {
        again = false
        return go()
      }
      schedule(nextWait(opts.every, max, Date.now() - began, failures))
    })
  }

  if (opts.immediate === false) schedule(opts.every)
  else go()
  return {
    now: () => {
      if (stopped) return
      if (timer) clearTimeout(timer)
      timer = null
      go()
    },
    stop: () => {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
    }
  }
}

/** For the window's polls: runs only while the window is shown (a minimized or covered-by-a-space window asks for
 * nothing; the poll catches up when it shows again). Electron keeps a window with background throttling off (the
 * test runs' hidden window) "visible", so those still poll. */
export function windowShown(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}
