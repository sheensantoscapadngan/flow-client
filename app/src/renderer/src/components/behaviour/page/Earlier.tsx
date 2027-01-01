// What an earlier run of a test left that its last run didn't make (shared/earlier-run.ts): under all the detail shows of
// the last run, with the day it is from and that it proves nothing of the last result. The recording is ready to play;
// the pictures are small, each opening in the viewer with the rest.
import { useState } from 'react'
import { useDisplay } from '../../../names'
import { earlierTitle, earlierWhy, type EarlierRun } from '../../../../../shared/earlier-run'
import { fileUrl } from '../../../api'
import { MediaViewer, Recording, type Zoomed } from '../../Media'

export function EarlierRuns({ task, runs }: { task: string; runs: { name: string | null; run: EarlierRun }[] }) {
  const { displayText } = useDisplay()
  const [zoom, setZoom] = useState<Zoomed | null>(null)
  if (!runs.length) return null
  return (
    <>
      {runs.map(({ name, run }, i) => {
        const items = run.shots.map((p) => ({ src: fileUrl(task, p, run.at), caption: earlierTitle(run) }))
        return (
          <section key={`${i}:${run.at}`} className="mt-5 flex max-w-[960px] flex-col gap-2 border-t border-border pt-3" data-testid="pane-earlier">
            <div className="max-w-[46rem]">
              <h4 className="m-0 text-[12px] font-medium text-text" data-testid="earlier-title">{earlierTitle(run)}{name ? `: ${displayText(name)}` : ''}</h4>
              <p className="m-0 text-[12px] text-muted" data-testid="earlier-why">{earlierWhy(run)}</p>
            </div>
            {run.video && <Recording src={fileUrl(task, run.video, run.at)} label={earlierTitle(run)} className="max-w-[30rem]" testid="earlier-video" />}
            {items.length > 0 && (
              <div className="flex flex-wrap gap-2" data-testid="earlier-shots">
                {items.map((m, n) => (
                  <button key={m.src} type="button" onClick={() => setZoom({ ...m, items })} aria-label={`Open picture ${n + 1} of ${items.length} of the earlier run`}
                    className="h-20 w-32 flex-none cursor-zoom-in overflow-hidden rounded-md border border-border bg-surface-2 p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/60">
                    <img src={m.src} alt="" loading="lazy" className="size-full object-cover object-top" />
                  </button>
                ))}
              </div>
            )}
          </section>
        )
      })}
      {zoom && <MediaViewer zoom={zoom} onClose={() => setZoom(null)} />}
    </>
  )
}
