// A machine's page (design.md section 13): its checks as one status vocabulary. Every row says the same shape of thing
// in sentence case: a tone (fine, to look at, to fix) and a short phrase ("Fine", "Ends Dec 17", "Not running",
// "2 to fix"). The checks that need the person are rows of their own, the rest fold into one quiet line by area. Also
// the line under the machine's name: what it is, from what the engine already reports. No Node, no DOM: unit-tested.
import { describe } from './checks'
import { checkWords, gb, type MachineEntry } from './machines'
import { dayWords, endOf } from './signins'
import type { DoctorItem } from './types'
import { THIS_MACHINE } from './platform'

export type Need = 'fix' | 'look'
export type HealthTone = 'ready' | 'needs' | 'failed'

/**
 * Whether a check is one of Flow's links (Flow in Terminal, its skills in Claude Code and Codex) that is not right.
 * Doctor only warns, but placement counts every required check that is not ok (flowcapacity.doctor), so This Mac can't
 * take work until it is fixed: the page says it as to fix, as the Runs on menu does, with doctor's fix (install.sh).
 */
export function linkBroken(d: Pick<DoctorItem, 'level' | 'required' | 'id'>): boolean {
  return d.level !== 'ok' && d.required === true && Boolean(d.id?.startsWith('install.'))
}

/**
 * What a check asks of the person: to fix it (it fails, or it is one of Flow's links), to look at it (a warning, or a
 * sign-in that ends soon), or nothing. An optional tool that isn't installed asks nothing: it is said in its area, not
 * raised.
 */
export function need(d: Pick<DoctorItem, 'level' | 'required' | 'id' | 'signin'>): Need | null {
  // A sign-in that ended is to fix, whatever level the doctor that saw it gave it.
  if (d.level === 'fail' || endOf(d)?.state === 'expired' || linkBroken(d)) return 'fix'
  if (d.level === 'warn') return d.required === false && d.id?.startsWith('tool.') ? null : 'look'
  return endOf(d) ? 'look' : null
}

const TONE: Record<Need, HealthTone> = { fix: 'failed', look: 'needs' }
export const toneOf = (d: Pick<DoctorItem, 'level' | 'required' | 'id' | 'signin'>): HealthTone => {
  const n = need(d)
  return n ? TONE[n] : 'ready'
}

/** One check in a few words, for a row's right side: "Ends Dec 17", "Signed out", "Not running", "Fine". */
export function phrase(d: DoctorItem): string {
  const end = endOf(d)
  if (end?.state === 'expired') return 'Sign-in ended'
  if (end && d.level === 'ok') return end.ends ? `Ends ${dayWords(end.ends)}` : 'Ends soon'
  const n = need(d)
  if (!n) return 'Fine'
  if (d.id?.startsWith('signin.')) return 'Signed out'
  if (d.id?.startsWith('tool.') || d.id === 'docker.installed') return 'Not installed'
  if (d.id === 'docker.running') return 'Not running'
  return n === 'fix' ? '1 to fix' : '1 to look at'
}

/** "2 to fix · 1 to look at", "1 to look at"; empty when nothing needs the person. */
export function counted(list: readonly Pick<DoctorItem, 'level' | 'required' | 'id' | 'signin'>[]): string {
  const fixes = list.filter((d) => need(d) === 'fix').length
  const looks = list.filter((d) => need(d) === 'look').length
  return [fixes && `${fixes} to fix`, looks && `${looks} to look at`].filter(Boolean).join(' · ')
}

export interface AreaStatus {
  words: string
  tone: HealthTone
}

/**
 * An area's row: its one check's phrase when only one needs the person, how many to fix and to look at when several,
 * else "Fine" (healthy rows don't count their checks). A note an app's setup left for the person is counted after.
 */
export function areaStatus(list: readonly DoctorItem[], notes = 0): AreaStatus {
  const needing = list.filter((d) => need(d))
  const tone: HealthTone = needing.some((d) => need(d) === 'fix') ? 'failed' : needing.length ? 'needs' : 'ready'
  if (needing.length === 1) return { words: phrase(needing[0]), tone }
  if (needing.length) return { words: counted(needing), tone }
  return { words: ['Fine', notes && (notes === 1 ? '1 note' : `${notes} notes`)].filter(Boolean).join(' · '), tone }
}

/** The areas in their set order; an area with something to look at goes first. */
export const ACCOUNTS = 'Accounts'
const ORDER = [ACCOUNTS, 'Developer tools', 'Containers', 'Flow', 'Settings', 'Apps', 'Security', 'Testing']
/** An area's name on the page. */
export const areaName = (g: string) => (g === ACCOUNTS ? 'Accounts and connections' : g)

export interface Area {
  name: string
  checks: DoctorItem[]
  status: AreaStatus
}

export interface Health {
  /** The checks that need the person, to fix first, each a row of its own. */
  problems: DoctorItem[]
  /** Every area, the ones with something to look at first; Accounts always (it holds the connections). */
  areas: Area[]
  /** The areas with nothing to look at, by name, for the folded line. */
  fine: string[]
}

export function health(doctor: readonly DoctorItem[]): Health {
  const groups = new Map<string, DoctorItem[]>([[ACCOUNTS, []]])
  for (const d of doctor) {
    const g = describe(d).group
    groups.set(g, [...(groups.get(g) ?? []), d])
  }
  const order = (g: string) => { const i = ORDER.indexOf(g); return i < 0 ? ORDER.length : i }
  const rank = (s: AreaStatus) => (s.tone === 'failed' ? 0 : s.tone === 'needs' ? 1 : 2)
  const areas = [...groups.entries()]
    .map(([name, checks]) => ({ name, checks, status: areaStatus(checks, checks.filter((d) => need(d) === null && describe(d).detail).length) }))
    .sort((a, b) => rank(a.status) - rank(b.status) || order(a.name) - order(b.name) || a.name.localeCompare(b.name))
  const byNeed = (d: DoctorItem) => (need(d) === 'fix' ? 0 : 1)
  const problems = areas.flatMap((a) => a.checks.filter((d) => need(d))).sort((a, b) => byNeed(a) - byNeed(b))
  return { problems, areas, fine: areas.filter((a) => a.status.tone === 'ready').map((a) => areaName(a.name)) }
}

/** The machine's status, under its name: whether Flow can work there, then what is left. */
export function summary(doctor: readonly DoctorItem[]): AreaStatus {
  const fixes = doctor.filter((d) => need(d) === 'fix').length
  const looks = doctor.filter((d) => need(d) === 'look').length
  if (fixes) return { words: `${fixes} to fix before Flow can work here`, tone: 'failed' }
  return looks ? { words: `Ready · ${looks} to look at`, tone: 'needs' } : { words: 'Ready', tone: 'ready' }
}

/**
 * What a machine is, in one line from what the engine reports and nothing guessed: its own name when the page calls
 * it something else ("This Mac"), its processors and memory, and the Flow it runs ("tess-mbp · 16 cores · 64 GB
 * memory"). The Flow version is the caller's, said its own way.
 */
export function machineFacts(m: Pick<MachineEntry, 'this' | 'name' | 'host' | 'capacity'> | undefined): string[] {
  if (!m) return []
  const own = m.this ? (m.name && m.name !== THIS_MACHINE ? m.name : null) : m.host && m.host !== m.name ? m.host : null
  const c = m.capacity
  return [
    own,
    c?.cpus ? `${c.cpus} ${c.cpus === 1 ? 'core' : 'cores'}` : null,
    c?.memory?.total ? `${gb(c.memory.total)} memory` : null
  ].filter((x): x is string => Boolean(x))
}

/**
 * Another machine's checks, as This Mac's page says them: the engine reports only the required checks that fail there,
 * its sign-ins that end, and the few warnings its page shows too (Flow runs as root there), so each becomes a check in
 * the same words (checks.ts) and the same vocabulary. Nothing when it can't be reached or Flow there hasn't checked.
 */
export function remoteChecks(m: Pick<MachineEntry, 'reachable' | 'capacity' | 'doctor'>): DoctorItem[] {
  if (!m.reachable || !m.capacity || !m.doctor) return []
  const ends = m.doctor.signins ?? {}
  const tool = (id: string) => id.match(/^signin\.(claude|codex|gemini)$/)?.[1] as 'claude' | 'codex' | 'gemini' | undefined
  const out: DoctorItem[] = m.doctor.failing.map((id) => {
    const t = tool(id)
    return { id, level: 'fail', required: true, area: id.split('.')[0], message: checkWords(id), fix: null, signin: t ? ends[t] ?? null : null }
  })
  for (const t of ['claude', 'codex', 'gemini'] as const) {
    const end = ends[t]
    if (end && !m.doctor.failing.includes(`signin.${t}`))
      out.push({ id: `signin.${t}`, level: end.state === 'expired' ? 'fail' : 'ok', required: true, area: 'accounts', message: '', fix: null, signin: end })
  }
  // A warning its page shows too (Flow runs as root there): to look at, never to fix; the machine stays ready.
  for (const id of m.doctor.warnings ?? [])
    out.push({ id, level: 'warn', required: false, area: id.split('.')[0], message: checkWords(id), fix: null })
  return out
}
