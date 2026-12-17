// Times from another machine (design.md section 13, "Times from another machine"). The engine writes its times in
// its own clock's local time with no zone ("2026-12-17T13:52:18"), and this Mac reads such a time as its own local
// time: from a machine whose clock is in another zone (a server on UTC, the person's Mac on UTC+8) every time would
// show hours off. The app learns each machine's zone over SSH once per connection, which works with every engine,
// and gives each such time from that machine the machine's offset on its way in, so the renderer reads the moment it
// was. A time that has a zone, a date alone, free text and this Mac's own answers stay as they are; a machine whose
// zone can't be learned shows its times as before. Progress times come with their offset from the engine itself
// (since 0.3.8, lib/flowprogress.py stamp), so they pass through unchanged and are never shifted twice.

export interface MachineZone {
  /** Minutes east of UTC now, as the machine's `date +%z` says. */
  offset: number
  /** The machine's named zone ("Asia/Tokyo"), when it names one this Mac knows that agrees with `offset`: a time
   * from before a daylight-saving change then gets the offset it had at the time. */
  name: string | null
}

/** What the machine is asked: its offset now, and where its zone is named (TZ, /etc/localtime's link, Debian's
 * /etc/timezone). One line each, so a login banner around them is ignored. */
export const ZONE_COMMAND = [
  `printf 'offset=%s\\n' "$(date +%z)"`,
  `printf 'tz=%s\\n' "\${TZ:-}"`,
  `printf 'link=%s\\n' "$(readlink /etc/localtime 2>/dev/null)"`,
  `printf 'file=%s\\n' "$(head -n 1 /etc/timezone 2>/dev/null)"`
].join('; ')

const formats = new Map<string, Intl.DateTimeFormat>()

/** The zone's offset from UTC at `utc` (ms), in minutes; null for a zone this Mac doesn't know. */
function offsetIn(zone: string, utc: number): number | null {
  let f = formats.get(zone)
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric' })
    } catch {
      return null
    }
    formats.set(zone, f)
  }
  const p = Object.fromEntries(f.formatToParts(utc).map((x) => [x.type, x.value]))
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second))
  return Math.round((wall - Math.floor(utc / 1000) * 1000) / 60_000)
}

/** A zone's name as the machine gives it (":Asia/Tokyo", "/usr/share/zoneinfo/posix/Asia/Tokyo"), or ''. */
function zoneName(raw: string): string {
  const n = raw.trim().replace(/^:/, '').split('zoneinfo/').pop()!.replace(/^posix\//, '')
  return /^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/.test(n) ? n : ''
}

/** What ZONE_COMMAND printed, as a zone; null when the machine gave no offset. */
export function parseZone(out: string): MachineZone | null {
  const field = (k: string) => new RegExp(`^${k}=(.*)$`, 'm').exec(out)?.[1] ?? ''
  const m = /^([+-])(\d\d)(\d\d)$/.exec(field('offset').trim())
  if (!m) return null
  const offset = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]))
  const now = Date.now()
  const name = ['tz', 'link', 'file'].map((k) => zoneName(field(k))).find((n) => n && offsetIn(n, now) === offset) || null
  return { offset, name }
}

/** A naive time as the engine writes it: date and time to the second, maybe a fraction, and no zone. */
const NAIVE = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?$/

const pad = (n: number) => String(n).padStart(2, '0')

/** "2026-12-17T13:52:18" from a machine in `zone` as "2026-12-17T13:52:18+00:00"; anything else as it is. */
export function zonedTime(s: string, zone: MachineZone): string {
  const m = s.length >= 19 && s[10] === 'T' ? NAIVE.exec(s) : null
  if (!m) return s
  let offset = zone.offset
  if (zone.name) {
    const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
    const first = offsetIn(zone.name, wall - offset * 60_000)
    const then = first == null ? null : offsetIn(zone.name, wall - first * 60_000)
    if (then != null) offset = then
  }
  const a = Math.abs(offset)
  return `${s}${offset < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`
}

/** Keys whose string is what someone wrote, never a time, even one that looks like one. */
const FREE_TEXT = new Set(['text', 'message', 'body', 'content'])

const plain = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))

/** An answer from a machine in `zone` with each naive time given the machine's offset (zonedTime); with no zone, the
 * answer itself. Only plain data is walked: a Response (a file) passes through. */
export function inMachineZone<T>(value: T, zone: MachineZone | null): T {
  if (!zone) return value
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return zonedTime(v, zone)
    if (Array.isArray(v)) return v.map(walk)
    if (!plain(v)) return v
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, FREE_TEXT.has(k) && typeof x === 'string' ? x : walk(x)]))
  }
  return walk(value) as T
}

/** How long a call waits on the machine's zone before it goes ahead without it (its times as they come). */
const ZONE_WAIT = 5000

/**
 * A machine's DataSource with its times in that machine's zone: every answer, and every line a call streams to its
 * callback. The zone is asked before each call (the SSH layer keeps it for the connection), so a streamed line is
 * put right as it arrives. `machines()` is the one call that answers at once: its MachinesApi is wrapped the same way.
 */
export function zonedSource<T extends object>(source: T, zone: () => Promise<MachineZone | null>): T {
  const known = async (): Promise<MachineZone | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        Promise.resolve().then(zone).catch(() => null),
        new Promise<null>((ok) => {
          timer = setTimeout(() => ok(null), ZONE_WAIT)
          timer.unref?.()
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  return new Proxy(source, {
    get(t, k, receiver) {
      const v = Reflect.get(t, k, receiver) as unknown
      if (typeof v !== 'function') return v
      const fn = v as (...a: unknown[]) => unknown
      if (k === 'machines') {
        return (...args: unknown[]) => {
          const api = fn.apply(t, args)
          return api && typeof api === 'object' ? zonedSource(api, zone) : api
        }
      }
      return async (...args: unknown[]) => {
        const z = await known()
        const put = z ? args.map((a) => (typeof a === 'function' ? (x: unknown, ...more: unknown[]) => a(inMachineZone(x, z), ...more) : a)) : args
        return inMachineZone(await fn.apply(t, put), z)
      }
    }
  })
}
