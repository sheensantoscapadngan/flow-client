// A behaviour's history across cards (design.md section 19, docs/shapes-record.md "Behaviours across cards"): each
// card's version of it, oldest first, with how it came from the one before ("Changed by ‘Export members as CSV’"), its
// before → after, the decisions about it (one a later card replaced says so) and what proves it. On the Record page
// it opens under a hit; on a card, the "Changes an earlier behaviour" chip opens it in a slide-over.
import { ArrowDown, GitPullRequest, History as HistoryIcon } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  evidenceLine,
  historyAnswers,
  mediaSource,
  RELATION_WORD,
  toHistory,
  type CardLink,
  type HistoryStep,
  type LineageLink,
  type Relation
} from '../../../../shared/record'
import { displayText } from '../../../../shared/display'
import { couldnt } from '../../../../shared/errors'
import { fileUrl, flow } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Banner, Skeleton } from '../../ui/feedback'
import { Sheet } from '../behaviour/Side'
import { MediaViewer as Zoom, VideoTile, type Zoomed } from '../Media'

/** GET /api/record/behaviour for one behaviour (`<card>/<id>`): its steps, or why they could not be read. */
export function useHistory(repo: string | null, uid: string) {
  const [state, setState] = useState<{ steps: HistoryStep[] | null; error: string | null }>({ steps: null, error: null })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let live = true
    setState({ steps: null, error: null })
    void flow().recordBehaviour(repo, uid).then((r) => {
      if (!live) return
      setState(r.ok ? { steps: toHistory(r.value), error: null } : { steps: null, error: couldnt('read this behaviour’s history', r.error) })
    })
    return () => {
      live = false
    }
  }, [repo, uid, tick])
  return { ...state, retry: () => setTick((t) => t + 1) }
}

/** The history, or a skeleton while it loads; `fallback` stands in when it cannot be read (an older Flow). */
export function HistoryFor({ repo, uid, fallback }: { repo: string | null; uid: string; fallback?: ReactNode }) {
  const { steps, error, retry } = useHistory(repo, uid)
  if (error)
    return fallback ?? <Banner testid="history-error" action={<Button variant="outline" size="sm" onClick={retry}>Retry</Button>}>{error}</Banner>
  if (!steps) return <div className="flex flex-col gap-2 px-4 py-3" data-testid="history-loading"><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
  return <History steps={steps} current={uid} />
}

/** Where a piece of evidence's file loads from: the record's store once its card is finished, its folder while live. */
export function mediaUrl(card: CardLink | null, path: string): string | null {
  const at = mediaSource(card, path)
  if (!at) return null
  if ('task' in at) return fileUrl(at.task, path)
  return `flow-file://record/${encodeURIComponent(at.store.card)}/${path.split('/').map(encodeURIComponent).join('/')}?${new URLSearchParams({ repo: at.store.repo })}`
}

const day = (at: string | null) => (at ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null)

export function History({ steps, current }: { steps: HistoryStep[]; current: string }) {
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  return (
    <>
      <ol className="m-0 flex list-none flex-col p-0" data-testid="behaviour-history">
        {steps.map((s, i) => (
          <li key={s.uid} className="flex flex-col">
            {i > 0 && s.relation && <Link relation={s.relation} card={s.card.title} why={s.why} />}
            <Step s={s} current={s.uid === current} onZoom={setZoom} />
          </li>
        ))}
      </ol>
      {zoom && <Zoom zoom={zoom} onClose={() => setZoom(null)} />}
    </>
  )
}

/** Between two steps: how the later card took the behaviour on, and why. */
function Link({ relation, card, why }: { relation: Relation; card: string; why: string }) {
  return (
    <div className="flex min-w-0 items-start gap-2 py-2 pl-4 text-[12px] text-muted" data-testid="history-link" data-relation={relation}>
      <ArrowDown className="mt-px size-3.5 flex-none" aria-hidden />
      <span className="min-w-0">
        <span className="font-medium text-text">{RELATION_WORD[relation]} ‘{card}’</span>
        {why && <> · {displayText(why)}</>}
      </span>
    </div>
  )
}

function Step({ s, current, onZoom }: { s: HistoryStep; current: boolean; onZoom: (z: Zoomed) => void }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-2 rounded-[10px] border border-border px-4 py-3', current ? 'bg-surface-2' : 'bg-surface')}
      data-testid="history-step" data-current={current}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted">
        <span className="min-w-0 truncate font-medium text-text">{s.card.title}</span>
        {s.card.pr && (
          <button type="button" onClick={() => void flow().openGithub(s.card.pr!.url)} data-testid="history-pr"
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium tabular-nums text-muted hover:text-text [&_svg]:size-3">
            <GitPullRequest aria-hidden />#{s.card.pr.number}
          </button>
        )}
        {s.at && <span title={new Date(s.at).toLocaleString()}>· {day(s.at)}</span>}
        {!s.card.finished && <span>· in progress</span>}
      </div>
      <div className="text-[13px] font-medium" data-testid="history-statement">{displayText(s.statement)}</div>
      {(s.before || s.after) && (
        <div className="grid grid-cols-[auto_1fr] gap-x-3 text-[12px]" data-testid="history-change">
          {s.before && <><span className="text-muted">Before</span><span className="text-muted">{displayText(s.before)}</span></>}
          {s.after && <><span className="text-muted">After</span><span>{displayText(s.after)}</span></>}
        </div>
      )}
      {s.decisions.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t border-border pt-2">
          {historyAnswers(s.decisions).map((q) => (
            <div key={q.lines[0].uid} className="text-[12px]" data-testid="history-decision" data-replaced={q.lines.every((l) => l.replaced)}>
              <div className="text-muted">{q.question}</div>
              {q.lines.map((l) => (
                <div key={l.uid} className={l.replaced ? 'text-muted' : 'text-text'} data-testid="history-answer" data-label={l.label ?? 'open'}>
                  {l.label && <span className="text-muted">{l.label}: </span>}{l.text}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      {s.evidence.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t border-border pt-2">
          {s.evidence.map((e) => {
            // As a Behaviour row's proof shows them: the video's first frame, played on a click, then up to three screenshots.
            const video = e.media.find((m) => m.kind === 'video')
            const videoSrc = video ? mediaUrl(s.card, video.path) : null
            const shots = e.media.filter((m) => m.kind === 'image').map((m) => mediaUrl(s.card, m.path)).filter((x): x is string => x !== null).slice(0, 3)
            return (
              <div key={e.uid} className="flex min-w-0 flex-col gap-1.5 text-[12px]" data-testid="history-evidence">
                <span className="min-w-0"><span className="text-text">{displayText(e.title)}</span><span className="text-muted"> · {evidenceLine(e)}</span></span>
                {(videoSrc || shots.length > 0) && (
                  <div className="flex flex-wrap gap-2" data-testid="history-media">
                    {videoSrc && <VideoTile small src={videoSrc} onOpen={() => onZoom({ src: videoSrc, video: true })} />}
                    {shots.map((src) => (
                      <button key={src} type="button" onClick={() => onZoom({ src, video: false })} aria-label="Show the screenshot"
                        className="cursor-zoom-in overflow-hidden rounded-md border border-border p-0">
                        <img src={src} alt="" loading="lazy" className="block h-14 w-auto max-w-[140px] object-cover" data-testid="history-shot" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

const CHIP_WORD: Record<Relation, string> = {
  continues: 'Continues an earlier behaviour',
  changes: 'Changes an earlier behaviour',
  replaces: 'Replaces an earlier behaviour'
}

/** On a card's behaviour row: it carries on, changes or replaces one from an earlier card; opens the history. */
/** `short`: the word a behaviour row shows, "History", with the relation as its accessible name and tooltip. */
export function LineageChip({ uid, lineage, short }: { uid: string; lineage: LineageLink[]; short?: string }) {
  const [open, setOpen] = useState(false)
  const first = lineage.find((l) => l.relation !== 'continues') ?? lineage[0]
  if (!first) return null
  return (
    <>
      <button type="button" onClick={(e) => (e.stopPropagation(), setOpen(true))} data-testid="lineage-chip" data-relation={first.relation}
        title={first.why ? displayText(first.why) : short ? CHIP_WORD[first.relation] : undefined}
        aria-label={short ? CHIP_WORD[first.relation] : undefined}
        className="inline-flex h-5 max-w-[220px] flex-none cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3 [&_svg]:flex-none">
        <HistoryIcon aria-hidden />
        <span className="truncate">{short ?? CHIP_WORD[first.relation]}</span>
      </button>
      {open && <HistorySheet repo={null} uid={uid} onClose={() => setOpen(false)} />}
    </>
  )
}

/** A behaviour's history in a slide-over: from a card's chip, or a row on the Record page. */
export function HistorySheet({ repo, uid, onClose }: { repo: string | null; uid: string; onClose: () => void }) {
  return createPortal(
    <Sheet title="Its history" sub="This behaviour on each change, oldest first" onClose={onClose} testid="history-sheet" dismiss wide>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4"><HistoryFor repo={repo} uid={uid} /></div>
    </Sheet>,
    document.body
  )
}
