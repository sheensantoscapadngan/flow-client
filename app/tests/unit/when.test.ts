import { describe, expect, it } from 'vitest'
import { clockTime, fullTime } from '../../src/shared/when'

// ICU puts a narrow no-break space before AM/PM; the words are what matter here.
const plain = (s: string) => s.replace(/\s/g, ' ')
const US = { locale: 'en-US', timeZone: 'America/New_York' }
// Dec 14, 2026, 10:00 AM in New York.
const NOW = Date.parse('2026-12-14T15:00:00Z')

describe('clockTime', () => {
  it('says only the time for today', () => {
    expect(plain(clockTime('2026-12-14T12:42:00Z', { ...US, now: NOW }))).toBe('7:42 AM')
    expect(plain(clockTime('2026-12-14T23:10:00Z', { ...US, now: NOW }))).toBe('6:10 PM')
  })

  it('adds the date for another day, and the year for another year', () => {
    expect(plain(clockTime('2026-12-13T23:10:00Z', { ...US, now: NOW }))).toBe('Dec 13, 6:10 PM')
    expect(plain(clockTime('2025-12-13T12:42:00Z', { ...US, now: NOW }))).toBe('Dec 13, 2025, 7:42 AM')
  })

  it('decides "today" in the person’s own zone, not UTC', () => {
    // 03:30 UTC on Dec 14 is still the evening of Dec 13 in New York, and already the 14th in Tokyo; now is 1 AM on
    // the 14th in New York and 3 PM on the 14th in Tokyo.
    const at = '2026-12-14T03:30:00Z'
    const now = Date.parse('2026-12-14T06:00:00Z')
    expect(plain(clockTime(at, { ...US, now }))).toBe('Dec 13, 10:30 PM')
    expect(plain(clockTime(at, { locale: 'en-US', timeZone: 'Asia/Tokyo', now }))).toBe('12:30 PM')
  })

  it('says it the locale’s way', () => {
    const gb = { locale: 'en-GB', timeZone: 'Europe/London', now: NOW }
    expect(plain(clockTime('2026-12-14T07:42:00Z', gb))).toBe('7:42')
    expect(plain(clockTime('2026-12-13T18:10:00Z', gb))).toBe('13 Dec, 18:10')
    expect(plain(clockTime('2026-12-13T18:10:00Z', { locale: 'de-DE', timeZone: 'Europe/Berlin', now: NOW }))).toBe('13. Dez., 19:10')
  })

  it('reads the engine’s local times and says nothing for one it cannot read', () => {
    const local = new Date(2026, 11, 14, 7, 42)
    expect(plain(clockTime('2026-12-14T07:42:00', { locale: 'en-US', now: new Date(2026, 11, 14, 9) }))).toBe(plain(local.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })))
    expect(clockTime('not a time')).toBe('')
    expect(clockTime(null)).toBe('')
    expect(clockTime('')).toBe('')
  })
})

describe('fullTime', () => {
  it('says the whole date for a tooltip', () => {
    expect(plain(fullTime('2026-12-13T23:10:00Z', US))).toBe('Sunday, December 13, 2026 at 6:10 PM')
    expect(fullTime(undefined)).toBe('')
  })
})
