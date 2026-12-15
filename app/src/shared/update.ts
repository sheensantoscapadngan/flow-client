// Flow updating itself (design.md section 35): what the updater in the main process (main/autoupdate.ts) has done so
// far, as one value the window shows in the restart bar and in Settings' About Flow row. Pure, so it is unit tested.

/** Where the update stands. `off`: this copy never updates itself (a development or unsigned build). */
export type UpdatePhase = 'off' | 'idle' | 'checking' | 'downloading' | 'ready' | 'current' | 'failed'

export interface UpdateView {
  phase: UpdatePhase
  /** The version this app runs. */
  current: string
  /** The newer version being downloaded, or ready to install. */
  version?: string
  /** Download progress, 0 to 100. */
  percent?: number
  /** When the last check ended (ms since epoch). */
  checkedAt?: number
}

/** What the updater reports, in Flow's terms (electron-updater's events, see main/autoupdate.ts). */
export type UpdateEvent =
  | { type: 'checking' }
  | { type: 'available'; version: string }
  | { type: 'progress'; percent: number }
  | { type: 'not-available' }
  | { type: 'downloaded'; version: string }
  | { type: 'error' }

/**
 * The view after one event. A version that is ready stays ready: a later check, or one that fails, never takes the
 * Restart away. A newer version replaces it only once that one has downloaded too.
 */
export function stepUpdate(v: UpdateView, e: UpdateEvent, now = Date.now()): UpdateView {
  if (v.phase === 'off') return v
  const base = { phase: v.phase, current: v.current }
  if (e.type === 'downloaded') return { ...base, phase: 'ready', version: e.version, checkedAt: now }
  if (v.phase === 'ready') return v
  switch (e.type) {
    case 'checking':
      return { ...base, phase: 'checking', checkedAt: v.checkedAt }
    case 'available':
      return { ...base, phase: 'downloading', version: e.version, percent: 0 }
    case 'progress':
      return v.phase === 'downloading' ? { ...v, percent: Math.max(0, Math.min(100, Math.round(e.percent))) } : v
    case 'not-available':
      return { ...base, phase: 'current', checkedAt: now }
    case 'error':
      return { ...base, phase: 'failed', checkedAt: now }
  }
}

/** Whether a check may start now: not while one is under way. */
export const canCheck = (v: UpdateView) => v.phase !== 'off' && v.phase !== 'checking' && v.phase !== 'downloading'

/** The About Flow row's words for where the update stands. */
export function updateWords(v: UpdateView): string {
  switch (v.phase) {
    case 'off':
      return "This copy of Flow doesn't update itself."
    case 'idle':
      return 'Not checked yet'
    case 'checking':
      return 'Checking…'
    case 'downloading':
      return `Downloading version ${v.version}…`
    case 'ready':
      return `Version ${v.version} is ready`
    case 'current':
      return 'Up to date'
    case 'failed':
      return "Couldn't check. Flow tries again later."
  }
}
