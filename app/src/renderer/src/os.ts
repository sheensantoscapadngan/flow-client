// The system the window runs on (shared/platform.ts), for the words and the shortcut keys: a Mac unless the app says
// otherwise, so a page without the app around it (a unit test) reads as it always did.
import { A_TERMINAL, HERE, keyLabel, modKey, otherKey, THIS_MACHINE, thisMachine, type Os } from '../../shared/platform'

export const OS: Os = HERE
export { A_TERMINAL, THIS_MACHINE, thisMachine }

/** A shortcut as pressed here: "⌘K" on a Mac, "Ctrl+K" on Linux. */
export const keys = (k: string) => keyLabel(k, OS)
/** The shortcut key is held: ⌘ on a Mac, Ctrl on Linux. */
export const mod = (e: { metaKey: boolean; ctrlKey: boolean }) => modKey(e, OS)
/** The other one is held (Ctrl on a Mac, Super on Linux). */
export const otherMod = (e: { metaKey: boolean; ctrlKey: boolean }) => otherKey(e, OS)
