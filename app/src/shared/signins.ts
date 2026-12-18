// Claude's, Codex's and Gemini's sign-ins that end soon or have ended, on every machine (design.md section 13, "Sign-ins that
// end"), from what the engine's doctor says on its signin.claude and signin.codex items (lib/flowsignin.py): the boards'
// one banner, the words on a machine's account rows, and the card's stop when a run was refused. No I/O: unit tested.
import type { DoctorItem } from './types'
import type { MachineEntry } from './machines'
import { THIS_MACHINE } from './platform'

/** What doctor knows about how long a sign-in still holds (absent while it holds for longer than Claude warns about). */
export interface SignInEnd {
  state: 'ends_soon' | 'expired'
  /** The first day it can end, and the last day it holds (UTC dates, as Claude Code says them). */
  from?: string | null
  ends?: string | null
  /** Where flow learnt it: the CLI's own status, or what a run printed or ended on. */
  source?: 'status' | 'run'
  /** The line a refused run ended on. */
  line?: string | null
}

/** A sign-in the boards' banner names. `host` is null on This Mac. */
export type SignInTool = 'claude' | 'codex' | 'gemini'

export interface EndingSignIn {
  tool: SignInTool
  machine: string
  host: string | null
  end: SignInEnd
}

/** The banner shows once a sign-in ends within this many days (Claude's end can come up to 3 days early). */
export const BANNER_DAYS = 3

const TOOL = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' } as const
const TOOLS: SignInTool[] = ['claude', 'codex', 'gemini']

/** How to sign in again in Terminal, where the app can't do it in place. Gemini signs in inside its own session. */
export const TERMINAL_SIGN_IN: Record<SignInTool, string> = {
  claude: 'claude auth login', codex: 'codex login', gemini: 'run gemini and sign in with Google'
}
const DAY = 86_400_000

const dayStart = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))

/** "Dec 17" from "2026-12-17". */
export function dayWords(iso: string): string {
  return new Date(dayStart(iso)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

/** Whole days from `now` to the end of `ends` (0 on its last day; below 0 once it is past). */
export function daysLeft(ends: string, now: number): number {
  return Math.floor((dayStart(ends) + DAY - now) / DAY)
}

/** Whether a sign-in's end is near enough (or past) for the boards' banner. */
export function urgent(end: SignInEnd | null | undefined, now: number): boolean {
  if (!end) return false
  if (end.state === 'expired') return true
  return Boolean(end.ends) && daysLeft(end.ends!, now) <= BANNER_DAYS
}

/** A doctor item's end, when it says one. */
export function endOf(d: Pick<DoctorItem, 'signin'> | undefined): SignInEnd | null {
  const s = d?.signin
  return s && (s.state === 'ends_soon' || s.state === 'expired') ? s : null
}

/**
 * The sign-ins the banner names, most pressing first (ended, then the soonest): This Mac's from its own doctor run
 * (`thisMac`, the freshest), every other machine's from the machine list's doctor summary.
 */
export function endingSignIns(thisMac: DoctorItem[] | undefined, machines: MachineEntry[] | undefined, now: number): EndingSignIn[] {
  const out: EndingSignIn[] = []
  const local = thisMac?.length ? thisMac : null
  for (const tool of TOOLS) {
    const end = local ? endOf(local.find((d) => d.id === `signin.${tool}`)) : endOf({ signin: machines?.find((m) => m.this)?.doctor?.signins?.[tool] })
    if (urgent(end, now)) out.push({ tool, machine: THIS_MACHINE, host: null, end: end! })
  }
  for (const m of machines ?? []) {
    if (m.this) continue
    for (const tool of TOOLS) {
      const end = endOf({ signin: m.doctor?.signins?.[tool] })
      if (urgent(end, now)) out.push({ tool, machine: m.name || m.host || m.id, host: m.id, end: end! })
    }
  }
  const rank = (e: EndingSignIn) => (e.end.state === 'expired' ? -1 : e.end.ends ? dayStart(e.end.ends) : Infinity)
  return out.sort((a, b) => rank(a) - rank(b) || (a.host === null ? -1 : b.host === null ? 1 : 0))
}

/** The banner's sentence: "Claude's sign-in on This Mac ends by Dec 17." and how many more there are. */
export function bannerText(list: EndingSignIn[]): string {
  const [first, ...rest] = list
  if (!first) return ''
  const what = first.end.state === 'expired' ? 'has ended' : `ends by ${dayWords(first.end.ends!)}`
  const more = rest.length ? ` ${rest.length === 1 ? 'One more sign-in ends' : `${rest.length} more sign-ins end`} soon too.` : ''
  return `${TOOL[first.tool]}'s sign-in on ${first.machine} ${what}.${more}`
}

/** An account row's words on a machine's checks: "Signed in. Ends by Dec 17." or "Sign-in expired."; null when the
 * sign-in holds for longer than Claude warns about. */
export function rowText(end: SignInEnd | null | undefined): string | null {
  if (!end) return null
  if (end.state === 'expired') return 'Sign-in expired.'
  return end.ends ? `Signed in. Ends by ${dayWords(end.ends)}.` : null
}

/** The machine page's quieter line under Claude's row, for a machine that runs on its own. */
export const UNATTENDED = 'On a machine that runs on its own, run claude setup-token there for a sign-in that lasts much longer.'

/** A Connections line for a machine whose sign-in ends: "ends by Dec 17" or "expired". */
export function lineWords(end: SignInEnd | null | undefined): string | null {
  if (!end) return null
  if (end.state === 'expired') return 'expired'
  return end.ends ? `ends by ${dayWords(end.ends)}` : null
}

/** The CLIs' words for a machine never signed in (as against a sign-in that ended): "Not logged in". */
const NEVER = /\bnot (?:logged|signed) in\b/i

/** The card's sentence when a run stopped because a sign-in ended, or was never made there (bin/flow stopped_view, why
 * signin_expired; `line` is what the tool said). */
export function stopText(tool: string | null | undefined, where: string | null, line?: string | null): string {
  const name = TOOL[tool as SignInTool]
  if (line && NEVER.test(line)) return signedOutText(tool, where) + (where ? ' Sign in there from Machines, then carry on.' : ' Sign in, then Flow carries on.')
  const what = name ? `${name}'s sign-in` : 'A sign-in'
  return where ? `${what} on ${where} expired. Sign in again there from Machines, then carry on.`
    : `${what} expired. Sign in again, then Flow carries on.`
}

/**
 * The card's sentence for a sign-in stop said once (bin/flow stopped_view): on the card it stopped first, the stop and
 * how many more it stopped ("… 2 more changes stopped on it carry on too once you do."); on each other card only that
 * it waits on the same sign-in, named by the first card, with Carry on.
 */
export function stopOnceText(tool: string | null | undefined, where: string | null, line: string | null | undefined,
  first: { title: string } | null | undefined, others: number | null | undefined): string {
  const name = TOOL[tool as SignInTool]
  if (first) return `Stopped on the same ${name ? `${name} ` : ''}sign-in as “${first.title}”. Sign in again there or from the banner, then carry on.`
  const more = others ? ` ${others === 1 ? '1 more change' : `${others} more changes`} stopped on it too.` : ''
  return `${stopText(tool, where, line)}${more}`
}

/** A turn or run refused because a tool isn't signed in on the card's machine: "Claude isn't signed in on mini." */
export function signedOutText(tool: string | null | undefined, where: string | null): string {
  return `${TOOL[tool as SignInTool] ?? 'The AI tool'} isn't signed in on ${where ?? THIS_MACHINE}.`
}

/** Whether a setup step's items are only sign-ins that ended (signed in before): the machine is still set up. */
export function onlyEnded(items: DoctorItem[]): boolean {
  const bad = items.filter((d) => d.level !== 'ok')
  return bad.length > 0 && bad.every((d) => d.id?.startsWith('signin.') && endOf(d)?.state === 'expired')
}
