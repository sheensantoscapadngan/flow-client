// "Everything the tests captured", the one fold at the end of the Evidence tab (design.md section 19), closed until
// asked for: what the test pass captured across the change, whichever behaviour it belongs to, behind a small switch -
// Screens · Videos · Timings · States · Words (and what it sends), only the kinds with something in them, each with its
// count. Each behaviour's own share of these opens from its row on Behaviour; here they are all, as reference. The
// code checks are the list's first line, and Details by area is How it's built's (DetailsByArea.tsx).
import { ChevronRight } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { behaviourModel, type Walkthrough } from '../../../../shared/behaviour'
import type { TaskStatus } from '../../../../shared/types'
import { cn } from '../../ui/cn'
import { cardEnded } from '../Done'
import { Shell, useWalkthrough } from './Behaviour'
import { Md } from './Md'
import { Journeys, Outputs, Screens, Waits, Words } from './Parts'

export function Captured({ task, kind, s, session }: { task: string; kind: 'build' | 'review'; s: TaskStatus; session: 'plan' | 'discuss' }) {
  const { w } = useWalkthrough(task, kind, s)
  if (!w) return null
  return (
    <Shell task={task} kind={kind} session={session} w={w} ended={cardEnded(s)} testid="captured-shell">
      <Fold w={w} />
    </Shell>
  )
}

type Kind = 'screens' | 'videos' | 'timings' | 'states' | 'words' | 'sent'

function Fold({ w }: { w: Walkthrough }) {
  const m = useMemo(() => behaviourModel(w, null), [w])
  const f = m.feel
  const tests = m.w.tests
  const screens = m.surface?.screens ?? []
  const outputs = m.surface?.outputs ?? []
  // The journeys are videos when they have them; a pass with no recordings still shows the steps it timed.
  const kinds = ([
    { id: 'screens', label: 'Screens', n: screens.length, body: () => <Screens screens={screens} /> },
    { id: 'videos', label: f.journeys.some((j) => j.video) ? 'Videos' : 'Journeys', n: f.journeys.length, body: () => <Journeys f={f} tests={tests} /> },
    { id: 'timings', label: 'Timings', n: f.waits.length, body: () => <Waits f={f} tests={tests} /> },
    // No States: loading/empty/error as cards told the person little; what an error says is on its behaviour's row.
    { id: 'words', label: 'Words', n: f.copy.length, body: () => <Words f={f} /> },
    { id: 'sent', label: 'Sent', n: outputs.length, body: () => <Outputs items={outputs} /> }
  ] as { id: Kind; label: string; n: number; body: () => ReactNode }[]).filter((k) => k.n > 0)
  const [open, setOpen] = useState(false)
  const [picked, pick] = useState<Kind | null>(null)
  if (!kinds.length && !f.md) return null
  const at = kinds.find((k) => k.id === picked) ?? kinds[0]
  return (
    <section className="border-t border-border" data-testid="evidence-captured" data-open={open ? '' : undefined}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="captured-toggle"
        className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 [&:hover_.verb]:text-text">
        <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
        <span className="min-w-0 flex-1 truncate">Everything the tests captured</span>
        <span className="verb flex-none text-[12px] text-muted transition-colors duration-150">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 pb-4 pt-1">
          {f.md && <Md text={f.md} where="How it feels" />}
          {kinds.length > 0 && (
            <div className="segmented small self-start" role="radiogroup" aria-label="What the tests captured" data-testid="captured-switch">
              {kinds.map((k) => (
                <button key={k.id} type="button" role="radio" aria-checked={at.id === k.id} className={at.id === k.id ? 'on' : ''}
                  onClick={() => pick(k.id)} data-testid={`captured-${k.id}`}>
                  {k.label}<span className="ml-1 tabular-nums text-muted">{k.n}</span>
                </button>
              ))}
            </div>
          )}
          {at && <div data-testid="captured-panel" data-kind={at.id}>{at.body()}</div>}
        </div>
      )}
    </section>
  )
}
