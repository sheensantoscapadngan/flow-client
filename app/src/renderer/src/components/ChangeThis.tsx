// Change on anything a card shows of the person's own change (design.md section 49; shared/changethis.ts says what it
// is, renderer/src/changeThis.ts answers it). Two pieces, the same for a sentence, an API's JSON, a table or a diagram:
// the offer at the end of the item's own conversation (ChangeOffer), which shows the item back in its own form, as it is
// and as it would be; and the line on the item wherever it shows (ItemChanges), saying what becomes of it.
import { Check, CirclePause, Loader2, PencilLine, TriangleAlert } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { changeLine, offerNote, stillSaid, type ChangeLine, type ProposedChange } from '../../../shared/changethis'
import { useDisplay } from '../names'
import { reworded } from '../../../shared/worddiff'
import { dismissChange, makeChange, undoChange, useChangeTurns, useOffer } from '../changeThis'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { BeforeAfter } from './behaviour/Parts'
import { Mermaid } from './behaviour/Mermaid'
import { cardEnded } from './Done'
import { usePublished } from './record/store'

const ICON: Record<ChangeLine['state'], ReactNode> = {
  offer: <PencilLine aria-hidden />,
  making: <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />,
  waiting: <CirclePause aria-hidden />,
  stuck: <TriangleAlert className="text-needs" aria-hidden />,
  held: <CirclePause className="text-needs" aria-hidden />,
  unseen: <TriangleAlert className="text-failed" aria-hidden />,
  made: <Check className="text-ready" aria-hidden />
}

const act = 'flex-none cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline'

/** One change's line: what it is, what becomes of it, and the one thing to do about it. `onRead` opens its
 * conversation; without it (in that conversation) the line says only where the change stands. */
function Line({ task, l, onRead }: { task: string; l: ChangeLine; onRead?: () => void }) {
  const { displayText } = useDisplay()
  const pub = usePublished(task)
  const [error, setError] = useState<string | null>(null)
  const does = async (how: () => Promise<string | null>) => {
    setError(null)
    setError(await how())
  }
  const go = () => {
    if (l.act === 'read') return onRead?.()
    if (l.act === 'cancel') return void does(() => undoChange(task, l))
    if (l.act === 'retry' || l.act === 'resend') return void does(() => makeChange(task, l, pub?.s))
    if (l.act === 'decision') return pub?.open?.('decisions', l.decision)
  }
  const label = l.act === 'read' ? 'Read it' : l.act === 'cancel' ? 'Cancel' : l.act === 'retry' ? 'Try again' : l.act === 'resend' ? 'Update the plan' : l.act === 'decision' ? 'See the decision' : null
  return (
    <div className="flex min-w-0 items-start gap-1.5 text-[12px] leading-[18px] text-muted [&_svg]:mt-[3px] [&_svg]:size-3 [&_svg]:flex-none" role="status" data-testid="item-change" data-state={l.state} data-change={l.id} data-intent-region="">
      {ICON[l.state]}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {onRead && l.act !== 'read' ? (
          <button type="button" onClick={onRead} title="Open its conversation" data-testid="item-change-open" className="cursor-pointer text-left text-muted outline-none hover:text-text focus-visible:underline">
            {l.lead}: <span className="text-text">{displayText(l.summary)}</span>
          </button>
        ) : <>{l.lead}: <span className="text-text">{displayText(l.summary)}</span></>}
        {l.note && <> · <span data-testid="item-change-note">{displayText(l.note)}</span></>}
        {error && <span className="block text-failed" role="alert">{error}</span>}
      </span>
      {label && (l.act !== 'read' || onRead) && (
        <button type="button" onClick={go} className={act} data-testid="item-change-act" data-act={l.act} data-intent={l.act === 'read' || l.act === 'decision' ? undefined : 'record.decision'}>{label}</button>
      )}
    </div>
  )
}

/** What an item says of the changes asked of it, under it: nothing until there is one. */
export function ItemChanges({ task, lines, onRead, className }: { task: string; lines: readonly ChangeLine[] | null | undefined; onRead: () => void; className?: string }) {
  if (!lines?.length) return null
  return <div className={cn('mt-1.5 flex flex-col gap-1', className)} data-testid="item-changes">{lines.map((l) => <Line key={l.id} task={task} l={l} onRead={onRead} />)}</div>
}

function List({ title, items, testid }: { title: string; items: string[]; testid: string }) {
  const { displayText } = useDisplay()
  return items.length ? (
    <div data-testid={testid}>
      <div className="text-[12px] text-muted">{title}</div>
      <ul className="m-0 list-disc pl-4 marker:text-faint">{items.map((x, i) => <li key={i}>{displayText(x)}</li>)}</ul>
    </div>
  ) : null
}

/** The item as it is and as it would be, in its own form. */
function Shape({ p }: { p: ProposedChange }) {
  const [now, setNow] = useState(false)
  if (p.form === 'diagram') {
    const both = Boolean(p.before && p.after)
    return (
      <div data-testid="change-diagram" data-side={now ? 'now' : 'after'}>
        <div className="mb-1 flex items-center gap-2 text-[12px] text-muted">
          <span className="flex-1">{!p.after ? 'Goes away' : !p.before ? 'New' : now ? 'As it is now' : 'As it would be'}</span>
          {both && <button type="button" onClick={() => setNow(!now)} className={act} data-testid="change-diagram-flip">{now ? 'Show the change' : 'Show how it is now'}</button>}
        </div>
        <Mermaid code={now || !p.after ? p.before : p.after} zoomOnly />
      </div>
    )
  }
  const mono = p.form === 'code'
  // A sentence said another way altogether is read as two sentences, not as a page of marks.
  const marked = Boolean(p.before && p.after) && (mono || !reworded(p.before, p.after))
  if (marked) return <BeforeAfter before={p.before} after={p.after} mono={mono} labels={['Now', 'After']} className="grid-cols-1 gap-2" />
  const side = (label: string, text: string, testid: string) => text ? (
    <div className="min-w-0" data-testid={testid}>
      <div className="mb-1 text-[11px] font-medium text-muted">{label}</div>
      <div className={cn('rounded-[10px] border border-border bg-surface-2/50 px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]', mono && 'font-mono text-[12px]')}>{text}</div>
    </div>
  ) : null
  return <>{side(p.after ? 'Now' : 'Goes away', p.before, 'diff-before')}{side(p.before ? 'After' : 'New', p.after, 'diff-after')}</>
}

/**
 * The change a conversation worked out, the last word of its transcript: what will be true, the item back as it would
 * be, what else changes and what does not, who it breaks, then Make this change and Not now. Saying more in the box below
 * adjusts it: while that reply is worked out this one is folded to its line, still there to say yes to, and a newer offer
 * takes its place. Once answered it says where the change stands, with what it changes folded away.
 */
export function ChangeOffer({ task, thread, about }: { task: string; thread: string; about: string[] }) {
  const { displayText } = useDisplay()
  const pub = usePublished(task)
  const s = pub?.s
  const offer = useOffer(task, thread)
  const turnOf = useChangeTurns(task, s)
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  if (!offer) return null
  const { p, change: c, adjusting } = offer
  const open = c.state === 'open'
  const answer = async (how: () => Promise<string | null>) => {
    setError(null)
    setError(await how())
  }
  const line = changeLine(c, { s, record: pub?.record }, turnOf(c.id))
  // Put aside, taken over by a later decision, or not going to happen any more on a finished card.
  if (!stillSaid(line, Boolean(s && cardEnded(s)))) return null
  const note = open ? offerNote(s) : null
  return (
    <div className="rounded-[10px] border border-border bg-surface px-3 py-2.5 text-[13px] leading-5" data-testid="change-offer" data-state={c.state} data-form={p.form} data-intent-region="">
      {open && <div className="mb-1 flex items-start gap-2 font-medium text-text"><PencilLine className="mt-[3px] size-3.5 flex-none text-muted" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]" data-testid="change-summary">{displayText(p.summary)}</span></div>}
      {!open && <Line task={task} l={line} />}
      {(!open || adjusting) && <button type="button" onClick={() => setShown(!shown)} aria-expanded={shown} className="mt-1 cursor-pointer text-[12px] text-faint outline-none hover:text-text focus-visible:underline" data-testid="change-show">{shown ? 'Hide what changes' : 'Show what changes'}</button>}
      {((open && !adjusting) || shown) && (
        <div className="mt-1.5 flex flex-col gap-2" data-testid="change-shape">
          <Shape p={p} />
          <List title="Also changes" items={p.also} testid="change-also" />
          <List title="Stays the same" items={p.stays} testid="change-stays" />
          {p.breaks && (
            <p className="m-0 flex items-start gap-1.5 text-needs" data-testid="change-breaks"><TriangleAlert className="mt-[3px] size-3.5 flex-none" aria-hidden /><span className="min-w-0">{displayText(p.breaks)}</span></p>
          )}
        </div>
      )}
      {open && (
        <>
          {note && <p className="m-0 mt-2 text-[12px] text-muted" data-testid="change-note">{note}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Button variant="default" size="sm" onClick={() => void answer(() => makeChange(task, c, s, about))} data-testid="change-make" data-intent="record.decision">Make this change</Button>
            <Button variant="ghost" size="sm" onClick={() => void answer(() => dismissChange(task, c))} data-testid="change-not-now" data-intent="record.decision">Not now</Button>
          </div>
        </>
      )}
      {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
    </div>
  )
}
