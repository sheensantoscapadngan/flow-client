// The changes a chat settled on, above its message box (design.md section 37, "Several changes from one chat"). One
// change is the prompt a chat has always had ("Ready to build: …", Not yet, Build this). Several are rows, one per
// change: its title, one line on what it does, what it waits for when it waits, and its own Build this and Not yet;
// Build all that can start now takes the ready ones to the sheet. A row whose start was taken says Starting at once,
// then links to its card as soon as the card exists; one that got no card says why and offers Try again. A long list
// scrolls in place, and folds to one line that stays folded.
import { ChevronDown, ChevronRight, Hammer, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { foldedKey, listLine, startable, toBuild, type ChatChange } from '../../../shared/chatchanges'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useHidden } from '../ui/stored'
import { ProposalIcon } from './record/RecordDecision'

export interface ChangeActs {
  /** Opens the sheet with these changes filled in. */
  build: (list: ChatChange[]) => void
  notYet: (c: ChatChange) => void
  /** The same start again, with the words it had. */
  retry: (c: ChatChange) => void
  openCard: (task: string) => void
}

const box = 'mb-2 rounded-[10px] border border-border bg-surface'

/** The link a started change is: "Building: <title>", which opens its card. */
function Building({ c, onOpen, className }: { c: ChatChange; onOpen: () => void; className?: string }) {
  return (
    <button type="button" onClick={onOpen} title="Open the change in Build" data-testid="chat-change-card"
      className={cn('flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md text-left text-[13px] leading-5 outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60', className)}>
      <Hammer className="size-3.5 flex-none text-muted" aria-hidden />
      <span className="min-w-0 truncate"><span className="text-muted">Building: </span><span className="font-medium text-text underline-offset-4 group-hover/row:underline">{c.card?.title ?? c.title}</span></span>
    </button>
  )
}

/** Why the last start made no card, under the change. */
function Failed({ c }: { c: ChatChange }) {
  return c.failed ? <p className="m-0 text-[12px] leading-5 text-failed [overflow-wrap:anywhere]" role="alert" data-testid="chat-change-failed">{c.failed.message}</p> : null
}

/** What a change that can be started offers: Not yet and Build this; after a start that failed, Try again too. */
function Offers({ c, acts }: { c: ChatChange; acts: ChangeActs }) {
  return (
    <div className="flex flex-none items-center gap-1.5">
      <Button variant="ghost" size="sm" onClick={() => acts.notYet(c)} data-testid="chat-not-yet">Not yet</Button>
      {c.failed ? (
        <>
          <Button variant="outline" size="sm" onClick={() => acts.build([c])} data-testid="chat-ready-build"><Hammer />Build this</Button>
          <Button variant="default" size="sm" onClick={() => acts.retry(c)} data-testid="chat-change-retry">Try again</Button>
        </>
      ) : (
        <Button variant="default" size="sm" onClick={() => acts.build([c])} data-testid="chat-ready-build"><Hammer />Build this</Button>
      )}
    </div>
  )
}

/** A chat's only change: the same prompt as ever, and in its place Starting, then the link to its card. */
function Only({ c, acts, running }: { c: ChatChange; acts: ChangeActs; running: boolean }) {
  if (c.state === 'started') return (
    <div className={cn(box, 'group/row flex min-w-0 items-center px-3 py-2.5')} data-testid="chat-built" data-change={c.id}>
      <Building c={c} onOpen={() => c.card && acts.openCard(c.card.task)} />
    </div>
  )
  if (c.state === 'starting') return (
    <div className={cn(box, 'flex min-w-0 items-center gap-2 px-3 py-2.5 text-[13px] leading-5')} data-testid="chat-starting" data-change={c.id} aria-busy="true">
      <LoaderCircle className="size-3.5 flex-none animate-spin text-muted motion-reduce:animate-none" aria-hidden />
      <span className="min-w-0 truncate"><span className="text-muted">Starting: </span><span className="font-medium text-text">{c.title}</span></span>
    </div>
  )
  // While Flow answers, what it proposed may be about to change: the prompt waits for the answer, as it always has.
  if (running) return null
  return (
    <div className={cn(box, 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5')} data-testid="chat-ready" data-state={c.failed ? 'failed' : 'offered'} data-change={c.id}>
      <ProposalIcon className="size-3.5 flex-none text-muted" aria-hidden />
      <div className="min-w-0 flex-1 text-[13px] leading-5">
        <span className="text-muted">Ready to build: </span>
        <span className="font-medium text-text" data-testid="chat-ready-title">{c.title}</span>
        {c.waits && <span className="text-muted" data-testid="chat-change-waits"> · {c.waits.words}</span>}
        <Failed c={c} />
      </div>
      <Offers c={c} acts={acts} />
    </div>
  )
}

/** One row of several. */
function Row({ c, acts }: { c: ChatChange; acts: ChangeActs }) {
  if (c.state === 'started') return (
    <li className="group/row flex min-w-0 items-center px-3 py-2" data-testid="chat-change" data-state="started" data-change={c.id}>
      <Building c={c} onOpen={() => c.card && acts.openCard(c.card.task)} />
    </li>
  )
  const starting = c.state === 'starting'
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2" data-testid="chat-change" data-state={starting ? 'starting' : c.failed ? 'failed' : 'offered'} data-change={c.id}
      aria-busy={starting || undefined}>
      <div className="min-w-0 flex-1 basis-[240px] text-[13px] leading-5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-medium text-text" title={c.title} data-testid="chat-change-title">{c.title}</span>
          {c.waits && <span className="flex-none rounded-full border border-border px-1.5 text-[11px] leading-[18px] text-muted" data-testid="chat-change-waits">{c.waits.words}</span>}
        </div>
        {c.line && !c.failed && <p className="m-0 truncate text-[12px] text-muted" title={c.line} data-testid="chat-change-line">{c.line}</p>}
        <Failed c={c} />
      </div>
      {starting ? (
        <span className="flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted" data-testid="chat-change-starting">
          <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />Starting
        </span>
      ) : <Offers c={c} acts={acts} />}
    </li>
  )
}

/**
 * The rows. `rows` are the changes that show now, in the chat's order (shared/chatchanges.ts changeRows); `running`:
 * Flow is answering. `chat` keys the fold, which is the person's and is kept.
 */
export function ChangeRows({ chat, rows, running, acts, extra }: { chat: string; rows: ChatChange[]; running: boolean; acts: ChangeActs; extra?: ReactNode }) {
  const [folded, fold] = useHidden(foldedKey(chat))
  if (!rows.length) return null
  if (rows.length === 1) return <Only c={rows[0]} acts={acts} running={running} />
  const ready = startable(rows)
  const line = listLine(rows)
  return (
    <section className={cn(box, 'flex min-w-0 flex-col')} aria-label="Changes to build" data-testid="chat-changes" data-folded={folded ? 'true' : 'false'}>
      <div className={cn('flex min-w-0 items-center gap-2 py-1.5 pr-2 pl-1.5', !folded && 'border-b border-border')}>
        <button type="button" onClick={fold} aria-expanded={!folded} title={folded ? 'Show the changes' : 'Fold the list to one line'} data-testid="chat-changes-fold"
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] font-medium text-text outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
          {folded ? <ChevronRight className="size-3.5 flex-none text-muted" aria-hidden /> : <ChevronDown className="size-3.5 flex-none text-muted" aria-hidden />}
          <span className="min-w-0 truncate" data-testid="chat-changes-line">{line}</span>
        </button>
        {extra}
        {!folded && ready.length > 1 && toBuild(rows) > 1 && (
          <Button variant="outline" size="sm" onClick={() => acts.build(ready)} data-testid="chat-build-all"><Hammer />Build all that can start now</Button>
        )}
      </div>
      {!folded && (
        <ul className="m-0 flex max-h-[min(34vh,264px)] list-none flex-col divide-y divide-border overflow-y-auto p-0" data-testid="chat-change-list">
          {rows.map((c) => <Row key={c.id} c={c} acts={acts} />)}
        </ul>
      )}
    </section>
  )
}
