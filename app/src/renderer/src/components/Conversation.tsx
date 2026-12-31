// One review thread as the back-and-forth it is (design.md section 29): who said what, in order, each turn with the
// round it belongs to, the author's commits where they changed the code, and what is new since your last round. The
// review card's Comments and the build card's Review comments both draw a thread with it.
import { useState } from 'react'
import { commitLine, THREAD_STATE_LABEL, THREAD_STATE_TONE, type Conversation, type ThreadState, type Turn } from '../../../shared/rounds'
import { Badge } from '../ui/badge'
import { cn } from '../ui/cn'
import { Markdown } from './Markdown'
import { openGithub } from './PrChip'

export function ThreadStateBadge({ state, label }: { state: ThreadState; label?: string }) {
  return <Badge tone={THREAD_STATE_TONE[state]} className="flex-none" data-testid="thread-state" data-state={state}>{label ?? THREAD_STATE_LABEL[state]}</Badge>
}

/** The turns of a thread, oldest first. The turns of earlier rounds fold behind one line once the thread is longer than
 * `fold` turns, so the latest exchange is what shows. */
export function Turns({ c, fold = 4 }: { c: Conversation; fold?: number }) {
  const latest = c.turns.at(-1)?.round ?? c.round
  const older = c.turns.length > fold ? c.turns.filter((t, i) => i > 0 && t.round < latest) : []
  const [open, setOpen] = useState(false)
  const shown = open ? c.turns : c.turns.filter((t) => !older.includes(t))
  return (
    <ol className="m-0 flex list-none flex-col gap-2 p-0" data-testid="turns">
      {shown.map((t, i) => (
        <li key={i} className="contents">
          <TurnRow t={t} />
          {i === 0 && older.length > 0 && (
            <button type="button" onClick={() => setOpen((v) => !v)} data-testid="turns-earlier"
              className="ml-3 w-fit cursor-pointer border-l border-border pl-3 text-left text-[12px] text-muted hover:text-text">
              {open ? 'Hide the earlier rounds' : `${older.length} more from earlier rounds`}
            </button>
          )}
        </li>
      ))}
    </ol>
  )
}

function TurnRow({ t }: { t: Turn }) {
  const [all, setAll] = useState(false)
  const long = t.text.split('\n').length > 3 || t.text.length > 280
  const who = t.kind === 'changed' ? `${t.name} changed the code` : t.name
  return (
    <div className={cn('flex min-w-0 flex-col gap-0.5 border-l pl-3', t.you ? 'border-border' : 'border-border-strong')} data-testid="turn" data-you={t.you} data-kind={t.kind} data-fresh={Boolean(t.fresh)}>
      <div className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted">
        <span className={cn('font-medium', !t.you && 'text-text')}>{who}</span>
        <span aria-hidden>·</span>
        <span>round {t.round}</span>
        {t.fresh && <span className="text-needs" data-testid="turn-new">· new</span>}
        {t.url && <button type="button" className="ml-auto cursor-pointer opacity-0 transition-opacity group-hover/conv:opacity-100 hover:text-text focus-visible:opacity-100" onClick={() => openGithub(t.url!)}>On GitHub</button>}
      </div>
      {t.kind === 'changed' && (t.commits?.length ?? 0) > 0 && (
        <div className="flex min-w-0 flex-col font-mono text-[11.5px] text-muted" data-testid="turn-commits">
          {t.commits!.map((c) => <span key={c.sha} className="truncate" title={c.sha}>{commitLine(c)}</span>)}
        </div>
      )}
      {t.text && (
        <div className={cn('min-w-0 text-[13px] [&_p]:my-0.5', !all && long && 'line-clamp-3')}><Markdown text={t.text} /></div>
      )}
      {long && <button type="button" className="w-fit cursor-pointer text-[12px] text-muted hover:text-text" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : 'Show all'}</button>}
      {t.note && <p className="m-0 text-[12px] text-muted" data-testid="turn-private">{t.note}</p>}
    </div>
  )
}
