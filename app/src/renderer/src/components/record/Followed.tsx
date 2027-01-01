// Whether a decision is followed (design.md section 19): judged from what was seen running, not from reading the code.
// Each decision row carries one status chip beside its answer ("Followed", "Not followed", "Out of date", "Not seen
// yet"), a quiet line on why, and "What you'd see": the things you would observe if it is followed, each with its own
// status and the evidence that shows it (a test's screenshot or video, what you saw, CI), one click from the media.
// A decision backed only by a code check is "Not seen yet". One not followed is a Needs-you item on the card.
import { Check, CircleDashed, CircleX, Clock, FlaskConical, ShieldCheck, UserRound, Workflow, FileCheck } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { KIND_LABEL, type EvidenceKind, type FollowedState, type FollowedView, type RecEvidence, type Seen, type SeenLine } from '../../../../shared/record'
import { followedWhy } from '../../../../shared/decided'
import { useDisplay } from '../../names'
import { fileUrl, flow } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Shot } from '../../ui/shot'
import { MediaViewer as Zoom, VideoTile, type Zoomed } from '../Media'

const STATE: Record<FollowedState, { icon: ReactNode; label: string; className: string; title: string }> = {
  followed: { icon: <Check aria-hidden />, label: 'Followed', className: 'text-muted [&_svg]:text-ready', title: 'What you’d see was seen on the current code' },
  not_followed: { icon: <CircleX aria-hidden />, label: 'Not followed', className: 'bg-failed-soft text-failed', title: 'A test saw something else' },
  stale: { icon: <Clock aria-hidden />, label: 'Out of date', className: 'bg-needs-soft text-needs', title: 'The code changed after it was seen' },
  unseen: { icon: <CircleDashed aria-hidden />, label: 'Not seen yet', className: 'text-muted [&_svg]:text-faint', title: 'Nothing has shown it running yet' }
}

const SEEN_ICON: Record<Seen, ReactNode> = {
  seen: <Check className="text-ready" aria-hidden />,
  not_seen: <CircleX className="text-failed" aria-hidden />,
  stale: <Clock className="text-needs" aria-hidden />,
  unseen: <CircleDashed className="text-faint" aria-hidden />
}
const SEEN_WORD: Record<Seen, string> = { seen: 'Seen', not_seen: 'Seen not to hold', stale: 'Seen before the code changed', unseen: 'Not seen yet' }

const KIND_ICON: Record<EvidenceKind, ReactNode> = {
  scenario: <FlaskConical aria-hidden />, codex: <ShieldCheck aria-hidden />, contract: <FileCheck aria-hidden />, observation: <UserRound aria-hidden />, ci: <Workflow aria-hidden />
}

/** The decision's one status, beside its answer: the same chip as a behaviour's proven or not. */
export function FollowedChip({ f, className }: { f: Pick<FollowedView, 'state'>; className?: string }) {
  const s = STATE[f.state]
  return (
    <span title={s.title} data-testid="decision-followed" data-state={f.state}
      className={cn('inline-flex h-5 flex-none items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium [&_svg]:size-3', s.className, className)}>
      {s.icon}{s.label}
    </span>
  )
}

/**
 * A piece of evidence as the media that shows it: a screenshot or video, else a chip that opens it on Behaviour. With
 * `result`, the chip too, saying how it came out ("fails"): a Needs-you item names the test that saw it.
 */
function Shown({ task, e, onZoom, onBehaviour, result }: { task: string; e: RecEvidence; onZoom: (z: Zoomed) => void; onBehaviour?: (id: string) => void; result?: boolean }) {
  const { plainText } = useDisplay()
  const shot = e.media.find((m) => m.kind === 'image')
  const video = e.media.find((m) => m.kind === 'video')
  const name = e.kind === 'observation' ? 'What you saw' : plainText(e.title)
  const code = e.kind === 'codex' || e.kind === 'contract'
  if (result && (shot || video) && !code)
    return <><Shown task={task} e={{ ...e, media: [] }} onZoom={onZoom} onBehaviour={onBehaviour} result /><Shown task={task} e={e} onZoom={onZoom} /></>
  if (shot && !code) {
    const src = fileUrl(e.card?.task ?? task, shot.path, e.at)
    return (
      <span className="inline-flex flex-none" title={`${KIND_LABEL[e.kind]}: ${name}`} data-testid="expect-shot">
        <Shot src={src} alt={name} onOpen={() => onZoom({ src, video: false })} className="block h-10 w-auto max-w-[96px] object-cover" />
      </span>
    )
  }
  if (video && !code) {
    const src = fileUrl(e.card?.task ?? task, video.path, e.at)
    return <span className="inline-flex flex-none" title={`${KIND_LABEL[e.kind]}: ${name}`}><VideoTile src={src} onOpen={() => onZoom({ src, video: true })} /></span>
  }
  // Opens it on Behaviour, in the row of the behaviour it proves; a CI check that proves none, at its page.
  const to = e.proves[0]
  const page = !to && e.url && /^https:\/\/github\.com\//.test(e.url) ? e.url : null
  const open = to && onBehaviour ? () => onBehaviour(to) : page ? () => void flow().openGithub(page) : null
  return (
    <button type="button" onClick={open ?? undefined} disabled={!open} data-testid="expect-ref" data-kind={e.kind}
      title={code ? `${KIND_LABEL[e.kind]}: it read the code, it did not see it running` : `${KIND_LABEL[e.kind]}: ${name}`}
      className={cn('inline-flex h-5 max-w-[260px] flex-none cursor-pointer items-center gap-1 rounded-full bg-surface-2 px-2 text-[11px] font-medium text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default [&_svg]:size-3 [&_svg]:flex-none',
        e.fresh && e.result === 'fails' && 'text-failed')}>
      {KIND_ICON[e.kind]}<span className="truncate">{code ? 'Code check' : name}</span>
      {result && e.fresh && e.kind !== 'observation' && <span className="flex-none">· {e.result === 'fails' ? 'fails' : e.result === 'holds' ? 'holds' : 'not confirmed'}</span>}
    </button>
  )
}

function Line({ task, x, onZoom, onBehaviour }: { task: string; x: SeenLine; onZoom: (z: Zoomed) => void; onBehaviour?: (id: string) => void }) {
  const { displayText } = useDisplay()
  return (
    <li className="flex min-w-0 items-start gap-2" data-testid="expect" data-seen={x.seen}>
      <span className="mt-0.5 flex size-3.5 flex-none items-center justify-center [&_svg]:size-3.5" role="img" aria-label={SEEN_WORD[x.seen]} title={SEEN_WORD[x.seen]}>{SEEN_ICON[x.seen]}</span>
      <span className="min-w-0 flex-1 text-[13px]">
        {displayText(x.what)}
        {x.codeOnly && <span className="block text-[12px] text-muted">Only checked in the code</span>}
      </span>
      {x.shownBy.length > 0 && (
        <span className="flex max-w-[50%] flex-none flex-wrap items-center justify-end gap-1.5">
          {x.shownBy.slice(0, 3).map((e) => <Shown key={e.id} task={task} e={e} onZoom={onZoom} onBehaviour={onBehaviour} />)}
        </span>
      )}
    </li>
  )
}

/** Show it, on a decision not seen yet or out of date: runs the tests that would show it (Prove it's path). */
export function ShowIt({ f, onShow, showing, className }: { f: Pick<FollowedView, 'state'>; onShow?: (() => unknown) | null; showing?: boolean; className?: string }) {
  if (!(f.state === 'unseen' || f.state === 'stale') || !onShow) return null
  return (
    <Button variant="outline" size="sm" className={cn('-my-0.5 flex-none', className)} loading={showing} disabled={showing} onClick={() => void onShow()}
      title="Run the tests that would show it" data-testid="decision-show">{showing ? 'Showing it…' : 'Show it'}</Button>
  )
}

/** Whether FollowedDetail has anything to say beyond the chip and Show it: a why that adds to it, or What you'd see. */
export const followedSays = (f: FollowedView) => Boolean(followedWhy(f) || f.instead || f.expect.length)

/**
 * Under the decision: why it stands so, in a quiet line, then What you'd see. Show it, on one not seen yet or out of
 * date, runs the tests that would show it (Prove it's path).
 */
export function FollowedDetail({ task, f, onBehaviour, onShow, showing }: {
  task: string
  f: FollowedView
  onBehaviour?: (id: string) => void
  onShow?: (() => unknown) | null
  showing?: boolean
}) {
  const { displayText } = useDisplay()
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  const why = followedWhy(f)
  return (
    <div className="flex flex-col gap-1.5" data-testid="decision-followed-detail">
      <div className="flex min-w-0 items-start gap-2">
        <p className="m-0 min-w-0 flex-1 text-[12px] text-muted" data-testid="decision-followed-why">{why}</p>
        <ShowIt f={f} onShow={onShow} showing={showing} />
      </div>
      {f.instead && <p className="m-0 text-[12px] text-failed" data-testid="decision-instead">Seen instead: {displayText(f.instead)}</p>}
      {f.expect.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-md bg-surface-2/60 px-2.5 py-2" data-testid="decision-expect">
          <div className="text-[11px] font-medium text-muted">What you’d see</div>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {f.expect.map((x) => <Line key={x.id} task={task} x={x} onZoom={setZoom} onBehaviour={onBehaviour} />)}
          </ul>
        </div>
      )}
      {zoom && <Zoom zoom={zoom} onClose={() => setZoom(null)} />}
    </div>
  )
}

/**
 * A decision not followed, as a Needs-you item: what you'd see and the evidence that saw something else, then Ask
 * (over the page), Fix the code (Fix it's path, told what to make true) and Change the decision (a superseding one,
 * drafted by Record a decision).
 */
export function NotFollowed({ task, f, onAsk, onFix, onChange, onBehaviour }: {
  task: string
  f: FollowedView
  onAsk: () => void
  onFix: () => Promise<unknown>
  onChange: () => void
  onBehaviour?: (id: string) => void
}) {
  const { displayText } = useDisplay()
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  const [fixing, setFixing] = useState(false)
  const failed = f.failed
  return (
    <div className="flex flex-col gap-3" data-testid="not-followed">
      {failed && (
        <div className="flex min-w-0 items-start gap-3">
          <div className="min-w-0 flex-1 text-[12px]">
            <div className="text-muted">You’d see</div>
            <div className="text-[13px]">{displayText(failed.what)}</div>
            {f.instead && <div className="mt-1 text-failed" data-testid="decision-instead">Seen instead: {displayText(f.instead)}</div>}
          </div>
          {failed.shownBy.length > 0 && (
            <span className="flex max-w-[50%] flex-none flex-wrap items-center justify-end gap-1.5">
              {failed.shownBy.slice(0, 2).map((e) => <Shown key={e.id} task={task} e={e} onZoom={setZoom} onBehaviour={onBehaviour} result />)}
            </span>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="default" size="sm" loading={fixing} disabled={fixing} data-testid="not-followed-fix"
          onClick={() => (setFixing(true), void onFix().finally(() => setFixing(false)))}>Fix the code</Button>
        <Button variant="outline" size="sm" onClick={onChange} data-testid="not-followed-change">Change the decision</Button>
        <Button variant="ghost" size="sm" onClick={onAsk} data-testid="not-followed-ask">Ask</Button>
      </div>
      {zoom && <Zoom zoom={zoom} onClose={() => setZoom(null)} />}
    </div>
  )
}

/** What Fix the code tells Claude: the decision, what you'd see, and what the test saw instead. */
export function fixMessage(chosen: string, f: FollowedView, plainText: (t: string) => string): string {
  const bare = (t: string) => plainText(t).replace(/[.\s]+$/, '')
  const lines = [`Make the code follow this decision: ${bare(chosen)}.`]
  if (f.failed) lines.push(`If it's followed, you'd see: ${bare(f.failed.what)}.`)
  if (f.instead) lines.push(`The test saw instead: ${bare(f.instead)}.`)
  lines.push('Change the code, not the decision, then run the test that showed it.')
  return lines.join(' ')
}

/**
 * Once Decisions shows a decision's row (it may be opening): scrolls to it and marks it a moment, then sends it an
 * event if asked: `flow-ask` (Ask about this, over the page) or `flow-change` (Change the decision).
 */
export function actOnRow(id: string, event?: 'flow-ask' | 'flow-change', tries = 30) {
  const row = document.querySelector<HTMLElement>(`[data-testid="decisions-view"] [data-entity="${CSS.escape(id)}"]`)
  if (!row) return void (tries > 0 && requestAnimationFrame(() => actOnRow(id, event, tries - 1)))
  row.scrollIntoView({ block: 'center' })
  row.focus({ preventScroll: true })
  row.dataset.focused = 'true'
  setTimeout(() => delete row.dataset.focused, 1600)
  // A moment later: a view that has just opened listens for it once it has painted.
  if (event) setTimeout(() => row.isConnected && row.dispatchEvent(new CustomEvent(event, { bubbles: true })), 60)
}
