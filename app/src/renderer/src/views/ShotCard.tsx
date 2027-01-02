// The card in the corner after a screenshot (design.md section 59, main/shotcard.ts): the picture, and asking Flow about
// it is a click anywhere on it. It goes by itself; under the pointer it stays.
import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { dataUrl } from '../attach'
import { flow } from '../api'

export function ShotCard() {
  const [shot, setShot] = useState<{ n: number; src: string; keys: string } | null>(null)
  useEffect(() => {
    let newest = 0
    const take = () => {
      const n = ++newest
      void flow().shotCard.take().then(async (t) => {
        const src = t && (await dataUrl(new Blob([t.png as Uint8Array<ArrayBuffer>], { type: 'image/png' })))
        if (n === newest) setShot(src ? { n, src, keys: t.keys } : null)
      })
    }
    take()
    return flow().shotCard.onTaken(take)
  }, [])
  if (!shot) return null
  return (
    <div className="flex h-full items-center gap-3 bg-bg p-2" data-testid="shot-card">
      <button type="button" onClick={() => flow().shotCard.ask()} data-testid="shot-card-ask"
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
        <img key={shot.n} src={shot.src} alt="Your screenshot" onLoad={() => flow().shotCard.ready()} draggable={false}
          className="h-14 w-20 flex-none rounded-md border border-border bg-surface-2 object-contain" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[13px] font-medium text-text">Ask Flow about this</span>
          <span className="truncate text-[12px] text-muted">{shot.keys ? `Click, or press ${shot.keys}` : 'Click to ask'}</span>
        </span>
      </button>
      <button type="button" aria-label="Dismiss" title="Dismiss" onClick={() => flow().shotCard.hide()} data-testid="shot-card-dismiss"
        className="inline-flex size-6 flex-none cursor-pointer items-center justify-center self-start rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60 [&_svg]:size-3.5"><X /></button>
    </div>
  )
}
