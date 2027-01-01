// The Behaviour page's item, opened (design 4.9): its detail in the card's own column, in place of the page, so the
// browser pane beside the card keeps its room (2026-12-20: a sheet on the right edge left the card a sliver). The card's
// header, Next panel and tabs stay; "Behaviour" at the top, or Esc, goes back to the page as it was. One item at a time:
// the arrow keys move to the previous or next item in the same place. Everything in it is the record's page already in
// hand (shared/page.ts), so a click shows at once with nothing to fetch. A recording of it is the first thing it shows,
// the player ready to play (Media.tsx Recording), then what the test showed. Its actions are the card's own: Test
// again, Replay it (a test with a browser recording, or why it can't be replayed and what to do), Show it working, the
// person's step, "Also check that…" at the bottom of a row's detail, and the choices of the finding a broken row shows
// (a review's comment, drop and ask; a build's own, as Decisions has them). Ask, in its head, opens the item's thread (the card's threads, InlineAsk), quoting
// everything the detail shows of it, so the thread knows what it is about.
import { ArrowLeft, MessageSquare, MessageSquarePlus, PencilLine } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { parseRef } from '../../../../../shared/codeproof'
import { useDisplay } from '../../../names'
import { toEarlier } from '../../../../../shared/earlier-run'
import { framesBeside, itemAsk, itemGroup, itemTitle, pageEntity, picturesOf, RESULT_WORD, rowMedia, rowObservations, checkSays, isSaid, rowSaid, rowSaw, rowSeenOn, rowTests, stepItem, testsOf, partWaits, unseenTag, unseenWhy, type Page, type PageDetail, type PageFrame, type PageItem, type PageObservation, type PageRow, type PageUnseen } from '../../../../../shared/page'
import type { CardRecord, RecDecision } from '../../../../../shared/record'
import { rowChoices } from '../../../../../shared/attention'
import { ChoiceWhy } from '../../record/ChoiceWhy'
import { fileUrl } from '../../../api'
import { Badge, type Tone } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { cn } from '../../../ui/cn'
import { Near } from '../../../ui/near'
import { MediaViewer, Recording, type Zoomed } from '../../Media'
import { RetestLink } from '../../record/Retest'
import { ShowItSlot } from '../../record/ShowIt'
import { AlsoCheck } from '../../record/AlsoCheck'
import { LineReplay, Replays } from '../../Replay'
import { useProof } from '../../record/Evidence'
import { YourStepPanel } from '../../YourStep'
import { PartChanges, useBehaviour, type AskKind } from '../context'
import { BeforeAfter } from '../Parts'
import { typingIn, useEscape } from '../../../ui/escape'
import { useFullView } from '../../../ui/tab-view'
import { scroller } from '../../record/store'
import { EarlierRuns } from './Earlier'
import { FrameView } from './Frame'
import { RunReplay } from './RunReplay'
import { frameGroups, type FrameGroup } from '../../../../../shared/session'
import { isChecklist, stepLine } from '../../../../../shared/checklist'
import { Checklist } from './Checklist'
import { useCodePlaces, type CodePlace } from '../../CodePlaces'

const TONE: Record<PageObservation['result'], Tone> = { works: 'ready', broken: 'failed', waits: 'needs', skipped: 'neutral', couldnt: 'neutral' }

/** Where the arrow keys move the item: never while the person types, nor on a resize edge (the browser pane's). */
const typing = (t: EventTarget | null) => typingIn(t) || (t instanceof HTMLElement && t.getAttribute('role') === 'separator')

/** What reads at a comfortable line length in a column that may be wide; frames and recordings take the column, up to
 * FRAME_MAX, so a wide window does not blow a screenshot up past its own size. */
const READ = 'max-w-[46rem]'
const FRAME_MAX = 'max-w-[960px]'

export function ItemPane({ task, view, page, items, at, record, watch, ended, onMove, onClose }: {
  task: string
  /** The page's view, under which its parts keep how they were left (ui/kept.ts). */
  view: string
  page: Page
  items: PageItem[]
  /** The item shown: its key. */
  at: string
  record: CardRecord | null
  /** Opened by "Watch the recording": the recording at the top plays. */
  watch: boolean
  ended: boolean
  onMove: (key: string) => void
  /** Back to the page. */
  onClose: () => void
}) {
  const { displayText } = useDisplay()
  const item = items.find((x) => x.key === at) ?? null
  const self = useRef<HTMLElement>(null)
  // Esc goes back to the page, after anything opened over the detail (the viewer, the code, a thread); Esc in one of its
  // fields ("Also check that…", a login) only leaves the field.
  useEscape(onClose, true, { fields: 'leave', el: self })
  // The whole tab while it shows (ui/tab-view.tsx): what the card renders above the page belongs to the page.
  useFullView(self)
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
  // Opened, or another item: it reads from its top, right under the tab bar. Scrolled further down (the page it was
  // opened from, the last item), the column goes back up to the tab bar (`.tabs`, ui/card-parts.tsx `TabRow`), or to
  // where this one starts in a column without one.
  useLayoutEffect(() => {
    const el = self.current
    if (!el) return
    const box = scroller(el)
    const off = (box.querySelector('.tabs') ?? el).getBoundingClientRect().top - box.getBoundingClientRect().top
    if (off < 0) box.scrollTop += off
  }, [at])
  const i = items.findIndex((x) => x.key === at)
  const group = item ? itemGroup(item) : ''
  const title = item ? itemTitle(item) : ''
  const c = useBehaviour()
  // Ask, and Change on the person's own change or Raise on a review, for whatever the detail shows: the item's one
  // thread, quoting all of it.
  const ask = (kind: AskKind = 'ask') => item && c.ask(itemAsk(page, item), kind)
  return (
    <section ref={self} aria-label={displayText(title)} className="flex min-w-0 flex-col" data-testid="item-pane">
      {/* In view as the detail scrolls: the way back, what this is and where it is among the items. The item's place for
          a link to it (Card.tsx cursorTo) is its head, so going there shows it from the top. */}
      <header className="sticky top-0 z-10 -mt-4 flex flex-col gap-1 border-b border-border bg-bg pt-4 pb-3" data-entity={pageEntity(at)}>
        <button type="button" onClick={onClose} title="Back to Behavior (Esc)" data-testid="item-back"
          className="inline-flex w-fit cursor-pointer items-center gap-1 rounded-md text-[12px] text-muted underline-offset-2 outline-none transition-colors duration-150 hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
          <ArrowLeft className="size-3" aria-hidden />Behavior
        </button>
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[15px] leading-snug font-medium" data-testid="item-pane-title">{displayText(title)}</h2>
            <div className="text-[12px] text-muted" data-testid="item-pane-sub">{i >= 0 ? `${group} · ${i + 1} of ${items.length} · ↑↓ to move` : group}</div>
          </div>
          {item && (
            <div className="flex flex-none items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => ask()} title="Ask about this" data-testid="pane-ask"><MessageSquare />Ask</Button>
              {c.change && <Button variant="ghost" size="sm" onClick={() => ask('change')} title="Change this" data-testid="pane-change"><PencilLine />Change</Button>}
              {c.kind === 'review' && <Button variant="ghost" size="sm" onClick={() => ask('comment')} title="Raise as finding" data-testid="pane-raise"><MessageSquarePlus />Raise</Button>}
            </div>
          )}
        </div>
        {item && c.changes && <PartChanges q={itemAsk(page, item)} />}
      </header>
      <div className="pt-4" data-testid="item-pane-body" data-item={at} data-entity={pageEntity(at)}>
        {item?.kind === 'row' && <RowBody key={at} task={task} view={view} page={page} row={item.row} record={record} watch={watch} ended={ended} />}
        {item?.kind === 'unseen' && <UnseenBody key={at} task={task} page={page} u={item.unseen} ended={ended} />}
        {item?.kind === 'unchanged' && (
          <div className="flex flex-col gap-3">
            {!ended && testsOf([item.obs]).length > 0 && <div className="flex flex-wrap items-center gap-2" data-testid="pane-actions"><Replays task={task} scenarios={testsOf([item.obs])} label="Replay it" /></div>}
            <ObservationList task={task} obs={[item.obs]} replay={!ended} />
          </div>
        )}
        {/* What the change no longer does: why, and what was last seen of it (its proof stays in the card's record). */}
        {item?.kind === 'gone' && (
          <div className="flex flex-col" data-testid="pane-gone">
            <p className={cn('m-0 mb-3 text-[13px]', READ)} data-testid="pane-gone-why">{displayText(item.gone.why)}</p>
            {rowObservations(page, item.gone).length > 0 && <Label>What was last seen</Label>}
            <ObservationList task={task} obs={rowObservations(page, item.gone)} />
          </div>
        )}
      </div>
    </section>
  )
}

/** A small heading in the detail. */
function Label({ children }: { children: ReactNode }) {
  return <h4 className="m-0 mt-4 mb-1.5 text-[11px] font-medium text-muted first:mt-0">{children}</h4>
}

function RowBody({ task, view, page, row, record, watch, ended }: { task: string; view: string; page: Page; row: PageRow; record: CardRecord | null; watch: boolean; ended: boolean }) {
  const { displayText } = useDisplay()
  const proof = useProof()
  const obs = rowObservations(page, row)
  const media = rowMedia(page, row)
  const said = rowSaid(row)
  const scenarios = rowTests(page, row)
  const tests = proof?.setup.change.s.test?.scenarios
  const nameOf = (id: string | null) => (id && tests?.find((t) => t.id === id)?.name) || ''
  const retest = !ended ? proof?.setup.retest ?? null : null
  // The choices about the row, who made them and why; one the row goes against leads (W1's one place, 0.5.1).
  const choices = useMemo(() => (record ? rowChoices(record, row) : []), [record, row])
  const c = useBehaviour()
  const choice = (d: RecDecision) => ({ text: [d.title, d.chosen].filter(Boolean).join(': ') + (d.why ? `\n\nWhy: ${d.why}` : ''), where: 'Behavior' })
  return (
    <div className="flex flex-col" data-testid="pane-row" data-group={row.group}>
      {row.group === 'broken' && (rowSaw(row) || row.expected) && (
        <div className={cn('mb-3 flex flex-col gap-1 text-[13px]', READ)} data-testid="pane-saw">
          {rowSaw(row) && <div><span className="text-muted">Saw: </span>{displayText(row.seen)}</div>}
          {row.expected && <div><span className="text-muted">Expected: </span>{displayText(row.expected)}</div>}
        </div>
      )}
      {rowSeenOn(row) && <p className="m-0 mb-2 text-[12px] text-needs" data-testid="pane-older">{rowSeenOn(row)}</p>}
      {partWaits(row) && (
        <div className="mb-3 flex flex-col gap-2">
          <p className="m-0 text-[12px] text-needs" data-testid="pane-part-waits">{displayText(partWaits(row)!)}</p>
          <StepOf task={task} scenario={row.waits} />
        </div>
      )}
      {/* Video first: each recording that shows the row, ready to play; the first plays when "Watch the recording"
          opened it. With more than one, each says which test it is. */}
      {media.videos.length > 0 && (
        <div className={cn('mb-3 flex w-full flex-col gap-3', FRAME_MAX)} data-testid="pane-recordings">
          {media.videos.map((v, n) => (
            <figure key={v.src} className="m-0 flex flex-col gap-1">
              <Recording src={fileUrl(task, v.src, v.seen)} play={watch && n === 0} label={nameOf(v.scenario) || displayText(row.title)} testid="pane-video" />
              {/* One recording has the detail's own Replay right under it; of several, each has its test's. */}
              {media.videos.length > 1 && nameOf(v.scenario) && (
                <figcaption className="flex min-w-0 items-start gap-2 text-[12px] text-muted">
                  <span className="min-w-0 flex-1 py-1">{displayText(nameOf(v.scenario))}</span>
                  {!ended && v.scenario && <LineReplay task={task} scenarios={[v.scenario]} inDetail />}
                </figcaption>
              )}
            </figure>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2" data-testid="pane-actions">
        {retest && <RetestLink retest={retest} ids={scenarios} strong={row.group === 'broken'} />}
        {/* Replay it (design.md section 41): the test again, live, to take over at any step, or why it can't be, with
            what to do. Every test says one of them; with more than one, each says which. */}
        {!ended && <Replays task={task} scenarios={scenarios} label="Replay it" testAgainBeside={Boolean(retest)} />}
      </div>
      {/* Its heading only over what shows under it: a finding the card no longer has shows nothing. */}
      {row.findings.length > 0 && proof?.setup.finding && !ended && proof.setup.finding(row.findings, <Label>The finding it shows</Label>)}
      {/* Commands and calls only: each test one line, opening to its terminal or its call (Checklist.tsx); anything
          looked at (a screen, a video) keeps its frames above the checks. */}
      {isChecklist(media.frames, media.videos.length) ? (
        <>
          <Label>What was checked</Label>
          <Checklist task={task} obs={obs} frames={media.frames} names={nameOf} view={view} name={`checklist:${row.key}`} replay={!ended} said={said} />
        </>
      ) : (
        <>
          <Frames task={task} frames={media.frames} replay={!ended} said={said} />
          <ObservationList task={task} obs={obs} pictures={false} said={said} label="What was checked" />
        </>
      )}
      <EarlierOf task={task} scenarios={scenarios} />
      <Detail ids={row.items} page={page} />
      {choices.length > 0 && record && (
        <>
          <Label>Decided</Label>
          <div className="flex flex-col gap-3" data-testid="pane-decisions">
            {choices.map(({ d, against }) => <ChoiceWhy key={d.id} d={d} record={record} against={against} onAsk={() => c.ask(choice(d), 'ask')}
              onChange={c.change ? () => c.ask(choice(d), 'change') : undefined} changes={c.changes && <PartChanges q={choice(d)} />} />)}
          </div>
        </>
      )}
      {/* One more check on the row's test, in the person's words: last, under everything the detail shows of it. */}
      {!ended && proof && scenarios[0] && (
        <div className={cn('mt-4 border-t border-border pt-3', READ)}>
          <AlsoCheck task={task} scenario={scenarios[0]} test={proof.setup.change.s.test} />
        </div>
      )}
    </div>
  )
}

/** What a frame, or a terminal session, says was seen. */
const captionsOf = (g: FrameGroup): string[] => (g.kind === 'run' ? g.run.captions : [g.frame.caption].filter(Boolean))

/** Every frame full width with its caption, unless that was said already (`said`, or a picture above it); a click on a
 * picture opens it, and the rest in order, in the viewer (a pair's Before and After each their own). */
function Frames({ task, frames, replay, said = [] }: { task: string; frames: PageFrame[]; replay?: boolean; said?: string[] }) {
  const { displayText } = useDisplay()
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  const groups = useMemo(() => frameGroups(frames), [frames])
  if (!frames.length) return null
  // Pictures open full size; a recording plays where it is.
  const media = picturesOf(frames).map((f) => ({ src: fileUrl(task, f.src!, f.seen), caption: f.caption }))
  const open = (f: PageFrame) => setZoom({ src: fileUrl(task, f.src!, f.seen), caption: f.caption, items: media })
  return (
    <>
      <Label>What it showed</Label>
      <div className={cn('flex w-full flex-col gap-3', FRAME_MAX)} data-testid="pane-frames">
        {/* The commands one test ran next to each other are one terminal session (shared/session.ts frameGroups), plain
            lines until played; a picture or a call is drawn once near the part in view (ui/near.tsx). */}
        {groups.map((g, n) => (
          <figure key={g.key} className="m-0 flex flex-col gap-1" data-testid="pane-frame">
            {g.kind === 'run' ? <RunReplay task={task} run={g.run} replay={Boolean(replay)} /> : <Near><FrameView task={task} f={g.frame} size="full" onOpen={open} /></Near>}
            {captionsOf(g).filter((c, k) => !isSaid(c, [...said, ...groups.slice(0, n).flatMap(captionsOf), ...captionsOf(g).slice(0, k)])).map((c) => <figcaption key={c} className="text-[12px] text-muted" data-testid="pane-caption">{displayText(c)}</figcaption>)}
          </figure>
        ))}
      </div>
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
    </>
  )
}

/** Each check with its result, what it was to show, what was seen, the input, and how long its step took, each unless
 * it was said above it (`said`); a row's one check that adds nothing to the row is not listed. `label`: its heading. With
 * `pictures`, its recording first (on the first check it shows, when checks share one), then its frames. */
function ObservationList({ task, obs, pictures = true, replay, said = [], label }: { task: string; obs: PageObservation[]; pictures?: boolean; replay?: boolean; said?: string[]; label?: string }) {
  const { displayText } = useDisplay()
  const alone = obs.length === 1
  const shown = obs.map((o) => ({ o, says: checkSays(o, said, alone) }))
    .filter(({ o, says }) => says.saw || says.what || says.seenOn || o.input || stepLine(o) || o.source === 'you' || (pictures && (o.video || o.frames.length > 0)))
  if (!shown.length) return null
  const firstWith = (o: PageObservation) => Boolean(o.video) && obs.find((x) => x.video === o.video) === o
  return (
    <>
      {label && <Label>{label}</Label>}
      <div className={cn('flex flex-col gap-2', READ)} data-testid="pane-cases">
        {shown.map(({ o, says }) => (
          <div key={o.id} className="rounded-md border border-border px-3 py-2 text-[13px]" data-testid="pane-case" data-result={o.result}>
            <div className="flex items-start gap-2">
              <Badge tone={TONE[o.result]} className="mt-px flex-none">{RESULT_WORD[o.result]}</Badge>
              <span className="min-w-0 flex-1">{displayText(says.saw ?? says.what ?? '')}</span>
              {o.source === 'you' && <span className="flex-none text-[11px] text-muted">You saw it</span>}
            </div>
            {says.saw && says.what && <div className="mt-1 text-[12px] text-muted">Checked: {displayText(says.what)}</div>}
            {o.input && <div className="mt-0.5 text-[12px] text-muted">With: {displayText(o.input)}</div>}
            {stepLine(o) && <div className="mt-0.5 text-[12px] text-muted" data-testid="pane-step">{displayText(stepLine(o))}</div>}
            {says.seenOn && <div className="mt-0.5 text-[12px] text-needs" data-testid="obs-older">{says.seenOn}</div>}
            {pictures && firstWith(o) && <Recording src={fileUrl(task, o.video!, o.at)} label={displayText(o.caption)} className={cn('mt-2', FRAME_MAX)} />}
            {pictures && framesBeside(o.frames, o.video ? [o.video] : []).length > 0 && (
              <div className="mt-2"><Frames task={task} frames={framesBeside(o.frames, o.video ? [o.video] : [])} replay={replay} said={[...said, o.caption]} /></div>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

/** Items whose before and after are code, a request or a command, drawn as such: a contract, a route, an output. */
const CODE_KINDS = new Set(['contracts', 'routes', 'outputs', 'schema'])

/** What the change says of the items a row shows: before and after, why, and where in the code (behind its `</>`). */
function Detail({ ids, page }: { ids: string[]; page: Page }) {
  const shown = ids.map((id) => [id, page.detail[id]] as const).filter(([, d]) => d && (d.title || d.before || d.after))
  if (!shown.length) return null
  return (
    <>
      <Label>What the change says</Label>
      <div className="flex flex-col gap-3" data-testid="pane-detail">
        {shown.map(([id, d]) => <DetailItem key={id} d={d} />)}
      </div>
    </>
  )
}

function DetailItem({ d }: { d: PageDetail }) {
  const { displayText } = useDisplay()
  const places = useRefPlaces(d.refs)
  return (
    <div className="flex flex-col gap-1.5 text-[13px]" {...places.row}>
      {(d.title || places.toggle) && (
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1 font-medium">{d.title && displayText(d.title)}</div>
          {places.toggle && <span className="-my-0.5 flex-none">{places.toggle}</span>}
        </div>
      )}
      {d.before && d.after ? (CODE_KINDS.has(d.kind ?? '')
        ? <BeforeAfter before={d.before} after={d.after} />
        : <BeforeAfter before={displayText(d.before)} after={displayText(d.after)} mono={false} labels={['Before', 'Now']} />)
        : d.after ? <div><span className="text-muted">Now: </span>{displayText(d.after)}</div> : null}
      {d.why && <div className="text-[12px] text-muted">Why: {displayText(d.why)}</div>}
      {places.list}
    </div>
  )
}

/** The page's `path:line` references as places in the code, each opening the code beside the pane. */
function useRefPlaces(refs: string[]) {
  const { openRef } = useBehaviour()
  const places = refs.map((r) => parseRef(r)).filter((r): r is NonNullable<typeof r> => r !== null).map((r): CodePlace => {
    const at = { ...r, github: null }
    return { ...at, open: () => openRef(at) }
  })
  return useCodePlaces([{ places }], '')
}

/** What earlier runs of these tests left that their last ones didn't make (Earlier.tsx); each says which test, with more
 * than one of them. */
function EarlierOf({ task, scenarios }: { task: string; scenarios: string[] }) {
  const tests = useProof()?.setup.change.s.test?.scenarios
  const runs = scenarios.flatMap((id) => {
    const t = tests?.find((x) => x.id === id)
    return toEarlier(t?.earlier).map((run) => ({ name: scenarios.length > 1 ? t?.name ?? null : null, run }))
  })
  return <EarlierRuns task={task} runs={runs} />
}

/** Your step for one test, wherever the test is on the page; nothing when it asks for none. */
function StepOf({ task, scenario }: { task: string; scenario: string | null }) {
  const all = useProof()?.setup.steps
  const steps = all && scenario ? all.steps.filter((st) => st.id === scenario) : []
  if (!all || !steps.length) return null
  return <YourStepPanel task={task} steps={steps} at={all.at} onMarked={all.onMarked} onWalk={all.onWalk} onRerun={all.onRerun} />
}

function UnseenBody({ task, page, u, ended }: { task: string; page: Page; u: PageUnseen; ended: boolean }) {
  const proof = useProof()
  const places = useRefPlaces(u.refs)
  const held = rowObservations(page, u)
  const retest = !ended ? proof?.setup.retest ?? null : null
  // Its own test, and the ones behind what held so far; a test that waits on the person says it in their step.
  const tests = [...new Set([...(u.scenario && u.why !== 'waits_on_you' ? [u.scenario] : []), ...testsOf(held)])]
  const showable = !ended && proof?.setup.built !== false && u.action === 'show' && u.items[0] && proof?.show
  return (
    <div className="flex flex-col gap-2" data-testid="pane-unseen" data-why={u.why} {...places.row}>
      <div><Badge tone={u.why === 'waits_on_you' ? 'needs' : 'neutral'}>{unseenTag(u)}</Badge></div>
      <p className={cn('m-0 text-[13px] text-muted', READ)}>{unseenWhy(u)}</p>
      {/* Changed parts Flow has not named yet: each one's place in the code, never its file as a name. */}
      {u.key.startsWith('parts:') && <p className="m-0 text-[13px] text-muted" data-testid="pane-unnamed-parts">Flow names each part once it has read the change. Until then, each one is its place in the code.</p>}
      <div className="flex flex-wrap items-center gap-2" data-testid="pane-actions">
        {showable && <ShowItSlot task={task} id={u.items[0]} fails={false} show={proof!.show} />}
        {retest && u.scenario && u.why !== 'waits_on_you' && <RetestLink retest={retest} ids={[u.scenario]} />}
        {!ended && <Replays task={task} scenarios={tests} label="Replay it" testAgainBeside={Boolean(retest && u.scenario && u.why !== 'waits_on_you')} />}
        {places.toggle}
      </div>
      {places.list}
      <StepOf task={task} scenario={u.scenario} />
      {held.length > 0 && (
        <div data-testid="pane-held">
          <Label>{u.standIn ? `What held with the ${u.standIn} stand-in` : 'What held so far'}</Label>
          <ObservationList task={task} obs={held} replay={!ended} />
        </div>
      )}
      <EarlierOf task={task} scenarios={u.scenario ? [...new Set([u.scenario, ...tests])] : tests} />
      <Detail ids={u.items} page={page} />
    </div>
  )
}
