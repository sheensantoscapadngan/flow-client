// The Behaviour page's one pane (design 4.9): the item opened, on the window's right edge, in Side.tsx's sheet (its
// width remembered, Esc closes it). One item at a time: opening another replaces what it shows, and the page under it
// never grows. Everything in it is the record's page already in hand (shared/page.ts), so a click shows at once with
// nothing to fetch. The arrow keys move to the previous or next item. Its actions are the card's own: Test again,
// Replay it (a test with a browser recording), Show it working, the person's step, "Also check that…" at the bottom
// of a row's pane, and on a review the comment, drop and ask choices of the finding a broken row shows. Ask, in its header, opens the item's thread (the card's threads, InlineAsk), quoting everything the pane shows
// of it, so the thread knows what it is about.
import { MessageSquare, Play } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { parseRef } from '../../../../../shared/codeproof'
import { displayText } from '../../../../../shared/display'
import { itemAsk, itemGroup, itemTitle, pageEntity, RESULT_WORD, rowObservations, rowVideo, seconds, stepItem, UNSEEN_WHY, unseenTag, type Page, type PageFrame, type PageItem, type PageObservation, type PageRow, type PageUnseen } from '../../../../../shared/page'
import type { CardRecord, RecDecision } from '../../../../../shared/record'
import { rowChoices } from '../../../../../shared/attention'
import { ChoiceWhy } from '../../record/ChoiceWhy'
import { fileUrl } from '../../../api'
import { Badge, type Tone } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { MediaViewer, type Zoomed } from '../../Media'
import { RetestLink } from '../../record/Retest'
import { ShowItSlot } from '../../record/ShowIt'
import { AlsoCheck } from '../../record/AlsoCheck'
import { Replay } from '../../Replay'
import { useProof } from '../../record/Evidence'
import { YourStepPanel } from '../../YourStep'
import { useBehaviour } from '../context'
import { RefChip } from '../Md'
import { BeforeAfter } from '../Parts'
import { Sheet } from '../Side'
import { FrameView } from './Frame'

const TONE: Record<PageObservation['result'], Tone> = { works: 'ready', broken: 'failed', waits: 'needs', skipped: 'neutral', couldnt: 'neutral' }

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
  const group = item ? itemGroup(item) : ''
  const title = item ? itemTitle(item) : ''
  const c = useBehaviour()
  // One Ask for whatever the pane shows: the item's thread, quoting all of it.
  const ask = () => {
    if (!item) return
    const q = itemAsk(page, item)
    c.ask({ text: q.text, where: q.where, about: q.about, thread: q.thread }, 'ask')
  }
  return (
    <Sheet title={displayText(title)} sub={i >= 0 ? `${group} · ${i + 1} of ${items.length} · ↑↓ to move` : group} onClose={onClose} onWidth={onWidth} testid="item-pane"
      actions={item && <Button variant="ghost" size="sm" onClick={ask} title="Ask about this" data-testid="pane-ask"><MessageSquare />Ask</Button>}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3" data-testid="item-pane-body" data-item={at} data-entity={pageEntity(at)}>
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
  // The choices about the row, who made them and why; one the row goes against leads (W1's one place, 0.5.1).
  const choices = useMemo(() => (record ? rowChoices(record, row) : []), [record, row])
  const c = useBehaviour()
  const askChoice = (d: RecDecision) => c.ask({ text: [d.title, d.chosen].filter(Boolean).join(': ') + (d.why ? `\n\nWhy: ${d.why}` : ''), where: 'Behaviour' }, 'ask')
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
        {/* Replay it (design.md section 41): the test again in Flow's browser, to take over at any step. Only a test
            with a browser recording offers it; with more than one, each says which. */}
        {!ended && scenarios.map((id) => (
          <Replay key={id} task={task} scenario={id} className="self-auto" label={scenarios.length > 1 ? (name) => `Replay ${short(name)}` : () => 'Replay it'} />
        ))}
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
      {choices.length > 0 && record && (
        <>
          <Label>Decided</Label>
          <div className="flex flex-col gap-3" data-testid="pane-decisions">
            {choices.map(({ d, against }) => <ChoiceWhy key={d.id} d={d} record={record} against={against} onAsk={() => askChoice(d)} />)}
          </div>
        </>
      )}
      {/* One more check on the row's test, in the person's words: last, under everything the pane shows of it. */}
      {!ended && proof && scenarios[0] && (
        <div className="mt-4 border-t border-border pt-3">
          <AlsoCheck task={task} scenario={scenarios[0]} test={proof.setup.change.s.test} />
        </div>
      )}
    </div>
  )
}

/** A test's name cut to fit a button. */
const short = (name: string) => (name.length > 36 ? `${name.slice(0, 35).trimEnd()}…` : name)

/** Every frame full width with its caption; a click opens them all in the viewer. */
function Frames({ task, frames }: { task: string; frames: PageFrame[] }) {
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  if (!frames.length) return null
  // Pictures open full size; a recording plays where it is.
  const picture = (f: PageFrame) => Boolean(f.src) && f.kind !== 'cast'
  const media = frames.filter(picture).map((f) => ({ src: fileUrl(task, f.src!), caption: f.caption }))
  return (
    <>
      <Label>What it showed</Label>
      <div className="flex flex-col gap-3" data-testid="pane-frames">
        {frames.map((f, i) => (
          <figure key={i} className="m-0 flex flex-col gap-1" data-testid="pane-frame">
            {picture(f) ? (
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
            <Badge tone={TONE[o.result]} className="mt-px flex-none">{RESULT_WORD[o.result]}</Badge>
            <span className="min-w-0 flex-1">{displayText(o.caption)}</span>
            {o.source === 'you' && <span className="flex-none text-[11px] text-muted">You saw it</span>}
          </div>
          {o.what && o.what !== o.caption && <div className="mt-1 text-[12px] text-muted">Checked: {displayText(o.what)}</div>}
          {o.input && <div className="mt-0.5 text-[12px] text-muted">With: {displayText(o.input)}</div>}
          {o.step && <div className="mt-0.5 text-[12px] text-muted" data-testid="pane-step">{displayText(o.step.name)}{o.step.ms != null ? ` · ${seconds(o.step.ms)}` : ''}</div>}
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
      <div><Badge tone={u.why === 'waits_on_you' ? 'needs' : 'neutral'}>{unseenTag(u)}</Badge></div>
      <p className="m-0 text-[13px] text-muted">{UNSEEN_WHY[u.why]}</p>
      {/* Changed parts Flow has not named yet: each one's place in the code, never its file as a name. */}
      {u.key.startsWith('parts:') && <p className="m-0 text-[13px] text-muted" data-testid="pane-unnamed-parts">Flow names each part once it has read the change. Until then, here is where each one is in the code.</p>}
      <div className="flex flex-wrap items-center gap-2" data-testid="pane-actions">
        {showable && <ShowItSlot task={task} id={u.items[0]} fails={false} show={proof!.show} />}
        {retest && u.scenario && u.why !== 'waits_on_you' && <RetestLink retest={retest} ids={[u.scenario]} />}
      </div>
      {steps.length > 0 && proof?.setup.steps && (
        <YourStepPanel task={task} steps={steps} at={proof.setup.steps.at} onMarked={proof.setup.steps.onMarked}
          onWalk={proof.setup.steps.onWalk} onRerun={proof.setup.steps.onRerun} />
      )}
      <Refs refs={u.refs} />
      <Detail ids={u.items} page={page} />
    </div>
  )
}
