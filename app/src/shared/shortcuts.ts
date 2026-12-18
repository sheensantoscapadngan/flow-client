// Flow's own keyboard shortcuts while the page in the browser pane has the keyboard. A key press there goes to the
// page, so without this ⌘T or ⌘B could not close the pane they opened. Main takes these keys before the page sees
// them (preview.ts) and the window replays them as its own (App.tsx); every other key stays the page's.
import type { Os } from './platform'

/** ⌘T and ⌘B open and close the pane, ⌘N starts a change, ⌘1 and ⌘2 the boards, ⌘3 Chat, ⌘, Settings, ⌘\ the sidebar. ⌘K stays
 * the page's: many apps open their own search with it, and the app being tried must work as it does in a browser. */
export const APP_SHORTCUT_KEYS = ['t', 'b', 'n', '1', '2', '3', ',', '\\'] as const

/** Electron's before-input-event fields that matter here. */
export type KeyInput = { type: string; key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean }

/** The key of one of Flow's shortcuts, pressed with ⌘ alone (Ctrl alone on Linux), or null for a key the page keeps. */
export function appShortcut(input: KeyInput, os: Os = 'mac'): string | null {
  const held = os === 'mac' ? input.meta && !input.control : input.control && !input.meta
  if (input.type !== 'keyDown' || !held || input.alt || input.shift) return null
  const key = input.key.toLowerCase()
  return (APP_SHORTCUT_KEYS as readonly string[]).includes(key) ? key : null
}
