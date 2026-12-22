// Read marks on How it's built's rows (design.md sections 19 and 28): the tab gives its read items (shared/builtread.ts)
// to the rows under it, each finding its own by key. For progress only; a done card gives none, so no row has a mark.
import { createContext, useContext, type ComponentProps } from 'react'
import type { ReadItem } from '../../../../shared/readmarks'
import { useReadRow, type ReadRow } from '../record/ReadMark'
import type { ShowRow } from './More'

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

const readAttrs = (r: ReadRow, shape: string) => (r.props['data-read-key'] ? { ...r.props, 'data-built-read': shape } : {})

/** The attributes How it's built's styles fold a read row by (styles.css), with the row's own: a `part` to its label,
 * a `row` to its first line, a `line` (a choice, a change from the plan, a place the repositories meet) to its first
 * line, dimmed. A row that opens to what it holds (a ShowRow) takes showRowRead. */
export const builtRowAttrs = (r: ReadRow, shape: 'part' | 'row' | 'line') => readAttrs(r, shape)

type ShowProps = ComponentProps<typeof ShowRow>

/**
 * A read row drawn as a ShowRow (a route, a contract, a journey): closed while it is folded as read, and open again
 * whenever the read row opens, still read (a click on it, a link or a search landing on it: record/Decisions.tsx
 * useFocus); opening or closing it by hand opens or folds the read row with it. Its attributes with the row's own.
 */
export function showRowRead(r: ReadRow, attrs: NonNullable<ShowProps['attrs']> = {}): Pick<ShowProps, 'attrs' | 'fold' | 'unfold' | 'onToggle'> {
  return {
    attrs: { ...attrs, ...readAttrs(r, 'show') },
    fold: r.collapsed,
    unfold: r.state === 'read' && !r.collapsed,
    onToggle: (open) => void (open ? r.collapsed && r.expand() : r.state === 'read' && r.fold())
  }
}
