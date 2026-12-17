// Show it working (design.md section 19, shared/showit.ts): on a row only read in the code, Flow writes a test for the
// behaviour and runs it on the card's own app with video and screenshots (`flow test --show`); Gather evidence does that
// for every such row as one pass, said in one line at the top of the list. While it runs only the clicked row says
// "Testing…"; another row clicked meanwhile, or while anything else holds the card, waits its turn ("Up next") and goes
// once the card is free, never refused. Flow also does it by itself once the code settles (`test.auto_show`): the
// rows it takes say "Flow is capturing this", quietly, and the top line counts them off. More rows than Flow starts
// unasked are offered instead, with about how long they take, for one click; after the person stops Flow's run, the
// top line says it won't start again until the code changes. When Flow cannot, it says why in one line with the fix. What a test saw shows in plain words, with what is technical (markup, URLs, test accounts)
// under Details.
import { Loader2, Sparkles, Video } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { autoShowOf, autoShowPending, capturing, gatherLabel, NO_APP, offerLabel, offerLine, queuedLine, seenWords, showLine, showQueue, showRun, showWhy, STOPPED_LINE, type AutoShow, type ShowRun, type ShowWhy } from '../../../../shared/showit'
import { runs } from '../../../../shared/logic'
import type { RecEvidence } from '../../../../shared/record'
import type { TaskStatus } from '../../../../shared/types'
import { flow } from '../../api'
import { cn } from '../../ui/cn'
import { RowText } from '../../ui/row-text'
import { openStackSetup } from '../StackSetup'

export interface ShowIt {
  run: ShowRun | null
  /** Why nothing can be shown working on this card now (no app to run); null when it can. */
  blocked: ShowWhy | null
  /** Something else holds the card: Show it working waits its turn. */
  busy: boolean
  /** The behaviours waiting their turn, in the order asked (shared/showit.ts showQueue). */
  queued: string[]
  /** Why the last try did not work, for the row it was clicked on (`row`) or the whole list (null). */
  failed: { row: string | null; why: ShowWhy } | null
  /** Flow showing the rows only found in the code by itself (lib/flowautoshow.py); null where it does not. */
  auto: AutoShow | null
  start: (ids: string[], clicked: string | null) => Promise<void>
}

/**
 * Show it working on a card: the run going on (the engine's `test.running.show`, or one just started here until the
 * engine reports it), whether the card can run its app at all, what stopped the last try, and what Flow shows by
 * itself. `scenariosOf` gives a behaviour's tests, to count which have a result.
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
    // Never seen: refused, or over between two looks.
    if (!local.seen) {
      const t = setTimeout(() => setLocal(null), Math.max(0, local.at + 20_000 - Date.now()))
      return () => clearTimeout(t)
    }
  }, [local, testing, stage])
  const run = showRun(running, local, scenariosOf)
  const blocked = s && !s.slot ? NO_APP : null
  const busy = Boolean(s && runs(s).length) && !run
  // Clicked while the card was held: waiting here until the engine's queue (or the run it started) has them.
  const [asked, setAsked] = useState<{ ids: string[]; at: number } | null>(null)
  const kept = s?.test?.show_queue
  useEffect(() => {
    if (!asked) return
    const left = asked.ids.filter((id) => !kept?.includes(id) && !run?.behaviours.includes(id))
    if (left.length !== asked.ids.length) return setAsked(left.length ? { ...asked, ids: left } : null)
    const t = setTimeout(() => setAsked(null), Math.max(0, asked.at + 20_000 - Date.now()))
    return () => clearTimeout(t)
  }, [asked, kept, run])
  const queued = showQueue(kept, asked?.ids ?? [], run)
  const start = async (ids: string[], clicked: string | null) => {
    if (!ids.length) return
    setFailed(null)
    if (run || busy) {
      // The engine keeps it in the card's queue and starts it once the card is free.
      setAsked((a) => ({ ids: [...(a?.ids ?? []), ...ids.filter((id) => !a?.ids.includes(id))], at: Date.now() }))
      try {
        await flow().action(task, 'test', { show: ids })
      } catch (e) {
        setAsked((a) => (a ? { ...a, ids: a.ids.filter((id) => !ids.includes(id)) } : a))
        setFailed({ row: clicked, why: showWhy(String((e as Error)?.message ?? e)) })
      }
      return
    }
    setLocal({ ids, clicked, seen: false, at: Date.now() })
    try {
      await flow().action(task, 'test', { show: ids })
    } catch (e) {
      setLocal(null)
      setFailed({ row: clicked, why: showWhy(String((e as Error)?.message ?? e)) })
    }
  }
  return { run, blocked, busy, queued, failed, start, auto: autoShowOf(s) }
}

const link = 'cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline disabled:cursor-default disabled:text-faint disabled:no-underline'

/** Why Flow could not, in one line, with the fix as a link when there is one. */
export function WhyLine({ why, task, onPane, className }: { why: ShowWhy; task: string; onPane?: () => void; className?: string }) {
  return (
    <span className={cn('text-[12px] text-muted', className)} data-testid="show-why">
      {why.text}
      {why.fix === 'setup' && <> <button type="button" className={link} data-testid="show-why-fix"
        onClick={() => (openStackSetup(task), onPane?.())}>Set up how it runs</button></>}
    </span>
  )
}

/** A row's Show it working, in the slot where Prove it is: "Testing…" while its own run goes on. */
export function ShowItSlot({ id, fails, show }: { id: string; fails: boolean; show: ShowIt }) {
  const [starting, setStarting] = useState(false)
  const run = show.run
  // Flow's own: its run, or it has the row next. Quiet, as nothing is asked of the person.
  if ((run && !run.clicked && show.auto?.state === 'capturing' && run.behaviours.includes(id)) || (!run && capturing(show.auto, id)))
    return <span role="status" className="inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted" data-testid="capturing"
      title="Flow shows it working in the app by itself, with screenshots"><Loader2 className="size-3.5 animate-spin" aria-hidden />Flow is capturing this</span>
  if (run?.clicked === id)
    return <span role="status" className="inline-flex h-7 flex-none items-center gap-1.5 text-[12px] text-muted" data-testid="showing"><Loader2 className="size-3.5 animate-spin" aria-hidden />Testing…</span>
  if (run?.behaviours.includes(id))
    return <span className="inline-flex h-7 flex-none items-center text-[12px] text-faint" data-testid="showing-also" title="Part of the evidence Flow is gathering">In this run</span>
  if (show.queued.includes(id))
    return <span className="inline-flex h-7 flex-none items-center text-[12px] text-faint" data-testid="show-queued-row" title="Flow shows it once what is running on this card ends">Up next</span>
  if (show.blocked) return null
  const wait = run || show.busy ? 'Flow shows it once what is running on this card ends' : undefined
  return (
    // Quiet, as a row's links are: a list of thirty behaviours is not thirty buttons. Never held back by another run:
    // clicked meanwhile, it waits its turn.
    <button type="button" disabled={starting} title={wait ?? 'Flow writes a test for it and runs it in the app, with video'}
      onClick={() => (setStarting(true), void show.start([id], id).finally(() => setStarting(false)))} data-testid="show-it"
      className={cn(link, 'inline-flex h-7 flex-none items-center gap-1 text-[12px] font-normal text-muted hover:text-text')}>
      <Video className="size-3.5" aria-hidden />{starting ? 'Starting…' : fails ? 'Show it in the app' : 'Show it working'}
    </button>
  )
}

/**
 * The list's top line for Show it working: Gather evidence for the rows only checked in the code (a quiet button), the
 * one progress line while it runs, or why Flow cannot. Nothing when there is nothing to gather and nothing to say.
 */
export function GatherLine({ task, show, ids, onPane }: { task: string; show: ShowIt; ids: string[]; onPane?: () => void }) {
  const line = showLine(show.run, show.auto?.state === 'capturing')
  const free = (id: string) => !show.run?.behaviours.includes(id) && !show.queued.includes(id)
  // Too many for Flow to start unasked: it offers its rows, with about how long they take, for one click.
  const offer = show.auto?.state === 'offer' && !show.run ? show.auto : null
  const offered = offer ? offer.behaviours.filter(free) : []
  // What Gather evidence would add: not what runs now, nor what already waits, nor what Flow is about to show itself.
  const rest = autoShowPending(show.auto) || offered.length ? [] : ids.filter(free)
  const stopped = show.auto?.state === 'stopped' && !show.run && rest.length > 0
  const failed = show.failed && !show.failed.row ? show.failed.why : null
  if (!line && !rest.length && !offered.length && !show.queued.length && !failed) return null
  if (show.blocked && !line)
    return rest.length || offered.length ? <div className="px-1" data-testid="gather-blocked"><WhyLine why={show.blocked} task={task} onPane={onPane} /></div> : null
  const waits = show.run || show.busy
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1" data-testid="gather">
      {line && (
        <span role="status" className="inline-flex items-center gap-2 text-[12px] text-muted" data-testid="gather-line">
          <Loader2 className="size-3.5 flex-none animate-spin" aria-hidden />{line}
        </span>
      )}
      {offered.length > 0 && offer && (
        <>
          <span className="min-w-0 basis-full text-[12px] text-muted" data-testid="auto-show-offer">{offerLine(offer)}</span>
          <button type="button" className={cn(link, 'inline-flex items-center gap-1.5 text-[12px] font-normal text-muted hover:text-text')}
            title={waits ? 'Flow shows them once what is running on this card ends' : 'Flow writes a test for each screen and runs them in the app, with video'}
            onClick={() => void show.start(offered, null)} data-testid="auto-show-start">
            <Video className="size-3.5" aria-hidden />{offerLabel(offered.length)}
          </button>
        </>
      )}
      {stopped && <span className="min-w-0 basis-full text-[12px] text-muted" data-testid="auto-show-stopped">{STOPPED_LINE}</span>}
      {show.queued.length > 0 && <span className="text-[12px] text-faint" data-testid="show-queued">{queuedLine(show.queued.length)}</span>}
      {rest.length > 0 && (
        <button type="button" className={cn(link, 'inline-flex items-center gap-1.5 text-[12px] font-normal text-muted hover:text-text')}
          title={waits ? 'Flow shows them once what is running on this card ends' : 'Flow writes a test for each and runs them in the app, with video'}
          onClick={() => void show.start(rest, null)} data-testid="gather-evidence">
          <Sparkles className="size-3.5" aria-hidden />{gatherLabel(rest.length)}
        </button>
      )}
      {failed && <WhyLine why={failed} task={task} onPane={onPane} />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ what was seen

/** The card's test scenarios, so a piece of proof can say what its test saw in plain words (their checks). */
export const ScenariosCtx = createContext<Map<string, { what?: string | null; result?: string | null; actual?: string | null }[]>>(new Map())

export function useScenarioChecks(s: TaskStatus | null | undefined) {
  return useMemo(() => new Map((s?.test?.scenarios ?? []).map((x) => [x.id, x.checks ?? []] as const)), [s?.test?.scenarios])
}

/** What a piece of proof saw: plain words, with anything technical (markup, URLs, test accounts) under Details. */
export function Seen({ e, printed }: { e: RecEvidence; printed?: boolean }) {
  const checks = useContext(ScenariosCtx).get(e.scenario ?? '')
  // What one of the project's own checks printed (a compiler's error) is the point of opening it: shown as is.
  if (printed && e.observed.trim())
    return <pre className="m-0 mt-0.5 whitespace-pre-wrap break-words font-mono text-[11px] text-muted" data-testid="evidence-printed">{e.observed.trim()}</pre>
  const [open, setOpen] = useState(false)
  // What a person saw is their own words: shown as they wrote them, never tucked under Details.
  // A test's own plain words (the pass's `seen`) lead, and its shorthand stays under Details (seenWords).
  const { plain, raw } = e.kind === 'observation'
    ? { plain: e.observed.trim() || null, raw: null }
    : seenWords(e.observed, e.result, e.kind === 'scenario' ? checks : null, e.sawPlain)
  if (!plain && !raw) return null
  return (
    <div className="mt-0.5 text-[12px] text-muted" data-testid="evidence-seen">
      {plain && <p className={cn('m-0', e.result === 'fails' && e.fresh && 'text-text')}><RowText text={plain} /></p>}
      {raw && (
        <>
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-testid="evidence-details"
            className="cursor-pointer text-faint underline-offset-2 outline-none hover:text-text hover:underline focus-visible:underline">
            {open ? 'Hide details' : 'Details'}
          </button>
          {open && <pre className="m-0 mt-1 whitespace-pre-wrap break-words rounded-md bg-surface-2 px-2 py-1.5 font-mono text-[11px] text-muted" data-testid="evidence-raw">{raw}</pre>}
        </>
      )}
    </div>
  )
}
