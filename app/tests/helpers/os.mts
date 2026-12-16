// The words and shortcut keys the app uses on the machine the tests run on (src/shared/platform.ts): "This Mac" and
// ⌘ on a Mac, "This computer" and Ctrl on Linux. Keys are pressed as ControlOrMeta, which is ⌘ on a Mac.
import { createRequire } from 'node:module'

const { keyLabel, machineName, osOf } = createRequire(import.meta.url)('../../src/shared/platform.ts') as typeof import('../../src/shared/platform')

export const OS = osOf(process.platform)
/** "This Mac", or "This computer" on Linux. */
export const THIS_MACHINE = machineName(OS)
/** The same inside a sentence. */
export const thisMachine = THIS_MACHINE.replace(/^This/, 'this')
/** A shortcut as the app writes it here: "⌘K", or "Ctrl+K" on Linux. */
export const K = (k: string) => keyLabel(k, OS)
/** Where a person types a command, inside a sentence: "Terminal" on a Mac, "a terminal" on Linux. */
export const A_TERMINAL = OS === 'mac' ? 'Terminal' : 'a terminal'
/** The desktop a test's own clean environment must keep for the window to open: none on a Mac, the X or Wayland
 * display on Linux. */
export const DISPLAY_ENV: Record<string, string> = Object.fromEntries(
  ['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].flatMap((k) => (OS === 'linux' && process.env[k] ? [[k, process.env[k]!]] : [])))
