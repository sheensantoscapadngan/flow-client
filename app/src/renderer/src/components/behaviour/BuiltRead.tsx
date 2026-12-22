// Read marks on How it's built's rows (design.md sections 19 and 28): the tab gives its read items (shared/builtread.ts)
// to the rows under it, each finding its own by key. For progress only; a done card gives none, so no row has a mark.
import { createContext, useContext } from 'react'
import type { ReadItem } from '../../../../shared/readmarks'
import { useReadRow, type ReadRow } from '../record/ReadMark'

export interface BuiltReadsValue {
  task: string
  byKey: Map<string, ReadItem>
}

export const BuiltReads = createContext<BuiltReadsValue | null>(null)

/** A row of How it's built as read: its mark, its fold and what changed since it was read; nothing where the tab
 * gives no item for it. */
export function useBuiltRow(key: string): ReadRow {
  const c = useContext(BuiltReads)
  return useReadRow(c?.task ?? '', c?.byKey.get(key) ?? null)
}

/** The attributes How it's built's styles fold a read row by (styles.css), with the row's own: a `part` to its label,
 * a `row` to its first line, a `show` row closed, a `line` (a choice, a change from the plan, a place the repositories
 * meet) to its first line, dimmed. */
export const builtRowAttrs = (r: ReadRow, shape: 'part' | 'row' | 'show' | 'line') => (r.props['data-read-key'] ? { ...r.props, 'data-built-read': shape } : {})
