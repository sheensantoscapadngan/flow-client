// Each doctor check in the app's own words, by its id (engine S1). Doctor's wording is for a terminal ("`flow` is
// not on PATH"); a person reading This Mac or setup gets a title and a sentence instead. Only an id the app does not
// know falls back to doctor's own message and fix.
import { engineLine } from './display'
import { leftForYou } from './stacksetup'
import { endOf, rowText, UNATTENDED } from './signins'
import type { DoctorItem } from './types'
import { HERE, thisMachine } from './platform'

/** The check that flow is on PATH, by the name of where people type it. */
const FLOW_IN_TERMINAL = HERE === 'mac' ? 'Flow in Terminal' : 'Flow in your terminal'
/** Where people type commands, at the start of a sentence. */
export const TERMINAL = HERE === 'mac' ? 'Terminal' : 'Your terminal'

/** A path with the home folder written as ~, the way a person would write it. */
export function homePath(path: string, home?: string): string {
  if (home && (path === home || path.startsWith(home + '/'))) return '~' + path.slice(home.length)
  return path.replace(/^\/(?:Users|home)\/[^/]+/, '~')
}

export interface CheckText {
  title: string
  text: string
  /** Which panel the check sits in on This Mac. */
  group: string
  /** The text is the app's own, so doctor's terminal fix is not shown with it. */
  own: boolean
  /** What to do about it, a line under the row. */
  detail?: string
}

/** `detail`: what to do about a problem, a line under it. */
type Words = { title: string; ok: string | null; problem: string | null; group: string; detail?: string }

// Tools: title, and what an optional one is for.
const TOOLS: Record<string, [string, string?]> = {
  git: ['Git'], python3: ['Python'], claude: ['Claude Code'], codex: ['Codex'], antigravity: ['Antigravity'], gemini: ['Gemini CLI'], gh: ['GitHub command-line tool'],
  docker: ['Docker Desktop or OrbStack'], npx: ['Node.js'],
  rsync: ['rsync', 'for copying your settings to another Mac'],
  ngrok: ['ngrok', 'for sharing a running app by a public link'],
  ffmpeg: ['ffmpeg', 'for trimming the pauses out of test videos']
}

const ACCOUNTS = 'Accounts'
const CHECKS: Record<string, Words> = {
  'git.identity': { title: 'Git identity', ok: 'Commits carry your name and email.', problem: 'Commits need your name and email before Flow can make them.', group: ACCOUNTS },
  'signin.gh': { title: 'GitHub account', ok: 'Signed in.', problem: 'Not signed in yet.', group: ACCOUNTS },
  'signin.codex': { title: 'Codex account', ok: 'Signed in.', problem: 'Not signed in yet.', group: ACCOUNTS },
  'signin.claude': { title: 'Claude account', ok: 'Signed in.', problem: 'Not signed in yet.', group: ACCOUNTS },
  'signin.antigravity': { title: 'Antigravity account', ok: 'Signed in.', problem: 'Not signed in yet.', group: ACCOUNTS, detail: 'It takes any Google account, or a Gemini API key.' },
  'signin.gemini': { title: 'Gemini account', ok: 'Signed in.', problem: 'Not signed in yet.', group: ACCOUNTS, detail: 'It takes a Gemini API key, or a company account with Gemini Code Assist.' },
  'agents.chosen': { title: 'AI tools', ok: 'Chosen.', problem: 'Choose the AI tools you use.', group: 'Developer tools' },
  'docker.running': { title: 'Containers', ok: 'Running.', problem: 'Installed, but not running.', group: 'Containers' },
  'docker.memory': { title: 'Container memory', ok: 'Enough for your apps.', problem: 'Docker Desktop has little memory for running several copies of your app. Raise it in its settings.', group: 'Containers' },
  'install.link': { title: FLOW_IN_TERMINAL, ok: 'Ready to run.', problem: 'Not set up yet.', group: 'Flow' },
  // On a developer Mac: the terminal keeps their own checkout (the message names it).
  'install.own': { title: FLOW_IN_TERMINAL, ok: null, problem: null, group: 'Flow' },
  'install.skills.claude': { title: 'Flow in Claude Code', ok: 'Connected.', problem: 'Not connected yet.', group: 'Flow' },
  'install.skills.codex': { title: 'Flow in Codex', ok: 'Connected.', problem: 'Not connected yet.', group: 'Flow' },
  'update.behind': { title: 'Updates', ok: 'Up to date.', problem: 'A newer Flow is available.', group: 'Flow' },
  'update.clone': { title: 'Updates', ok: 'Flow can update itself.', problem: 'This copy of Flow was not downloaded with Git, so it cannot update itself.', group: 'Flow' },
  'settings.folder': { title: 'Settings folder', ok: 'Created.', problem: 'Not created yet; Flow runs on its defaults.', group: 'Settings' },
  'settings.permissions': { title: 'Settings privacy', ok: 'Only you can read them.', problem: `Other people who use ${thisMachine} can read them.`, group: 'Settings' },
  'settings.config': { title: 'Settings', ok: 'Readable.', problem: null, group: 'Settings' },
  'settings.machine': { title: `Settings for ${thisMachine}`, ok: 'Readable.', problem: null, group: 'Settings' },
  'testvideo.ffmpeg': { title: 'Test videos', ok: 'Tests can record video.', problem: 'Tests cannot record video yet.', group: 'Testing' },
  'testvideo.chrome': { title: 'Test browser', ok: 'Installed.', problem: 'The browser tests run in is not installed yet.', group: 'Testing' },
  'browser.mode': { title: 'Browser for tests', ok: 'Set up.', problem: null, group: 'Testing' },
  'browser.cdp': { title: 'Browser for tests', ok: 'Answering.', problem: null, group: 'Testing' },
  'security.exposure': { title: 'Network', ok: `Flow's apps answer only on ${thisMachine}.`, problem: null, group: 'Security' },
  'security.firewall': { title: 'Firewall', ok: 'On', problem: 'Off', group: 'Security', detail: HERE === 'mac' ? 'Turn it on in System Settings → Network → Firewall.' : 'Turn it on with sudo ufw enable (after sudo ufw allow OpenSSH if you sign in to it over SSH).' },
  'security.ssh': { title: 'Remote login', ok: 'Safe.', problem: null, group: 'Security' },
  // Flow run as root on a Linux server: it works (its agents get IS_SANDBOX=1), but a warning, never a failure.
  'security.root': { title: 'User', ok: 'Flow runs as a regular user.', problem: 'Flow runs as root here, so its agents can change anything on this machine. A regular user is safer.', group: 'Security', detail: 'Flow still works here. To limit what its agents can reach, set Flow up again under a regular user.' }
}

// Families of ids with a name in them: repos.<name>, stacks.<name>..., mail.<name>, security.exposure.<port>.
const FAMILIES: [RegExp, (m: RegExpMatchArray) => Words][] = [
  [/^security\.exposure\.\d+$/, () => ({ title: 'Network', ok: '', problem: `One of Flow's apps answers beyond ${thisMachine}.`, group: 'Security' })],
  [/^repos\.(.+)$/, (m) => ({ title: `Settings for ${m[1]}`, ok: 'Readable.', problem: null, group: 'Repositories' })],
  [/^stacks\.ports\.\d+$/, () => ({ title: 'App ports', ok: '', problem: 'Two apps would use the same ports.', group: 'Apps' })],
  [/^stacks\.([^.]+)(\..+)?$/, (m) => ({ title: `${m[1]} app`, ok: 'Ready.', problem: null, group: 'Apps' })],
  [/^mail\.(.+)$/, (m) => ({ title: `${m[1]} mail catcher`, ok: 'Answering.', problem: 'Not running; starting the app starts it.', group: 'Apps' })]
]

function words(id: string): Words | null {
  const tool = id.match(/^tool\.(.+)$/)
  if (tool && TOOLS[tool[1]]) {
    const [title, use] = TOOLS[tool[1]]
    return { title, ok: 'Installed.', problem: use ? `Not installed. Optional, ${use}.` : 'Not installed yet.', group: 'Developer tools' }
  }
  if (CHECKS[id]) return CHECKS[id]
  for (const [re, make] of FAMILIES) {
    const m = id.match(re)
    if (m) return make(m)
  }
  return null
}

const AREA: Record<string, string> = { tools: 'Developer tools', install: 'Flow', docker: 'Containers', settings: 'Settings',
  security: 'Security', browser: 'Testing', 'test video': 'Testing', update: 'Flow', repos: 'Repositories', stacks: 'Apps', mail: 'Apps' }

/**
 * A settings file's problem in the app's words, not the JSON parser's ("Expecting ',' delimiter at line 4"): it has a
 * mistake (on line 4), or keys Flow doesn't use. Null for any other check.
 */
function settingsProblem(d: DoctorItem): { text: string; detail?: string } | null {
  if (d.level === 'ok' || !/^(?:settings\.(?:config|machine)|repos\.[^.]+)$/.test(d.id ?? '')) return null
  const keys = d.message.match(/has keys flow does not use: (.+)$/)
  if (keys) return { text: `Has keys Flow doesn't use: ${keys[1]}.` }
  const line = d.message.match(/\bline (\d+)/)
  return { text: "Has a mistake, so Flow can't read it.", ...(line ? { detail: `The mistake is on line ${line[1]}.` } : {}) }
}

/**
 * Flow's links when they lead to another flow than the app's (flowops.check_install): which one the terminal finds,
 * rather than "not set up yet". Null for any other check, or when nothing is there at all.
 */
function linkProblem(d: DoctorItem): { text: string; detail?: string } | null {
  if (d.level === 'ok') return null
  if (d.id === 'install.link' && d.terminal)
    return { text: `${TERMINAL} runs another flow, not the one the app came with.`, detail: `It finds ${homePath(d.terminal)}.` }
  if (d.id?.startsWith('install.skills.') && d.elsewhere) return { text: 'Connected to another copy of Flow.' }
  return null
}

/**
 * Python: the version that runs Flow, or that the newest one here is older than Flow runs on (flowops.check_python,
 * bin/flow's refusal, src/main/python.ts), rather than "Installed." beside a Python Flow cannot run on.
 */
function pythonWords(d: DoctorItem): { text: string; detail?: string } | null {
  if (d.id !== 'tool.python3') return null
  const old = d.message.match(/^Python ([\d.]+) runs flow, and flow needs (Python [\d.]+ or newer)/)
  if (old) return { text: `Python ${old[1]} is too old. Flow needs ${old[2]}.`, detail: 'Install a newer Python, then check again.' }
  const runs = d.level === 'ok' ? d.message.match(/^Python ([\d.]+) runs flow/) : null
  return runs ? { text: `Python ${runs[1]} runs Flow.` } : null
}

/** A check as the app says it. */
export function describe(d: DoctorItem): CheckText {
  const w = d.id ? words(d.id) : null
  const group = w?.group ?? AREA[d.area] ?? d.area[0].toUpperCase() + d.area.slice(1)
  const runtime = d.id === 'docker.running' ? runtimeOf(d) : null
  // A sign-in that ends soon or has ended says so (signins.ts); Claude's says, quietly, what lasts longer.
  const ending = d.id?.startsWith('signin.') ? rowText(endOf(d)) : null
  const text = ending ?? (runtime ? `Running in ${runtime}.` : d.level === 'ok' ? w?.ok : w?.problem)
  // An app whose setup left the person something to do says so under its row, quietly.
  const detail = ending && d.id === 'signin.claude' ? UNATTENDED : d.level === 'ok' ? leftForYou(d.notes) : w?.detail
  const settings = w ? settingsProblem(d) ?? linkProblem(d) ?? pythonWords(d) : null
  if (w && settings) return { title: w.title, text: settings.text, group, own: true, ...(settings.detail ? { detail: settings.detail } : {}) }
  if (w && text) return { title: w.title, text, group, own: true, ...(detail ? { detail } : {}) }
  // An id the app knows, but a problem only doctor can put into words (a file's mistake, a firewall setting): its
  // line with nothing of Flow's own by its path, file name or command (shared/display.ts engineLine).
  const said = engineLine(d.message) || (d.level === 'ok' ? 'Checked.' : 'Flow’s check found a problem.')
  return { title: w?.title ?? said, text: w ? said : '', group, own: false }
}

/** The container runtime in use ("OrbStack", "Docker Desktop"), as doctor names it on docker.running; null when not running. */
export function runtimeOf(d: DoctorItem | undefined): string | null {
  return d?.level === 'ok' && typeof d.runtime === 'string' && d.runtime.trim() ? d.runtime.trim() : null
}
