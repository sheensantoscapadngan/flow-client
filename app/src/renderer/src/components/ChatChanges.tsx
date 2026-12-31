// The changes a chat settled on, above its message box (design.md section 37, "Several changes from one chat"). One
// change is the prompt a chat has always had ("Ready to build: …", Not yet, Build this). Several are rows, one per
// change: its title, one line on what it does, what it waits for when it waits, and its own Build this and Not yet;
// Build all that can start now takes the ready ones to the sheet. A row whose start was taken says Starting at once,
// then links to its card as soon as the card exists; one that got no card says why and offers Try again. A long list
// scrolls in place, inside the room the conversation leaves it, and folds to one line that stays folded and still says
// when a change didn't start.
import { ChevronDown, ChevronRight, Hammer, LoaderCircle } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { didntStartLine, foldedKey, listLine, onlyLabel, reasonText, startable, toBuild, type ChatChange } from '../../../shared/chatchanges'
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

/** Why the last start made no card, under the change. It is announced when it appears (`fresh`), never again each
 * time the chat is opened. */
function Failed({ c, fresh }: { c: ChatChange; fresh: boolean }) {
  return c.failed ? <p className="m-0 text-[12px] leading-5 text-failed [overflow-wrap:anywhere]" role={fresh ? 'alert' : undefined} data-testid="chat-change-failed">{reasonText(c.failed.message)}</p> : null
}

// The reasons each chat's rows have shown the person, while the app runs.
const shown = new Map<string, Map<string, string>>()
const reasons = (rows: ChatChange[]) => new Map(rows.flatMap((c): [string, string][] => (c.failed ? [[c.id, c.failed.message]] : [])))

/** Whether a row's reason has just appeared: it is not one the rows have shown the person before, and it was not
 * already there the first time the chat was opened. One that appeared while they were on another page (the page
 * that makes a lone change's card, another chat) is new when they come back. */
function useFresh(chat: string, rows: ChatChange[]): (c: ChatChange) => boolean {
  const first = useRef<Map<string, string> | null>(null)
  first.current ??= new Map(shown.get(chat) ?? reasons(rows))
  useEffect(() => void shown.set(chat, reasons(rows)))
  return (c) => Boolean(c.failed) && first.current!.get(c.id) !== c.failed!.message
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
function Only({ c, acts, running, fresh }: { c: ChatChange; acts: ChangeActs; running: boolean; fresh: boolean }) {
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
        {/* A change that waits says what for, never that it is ready. */}
        <span className="text-muted" data-testid={c.waits ? 'chat-change-waits' : 'chat-ready-label'}>{onlyLabel(c)}</span><span className="text-muted">: </span>
        <span className="font-medium text-text" data-testid="chat-ready-title">{c.title}</span>
        <Failed c={c} fresh={fresh} />
      </div>
      <Offers c={c} acts={acts} />
    </div>
  )
}

/** One row of several. */
function Row({ c, acts, fresh }: { c: ChatChange; acts: ChangeActs; fresh: boolean }) {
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
        <Failed c={c} fresh={fresh} />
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
export function ChangeRows({ chat, rows, running, acts }: { chat: string; rows: ChatChange[]; running: boolean; acts: ChangeActs }) {
  const [folded, fold] = useHidden(foldedKey(chat))
  const fresh = useFresh(chat, rows)
  if (!rows.length) return null
  if (rows.length === 1) return <Only c={rows[0]} acts={acts} running={running} fresh={fresh(rows[0])} />
  const ready = startable(rows)
  const line = listLine(rows)
  // A change that didn't start is said on the list's own line, so neither a fold nor a long list hides it.
  const didnt = didntStartLine(rows)
  return (
    <section className={cn(box, 'flex min-w-0 flex-col')} aria-label="Changes to build" data-testid="chat-changes" data-folded={folded ? 'true' : 'false'}>
      <div className={cn('flex min-w-0 items-center gap-2 py-1.5 pr-2 pl-1.5', !folded && 'border-b border-border')}>
        <button type="button" onClick={fold} aria-expanded={!folded} title={folded ? 'Show the changes' : 'Fold the list to one line'} data-testid="chat-changes-fold"
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-[12px] font-medium text-text outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
          {folded ? <ChevronRight className="size-3.5 flex-none text-muted" aria-hidden /> : <ChevronDown className="size-3.5 flex-none text-muted" aria-hidden />}
          <span className="min-w-0 truncate" data-testid="chat-changes-line">{line}</span>
          {didnt && <span className="flex-none font-normal text-failed" data-testid="chat-changes-failed">· {didnt}</span>}
        </button>
        {!folded && ready.length > 1 && toBuild(rows) > 1 && (
          <Button variant="outline" size="sm" onClick={() => acts.build(ready)} data-testid="chat-build-all"><Hammer />Build all that can start now</Button>
        )}
      </div>
      {!folded && (
        // As tall as its rows up to a bound that leaves the conversation about two fifths of the window, whatever
        // the window's height; a longer list scrolls in place. Three rows show whole in a window 720 px high.
        <ul className="m-0 flex max-h-[clamp(96px,calc(60vh-258px),264px)] list-none flex-col divide-y divide-border overflow-y-auto p-0" data-testid="chat-change-list">
          {rows.map((c) => <Row key={c.id} c={c} acts={acts} fresh={fresh(c)} />)}
        </ul>
      )}
    </section>
  )
}
