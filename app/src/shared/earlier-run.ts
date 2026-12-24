// What an earlier run of a test left that its last run didn't make (design.md section 19, "Nothing is deleted until
// something replaces it"; lib/flowearlier.py): its recording or its pictures, still there to look at, said as that
// run's and never shown as proof of the last result. No DOM, no Node: unit-tested.
import { clockTime, type WhenOptions } from './when'

export interface EarlierRun {
  /** When that run ended. */
  at: string
  /** Paths in the card's folder. */
  video: string | null
  shots: string[]
}

/** The engine's `test.scenarios[].earlier`, read tolerantly: a run with nothing to show is left out. */
export function toEarlier(raw: unknown): EarlierRun[] {
  return (Array.isArray(raw) ? raw : []).flatMap((v): EarlierRun[] => {
    if (!v || typeof v !== 'object') return []
    const r = v as Record<string, unknown>
    const video = typeof r.video === 'string' && r.video ? r.video : null
    const shots = Array.isArray(r.screenshots) ? r.screenshots.filter((p): p is string => typeof p === 'string' && p !== '') : []
    return typeof r.at === 'string' && r.at && (video || shots.length) ? [{ at: r.at, video, shots }] : []
  })
}

/** Which run it was, by when: "Dec 15", with the year when it is another one, or its time when it was today. */
export function runDay(at: string, o: WhenOptions = {}): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date(o.now ?? Date.now())
  const day = (x: Date, year = true) => new Intl.DateTimeFormat(o.locale, { timeZone: o.timeZone, month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) }).format(x)
  if (day(d) === day(now)) return clockTime(at, o)
  const year = (x: Date) => new Intl.DateTimeFormat('en-US', { timeZone: o.timeZone, year: 'numeric' }).format(x)
  return day(d, year(d) !== year(now))
}

/** The heading over it. */
export const earlierTitle = (run: EarlierRun, o: WhenOptions = {}): string => {
  const day = runDay(run.at, o)
  return day ? `From an earlier run, ${day}` : 'From an earlier run'
}

/** Why it is there, and what it is not. */
export function earlierWhy(run: EarlierRun): string {
  const many = run.shots.length > (run.video ? 0 : 1)
  const none = run.video && run.shots.length ? 'video or pictures' : run.video ? 'video' : 'pictures'
  return `The last run took no ${none}. ${many ? 'These are' : 'This one is'} from before, and ${many ? 'don’t' : 'doesn’t'} prove its result.`
}

/** The press that plays an earlier run's steps. */
export const replayRunOf = (at: string, o: WhenOptions = {}): string => {
  const day = runDay(at, o)
  return day ? `Replay the run of ${day}` : 'Replay the earlier run'
}
