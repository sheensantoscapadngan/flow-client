// Ask about this on a decision or a piece of evidence (design.md section 19): one click, `a` on the row in focus, or
// a highlight inside the row opens its thread in line, right under the row (InlineAsk), with the entity quoted at its
// top; outside a card (or where the column is narrow) the Behaviour view's side thread (behaviour/Side.tsx's AskSheet).
// Each entity has its own thread, `thread:<uid>`, so going back to the row reopens the conversation, and the row says
// how many replies it has. The thread ends in the conversation's end slot, told the card's own conversation: the plan
// before the build, the discussion after.
import { MessageSquare } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { BehaviourRef, RowKind } from '../../../../shared/behaviour'
import { ASK_SUGGESTIONS, askKey, askQuote, askTask, behaviourTitle, repliesLine, standaloneIds, type AskEntity, type RecBehaviour, type RecDecision, type RecEvidence } from '../../../../shared/record'
import { chatSession } from '../../../../shared/logic'
import type { TaskSummary } from '../../../../shared/types'
import { cn } from '../../ui/cn'
import { AskSheet } from '../behaviour/Side'
import { useInlineAsk } from '../InlineAsk'

export interface AskTarget {
  kind: AskEntity
  e: RecDecision | RecEvidence
}

/** The behaviour a thread is about, as the conversation's end slot takes it: what the entity settles or proves. */
function aboutOf(record: { behaviours: RecBehaviour[] } | null, t: AskTarget): BehaviourRef | null {
  if (!record) return null
  const ids = t.kind === 'decision' ? (t.e as RecDecision).about : (t.e as RecEvidence).proves
  const id = standaloneIds(record, ids)[0]
  const b = id ? record.behaviours.find((x) => x.id === id) : undefined
  return b ? { id: b.id, kind: (b.kind ?? 'criterion') as RowKind, question: b.question ?? 'behaves', statement: behaviourTitle(b) } : null
}

/**
 * The open thread of a view (Decisions, Behaviour's proof, the Record page): `ask(target)` opens it, `sheet` draws it. Esc or
 * Close shuts it, and focus goes back to the row it was opened from.
 */
export function useAskThread(task: string, session: 'plan' | 'discuss', record: { behaviours: RecBehaviour[] } | null) {
  const inline = useInlineAsk()
  const [open, setOpen] = useState<(AskTarget & { key: string; from: HTMLElement | null }) | null>(null)
  const ask = useCallback((t: AskTarget, row?: Element | null) => {
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const key = askKey(task, t.e.id)
    const at = row ?? from?.closest(`[data-ask-row="${CSS.escape(t.e.id)}"]`) ?? document.querySelector(`[data-ask-row="${CSS.escape(t.e.id)}"]`)
    if (inline && at)
      return inline.open(at, { key, task: askTask(key), suggestions: ASK_SUGGESTIONS[t.kind], quote: { ...askQuote(t.kind, t.e), about: aboutOf(record, t), item: null } })
    setOpen({ ...t, key, from })
  }, [task, inline, record])
  const close = useCallback(() => {
    setOpen((o) => {
      const back = o?.from
      if (back?.isConnected) requestAnimationFrame(() => back.closest<HTMLElement>('[data-ask-row]')?.focus({ preventScroll: true }))
      return null
    })
  }, [])
  const sheet = open ? (
    <AskSheet key={open.key} task={askTask(open.key)} session={session} kind="ask" thread={open.key} suggestions={ASK_SUGGESTIONS[open.kind]}
      quote={{ ...askQuote(open.kind, open.e), about: aboutOf(record, open), item: null }} onClose={close} />
  ) : null
  return { ask, sheet, asking: inline?.current ?? open?.key ?? null }
}

/**
 * The keys of a view's rows: `a` on a row in focus asks about it, `j` and `k` move to the next and previous row. A row
 * is any element with `data-ask-row` (its entity id) and tabIndex 0; typing in a field is left alone. The ⌘K palette's
 * "Ask about this" sends the row a `flow-ask` event, answered once: by the row itself when its thread is in it, else by
 * the nearest list, never by one around that too (a finding's row stands in the Decisions view).
 */
export function useRowKeys(root: RefObject<HTMLElement | null>, onAsk: (id: string, row: HTMLElement) => void) {
  const ref = useRef(onAsk)
  ref.current = onAsk
  useEffect(() => {
    const el = root.current
    if (!el) return
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const target = e.target as HTMLElement
      if (target.closest('input, textarea, select, [contenteditable=true]')) return
      const row = target.closest<HTMLElement>('[data-ask-row]')
      if (!row || !el.contains(row)) return
      if (e.key === 'a') {
        e.preventDefault()
        ref.current(row.dataset.askRow!, row)
      } else if (e.key === 'j' || e.key === 'k') {
        const rows = [...el.querySelectorAll<HTMLElement>('[data-ask-row]')]
        const next = rows[rows.indexOf(row) + (e.key === 'j' ? 1 : -1)]
        if (next) (e.preventDefault(), next.focus(), next.scrollIntoView({ block: 'nearest' }))
      }
    }
    const asked = (e: Event) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-ask-row]')
      if (row && el.contains(row)) (e.stopPropagation(), ref.current(row.dataset.askRow!, row))
    }
    el.addEventListener('keydown', key)
    el.addEventListener('flow-ask', asked)
    return () => (el.removeEventListener('keydown', key), el.removeEventListener('flow-ask', asked))
  }, [root])
}

/** "Ask about this": always there, quiet until the row is hovered or focused, and full while its thread is open. */
export function AskButton({ onClick, open, className }: { onClick: () => void; open?: boolean; className?: string }) {
  return (
    <button type="button" aria-label="Ask about this" title="Ask about this (a)" onClick={(e) => (e.stopPropagation(), onClick())} data-testid="ask-row"
      className={cn('inline-flex h-6 flex-none cursor-pointer items-center gap-1 rounded-md px-1.5 text-[12px] text-muted outline-none transition-colors duration-150 hover:bg-hover hover:text-text focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5',
        open && 'bg-hover text-text', className)}>
      <MessageSquare aria-hidden />Ask
    </button>
  )
}

/** "2 replies" on a row whose thread has some; a click reopens it. */
export function Replies({ n, onClick }: { n: number | undefined; onClick: () => void }): ReactNode {
  if (!n) return null
  return (
    <button type="button" onClick={(e) => (e.stopPropagation(), onClick())} data-testid="ask-replies"
      className="inline-flex h-5 flex-none cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3">
      <MessageSquare aria-hidden />{repliesLine(n)}
    </button>
  )
}

/**
 * A row of the Record page that can be asked about: a decision or piece of evidence whose card is on this Mac. Ask
 * (hover, focus, `a`, or a highlight in it) opens its card's thread for it in line under the row.
 */
export function AskRow({ kind, uid, card, quote, className, children }: {
  kind: AskEntity
  uid: string
  card: TaskSummary | null
  quote: { text: string; where: string }
  className?: string
  children: ReactNode
}) {
  const inline = useInlineAsk()
  const row = useRef<HTMLDivElement>(null)
  const key = card ? askKey(card.name, uid) : null
  const ask = useCallback(() => {
    if (!inline || !card || !key || !row.current) return
    inline.open(row.current, { key, task: card.name, suggestions: ASK_SUGGESTIONS[kind], quote: { ...quote, about: null, item: null },
      session: card.kind === 'review' ? 'discuss' : chatSession({ phase: card.phase }) })
  }, [inline, card, key, kind, quote])
  useEffect(() => {
    const el = row.current
    el?.addEventListener('flow-ask', ask)
    return () => el?.removeEventListener('flow-ask', ask)
  }, [ask])
  if (!inline || !key) return <>{children}</>
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'a' || e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea')) return
    e.preventDefault()
    ask()
  }
  return (
    <div ref={row} data-ask-row={uid} onKeyDown={onKey} className={cn('group/ask relative', className)}>
      {children}
      <AskButton onClick={ask} open={inline.current === key} className="absolute top-2.5 right-3 bg-surface" />
    </div>
  )
}
