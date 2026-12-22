// The one media viewer (QA 2026-12-13: full size took a menu and a second click). One click on any
// screenshot or recording opens it large over the window. A recording plays there, with its controls. ←/→ move
// through the media it came with (a test's screenshots and video), and Esc or a click outside closes it. In a list, a
// recording is a poster with a play mark (VideoTile); where it is the proof of what is open (a behaviour's detail, a
// test's details), it is the player itself, first, never behind a click (Recording, the one rule for that).
import { ChevronLeft, ChevronRight, Play, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { posterOf } from '../../../shared/page'
import { cn } from '../ui/cn'
import { isFlat } from '../ui/shot'

/** A recording, whether or not the caller said so: some callers pass only its address (a .webm from the test pass). */
export function isVideo(m: Media): boolean {
  return Boolean(m.video) || /\.(webm|mp4|mov|m4v)([?#]|$)/i.test(m.src)
}

export interface Media {
  src: string
  video?: boolean
  caption?: string
}

/** What the viewer opens on, and the media around it that ←/→ move through (the item's own; just it when none). */
export type Zoomed = Media & { items?: Media[] }

/** The media to page through, and where the opened one is among them. */
function pagesOf(z: Zoomed): { items: Media[]; at: number } {
  const items = z.items?.length ? z.items : [z]
  const at = items.findIndex((m) => m.src === z.src)
  return at < 0 ? { items: [z, ...items], at: 0 } : { items, at }
}

/**
 * A screenshot or recording over the whole window. On the body, so a slide-over (a behaviour's history) can open one,
 * and Esc closes it before the slide-over.
 */
export function MediaViewer({ zoom, onClose }: { zoom: Zoomed; onClose: () => void }) {
  const { items, at: first } = pagesOf(zoom)
  const [at, setAt] = useState(first)
  const close = useRef(onClose)
  close.current = onClose
  const n = items.length
  const go = (d: number) => setAt((i) => (i + d + n) % n)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current()
      else if (e.key === 'ArrowLeft' && n > 1) setAt((i) => (i - 1 + n) % n)
      else if (e.key === 'ArrowRight' && n > 1) setAt((i) => (i + 1) % n)
      else return
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [n])
  const m = items[at]
  const stop = (e: React.MouseEvent) => e.stopPropagation()
  const nav = 'absolute top-1/2 flex size-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-surface-raised/90 text-text shadow-[var(--shadow-raised)] outline-none hover:bg-surface-raised focus-visible:ring-2 focus-visible:ring-ring/60'
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-black/80 p-10" onClick={onClose}
      role="dialog" aria-modal="true" aria-label={m.caption || (isVideo(m) ? 'Recording' : 'Screenshot')} data-testid="media-viewer" data-at={at}>
      {isVideo(m)
        ? <video key={m.src} className="max-h-[calc(100%-2rem)] max-w-full rounded-[10px] bg-black" src={m.src} controls autoPlay onClick={stop} data-testid="viewer-video" />
        : <img key={m.src} className="max-h-[calc(100%-2rem)] max-w-full rounded-[10px]" src={m.src} alt={m.caption ?? ''} onClick={stop} data-testid="viewer-image" />}
      {(m.caption || n > 1) && (
        <div className="max-w-full truncate text-[12px] text-white/80" onClick={stop} data-testid="viewer-caption">
          {m.caption}{n > 1 && <span className="tabular-nums text-white/60">{m.caption ? ' · ' : ''}{at + 1} of {n}</span>}
        </div>
      )}
      {n > 1 && (
        <>
          <button type="button" className={cn(nav, 'left-4')} onClick={(e) => (stop(e), go(-1))} aria-label="Previous" data-testid="viewer-prev"><ChevronLeft className="size-4" aria-hidden /></button>
          <button type="button" className={cn(nav, 'right-4')} onClick={(e) => (stop(e), go(1))} aria-label="Next" data-testid="viewer-next"><ChevronRight className="size-4" aria-hidden /></button>
        </>
      )}
      <button type="button" className={cn(nav, 'top-6 right-4 translate-y-0')} onClick={(e) => (stop(e), onClose())} aria-label="Close" data-testid="viewer-close"><X className="size-4" aria-hidden /></button>
    </div>,
    document.body
  )
}

/**
 * A screenshot shown on its own (a finding's, a drafted comment's, one being attached): a click, Enter or Space opens
 * it full size in the viewer. `testid` stays on the picture.
 */
export function OpenableImage({ src, alt, className, testid, label = 'Open the screenshot' }: { src: string; alt: string; className?: string; testid?: string; label?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={(e) => (e.stopPropagation(), setOpen(true))} aria-label={label} title={label}
        className="w-fit max-w-full flex-none cursor-zoom-in self-start rounded-md p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
        <img src={src} alt={alt} className={className} data-testid={testid} />
      </button>
      {/* The viewer is on the body, but its clicks still reach this page's handlers through React: they stop here. */}
      {open && <span className="contents" onClick={(e) => e.stopPropagation()}><MediaViewer zoom={{ src, caption: alt }} onClose={() => setOpen(false)} /></span>}
    </>
  )
}

/**
 * A recording where it is the proof of what is open, ready to play: the player, with its poster (flow writes `<ID>.jpg`
 * beside it, bin/flow video_poster) or its first frame, the first thing its detail shows. Every place that shows a
 * recording this way uses this, so none puts it behind a click. It never plays by itself, unless the person asked to
 * watch it (`play`: "Watch the recording" opened the detail). Page weight: its box keeps a video's shape from the start,
 * so nothing below moves when it loads, and the player is made only once the box is on screen, reading the file's
 * length and first frame (preload metadata) until it plays; a page of recordings reads only those scrolled to.
 */
export function Recording({ src, play = false, label, className, testid = 'recording' }: {
  src: string
  play?: boolean
  /** What it is a recording of (a test's name), for a screen reader. */
  label?: string
  className?: string
  testid?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(play)
  useEffect(() => {
    const el = box.current
    if (shown || !el) return
    if (typeof IntersectionObserver === 'undefined') return void setShown(true)
    const seen = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setShown(true))
    seen.observe(el)
    return () => seen.disconnect()
  }, [shown])
  return (
    <div ref={box} className={cn('relative aspect-video w-full flex-none overflow-hidden rounded-md border border-border bg-black', className)}
      data-testid={testid} data-shown={shown}>
      {shown && (
        <video key={src} src={src} poster={posterOf(src)} preload="metadata" controls playsInline autoPlay={play}
          aria-label={label ? `Recording: ${label}` : 'Recording'} className="absolute inset-0 size-full object-contain" data-testid={`${testid}-video`} />
      )}
    </div>
  )
}

/**
 * A recording in a list, beside a line (a behaviour's history, what was followed): its poster (flow writes `<ID>.jpg`
 * beside it, bin/flow video_poster) or else its first frame, small, with a play mark and its length; a frame that is
 * one colour is not shown. A click opens the viewer, which plays it.
 */
export function VideoTile({ src, onOpen }: { src: string; onOpen: () => void }) {
  const [poster, setPoster] = useState(false)
  const [first, setFirst] = useState(false)
  const [length, setLength] = useState<number | null>(null)
  const frame = poster || first
  return (
    <button type="button" onClick={onOpen} data-testid="evidence-video" data-frame={frame} aria-label="Play the recording"
      className="relative flex h-14 w-24 flex-none cursor-pointer items-center justify-center overflow-hidden rounded-md border border-border bg-surface-2 p-0 text-muted hover:text-text">
      <img src={posterOf(src)} alt="" crossOrigin="anonymous" aria-hidden data-testid="video-poster"
        className={cn('absolute inset-0 size-full object-cover', !poster && 'invisible')}
        onLoad={(e) => setPoster(!isFlat(e.currentTarget))} onError={() => setPoster(false)} />
      <video src={`${src}#t=0.1`} preload="metadata" muted playsInline tabIndex={-1} aria-hidden crossOrigin="anonymous"
        className={cn('absolute inset-0 size-full object-cover', (poster || !first) && 'invisible')}
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setLength(e.currentTarget.duration)}
        onLoadedData={(e) => setFirst(!isFlat(e.currentTarget))} onError={() => setFirst(false)} />
      <span className={cn('relative flex items-center gap-1 text-[11px] font-medium', frame && 'rounded-full bg-[var(--overlay)] px-1.5 py-0.5 text-white')}>
        <Play className="size-3.5" aria-hidden />{length !== null && `${Math.floor(length / 60)}:${String(Math.round(length % 60)).padStart(2, '0')}`}
      </span>
    </button>
  )
}
