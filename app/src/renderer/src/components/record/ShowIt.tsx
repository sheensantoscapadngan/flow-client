// Show it working (design.md section 19, shared/showit.ts): on a row only read in the code, Flow writes a test for the
// behaviour and runs it on the card's own app with video and screenshots (`flow test --show`); Gather evidence does that
// for every such row as one pass, said in one line at the top of the list. While it runs only the clicked row says
// "Testing…"; another row clicked meanwhile, or while anything else holds the card, waits its turn ("Up next") and goes
// once the card is free, never refused. Only the person's click starts it: Flow never shows rows working by itself.
// When Flow cannot, it says why in one line with the fix. What a test saw shows in plain words, with what is technical
// (markup, URLs, test accounts) under Details.
import { Loader2, Video } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { NO_APP, showQueue, showRun, showSlot, showWhy, type ShowRun, type ShowWhy } from '../../../../shared/showit'
import { runs } from '../../../../shared/logic'
import { reasonLine } from '../../../../shared/reasons'
import type { TaskStatus } from '../../../../shared/types'
import { useIntent } from '../../intent'
import { cn } from '../../ui/cn'
import { openStackSetup } from '../StackSetup'

export interface ShowIt {
  run: ShowRun | null
  /** The engine reports the run (not only this click's own "Testing…"). */
  running: boolean
  /** Why nothing can be shown working on this card now (no app to run); null when it can. */
  blocked: ShowWhy | null
  /** Something else holds the card: Show it working waits its turn. */
  busy: boolean
  /** The behaviours waiting their turn, in the order asked (shared/showit.ts showQueue). */
  queued: string[]
  /** Why the last try did not work, for the row it was clicked on (`row`) or the whole list (null). */
  failed: { row: string | null; why: ShowWhy } | null
  start: (ids: string[], clicked: string | null) => Promise<void>
}

/**
 * Show it working on a card: the run going on (the engine's `test.running.show`, or one just started here until the
 * engine reports it), whether the card can run its app at all, and what stopped the last try. `scenariosOf` gives a behaviour's tests, to count which have a result.
 */
export function useShowIt(task: string, s: TaskStatus | null | undefined, scenariosOf: (id: string) => string[]): ShowIt {
  const [local, setLocal] = useState<{ ids: string[]; clicked: string | null; seen: boolean; at: number } | null>(null)
  const [failed, setFailed] = useState<ShowIt['failed']>(null)
  const running = s?.test?.running
  const testing = Boolean(running?.show?.length) || Boolean(s && runs(s).some((r) => r.command === 'test'))
  const stage = s?.stages?.find((x) => x.name === 'test')
  useEffect(() => {
    if (!local) return
    if (testing && !local.seen) return setLocal({ ...local, seen: true })
    if (!testing && local.seen) {
      setLocal(null)
      if (stage?.status === 'failed' && stage.error && (!stage.finished || Date.parse(stage.finished) >= local.at))
        setFailed({ row: local.clicked, why: showWhy(stage.error) })
      return
    }
    // Never seen: refused, or over between two looks. One that failed says why, as one seen running does.
    if (!local.seen) {
      if (stage?.status === 'failed' && stage.error && stage.finished && Date.parse(stage.finished) >= local.at) {
        setLocal(null)
        return setFailed({ row: local.clicked, why: showWhy(stage.error) })
      }
      const t = setTimeout(() => setLocal(null), Math.max(0, local.at + 20_000 - Date.now()))
      return () => clearTimeout(t)
    }
  }, [local, testing, stage])
  const run = showRun(running, local, scenariosOf)
  const blocked = s && !s.slot ? NO_APP : null
  const busy = Boolean(s && runs(s).length) && !run
  // Clicked while the card was held: waiting here until the engine's queue (or the run it started) has them.
  const [asked, setAsked] = useState<{ ids: string[]; at: number } | null>(null)
  // Waiting their turn: an older Flow's queue, and the requests the card's owner saved until the card is free.
  const kept = useMemo(() => [...(s?.test?.show_queue ?? []),
    ...(s?.intents ?? []).filter((i) => i.kind === 'test.show' && i.state === 'saved').flatMap((i) => (Array.isArray(i.args?.show) ? i.args.show.map(String) : []))],
  [s?.test?.show_queue, s?.intents])
  useEffect(() => {
    if (!asked) return
    const left = asked.ids.filter((id) => !kept?.includes(id) && !run?.behaviours.includes(id))
    if (left.length !== asked.ids.length) return setAsked(left.length ? { ...asked, ids: left } : null)
    const t = setTimeout(() => setAsked(null), Math.max(0, asked.at + 20_000 - Date.now()))
    return () => clearTimeout(t)
  }, [asked, kept, run])
  const queued = showQueue(kept, asked?.ids ?? [], run)
  const { run: send } = useIntent(task)
  const queue = (ids: string[]) => setAsked((a) => ({ ids: [...(a?.ids ?? []), ...ids.filter((id) => !a?.ids.includes(id))], at: Date.now() }))
  // Shown at once: Testing… on the clicked row, or Up next while something else holds the card; Flow saves it until
  // the card is free. A failure takes it back and says why on the row.
  const start = (ids: string[], clicked: string | null) => new Promise<void>((done) => {
    if (!ids.length) return done()
    setFailed(null)
    const waits = Boolean(run || busy)
    if (waits) queue(ids)
    else setLocal({ ids, clicked, seen: false, at: Date.now() })
    send('test.show', { show: ids }, { target: clicked ?? 'show:all', line: true, onAnswer: (a) => {
      done()
      if (a.state === 'saved' && !waits) {
        setLocal(null)
        queue(ids)
      }
      if (a.state !== 'failed') return
      if (waits) setAsked((x) => (x ? { ...x, ids: x.ids.filter((id) => !ids.includes(id)) } : x))
      else setLocal(null)
      setFailed({ row: clicked, why: a.reason ? { text: reasonLine(a.reason), fix: null } : showWhy(a.error ?? '') })
    } })
  })
  return { run, running: testing, blocked, busy, queued, failed, start }
}

const link = 'cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:text-faint disabled:no-underline'

/** Why Flow could not, in one line, with the fix as a link when there is one. */
function WhyLine({ why, task }: { why: ShowWhy; task: string }) {
  return (
    <span className="text-[12px] text-muted" role="status" data-testid="show-why">
      {why.text}
      {why.fix === 'setup' && <> <button type="button" className={link} data-testid="show-why-fix" onClick={() => openStackSetup(task)}>Set up how it runs</button></>}
    </span>
  )
}

/** A row's Show it working, in the slot where Prove it is: "Testing…" while its own run goes on, and why its last try
 * did not work under the button (shared/showit.ts showSlot), wherever the slot is placed. */
export function ShowItSlot({ task, id, fails, show }: { task: string; id: string; fails: boolean; show: ShowIt }) {
  const slot = showSlot(show, id)
  if (slot.kind === 'testing')
    return <span role="status" className="inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted" data-testid="showing" data-running={show.running || undefined}><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing…</span>
  if (slot.kind === 'also')
    return <span className="inline-flex h-7 flex-none items-center text-[12px] text-faint" data-testid="showing-also" title="Part of the evidence Flow is gathering">In this run</span>
  if (slot.kind === 'queued')
    return <span className="inline-flex h-7 flex-none items-center text-[12px] text-faint" data-testid="show-queued-row" title="Flow shows it once what is running on this card ends">Up next</span>
  if (slot.kind === 'none') return null
  const wait = show.run || show.busy ? 'Flow shows it once what is running on this card ends' : undefined
  return (
    <span className="inline-flex min-w-0 flex-col items-start" data-testid="show-it-slot">
      {/* Quiet, as a row's links are: a list of thirty behaviours is not thirty buttons. Never held back by another
          run: clicked meanwhile, it waits its turn. */}
      <button type="button" title={wait ?? 'Flow writes a test for it and runs it in the app, with video'}
        onClick={() => void show.start([id], id)} data-testid="show-it" data-intent="test.show"
        className={cn(link, 'inline-flex h-7 flex-none items-center gap-1 text-[12px] font-normal text-muted hover:text-text')}>
        <Video className="size-3.5" aria-hidden />{fails ? 'Show it in the app' : 'Show it working'}
      </button>
      {slot.why && <WhyLine why={slot.why} task={task} />}
    </span>
  )
}
