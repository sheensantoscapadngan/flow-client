// When something happened, as a clock time in the person's own locale and time zone, so it says exactly
// when each action happened (2026-12-14). Activity's rows and its group headings use these; how long
// ago is the tooltip's. No I/O: unit tested with a fixed locale, zone and now.

export interface WhenOptions {
  /** What "today" is measured from (default: now). */
  now?: Date | number
  /** The person's locale and zone when omitted. */
  locale?: string
  timeZone?: string
}

const parse = (at: string | number | Date | null | undefined): Date | null => {
  if (at == null || at === '') return null
  const d = at instanceof Date ? at : new Date(at)
  return Number.isNaN(d.getTime()) ? null : d
}

/** The calendar day in the zone, as y-m-d. */
const dayKey = (d: Date, timeZone?: string) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d)
  const part = (t: string) => p.find((x) => x.type === t)?.value ?? ''
  return { year: part('year'), day: `${part('year')}-${part('month')}-${part('day')}` }
}

/**
 * "7:42 AM" today, "Dec 13, 7:42 AM" another day this year, "Dec 13, 2025, 7:42 AM" another year (in en-US; other
 * locales say it their own way). Empty for a time that cannot be read.
 */
export function clockTime(at: string | number | Date | null | undefined, o: WhenOptions = {}): string {
  const d = parse(at)
  if (!d) return ''
  const now = new Date(o.now ?? Date.now())
  const day = dayKey(d, o.timeZone)
  const today = dayKey(now, o.timeZone)
  const time: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone: o.timeZone }
  if (day.day === today.day) return new Intl.DateTimeFormat(o.locale, time).format(d)
  return new Intl.DateTimeFormat(o.locale, { ...time, month: 'short', day: 'numeric', ...(day.year === today.year ? {} : { year: 'numeric' }) }).format(d)
}

/** The whole date and time, for a tooltip: "Sunday, December 13, 2026 at 7:42 AM". */
export function fullTime(at: string | number | Date | null | undefined, o: Omit<WhenOptions, 'now'> = {}): string {
  const d = parse(at)
  return d ? new Intl.DateTimeFormat(o.locale, { dateStyle: 'full', timeStyle: 'short', timeZone: o.timeZone }).format(d) : ''
}
