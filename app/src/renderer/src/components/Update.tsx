// Flow updating itself (design.md section 35): where the update stands, for the restart bar (App.tsx) and Settings'
// About Flow row. The main process does the work (main/autoupdate.ts); this only shows it and passes on the clicks.
import { useEffect, useState } from 'react'
import { canCheck, updateWords, type UpdateView } from '../../../shared/update'
import { flow } from '../api'
import { Button } from '../ui/button'
import { PANEL, Section } from './MachinePage'

/** The update's state, kept current as the main process reports it; null until it has answered. */
export function useUpdate(): UpdateView | null {
  const [view, setView] = useState<UpdateView | null>(null)
  useEffect(() => {
    let alive = true
    flow().update.state().then((v) => alive && setView(v), () => {})
    const stop = flow().update.on(setView)
    return () => {
      alive = false
      stop()
    }
  }, [])
  return view
}

/** Settings' About Flow: the version this app runs and where its update stands, with Check now or Restart. */
export function AboutFlow() {
  const view = useUpdate()
  if (!view) return null
  return (
    <Section title="About Flow" testid="about">
      <ul className={PANEL}>
        <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-[13px]">
          <span className="flex-none font-medium" data-testid="about-version">Flow {view.current}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted" data-testid="about-update" data-phase={view.phase}>
            {updateWords(view)}
          </span>
          {view.phase === 'ready' ? (
            <Button variant="default" size="sm" onClick={() => void flow().update.restart()} data-testid="about-restart">Restart</Button>
          ) : view.phase !== 'off' && (
            <Button variant="link" className="text-[12px] text-muted" disabled={!canCheck(view)}
              onClick={() => void flow().update.check()} data-testid="about-check">
              Check now
            </Button>
          )}
        </li>
      </ul>
    </Section>
  )
}
