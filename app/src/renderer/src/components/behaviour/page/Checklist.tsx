// A behaviour proven by commands and API calls, in its detail (ItemPane.tsx): its tests as a checklist, one line each
// (how it ended, what it saw, the command or call it made), the ones that need the person first, the first few shown
// and the rest behind "Show N more" (shared/checklist.ts). A test that failed leads, open at rest. One click on a line
// opens it in place and plays its terminal, or opens its call; one line is open at a time, so the detail is never a
// stack of terminals. The line open and "Show N more" are kept as they were left (ui/kept.ts): another item, tab or
// card and back finds them the same, the line open at rest rather than playing again. Each line is a button: Tab
// reaches every one, Enter or Space opens it, and the arrow keys stay the detail's (the next behaviour).
import { ChevronRight } from 'lucide-react'
import { useMemo } from 'react'
import { checklistLines, needsLook, shownFirst, stepLine, type ChecklistLine } from '../../../../../shared/checklist'
import { useDisplay } from '../../../names'
import { beforeLabel, checkSays, isSaid, RESULT_WORD, type PageFrame, type PageObservation } from '../../../../../shared/page'
import { frameGroups } from '../../../../../shared/session'
import { Badge, Dot, type Tone } from '../../../ui/badge'
import { cn } from '../../../ui/cn'
import { useKept } from '../../../ui/kept'
import { ExchangeView } from '../../Exchange'
import { RunReplay } from './RunReplay'

const NOTHING: string[] = []

const TONE: Record<PageObservation['result'], Tone> = { works: 'ready', broken: 'failed', waits: 'needs', skipped: 'neutral', couldnt: 'neutral' }

/** A result as a line shows it: works as a quiet dot, anything else in words, so it draws the eye. */
function Mark({ result }: { result: PageObservation['result'] | null }) {
  if (result === null) return <span className="w-[52px] flex-none" aria-hidden />
  if (result === 'works') return <span className="flex w-[52px] flex-none items-center gap-1.5 text-[12px] text-muted"><Dot tone="ready" />Works</span>
  return <Badge tone={TONE[result]} className="flex-none">{RESULT_WORD[result]}</Badge>
}

/** What a line's test checked beyond its line: each check when there are several, what it was to show, the input and
 * how long its step took when its terminal or call does not say so already. */
function Checks({ line, said }: { line: ChecklistLine; said: string[] }) {
  const { displayText } = useDisplay()
  const one = line.obs.length === 1
  return (
    <div className="flex flex-col gap-1.5 text-[12px] text-muted" data-testid="check-line-checks">
      {line.obs.map((o) => {
        const says = checkSays(o, said, one)
        const more = [says.what ? `Checked: ${says.what}` : '', o.input ? `With: ${o.input}` : '', stepLine(o)].filter(Boolean)
        return (
          <div key={o.id} className="flex flex-col gap-0.5" data-testid="check-line-check" data-result={o.result}>
            {!one && <div className="flex items-start gap-2 text-[13px] text-text"><Mark result={o.result} /><span className="min-w-0 flex-1">{displayText(o.caption)}</span></div>}
            {more.map((m, i) => <div key={i} className={cn(!one && 'pl-[60px]')}>{displayText(m)}</div>)}
            {says.seenOn && <div className={cn('text-needs', !one && 'pl-[60px]')}>{says.seenOn}</div>}
          </div>
        )
      })}
    </div>
  )
}

/** A line opened: its commands as one terminal session, played at once, or its calls (one alone opened), each with its
 * Before when it has one; then what its checks add. */
function Opened({ task, line, play, replay, said }: { task: string; line: ChecklistLine; play: boolean; replay: boolean; said: string[] }) {
  const groups = useMemo(() => frameGroups(line.frames), [line.frames])
  const calls = line.frames.filter((f) => f.kind === 'exchange' && f.exchange?.kind === 'http').length
  const call = (f: PageFrame) => (
    <ExchangeView x={f.exchange!} before={f.base?.frame.kind === 'exchange' ? f.base.frame.exchange : null}
      beforeLabel={f.base ? beforeLabel(f.base) : undefined} startOpen={calls === 1} />
  )
  return (
    <div className="flex flex-col gap-2 pt-1 pb-3 pl-[30px] pr-3" data-testid="check-line-body">
      {groups.map((g) => (
        <div key={g.key} className="min-w-0">
          {g.kind === 'run' ? <RunReplay task={task} run={g.run} autoPlay={play} replay={replay} /> : g.frame.exchange ? call(g.frame) : null}
        </div>
      ))}
      <Checks line={line} said={said} />
    </div>
  )
}

/** A behaviour's tests, one line each (shared/checklist.ts); `names`, a test's name by its id; `view` and `name`, where
 * it keeps how it was left (ui/kept.ts). */
export function Checklist({ task, obs, frames, names, view, name, replay = false, said = NOTHING }: {
  task: string; obs: PageObservation[]; frames: PageFrame[]; names?: (scenario: string) => string; view: string; name: string; replay?: boolean; said?: string[]
}) {
  const { displayText } = useDisplay()
  const { lines, shown } = useMemo(() => shownFirst(checklistLines(obs, frames, names)), [obs, frames, names])
  // The line open, and whether the person opened it (it plays) or it opened with the detail, at rest: a behaviour's
  // only test, or the test that failed, which leads.
  // Kept, it comes back open at rest: a terminal played once does not play again by itself.
  const [open, setOpen] = useKept<{ key: string; play: boolean } | null>(view, `${name}:open`,
    lines.length === 1 || lines[0]?.result === 'broken' ? { key: lines[0].key, play: false } : null, (o) => o && { ...o, play: false })
  const [all, setAll] = useKept(view, `${name}:all`, false)
  const more = lines.length - shown
  // A behaviour's only test saw what the detail's title says: its line is what it ran, not the sentence again.
  const known = lines.length === 1 && Boolean(lines[0].short) && isSaid(lines[0].title, said)
  const visible = all ? lines : lines.slice(0, shown)
  return (
    <div className="flex max-w-[960px] flex-col" data-testid="checklist" data-count={lines.length}>
      <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-[10px] border border-border bg-surface p-0">
        {visible.map((l) => {
          const on = open?.key === l.key
          return (
            <li key={l.key} className="min-w-0" data-testid="check-line" data-key={l.key} data-result={l.result ?? undefined} data-open={on || undefined} data-needs={needsLook(l) || undefined}>
              <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : { key: l.key, play: true })} data-testid="check-line-open"
                className="flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-1.5 text-left text-[13px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
                <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', on && 'rotate-90')} aria-hidden />
                <Mark result={l.result} />
                {!known && <span className="min-w-0 flex-1 truncate" data-testid="check-line-title">{displayText(l.title)}</span>}
                {l.short && (
                  // What it ran: the first, cut to fit, and how many more, never cut; every one on hover.
                  <span className={cn('flex min-w-0 items-baseline gap-1 font-mono text-[11px] text-muted', known ? 'flex-1' : 'w-[32%] flex-none')} title={l.ran.join('\n')} data-testid="check-line-ran">
                    <span className="min-w-0 truncate" data-testid="check-line-first">{l.short}</span>
                    {l.more > 0 && <><span className="flex-none" aria-hidden data-testid="check-line-more">+{l.more}</span><span className="sr-only"> and {l.more} more</span></>}
                  </span>
                )}
              </button>
              {on && <Opened task={task} line={l} play={open?.play ?? false} replay={replay} said={said} />}
            </li>
          )
        })}
      </ul>
      {more > 0 && (
        <button type="button" aria-expanded={all} onClick={() => setAll((v) => !v)} data-testid="checklist-more"
          className="mt-1 w-fit cursor-pointer rounded-sm px-1 py-0.5 text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
          {all ? 'Show fewer' : `Show ${more} more`}
        </button>
      )}
    </div>
  )
}
