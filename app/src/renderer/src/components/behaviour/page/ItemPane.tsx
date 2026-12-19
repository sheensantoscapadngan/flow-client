// The Behaviour page's one pane (design 4.9): the item opened, on the window's right edge, in Side.tsx's sheet (its
// width remembered, Esc closes it). One item at a time: opening another replaces what it shows, and the page under it
// never grows. Everything in it is the record's page already in hand (shared/page.ts), so a click shows at once with
// nothing to fetch. The arrow keys move to the previous or next item. Its actions are the card's own: Test again,
// Show it working, the person's step, and on a review the comment, drop and ask choices of the finding a broken row
// shows.
import { Play } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { parseRef } from '../../../../../shared/codeproof'
import { displayText } from '../../../../../shared/display'
import { rowObservations, rowVideo, stepItem, unseenTag, type Page, type PageFrame, type PageItem, type PageObservation, type PageRow, type PageUnseen } from '../../../../../shared/page'
import type { CardRecord } from '../../../../../shared/record'
import { fileUrl } from '../../../api'
import { Badge, type Tone } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { MediaViewer, type Zoomed } from '../../Media'
import { RetestLink } from '../../record/Retest'
import { ShowItSlot } from '../../record/ShowIt'
import { useProof } from '../../record/Evidence'
import { YourStepPanel } from '../../YourStep'
import { RefChip } from '../Md'
import { BeforeAfter } from '../Parts'
import { Sheet } from '../Side'
import { FrameView } from './Frame'

const RESULT: Record<PageObservation['result'], { word: string; tone: Tone }> = {
  works: { word: 'Works', tone: 'ready' },
  broken: { word: "Doesn't work", tone: 'failed' },
  waits: { word: 'Waits on you', tone: 'needs' },
  skipped: { word: 'Not run', tone: 'neutral' },
  couldnt: { word: "Couldn't run", tone: 'neutral' }
}

const GROUP_LABEL = { working: 'Seen working', broken: "Doesn't work", unseen: 'Never seen running', unchanged: 'Existing behaviour, unchanged' }

const secs = (ms: number) => `${ms < 10_000 ? Number((ms / 1000).toFixed(1)) : Math.round(ms / 1000)} s`

/** Where the arrow keys move the pane: never while the person types, nor on the sheet's resize edge. */
const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.getAttribute('role') === 'separator')

export function ItemPane({ task, page, items, at, record, watch, ended, onMove, onClose, onWidth }: {
  task: string
  page: Page
  items: PageItem[]
  /** The item shown: its key. */
  at: string
  record: CardRecord | null
  /** Opened by "Watch the recording": the recording plays at the top. */
  watch: boolean
  ended: boolean
  onMove: (key: string) => void
  onClose: () => void
  /** Told the pane's width, so the page keeps clear of it. */
  onWidth?: (px: number) => void
}) {
  const item = items.find((x) => x.key === at) ?? null
  const move = useRef(onMove)
  move.current = onMove
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
      const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0
      if (!step) return
      e.preventDefault()
      move.current(stepItem(items, at, step))
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [items, at])
  const i = items.findIndex((x) => x.key === at)
  const group = !item ? '' : item.kind === 'row' ? GROUP_LABEL[item.row.group] : item.kind === 'unseen' ? GROUP_LABEL.unseen : GROUP_LABEL.unchanged
  const title = !item ? '' : item.kind === 'row' ? item.row.title : item.kind === 'unseen' ? item.unseen.title : item.obs.caption
  return (
    <Sheet title={displayText(title)} sub={i >= 0 ? `${group} · ${i + 1} of ${items.length} · ↑↓ to move` : group} onClose={onClose} onWidth={onWidth} testid="item-pane">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3" data-testid="item-pane-body" data-item={at}>
        {item?.kind === 'row' && <RowBody key={at} task={task} page={page} row={item.row} record={record} watch={watch} ended={ended} />}
        {item?.kind === 'unseen' && <UnseenBody key={at} task={task} page={page} u={item.unseen} ended={ended} />}
        {item?.kind === 'unchanged' && <ObservationList task={task} obs={[item.obs]} />}
      </div>
    </Sheet>
  )
}

/** A small heading in the pane. */
function Label({ children }: { children: ReactNode }) {
  return <h4 className="m-0 mt-4 mb-1.5 text-[11px] font-medium text-muted first:mt-0">{children}</h4>
}

function RowBody({ task, page, row, record, watch, ended }: { task: string; page: Page; row: PageRow; record: CardRecord | null; watch: boolean; ended: boolean }) {
  const proof = useProof()
  const obs = rowObservations(page, row)
  const video = rowVideo(page, row)
  const [playing, setPlaying] = useState(watch && Boolean(video))
  const scenarios = [...new Set(obs.filter((o) => o.source === 'test' && o.scenario).map((o) => o.scenario!))]
  const retest = !ended ? proof?.setup.retest ?? null : null
  const decisions = useMemo(() => {
    const items = new Set(row.items)
    const findings = new Set(row.findings)
    return (record?.decisions ?? []).filter((d) => !d.superseded_by && (d.about.some((a) => items.has(a)) || (d.subject && findings.has(d.subject)) || row.decisions.includes(d.id)))
  }, [record, row])
  return (
    <div className="flex flex-col" data-testid="pane-row" data-group={row.group}>
      {row.group === 'broken' && (
        <div className="mb-3 flex flex-col gap-1 text-[13px]" data-testid="pane-saw">
          <div><span className="text-muted">Saw: </span>{displayText(row.seen)}</div>
          {row.expected && <div><span className="text-muted">Expected: </span>{displayText(row.expected)}</div>}
        </div>
      )}
      {row.older && <p className="m-0 mb-2 text-[12px] text-needs" data-testid="pane-older">Ran on older code.</p>}
      <div className="flex flex-wrap items-center gap-2" data-testid="pane-actions">
        {video && !playing && (
          <Button variant="outline" size="sm" onClick={() => setPlaying(true)} data-testid="watch-recording"><Play />Watch the recording</Button>
        )}
        {retest && <RetestLink retest={retest} ids={scenarios} strong={row.group === 'broken'} />}
      </div>
      {playing && video && (
        <video key={video} src={fileUrl(task, video)} controls autoPlay className="mt-3 w-full rounded-md border border-border bg-black" data-testid="pane-video" />
      )}
      {row.findings.length > 0 && proof?.setup.finding && !ended && (
        <>
          <Label>The finding it shows</Label>
          <div className="flex flex-col gap-2">{row.findings.map((k) => <div key={k}>{proof.setup.finding!(k)}</div>)}</div>
        </>
      )}
      <Frames task={task} frames={row.frames} />
      <Label>What was checked</Label>
      <ObservationList task={task} obs={obs} pictures={false} />
      <Detail ids={row.items} page={page} />
      {decisions.length > 0 && (
        <>
          <Label>Decided</Label>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]" data-testid="pane-decisions">
            {decisions.map((d) => <li key={d.id}>{displayText(d.title)}{d.chosen ? <span className="text-muted">: {displayText(d.chosen)}</span> : null}</li>)}
          </ul>
        </>
      )}
    </div>
  )
}

/** Every frame full width with its caption; a click opens them all in the viewer. */
function Frames({ task, frames }: { task: string; frames: PageFrame[] }) {
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  if (!frames.length) return null
  const media = frames.filter((f) => f.src).map((f) => ({ src: fileUrl(task, f.src!), caption: f.caption }))
  return (
    <>
      <Label>What it showed</Label>
      <div className="flex flex-col gap-3" data-testid="pane-frames">
        {frames.map((f, i) => (
          <figure key={i} className="m-0 flex flex-col gap-1" data-testid="pane-frame">
            {f.src ? (
              <button type="button" className="cursor-zoom-in rounded-md p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                onClick={() => setZoom({ src: fileUrl(task, f.src!), caption: f.caption, items: media })} aria-label="Open full size">
                <FrameView task={task} f={f} size="full" />
              </button>
            ) : <FrameView task={task} f={f} size="full" className="rounded-md border border-border" />}
            {f.caption && <figcaption className="text-[12px] text-muted">{displayText(f.caption)}</figcaption>}
          </figure>
        ))}
      </div>
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
    </>
  )
}

/** Each check with its result, what it was to show, what was seen, the input, and how long its step took. */
function ObservationList({ task, obs, pictures = true }: { task: string; obs: PageObservation[]; pictures?: boolean }) {
  return (
    <div className="flex flex-col gap-2" data-testid="pane-cases">
      {obs.map((o) => (
        <div key={o.id} className="rounded-md border border-border px-3 py-2 text-[13px]" data-testid="pane-case" data-result={o.result}>
          <div className="flex items-start gap-2">
            <Badge tone={RESULT[o.result].tone} className="mt-px flex-none">{RESULT[o.result].word}</Badge>
            <span className="min-w-0 flex-1">{displayText(o.caption)}</span>
            {o.source === 'you' && <span className="flex-none text-[11px] text-muted">You saw it</span>}
          </div>
          {o.what && o.what !== o.caption && <div className="mt-1 text-[12px] text-muted">Checked: {displayText(o.what)}</div>}
          {o.input && <div className="mt-0.5 text-[12px] text-muted">With: {displayText(o.input)}</div>}
          {o.step && <div className="mt-0.5 text-[12px] text-muted" data-testid="pane-step">{displayText(o.step.name)}{o.step.ms != null ? ` · ${secs(o.step.ms)}` : ''}</div>}
          {o.older && <div className="mt-0.5 text-[12px] text-needs">Ran on older code</div>}
          {pictures && o.frames.length > 0 && <div className="mt-2"><Frames task={task} frames={o.frames} /></div>}
        </div>
      ))}
    </div>
  )
}

/** Items whose before and after are code, a request or a command, drawn as such: a contract, a route, an output. */
const CODE_KINDS = new Set(['contracts', 'routes', 'outputs', 'schema'])

/** What the change says of the items a row shows: before and after, why, and where in the code. */
function Detail({ ids, page }: { ids: string[]; page: Page }) {
  const shown = ids.map((id) => [id, page.detail[id]] as const).filter(([, d]) => d && (d.title || d.before || d.after))
  if (!shown.length) return null
  return (
    <>
      <Label>What the change says</Label>
      <div className="flex flex-col gap-3" data-testid="pane-detail">
        {shown.map(([id, d]) => (
          <div key={id} className="flex flex-col gap-1.5 text-[13px]">
            {d.title && <div className="font-medium">{displayText(d.title)}</div>}
            {d.before && d.after ? (CODE_KINDS.has(d.kind ?? '')
              ? <BeforeAfter before={d.before} after={d.after} />
              : <BeforeAfter before={displayText(d.before)} after={displayText(d.after)} mono={false} labels={['Before', 'Now']} />)
              : d.after ? <div><span className="text-muted">Now: </span>{displayText(d.after)}</div> : null}
            {d.why && <div className="text-[12px] text-muted">Why: {displayText(d.why)}</div>}
            <Refs refs={d.refs} />
          </div>
        ))}
      </div>
    </>
  )
}

/** Code references that open the code slide-over. */
function Refs({ refs }: { refs: string[] }) {
  const chips = refs.map((r) => parseRef(r)).filter((r): r is NonNullable<typeof r> => r !== null)
  if (!chips.length) return null
  return (
    <div className="flex flex-wrap gap-1" data-testid="pane-refs">
      {chips.map((r, i) => <RefChip key={i} r={{ ...r, github: null }} label={`${r.path.split('/').pop()}:${r.line}`} />)}
    </div>
  )
}

function UnseenBody({ task, page, u, ended }: { task: string; page: Page; u: PageUnseen; ended: boolean }) {
  const proof = useProof()
  const steps = proof?.setup.steps && u.scenario ? proof.setup.steps.steps.filter((st) => st.id === u.scenario) : []
  const retest = !ended ? proof?.setup.retest ?? null : null
  const showable = !ended && proof?.setup.built !== false && u.action === 'show' && u.items[0] && proof?.show
  return (
    <div className="flex flex-col gap-2" data-testid="pane-unseen" data-why={u.why}>
      <div><Badge tone={u.fault ? 'failed' : u.why === 'waits_on_you' ? 'needs' : 'neutral'}>{unseenTag(u)}</Badge></div>
      <p className="m-0 text-[13px] text-muted">{u.fault ? FAULT_WHY : UNSEEN_WHY[u.why]}</p>
      <div className="flex flex-wrap items-center gap-2" data-testid="pane-actions">
        {showable && <ShowItSlot id={u.items[0]} fails={false} show={proof!.show} />}
        {retest && u.scenario && u.why !== 'waits_on_you' && <RetestLink retest={retest} ids={[u.scenario]} />}
      </div>
      {steps.length > 0 && proof?.setup.steps && (
        <YourStepPanel task={task} steps={steps} groups={[]} at={proof.setup.steps.at} onMarked={proof.setup.steps.onMarked}
          onWalk={proof.setup.steps.onWalk} onRerun={proof.setup.steps.onRerun} />
      )}
      <Refs refs={u.refs} />
      <Detail ids={u.items} page={page} />
    </div>
  )
}

/** Why it was never seen running, in a sentence, under its tag. */
const FAULT_WHY = "The description of the change says this doesn't work as it should, and no test has shown it yet."

const UNSEEN_WHY: Record<PageUnseen['why'], string> = {
  read_in_code: 'The change says it, and the code was read, but no test or person saw it happen.',
  not_tested: 'No test went through it, so nobody has seen it happen.',
  waits_on_you: 'A test needs a step only you can do before it can show this.',
  couldnt_run: "A test tried, but couldn't run it.",
  skipped: 'You skipped this test, so nobody has seen it happen.',
  code_not_run: 'This part of the code changed, and no test went through it.'
}
