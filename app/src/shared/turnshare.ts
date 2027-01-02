// One conversation in two windows (design.md section 59): a turn sent from one shows in the other as it runs. The
// main process tells every other window each turn's start, lines and end (main/turnshare.ts); components/Chat.tsx
// draws them as its own.
import type { Attachment } from './chat'
import type { StreamLine } from './types'

export interface SharedTurn {
  /** The turn, the same through its start, lines and end. */
  id: string
  name: string
  session: string
}

export type TurnShare =
  | (SharedTurn & { start: { text: string; files: Attachment[]; at: string } })
  | (SharedTurn & { line: StreamLine })
  | (SharedTurn & { end: { ok: boolean; error?: string } })
  /** Stop was clicked in the other window (false: it did not stop after all). */
  | { name: string; session: string; stop: boolean }
