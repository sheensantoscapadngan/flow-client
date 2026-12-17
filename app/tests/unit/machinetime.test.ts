// Times from another machine (design.md section 13): naive engine times given the machine's offset on their way in.
import { describe, expect, it } from 'vitest'
import { inMachineZone, parseZone, zonedSource, zonedTime, type MachineZone } from '../../src/main/machinetime'
import { duration, timing, toWorking } from '../../src/shared/progress'

const UTC: MachineZone = { offset: 0, name: null }
const TOKYO: MachineZone = { offset: 540, name: 'Asia/Tokyo' }

describe('a naive time from another machine', () => {
  it('gets the machine’s offset, so it reads as the moment it was', () => {
    expect(zonedTime('2026-12-17T13:52:18', UTC)).toBe('2026-12-17T13:52:18+00:00')
    expect(Date.parse(zonedTime('2026-12-17T13:52:18', UTC))).toBe(Date.UTC(2026, 11, 17, 13, 52, 18))
    expect(zonedTime('2026-12-17T22:52:18.250', TOKYO)).toBe('2026-12-17T22:52:18.250+09:00')
    expect(zonedTime('2026-12-17T08:00:00', { offset: -330, name: null })).toBe('2026-12-17T08:00:00-05:30')
  })

  it('leaves anything else as it is: a zone already, a date alone, another format, free text', () => {
    for (const s of ['2026-12-17T13:52:18Z', '2026-12-17T13:52:18+08:00', '2026-12-17', '2026-12-17 13:52', '20261217-135218',
      'at 2026-12-17T13:52:18', '2026-12-17T13:52', '']) expect(zonedTime(s, UTC)).toBe(s)
  })

  it('a named zone gives each time the offset it had then, across daylight saving', () => {
    const ny: MachineZone = { offset: -300, name: 'America/New_York' }
    expect(zonedTime('2026-07-01T12:00:00', ny)).toBe('2026-07-01T12:00:00-04:00')
    expect(zonedTime('2026-01-15T12:00:00', ny)).toBe('2026-01-15T12:00:00-05:00')
    // Without the name, the offset now.
    expect(zonedTime('2026-07-01T12:00:00', { offset: -300, name: null })).toBe('2026-07-01T12:00:00-05:00')
  })

  it('walks an answer’s plain data, not what someone wrote, nor a file', () => {
    const res = new Response('x')
    const answer = { at: '2026-12-17T13:52:18', created: '2026-12-17T13:00:00Z', text: '2026-12-17T13:52:18', seq: 3,
      lines: [{ type: 'user_message', text: 'hi', at: '2026-12-17T13:52:20' }], file: res, nothing: null }
    expect(inMachineZone(answer, UTC)).toEqual({ ...answer, at: '2026-12-17T13:52:18+00:00',
      lines: [{ type: 'user_message', text: 'hi', at: '2026-12-17T13:52:20+00:00' }] })
    expect(inMachineZone(answer, UTC).file).toBe(res)
    // A machine whose zone is not known: as it came.
    expect(inMachineZone(answer, null)).toBe(answer)
  })
})

describe('the machine’s zone, from what it says over SSH', () => {
  it('reads its offset, and the zone it names when that agrees', () => {
    expect(parseZone('Welcome to build-box\noffset=+0900\ntz=\nlink=/usr/share/zoneinfo/Asia/Tokyo\nfile=\n')).toEqual(TOKYO)
    expect(parseZone('offset=+0000\ntz=:Etc/UTC\nlink=\nfile=\n')).toEqual({ offset: 0, name: 'Etc/UTC' })
    expect(parseZone('offset=+0900\ntz=\nlink=../usr/share/zoneinfo/posix/Asia/Tokyo\nfile=\n')).toEqual(TOKYO)
    expect(parseZone('offset=+0900\ntz=\nlink=\nfile=Asia/Tokyo\n')).toEqual(TOKYO)
    // A name that disagrees with the clock, or that this Mac doesn't know: the offset alone.
    expect(parseZone('offset=+0000\ntz=Asia/Tokyo\nlink=\nfile=\n')).toEqual({ offset: 0, name: null })
    expect(parseZone('offset=+0000\ntz=UTC0\nlink=\nfile=Nowhere/Shop\n')).toEqual({ offset: 0, name: null })
    // No offset: nothing learned.
    expect(parseZone('offset=\n')).toBeNull()
    expect(parseZone('sh: date: not found\n')).toBeNull()
  })
})

describe('a machine’s source in its zone', () => {
  const source = (zone: MachineZone | null) => {
    const raw = {
      kind: 'service' as const,
      events: async () => [{ seq: 1, at: '2026-12-17T13:52:18', type: 'stage' }],
      turn: async (_n: string, onLine: (l: unknown) => void) => {
        onLine({ type: 'assistant_text', text: 'Done.', at: '2026-12-17T13:52:30' })
        return undefined
      },
      file: async () => new Response('png'),
      machines: () => ({ queue: async () => [{ id: 'Q1', queued_at: '2026-12-17T13:00:00' }] })
    }
    return zonedSource(raw, async () => zone)
  }

  it('puts the answers, the streamed lines and the queue in the machine’s zone', async () => {
    const s = source(UTC)
    expect(s.kind).toBe('service')
    expect((await s.events())[0].at).toBe('2026-12-17T13:52:18+00:00')
    const lines: unknown[] = []
    await s.turn('a', (l) => lines.push(l))
    expect(lines).toEqual([{ type: 'assistant_text', text: 'Done.', at: '2026-12-17T13:52:30+00:00' }])
    expect(await (await s.file()).text()).toBe('png')
    expect((await s.machines().queue())[0].queued_at).toBe('2026-12-17T13:00:00+00:00')
  })

  it('a zone that can’t be learned leaves them as they came', async () => {
    const s = source(null)
    expect((await s.events())[0].at).toBe('2026-12-17T13:52:18')
    const failing = zonedSource({ events: async () => [{ at: '2026-12-17T13:52:18' }] }, async () => { throw new Error('down') })
    expect((await failing.events())[0].at).toBe('2026-12-17T13:52:18')
  })
})

describe('a step running on a machine whose clock is UTC', () => {
  it('counts the minutes it has run, not the hours between the zones', () => {
    // The build started at 13:58 on the machine (UTC), and it is now 14:06 there: 8 minutes, wherever this Mac is.
    const progress = inMachineZone({ command: 'run', phase: 'implement', step: 1, of: 5, label: 'Build it', steps: ['Build it'],
      count: null, started: '2026-12-17T13:58:00', command_started: '2026-12-17T13:58:00', estimate_s: 1200, later_s: 0,
      took: [], last_output: '2026-12-17T14:05:30', pid: 7, state: 'running' }, UTC)
    const w = toWorking(progress)!
    const now = Date.UTC(2026, 11, 17, 14, 6, 0)
    expect(timing(w, now)).toMatchObject({ took: 480, over: false, idle: 30 })
    expect(duration(timing(w, now).took)).toBe('8 min')
  })

  it('progress a newer engine wrote with its offset passes through unchanged, never shifted twice', () => {
    // A machine at UTC+8 (its zone learned), its engine writing the offset itself: 13:00+08:00 is 05:00 UTC.
    const SG: MachineZone = { offset: 480, name: 'Asia/Singapore' }
    const raw = { command: 'test', phase: 'test', step: 2, of: 2, label: 'Try each scenario', steps: ['Start the app', 'Try each scenario'],
      count: null, started: '2026-12-18T13:00:00+08:00', command_started: '2026-12-18T12:58:00+08:00', estimate_s: 900, later_s: 0,
      took: [120], last_output: '2026-12-18T13:12:40+08:00', pid: 7, state: 'running' }
    const zoned = inMachineZone(raw, SG)
    expect(zoned).toEqual(raw)
    expect(inMachineZone(raw, UTC)).toEqual(raw)
    const w = toWorking(zoned)!
    const now = Date.UTC(2026, 11, 18, 5, 13, 0)
    expect(timing(w, now)).toMatchObject({ took: 780, idle: 20 })
    expect(duration(timing(w, now).took)).toBe('13 min')
  })
})
