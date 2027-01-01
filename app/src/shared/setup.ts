// Setting up a machine (design.md sections 9 and 13): what is missing, in the order a person fixes it, from what the
// main process found (Command Line Tools, the engine the app came with; on another machine its system, its Flow and
// sudo) and what `flow doctor --json --offline` says there. This Mac and every other machine get their checklist from
// this one definition. Pure, so the steps can be tested on doctor JSON for every state.
import { engineLine, engineReason, lastSaid } from './display'
import { describe, homePath, runtimeOf } from './checks'
import type { DoctorItem } from './types'
import { onlyEnded } from './signins'
import { THIS_MACHINE } from './platform'
import { AI_TOOLS, AI_TOOLS_WHY, TOOL_IDS, toolPart, type ToolId } from './models'

/** What setup runs: a step of the checklist, or `install-ai`, one AI tool installed on its own (Settings' AI tools). */
export type SetupRunId = SetupStepId | 'install-ai'

export type SetupStepId = 'clt' | 'flow' | 'agents' | 'tools' | 'link' | 'containers' | 'github' | 'codex' | 'claude' | 'antigravity' | 'gemini' | 'identity' | 'rest'

/** Another machine, reached over SSH, as setup sees it before and around its doctor. */
/** A machine that answered but doesn't take this Mac yet: its password once (Flow then puts its own key there), or,
 * for one that takes only keys, Flow's public key to add where the machine was made. `details`: what ssh said. */
export interface RemoteLogin {
  kind: 'password' | 'key'
  key: string | null
  details: string
}

export interface RemoteFacts {
  host: string
  os: 'linux' | 'mac'
  /** What it is, from setup-machine.sh's system step: "Ubuntu 24.04.1 LTS · x86_64". */
  system: string | null
  /** Why Flow cannot set this system up (its distribution or processor), naming what is supported. */
  unsupported: string | null
  /** The system packages Flow needs that are missing there (git, python3, curl…), or null when they are all there. */
  packages: string | null
  /** Flow at ~/flow there: missing, another version than this app's, or the same one. */
  flow: 'missing' | 'other' | 'same'
  /** Whether ~/.config/flow there has your settings yet (sent from This Mac by the Flow step). */
  settings: boolean
  /** How it runs installs as root: as root already, sudo without a password, sudo with one, or no sudo at all. */
  sudo: 'root' | 'nopass' | 'password' | 'none'
  /** The app holds the sudo password for this setup (asked once, kept in memory until the setup closes). */
  hasPassword: boolean
}

/** What the main process found before and around flow doctor. */
export interface SetupProbe {
  clt: boolean
  /** The engine the app runs (the copy it came with); null only when this build has none (`engineError` says why). */
  engine: string | null
  engineError?: string | null
  /** The git checkout ~/bin/flow links to instead of the app's engine (a developer Mac); setup leaves it alone. */
  terminalCheckout?: string | null
  doctor: DoctorItem[] | null
  doctorError?: string | null
  brew: boolean
  containerApp: 'OrbStack' | 'Docker' | null
  /** The home folder, as the paths above spell it (resolved, so /var and /private/var agree). */
  home?: string
  /** Set when this is another machine: `clt` then means its system packages (or a Mac's Command Line Tools). */
  remote?: RemoteFacts | null
  /** The system the app itself runs on; absent on a Mac. On Linux `clt` means its system packages, as on another
   * Linux machine, and `system`, `packages` and `unsupported` say what setup-machine.sh found. */
  os?: 'mac' | 'linux'
  /** Linux: what it is ("Ubuntu 24.04.1 LTS · x86_64"). */
  system?: string | null
  /** Linux: the system packages Flow needs that are missing (git, python3, curl…), or null when they are all there. */
  packages?: string | null
  /** Linux: why Flow cannot set this system up (its distribution or processor), naming what is supported. */
  unsupported?: string | null
}

export type StepStatus = 'done' | 'todo' | 'blocked' | 'optional'

export interface SetupStep {
  id: SetupStepId
  title: string
  why: string
  status: StepStatus
  items: DoctorItem[]
  /** Why it is blocked, or a note on what it will do. */
  note?: string
  /** It runs installs as root on another machine, and the app needs the sudo password there first. */
  password?: boolean
}

export interface SetupState {
  steps: SetupStep[]
  done: boolean
  current: SetupStepId | null
  probe: SetupProbe
  /** The app opens on the setup screen by itself (not with demo data chosen on purpose). */
  auto: boolean
  /** What stops setup altogether (another machine's system Flow does not set up), said once above the steps. */
  problem?: string | null
}

/** One line of a running step. */
export type SetupLine =
  | { type: 'log'; text: string }
  | { type: 'status'; text: string }
  | { type: 'item'; step: string; state: string; message: string }
  /** `again`: the code given didn't work, and there is a new page for the next one. */
  | { type: 'login'; url?: string; code?: string; asksCode?: boolean; again?: boolean }

/** What the checklist calls to run steps: This Mac's (flow().setup), or another machine's (flow().machines.setup). */
export interface SetupApi {
  run(step: SetupRunId, input: Record<string, unknown>, onLine: (l: SetupLine) => void): Promise<{ ok: boolean; error?: string }>
  input(step: string, text: string): Promise<boolean>
  stop(step: string): Promise<boolean>
  identity(): Promise<{ name: string; email: string }>
}

export const STEP_INFO: Record<SetupStepId, { title: string; why: string }> = {
  clt: { title: 'Command Line Tools', why: "Apple's developer tools. macOS installs them in its own window." },
  flow: { title: 'Flow', why: 'What runs your changes there.' },
  agents: { title: 'AI tools', why: AI_TOOLS_WHY },
  tools: { title: 'Developer tools', why: 'Your AI tools and what Flow uses with them, installed with Homebrew.' },
  link: { title: 'Flow skills for Claude and Codex', why: "Lets Claude and Codex use Flow's reviews and tests. Also adds flow to Terminal." },
  containers: { title: 'Containers', why: 'Each change runs its own copy of your software in containers.' },
  github: { title: 'GitHub', why: 'Flow opens pull requests and reads reviews as you.' },
  // An AI tool's sign-in says what that tool does on the machine (withPart); these are an older Flow's words.
  codex: { title: 'Codex', why: toolPart('codex', null) },
  claude: { title: 'Claude', why: toolPart('claude', null) },
  antigravity: { title: 'Antigravity', why: toolPart('antigravity', null) },
  gemini: { title: 'Gemini', why: toolPart('gemini', null) },
  identity: { title: 'Git identity', why: 'The name and email on the commits Flow makes for you.' },
  rest: { title: 'Optional checks', why: "These help but don't block." }
}

/** An item in words a person knows (see checks.ts). */
export const itemLabel = (d: DoctorItem) => describe(d).title


/** Each step's words on this machine when it runs Linux: the system's own packages instead of the Command Line Tools,
 * no Homebrew, a terminal rather than Terminal. */
function linuxInfo(id: SetupStepId, p: SetupProbe): { title: string; why: string } {
  if (id === 'clt') return { title: 'System packages', why: `git, Python and curl, from ${p.system?.split(' · ')[0] || 'your system'}'s own packages.` }
  if (id === 'tools') return { ...STEP_INFO.tools, why: 'Your AI tools and what Flow uses with them.' }
  if (id === 'link') return { ...STEP_INFO.link, why: "Lets Claude and Codex use Flow's reviews and tests. Also adds flow to your terminal." }
  return STEP_INFO[id]
}

/** What a check that gave no answer printed last, in the app's words (shared/display.ts), for a step's note. */
const checkSaid = (output: string) => engineReason(lastSaid(output)) || 'it printed nothing'

const ORDER: SetupStepId[] = ['clt', 'agents', 'tools', 'link', 'containers', 'github', 'codex', 'claude', 'antigravity', 'gemini', 'identity', 'rest']
/** Another machine: its system first, then Flow (which brings the skills and the link), then what doctor checks. */
const REMOTE_ORDER: SetupStepId[] = ['clt', 'flow', 'agents', 'tools', 'containers', 'github', 'codex', 'claude', 'antigravity', 'gemini', 'identity', 'rest']

/** The steps that install as root on another machine, which ask for the sudo password there. */
export const ROOT_STEPS: SetupStepId[] = ['clt', 'tools', 'containers']

/** Each step's words on another machine: the same steps, said for that machine. */
/** "tmux rsync ffmpeg" as a person writes it: "tmux, rsync and ffmpeg". */
export function packageWords(list: string): string {
  const w = list.trim().split(/\s+/)
  return w.length < 2 ? w.join('') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`
}

function remoteInfo(id: SetupStepId, r: RemoteFacts): { title: string; why: string } {
  const distro = r.system?.split(' · ')[0] || 'its system'
  if (id === 'clt') return r.os === 'mac'
    ? { title: 'Command Line Tools', why: `Apple's developer tools, installed on ${r.host} itself.` }
    : { title: 'System packages', why: `git, Python and curl, from ${distro}'s own packages.` }
  if (id === 'tools') return { ...STEP_INFO.tools, why: r.os === 'mac' ? STEP_INFO.tools.why : 'Your AI tools and what Flow uses with them.' }
  return STEP_INFO[id]
}

/** Doctor's items as setup reads them. Every item from S1's doctor has an id and `required`; anything older or
 * stranger counts as optional, so it can never hold setup back. */
export function normalize(items: DoctorItem[]): DoctorItem[] {
  return items.map((d) => ({ ...d, id: d.id || `${d.area}.other`, required: d.required === true, action: d.action ?? null }))
}

// ------------------------------------------------------------------------------------------------ steps

const stepOf = (id: string, remote = false): SetupStepId => {
  if (id === 'agents.chosen') return 'agents'
  if (id === 'tool.docker' || id.startsWith('docker.running')) return 'containers'
  if (id.startsWith('tool.')) return 'tools'
  if (id.startsWith('install.')) return remote ? 'flow' : 'link'
  if (id === 'signin.gh') return 'github'
  if (id === 'signin.codex') return 'codex'
  if (id === 'signin.claude') return 'claude'
  if (id === 'signin.antigravity') return 'antigravity'
  if (id === 'signin.gemini') return 'gemini'
  if (id === 'git.identity') return 'identity'
  return 'rest'
}

/** An item is green when doctor says ok. (The app runs doctor with ~/bin on its PATH, so a linked Flow is ok.) */
export function isGreen(d: DoctorItem): boolean {
  return d.level === 'ok'
}

/**
 * On a developer Mac ~/bin/flow links to their own checkout, which the app leaves alone. Doctor (run from the app's
 * engine) counts that checkout and its skills as fine (flowops.own_copy), so placement, which reads the same doctor,
 * agrees; those items become one green item that says so. One that is not fine (the checkout's skills not linked)
 * stays as doctor says it, with its fix: it holds work on This Mac back.
 */
export function forTerminalCheckout(items: DoctorItem[], checkout: string | null | undefined, home?: string): DoctorItem[] {
  if (!checkout) return items
  const install = items.filter((d) => d.id === 'install.link' || d.id?.startsWith('install.skills.'))
  if (!install.length || install.some((d) => d.level !== 'ok')) return items
  const own: DoctorItem = { level: 'ok', area: 'install', id: 'install.own', required: true, action: null, fix: null,
    message: `Your terminal uses your own copy of Flow at ${homePath(checkout, home)}; the app uses the one it came with.` }
  return [...items.filter((d) => !install.includes(d)), own]
}

export function setupState(p: SetupProbe, auto = true): SetupState {
  if (p.remote) return remoteState(p, p.remote)
  const items = p.engine && p.doctor ? forTerminalCheckout(normalize(p.doctor), p.terminalCheckout, p.home) : []
  const by = byStep(items, ORDER)
  const green = (list: DoctorItem[]) => list.every((d) => isGreen(d))
  const tool = (name: string) => items.find((d) => d.id === `tool.${name}`)
  const linux = p.os === 'linux'
  const steps: SetupStep[] = ORDER.filter((id) => usedStep(id, items)).map((id) => {
    const list = by.get(id)!
    const base = { id, ...withPart(id, linux ? linuxInfo(id, p) : STEP_INFO[id], items), items: list }
    if (linux && p.unsupported) return { ...base, status: 'blocked', note: id === 'clt' ? 'Not supported' : undefined }
    if (id === 'clt' && linux) return p.clt ? { ...base, status: 'done', note: p.system ?? undefined } : { ...base, status: 'todo', note: `Installs ${p.packages ? packageWords(p.packages) : 'them'}. Your system asks for your password.` }
    if (id === 'clt') return { ...base, status: p.clt ? 'done' : 'todo' }
    if (!p.engine) return { ...base, status: 'blocked', note: (p.engineError && engineLine(p.engineError)) || 'This copy of the app has no Flow in it.' }
    if (!p.clt) return { ...base, status: 'blocked', note: linux ? 'Needs the system packages first.' : 'Needs the Command Line Tools first.' }
    if (!p.doctor) return { ...base, status: 'blocked', note: p.doctorError ? `Flow could not check ${linux ? 'this computer' : 'this Mac'}: ${checkSaid(p.doctorError)}` : 'Checking…' }
    if ((id === 'tools' || AI_STEPS.includes(id)) && unanswered(items)) return { ...base, status: 'blocked', note: 'Needs your AI tools first.' }
    if (id === 'github' || AI_STEPS.includes(id)) {
      const name = id === 'github' ? 'gh' : id
      if (!list.length) {
        // A sign-in doctor counts as optional sits in "everything else": setup doesn't need it (This Mac's checks
        // offer it on its row, QA L10).
        if (items.some((d) => d.id === `signin.${name}`)) return { ...base, status: 'optional' }
        const t = tool(name)
        return { ...base, status: t && !isGreen(t) ? 'blocked' : 'todo', note: `Needs ${NEEDS[name]} first (Developer tools).` }
      }
    }
    if (id === 'tools' && !green(list) && !p.brew && !linux) return { ...base, status: 'todo', note: 'Homebrew comes first; macOS asks for your password once.' }
    if (id === 'containers' && !green(list) && linux) {
      const installed = tool('docker') ? isGreen(tool('docker')!) : true
      return { ...base, status: 'todo', note: installed ? 'Starts Docker.' : 'Installs Docker Engine, then starts it.' }
    }
    if (id === 'containers' && !green(list)) {
      return { ...base, status: 'todo', note: p.containerApp ? `Starts ${appName(p.containerApp)}.` : 'Installs OrbStack, then starts it.' }
    }
    if (id === 'containers') {
      const runtime = runtimeOf(items.find((d) => d.id === 'docker.running'))
      return { ...base, status: 'done', note: runtime ? `Using ${runtime}.` : undefined }
    }
    if (id === 'rest') {
      if (list.some((d) => d.required && !isGreen(d))) return { ...base, status: 'todo' }
      return { ...base, status: list.some((d) => !isGreen(d)) ? 'optional' : 'done' }
    }
    // A sign-in that worked and has since ended leaves this Mac set up: the boards' banner signs in again.
    if (id === 'agents') return { ...base, status: green(list) ? 'done' : 'todo', note: green(list) ? usedWords(items) : undefined }
    if (AI_STEPS.includes(id) && onlyEnded(list)) return { ...base, status: 'optional', note: ENDED_NOTE }
    if (id === 'link' && p.terminalCheckout && green(list)) return { ...base, status: 'done', note: `Your terminal uses your own copy of Flow at ${homePath(p.terminalCheckout, p.home)}; the app uses the one it came with.` }
    return { ...base, status: green(list) ? 'done' : 'todo' }
  })
  return finish(steps, p, auto, linux ? p.unsupported ?? null : null)
}

function finish(all: SetupStep[], p: SetupProbe, auto: boolean, problem: string | null = null): SetupState {
  // What a run of waiting steps waits on is said once, on the first of them ("Needs the Command Line Tools first."
  // seven times over said nothing more; QA build L5).
  const steps = all.map((s, i) => (s.status === 'blocked' && s.note && i > 0 && all[i - 1].status === 'blocked' && all[i - 1].note === s.note ? { ...s, note: undefined } : s))
  const current = steps.find((s) => s.status === 'todo')?.id ?? null
  return { steps, done: !problem && steps.every((s) => s.status === 'done' || s.status === 'optional'), current, probe: p, auto, problem }
}

/** The AI tools' sign-in steps, each shown only to someone who uses that tool. */
const AI_STEPS: SetupStepId[] = TOOL_IDS
const NEEDS: Record<string, string> = { gh: 'the GitHub command-line tool', codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity', gemini: 'the Gemini CLI' }

/** The tools this machine uses, from doctor's agents.chosen item (an older Flow has none: its usual pair). */
export function usedTools(items: DoctorItem[]): string[] {
  return items.find((d) => d.id === 'agents.chosen')?.used ?? ['claude', 'codex']
}

/** "You use Claude Code and Codex." */
function usedWords(items: DoctorItem[]): string {
  const names = usedTools(items).map((t) => AI_TOOLS.find((x) => x.id === t)?.title ?? t)
  return `You use ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}.`
}

/** A step's words, with an AI tool's sign-in saying what that tool does there: its roles by Flow's rule (doctor's
 * agents.chosen `roles`, models.ts toolPart), so they follow the person's settings, never a fixed mix. */
function withPart(id: SetupStepId, info: { title: string; why: string }, items: DoctorItem[]): { title: string; why: string } {
  return AI_STEPS.includes(id) ? { ...info, why: toolPart(id as ToolId, items.find((d) => d.id === 'agents.chosen')?.roles) } : info
}

/** Whether a step belongs on this machine's list: an AI tool's sign-in only for someone who uses that tool. */
const usedStep = (id: SetupStepId, items: DoctorItem[]) => !AI_STEPS.includes(id) || usedTools(items).includes(id)

/** Setup's first question is not answered yet: the tools and sign-ins wait on it (they follow from the answer). */
const unanswered = (items: DoctorItem[]) => items.some((d) => d.id === 'agents.chosen' && !isGreen(d))
const ENDED_NOTE = 'Signed in before; the sign-in expired.'

/** Doctor's items in the steps that fix them. */
function byStep(items: DoctorItem[], order: SetupStepId[], remote = false) {
  const by = new Map<SetupStepId, DoctorItem[]>(order.map((id) => [id, []]))
  for (const d of items) {
    // A ticket source is connected from This Mac's Connections, not from setup.
    if (d.id?.startsWith('connection.')) continue
    // Only required items hold a step (and so setup) back; the optional ones (rsync, ngrok, the settings folder) are
    // "everything else". A required item no step knows also lands there, and keeps setup from being done.
    const step = d.required ? stepOf(d.id!, remote) : 'rest'
    ;(by.get(step) ?? by.get('rest')!).push(d)
  }
  return by
}

/**
 * Another machine's checklist: the same steps as This Mac's, from the same doctor items, after the two a bare machine
 * needs first (its system packages, then Flow, which brings doctor). Installs that need root ask for the sudo
 * password once, unless it is root or sudo needs none.
 */
function remoteState(p: SetupProbe, r: RemoteFacts): SetupState {
  // Flow's version there is this app's to keep (the Flow step), so its own update checks say nothing to a person.
  const items = p.doctor ? normalize(p.doctor).filter((d) => !d.id?.startsWith('update.')) : []
  const by = byStep(items, REMOTE_ORDER, true)
  const green = (list: DoctorItem[]) => list.every((d) => isGreen(d))
  const tool = (name: string) => items.find((d) => d.id === `tool.${name}`)
  const needsPassword = r.sudo === 'password' && !r.hasPassword
  const mac = r.os === 'mac'
  const steps: SetupStep[] = REMOTE_ORDER.filter((id) => usedStep(id, items)).map((id) => {
    const list = by.get(id)!
    const base = { id, ...withPart(id, remoteInfo(id, r), items), items: list }
    // On a Mac only the Command Line Tools need root (Homebrew installs as the person).
    const root = (s: SetupStep): SetupStep => (s.status === 'todo' && (!mac || id === 'clt') && needsPassword && ROOT_STEPS.includes(id) ? { ...s, password: true } : s)
    if (r.unsupported) return { ...base, status: 'blocked', note: id === 'clt' ? 'Not supported' : undefined }
    if (id === 'clt') {
      if (!r.packages) return { ...base, status: 'done', note: r.system ?? undefined }
      if (mac) return root({ ...base, status: 'todo', note: 'Installs them from Software Update; nobody needs to be at that Mac.' })
      return root({ ...base, status: 'todo', note: `Installs ${packageWords(r.packages)}.` })
    }
    if (r.packages) return { ...base, status: 'blocked', note: mac ? 'Needs the Command Line Tools first.' : 'Needs the system packages first.' }
    if (id === 'flow') {
      // A Flow there whose doctor doesn't answer is not done: every step after it goes by that doctor.
      if (r.flow !== 'missing' && !p.doctor && p.doctorError) return { ...base, status: 'todo', note: `Flow there didn't answer its check: ${checkSaid(p.doctorError)}` }
      if (r.flow === 'same' && r.settings && green(list)) return { ...base, status: 'done', note: 'On the same version as this app.' }
      const what = r.flow === 'missing' ? "Puts this app's version of Flow there" : r.flow === 'other' ? "Puts this app's version of Flow there (it has another)" : 'Links Flow there'
      return { ...base, status: 'todo', note: `${what}${r.settings ? '' : `, and copies your settings from ${THIS_MACHINE}, keys and each app's env file included`}.` }
    }
    if (r.flow === 'missing') return { ...base, status: 'blocked', note: 'Needs Flow there first.' }
    if (!p.doctor) return { ...base, status: 'blocked', note: p.doctorError ? `Flow could not check ${r.host}: ${checkSaid(p.doctorError)}` : 'Checking…' }
    if ((id === 'tools' || AI_STEPS.includes(id)) && unanswered(items)) return { ...base, status: 'blocked', note: 'Needs your AI tools first.' }
    if (id === 'github' || AI_STEPS.includes(id)) {
      const name = id === 'github' ? 'gh' : id
      if (!list.length) {
        // A sign-in doctor counts as optional sits in "everything else": setup doesn't need it (This Mac's checks
        // offer it on its row, QA L10).
        if (items.some((d) => d.id === `signin.${name}`)) return { ...base, status: 'optional' }
        const t = tool(name)
        return { ...base, status: t && !isGreen(t) ? 'blocked' : 'todo', note: `Needs ${NEEDS[name]} first (Developer tools).` }
      }
    }
    if (id === 'containers' && !green(list)) {
      const installed = tool('docker') ? isGreen(tool('docker')!) : true
      return root({ ...base, status: 'todo', note: mac ? 'Starts the container app there.' : installed ? 'Starts Docker.' : 'Installs Docker Engine, then starts it.' })
    }
    if (id === 'containers') {
      const runtime = runtimeOf(items.find((d) => d.id === 'docker.running'))
      return { ...base, status: 'done', note: runtime ? `Using ${runtime}.` : undefined }
    }
    if (id === 'rest') {
      if (list.some((d) => d.required && !isGreen(d))) return { ...base, status: 'todo' }
      return { ...base, status: list.some((d) => !isGreen(d)) ? 'optional' : 'done' }
    }
    if (id === 'agents') return { ...base, status: green(list) ? 'done' : 'todo', note: green(list) ? usedWords(items) : undefined }
    if (AI_STEPS.includes(id) && onlyEnded(list)) return { ...base, status: 'optional', note: ENDED_NOTE }
    return root({ ...base, status: green(list) ? 'done' : 'todo' })
  })
  return finish(steps, p, false, r.unsupported)
}

/** A container app as a person knows it: the Docker.app is Docker Desktop. */
export const appName = (app: 'OrbStack' | 'Docker') => (app === 'Docker' ? 'Docker Desktop' : app)

/**
 * The container app is installed but not running, and nothing else is missing: this Mac is set up, its containers are
 * only stopped (2026-12-14: Docker not running at launch said "This Mac isn't set up yet"). The boards show, with
 * a line that says so and starts it; the name of the app to start, or null when something else is missing.
 */
export function onlyStopped(s: Pick<SetupState, 'done' | 'steps' | 'probe' | 'problem'>): 'OrbStack' | 'Docker' | null {
  if (s.done || s.problem || !s.probe.containerApp) return null
  const left = s.steps.filter((x) => x.status !== 'done' && x.status !== 'optional')
  return left.length === 1 && left[0].id === 'containers' ? s.probe.containerApp : null
}

// ------------------------------------------------------------------------------------------------ sign-ins

/** gh's device page for github.com, where the one-time code goes. */
export const GITHUB_DEVICE = 'https://github.com/login/device'

/** The accounts the app signs in to: in the browser, and Google's two tools with an API key too. */
export type SignInStep = 'github' | ToolId

/** Google's two tools, whose sign-in Flow's own command says (lib/flowsignin.py `<tool> status`, main/setup.ts googleArgv):
 * Gemini CLI has none of its own, and Antigravity's says nothing of an API key Flow keeps for it. */
export type GoogleTool = 'antigravity' | 'gemini'
export const isGoogle = (step: unknown): step is GoogleTool => step === 'antigravity' || step === 'gemini'

/** What says whether the other sign-ins hold: the same commands, read the same way, as `flow doctor`'s checks. */
export const SIGN_IN_STATUS: Record<Exclude<SignInStep, GoogleTool>, string[]> = {
  github: ['gh', 'auth', 'status'], codex: ['codex', 'login', 'status'], claude: ['claude', 'auth', 'status']
}

/** Whether a status command's exit code and output say the person is signed in. */
export function signedIn(step: SignInStep, code: number, out: string): boolean {
  if (step === 'claude') return code === 0 && /"loggedIn"\s*:\s*true/.test(out)
  if (isGoogle(step)) return code === 0 && /"signed_in"\s*:\s*true/.test(out)
  if (code !== 0) return false
  return step === 'github' || (/logged in/i.test(out) && !/not logged in/i.test(out))
}

/** The hosts each provider signs people in on. Blog, changelog and docs hosts are not among them. */
const AUTH_HOSTS: Record<ToolId, RegExp> = {
  antigravity: /^accounts\.google\.com$/,
  gemini: /^accounts\.google\.com$/,
  codex: /^(?:auth\.openai\.com|(?:[\w-]+\.)?chatgpt\.com)$/,
  claude: /^(?:claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)$/
}

/** The page to sign in on, from a line a sign-in printed; anything else it prints (a changelog notice, docs) is not. */
function signInUrl(raw: string, step: SignInStep): string | undefined {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return undefined
  }
  if (u.protocol !== 'https:') return undefined
  if (step === 'github') return u.hostname === 'github.com' && u.pathname.replace(/\/$/, '') === '/login/device' ? raw : undefined
  if (!AUTH_HOSTS[step].test(u.hostname) || /blog|changelog|docs/i.test(u.pathname)) return undefined
  return /\/(?:login|oauth|authorize|device|auth)(?:\/|$)/i.test(u.pathname) ? raw : undefined
}

/**
 * The page and one-time code a sign-in prints (gh's device code, Codex's or Claude's page), and whether it is waiting
 * for a code pasted back. Terminal colors and cursor moves are dropped first. For GitHub the page is always gh's device
 * page once the code is out; for the others only a sign-in page on the provider's own host counts.
 */
export function parseLogin(text: string, step: SignInStep): { url?: string; code?: string; asksCode: boolean; again?: boolean } {
  const plain = stripAnsi(text)
  if (isGoogle(step)) {
    // Its page is all there once it asks for the code. After a code that didn't work Gemini CLI shows a new one and asks
    // again; Antigravity ends.
    const asked = plain.split(/(?:enter|paste) the authorization code/i).slice(0, -1)
    const url = asked.pop()?.match(/https:\/\/[^\s"'<>)]+/g)?.map((u) => signInUrl(u, step)).filter(Boolean).pop()
    return { url, code: undefined, asksCode: Boolean(url), ...(asked.length ? { again: true } : {}) }
  }
  const urls = (plain.match(/https:\/\/[^\s"'<>)]+/g) ?? []).map((u) => u.replace(/[.,]+$/, ''))
  // After the word "code" on its line (gh), or alone on a line of its own (Codex's device sign-in).
  const code = (plain.match(/(?:code|Code)[^A-Z0-9\n]{0,20}\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/) ?? plain.match(/^\s*([A-Z0-9]{4}-[A-Z0-9]{4,5})\s*$/m))?.[1]
  const found = urls.map((u) => signInUrl(u, step)).find(Boolean)
  const url = step === 'github' ? (found || code ? GITHUB_DEVICE : undefined) : found
  return { url, code, asksCode: /paste (?:the |your )?code|enter (?:the |your )?code|code here/i.test(plain) }
}

// eslint-disable-next-line no-control-regex
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r/g, '')
