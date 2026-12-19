// Show it working (design.md section 19, shared/showit.ts): on a row only read in the code, Flow writes a test for the
// behaviour and runs it on the card's own app with video and screenshots (`flow test --show`); Gather evidence does that
// for every such row as one pass, said in one line at the top of the list. While it runs only the clicked row says
// "Testing…"; another row clicked meanwhile, or while anything else holds the card, waits its turn ("Up next") and goes
// once the card is free, never refused. Only the person's click starts it: Flow never shows rows working by itself.
// When Flow cannot, it says why in one line with the fix. What a test saw shows in plain words, with what is technical
// (markup, URLs, test accounts) under Details.
import { Loader2, Sparkles, Video } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { gatherLabel, NO_APP, queuedLine, seenWords, showLine, showQueue, showRun, showWhy, type ShowRun, type ShowWhy } from '../../../../shared/showit'
import { runs } from '../../../../shared/logic'
import type { RecEvidence } from '../../../../shared/record'
import { reasonLine } from '../../../../shared/reasons'
import type { TaskStatus } from '../../../../shared/types'
import { useIntent } from '../../intent'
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
  return { run, blocked, busy, queued, failed, start }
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
  const run = show.run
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
    <button type="button" title={wait ?? 'Flow writes a test for it and runs it in the app, with video'}
      onClick={() => void show.start([id], id)} data-testid="show-it" data-intent="test.show"
      className={cn(link, 'inline-flex h-7 flex-none items-center gap-1 text-[12px] font-normal text-muted hover:text-text')}>
      <Video className="size-3.5" aria-hidden />{fails ? 'Show it in the app' : 'Show it working'}
    </button>
  )
}

/**
 * The list's top line for Show it working: Gather evidence for the rows only checked in the code (a quiet button), the
 * one progress line while it runs, or why Flow cannot. Nothing when there is nothing to gather and nothing to say.
 */
export function GatherLine({ task, show, ids, onPane }: { task: string; show: ShowIt; ids: string[]; onPane?: () => void }) {
  const line = showLine(show.run)
  // What Gather evidence would add: not what runs now, nor what already waits.
  const rest = ids.filter((id) => !show.run?.behaviours.includes(id) && !show.queued.includes(id))
  const failed = show.failed && !show.failed.row ? show.failed.why : null
  if (!line && !rest.length && !show.queued.length && !failed) return null
  if (show.blocked && !line)
    return rest.length ? <div className="px-1" data-testid="gather-blocked"><WhyLine why={show.blocked} task={task} onPane={onPane} /></div> : null
  const waits = show.run || show.busy
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1" data-testid="gather">
      {line && (
        <span role="status" className="inline-flex items-center gap-2 text-[12px] text-muted" data-testid="gather-line">
          <Loader2 className="size-3.5 flex-none animate-spin" aria-hidden />{line}
        </span>
      )}
      {show.queued.length > 0 && <span className="text-[12px] text-faint" data-testid="show-queued">{queuedLine(show.queued.length)}</span>}
      {rest.length > 0 && (
        <button type="button" className={cn(link, 'inline-flex items-center gap-1.5 text-[12px] font-normal text-muted hover:text-text')}
          title={waits ? 'Flow shows them once what is running on this card ends' : 'Flow writes a test for each and runs them in the app, with video'}
          onClick={() => void show.start(rest, null)} data-testid="gather-evidence" data-intent="test.show">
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
export function Seen({ e }: { e: RecEvidence }) {
  const checks = useContext(ScenariosCtx).get(e.scenario ?? '')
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
