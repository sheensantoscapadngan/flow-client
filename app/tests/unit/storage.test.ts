// What a machine's page says of its disk and of Docker's storage there (src/shared/storage.ts; design.md section 13):
// plain words by kind and size, and a warning only while the disk is low.
import { describe, expect, it } from 'vitest'
import { lowDisk, onDay, removedRows, size, storageLine, trimWords, usingRows, type MachineStorage } from '@shared/storage'

const now = new Date(2026, 11, 23, 9, 0).getTime()
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString()
const s = (over: Partial<MachineStorage> = {}): MachineStorage => ({
  trim: true, limit: 20e9, checked: at(23, 8),
  cleaned: { at: at(21), freed: 31.6e9, images: { count: 14, bytes: 22.4e9 }, volumes: { count: 1, bytes: 1.8e9 }, cache: { bytes: 7.4e9 } },
  using: { images: 18.2e9, cache: 19.1e9, data: 2.6e9, baselines: 0, unnamed: { count: 41, bytes: 3.2e9 } }, ...over
})

describe('sizes and days', () => {
  it('sizes as Docker and a disk give them', () => {
    expect([0, 12e6, 850e6, 999.6e6, 1.24e9, 2e9, 9.96e9, 31.6e9, 999.7e9, 1.5e12].map(size))
      .toEqual(['0 MB', '12 MB', '850 MB', '1 GB', '1.2 GB', '2 GB', '10 GB', '32 GB', '1 TB', '1.5 TB'])
  })

  it("the day, in the person's own zone, by the calendar and not by hours", () => {
    expect(onDay(at(23, 1), now)).toBe('today')
    expect(onDay(at(22, 23), now)).toBe('yesterday')
    expect(onDay(at(21), now)).toBe('on Dec 21')
    // A machine's clock a little ahead is still today.
    expect(onDay(at(23, 10), now)).toBe('today')
    expect(onDay('not a time', now)).toBe('')
  })
})

describe('what was cleaned up', () => {
  it('is one line: how much it freed and when', () => {
    expect(storageLine(s(), now)).toBe('Freed 32 GB on Dec 21')
    expect(storageLine(s({ cleaned: { ...s().cleaned!, freed: 0 } }), now)).toBe('Cleaned up on Dec 21')
    expect(storageLine(s({ cleaned: null }), now)).toBe('Nothing to clean up so far')
    expect(storageLine(s({ cleaned: null, checked: null }), now)).toBe('Flow hasn’t looked yet')
  })

  it('lists only the kinds it removed, by count and size', () => {
    expect(removedRows(s()).map((r) => [r.label, r.value])).toEqual([['14 app images', '22 GB'], ['1 data volume', '1.8 GB'], ['Build cache', '7.4 GB']])
    expect(removedRows(s({ cleaned: { ...s().cleaned!, images: { count: 0, bytes: 0 }, cache: { bytes: 0 } } })).map((r) => r.id)).toEqual(['volumes'])
    expect(removedRows(s({ cleaned: null }))).toEqual([])
  })
})

describe('what uses the space', () => {
  it('names what Flow can, the largest first, and says it leaves the volumes nobody named', () => {
    expect(usingRows(s()).map((r) => `${r.label} ${r.value}`)).toEqual(['Build cache 19 GB', 'Images 18 GB', 'Data of app copies 2.6 GB', '41 unused volumes with no name 3.2 GB'])
    expect(usingRows(s()).at(-1)?.note).toMatch(/leaves them/)
  })

  it('says nothing Docker did not say', () => {
    expect(usingRows(s({ using: null }))).toEqual([])
    expect(usingRows(s({ using: { cache: 5e9 } })).map((r) => r.id)).toEqual(['cache'])
    expect(usingRows(null)).toEqual([])
  })
})

describe('a disk that is low', () => {
  it('is said with what is left and what Flow can name', () => {
    expect(lowDisk({ free: 8.7e9, total: 245e9, low: true }, s()))
      .toEqual({ left: '8.7 GB of 245 GB free', uses: 'Docker has build cache 19 GB, images 18 GB and data of app copies 2.6 GB.' })
    // Where no app was ever set up, the disk alone.
    expect(lowDisk({ free: 8.7e9, total: 245e9, low: true }, null)).toEqual({ left: '8.7 GB of 245 GB free', uses: null })
  })

  it('is said only while it is low, and never by a Flow that does not report it', () => {
    expect(lowDisk({ free: 212e9, total: 995e9, low: false }, s())).toBeNull()
    expect(lowDisk(undefined, undefined)).toBeNull()
  })
})

it('the setting says the limit the machine keeps', () => {
  expect(trimWords(s())).toContain('more than 20 GB of it')
})
