// The system the app runs on, and what differs by it: what the person calls this machine, and the key that goes
// with Flow's shortcuts (⌘ on a Mac, Ctrl on Linux). On a Mac everything here is what the app always said and did.

export type Os = 'mac' | 'linux'

/** The system from Node's `process.platform`: a Mac, or Linux for everything else the app is built for. */
export const osOf = (platform: string | undefined): Os => (platform === 'darwin' || !platform ? 'mac' : 'linux')

/** This machine, as the app names it: "This Mac", or "This computer" on Linux. */
export const machineName = (os: Os): string => (os === 'mac' ? 'This Mac' : 'This computer')

/** A shortcut as written in the app ("⌘K", "⌘↵", "⌘1 ⌘2"), as it is pressed here: unchanged on a Mac, "Ctrl+K" on
 * Linux. */
export function keyLabel(keys: string, os: Os): string {
  if (os === 'mac') return keys
  return keys.replace(/⌘↵/g, 'Ctrl+Enter').replace(/⌘ ?/g, 'Ctrl+')
}

type Mods = { metaKey: boolean; ctrlKey: boolean }

/** Whether the shortcut key is held: ⌘ on a Mac, Ctrl on Linux. */
export const modKey = (e: Mods, os: Os): boolean => (os === 'mac' ? e.metaKey : e.ctrlKey)

/** Whether the other of the two is held (Ctrl on a Mac, the Super key on Linux), which a Flow shortcut never takes. */
export const otherKey = (e: Mods, os: Os): boolean => (os === 'mac' ? e.ctrlKey : e.metaKey)

type Globals = { flow?: { platform?: string }; process?: { platform?: string; env?: Record<string, string | undefined> } }
const g = globalThis as Globals

/** The system this code runs on: the window's, from the app (the preload's `platform`), else Node's. The unit tests
 * pin it with FLOW_APP_PLATFORM (a Mac), so they read the same on any machine. */
export const HERE: Os = osOf(g.process?.env?.FLOW_APP_PLATFORM || g.flow?.platform || g.process?.platform)

/** This machine's name here: "This Mac", or "This computer" on Linux. */
export const THIS_MACHINE = machineName(HERE)
/** The same inside a sentence: "this Mac", "this computer". */
export const thisMachine = THIS_MACHINE.replace(/^This/, 'this')
/** Where a person types a command, inside a sentence: "Terminal" on a Mac (the app), "a terminal" on Linux. */
export const A_TERMINAL = HERE === 'mac' ? 'Terminal' : 'a terminal'
