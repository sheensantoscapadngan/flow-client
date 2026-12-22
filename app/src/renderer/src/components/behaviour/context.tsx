// What every part of the Behaviour view can do without being handed it: open a reference's code, ask about a part
// (or, on a review, make it a comment), zoom a screenshot, and resolve the walkthrough's file references.
import { MessageSquare, MessageSquarePlus } from 'lucide-react'
import { createContext, useContext, type HTMLAttributes, type ReactNode } from 'react'
import { rowItemKey, type BehaviourRef, type CodeRef, type ItemKey, type ItemKeys, type Walkthrough } from '../../../../shared/behaviour'
import { cn } from '../../ui/cn'
import type { Media } from '../Media'

/** A part of the change quoted into a conversation: its text and where on the page it is. */
export interface Quote {
  text: string
  where: string
  /** The behaviour the part is, when it is a row (design.md section 19): a decision recorded from here is about it. */
  about?: BehaviourRef | null
  /** The walkthrough item it is (raise:2, disputed:rules:1, rules:R1): its thread, and what a comment draft is about. */
  item?: ItemKey | null
  /** Its own thread's key (`ask:<hash>`), when it has one that must not move as its words change: an item of the
   * Behaviour page (shared/page.ts itemAsk). Without one, a part's thread is by its behaviour, else by its words. */
  thread?: string | null
}

export type AskKind = 'ask' | 'comment' | 'discuss'

export interface BehaviourCtx {
  task: string
  kind: 'build' | 'review'
  w: Pick<Walkthrough, 'files' | 'linkBase' | 'linkBases' | 'tests'> | null
  /** Inside "Details by area", the one place file names show. */
  inChapter?: boolean
  openRef: (ref: CodeRef) => void
  ask: (q: Quote, kind?: AskKind) => void
  /** When the card's newest test result was seen (shared/tests.ts testsSeen): the pictures its words name carry it. */
  seen: string | null
  /** Opens the media viewer on one screenshot or recording; `items`, the media ←/→ move through (its own group). */
  zoom: (src: string, caption: string, items?: Media[]) => void
  openChapter: (id: string) => void
  /** Flow's keys for the raised points and Disputed notes the view draws (null keys on older walkthroughs). */
  keys?: ItemKeys | null
  /** A done card (Done.tsx cardEnded): its worktree and stack are gone, so nothing offers to run, start or rewrite it;
   * what it did stays readable and askable. */
  ended?: boolean
}

const Ctx = createContext<BehaviourCtx | null>(null)

export function BehaviourProvider({ value, children }: { value: BehaviourCtx; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useBehaviour(): BehaviourCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useBehaviour outside BehaviourProvider')
  return c
}

/** The view's context, or null outside one (a diagram drawn anywhere asks through it when it is there). */
export const useBehaviourIfAny = (): BehaviourCtx | null => useContext(Ctx)

/** Chapters render with file names; everything above them without. */
export function InChapter({ children }: { children: ReactNode }) {
  const c = useBehaviour()
  return <Ctx.Provider value={{ ...c, inChapter: true }}>{children}</Ctx.Provider>
}

/** The attributes every behaviour row carries, so the record (and tests) can find a behaviour on the page. */
export const rowAttrs = (b: BehaviourRef) => ({ 'data-behaviour-id': b.id, 'data-behaviour-kind': b.kind, 'data-question': b.question })

/**
 * A diagram, contract, screen or table that can be asked about: "Ask" (and on a review "Comment") in its top right
 * corner, in words, quiet until hovered or focused but always there (QA fresh P5: an icon alone said nothing).
 */
/** `actions`: classes for Ask and Raise, which float in the row's right gutter unless a row places them otherwise. */
export function Askable({ quote, about, attrs, children, className, actions }: { quote: () => Quote; about?: BehaviourRef; attrs?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined>; children: ReactNode; className?: string; actions?: string }) {
  const c = useBehaviour()
  const q = (): Quote => ({ about: about ?? null, item: rowItemKey(about), ...quote() })
  return (
    <div className={cn('askable group/ask relative', className)} {...(about ? rowAttrs(about) : {})} {...attrs}>
      {children}
      <div className={cn('absolute top-2 right-2 flex gap-1 opacity-55 transition-opacity duration-150 group-hover/ask:opacity-100 focus-within:opacity-100', actions)} data-testid="ask-actions">
        <AskButton label="Ask about this" onClick={() => c.ask(q(), 'ask')} testid="ask-this"><MessageSquare aria-hidden />Ask</AskButton>
        {c.kind === 'review' && <AskButton label="Raise as finding" onClick={() => c.ask(q(), 'comment')} testid="comment-this"><MessageSquarePlus aria-hidden />Raise</AskButton>}
      </div>
    </div>
  )
}

function AskButton({ label, onClick, children, testid }: { label: string; onClick: () => void; children: ReactNode; testid: string }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} data-testid={testid}
      className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border bg-surface-raised px-1.5 text-[12px] text-muted shadow-sm outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5 [&_svg]:flex-none">
      {children}
    </button>
  )
}
