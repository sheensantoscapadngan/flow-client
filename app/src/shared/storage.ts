// A machine's disk and Docker's storage on it, in the words its page shows (design.md section 13, "Docker storage keeps
// itself in check"): one quiet line with what Flow last cleaned up and how much it freed, what is behind it, and a
// plain warning once the disk is low. What was removed is said by kind and size, never by an image's or a volume's
// name. The engine's part is lib/flowstorage.py. No Node, no DOM: unit-tested.

/** The fullest disk Flow uses there, and whether it is low (flowcapacity.disk). */
export interface Disk {
  free: number
  total: number
  low: boolean
}

interface Counted {
  count: number
  bytes: number
}

/** GET /api/machine/storage, and `storage` in a machine's capacity (lib/flowstorage.py view). */
export interface MachineStorage {
  /** Whether Flow trims Docker's build cache there, and the bytes of it that always stay. */
  trim: boolean
  limit: number
  /** When it last looked, and what it last removed (null: nothing so far). */
  checked: string | null
  cleaned: { at: string; freed: number; images: Counted; volumes: Counted; cache: { bytes: number } } | null
  /** What uses the space now, each part when Docker said. `unnamed`: unused volumes nobody named, which Flow leaves. */
  using: { images?: number; cache?: number; data?: number; baselines?: number; unnamed?: Counted } | null
}

/** A size as Docker and a disk give it (a GB is 1000 MB): "850 MB", "1.2 GB", "32 GB", "1.5 TB". */
export function size(bytes: number): string {
  const units = ['MB', 'GB', 'TB']
  let n = Math.max(bytes, 0) / 1e6
  let i = 0
  while (n >= 999.5 && i < units.length - 1) {
    n /= 1000
    i += 1
  }
  const words = i > 0 && n < 9.95 ? n.toFixed(1).replace(/\.0$/, '') : String(Math.round(n))
  return `${words} ${units[i]}`
}

/** Below this a part is not worth naming. */
const SMALL = 50e6

const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0)

/** The day something happened, inside a sentence, in the person's own zone: "today", "yesterday", "on Dec 22". */
export function onDay(at: string, now = Date.now()): string {
  const t = Date.parse(at)
  if (Number.isNaN(t)) return ''
  const days = Math.round((midnight(now) - midnight(t)) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  return `on ${new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
}

/** The quiet line: "Freed 32 GB on Dec 22". */
export function storageLine(s: MachineStorage, now = Date.now()): string {
  if (s.cleaned) return `${s.cleaned.freed >= SMALL ? `Freed ${size(s.cleaned.freed)}` : 'Cleaned up'} ${onDay(s.cleaned.at, now)}`.trim()
  return s.checked ? 'Nothing to clean up so far' : 'Flow hasn’t looked yet'
}

export interface StorageRow {
  id: string
  label: string
  /** How much, on the right: "24 GB". */
  value: string
  /** More about it, quieter, after the label. */
  note?: string
}

const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`

/** What the last clean-up removed, each kind it removed any of. */
export function removedRows(s: MachineStorage): StorageRow[] {
  const c = s.cleaned
  if (!c) return []
  const out: StorageRow[] = []
  if (c.images.count) out.push({ id: 'images', label: many(c.images.count, 'app image', 'app images'), note: 'no work uses them any more', value: size(c.images.bytes) })
  if (c.volumes.count) out.push({ id: 'volumes', label: many(c.volumes.count, 'data volume', 'data volumes'), note: 'of app copies that are gone', value: size(c.volumes.bytes) })
  if (c.cache.bytes) out.push({ id: 'cache', label: 'Build cache', note: 'not used for a week', value: size(c.cache.bytes) })
  return out
}

const PARTS = [['images', 'Images'], ['cache', 'Build cache'], ['data', 'Data of app copies'], ['baselines', 'Saved starting data']] as const

/** What uses the space now that Flow can name, the largest first, then the volumes nobody named, which it leaves. */
export function usingRows(s: MachineStorage | null | undefined): StorageRow[] {
  const u = s?.using
  if (!u) return []
  const named = PARTS.map(([id, label]) => ({ id, label, bytes: u[id] ?? 0 })).filter((r) => r.bytes >= SMALL).sort((a, b) => b.bytes - a.bytes)
  const out: StorageRow[] = named.map((r) => ({ id: r.id, label: r.label, value: size(r.bytes) }))
  if (u.unnamed?.count) {
    out.push({ id: 'unnamed', label: many(u.unnamed.count, 'unused volume with no name', 'unused volumes with no name'),
      note: 'Flow can’t tell whose, so it leaves them', value: size(u.unnamed.bytes) })
  }
  return out
}

/** The warning's words once the disk is low: how much is left, and what uses it that Flow can name; null while there
 * is room. */
export function lowDisk(d: Disk | null | undefined, s: MachineStorage | null | undefined): { left: string; uses: string | null } | null {
  if (!d?.low) return null
  const rows = usingRows(s).filter((r) => r.id !== 'unnamed').slice(0, 3).map((r) => `${r.label[0].toLowerCase()}${r.label.slice(1)} ${r.value}`)
  const list = rows.length > 1 ? `${rows.slice(0, -1).join(', ')} and ${rows[rows.length - 1]}` : rows[0]
  return { left: `${size(d.free)} of ${size(d.total)} free`, uses: list ? `Docker has ${list}.` : null }
}

/** The setting's words: what trimming does, with the limit the engine keeps. */
export const trimWords = (s: MachineStorage) =>
  `Once there is more than ${size(s.limit)} of it, Flow removes what no build has used for a week, the oldest first. Builds outside Flow share this cache.`
