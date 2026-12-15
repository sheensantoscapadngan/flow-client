// The browser pane's app tabs for a card across repositories (design.md section 20): one per repository whose app runs
// in a page of its own (the server, the dashboard), so the person flips between them as they would between two browser
// tabs. A repository that runs against another (a CLI) has no page and no tab. A repository with several web apps (its
// profile's `web_apps`: a shop and its admin) has a tab per web app. A card with one app shows none of this.
import { AppWindow, FolderGit2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AppState } from '../../../shared/browser'
import { paneApps, type AppTab } from '../../../shared/multi'
import { Dot, type Tone } from '../ui/badge'
import { cn } from '../ui/cn'

const TONE: Record<string, Tone> = { running: 'ready', starting: 'running', failed: 'failed' }
const WORD: Record<string, string> = { running: 'Running', starting: 'Starting', failed: "Didn't start", stopped: 'Stopped', none: 'Not running', busy: 'Waiting for a slot' }

/** The pane's app tabs and the one shown: `repo` is undefined for a card with one app, so the pane asks for "the
 * card's app" exactly as before. */
export function useAppTabs(task: string, app: AppState | null): { apps: AppTab[]; current: AppTab | null; repo: string | undefined; pick: (repo: string) => void } {
  const apps = paneApps(app?.apps ?? [])
  const [chosen, setChosen] = useState<string | null>(null)
  useEffect(() => setChosen(null), [task])
  const current = apps.find((a) => a.repo === chosen) ?? apps.find((a) => a.primary) ?? apps[0] ?? null
  return { apps, current, repo: current?.repo, pick: setChosen }
}

export function AppTabs({ apps, current, onPick }: { apps: AppTab[]; current: AppTab | null; onPick: (repo: string) => void }) {
  if (apps.length < 2) return null
  return (
    <div className="flex h-[30px] flex-none items-center gap-0.5 overflow-x-auto border-b border-border bg-surface-2 px-1.5" role="tablist" aria-label="Apps" data-testid="app-tabs">
      {apps.map((a) => {
        const on = a.repo === current?.repo
        const word = WORD[a.state] ?? a.state
        return (
          <button key={a.repo} type="button" role="tab" aria-selected={on} title={`${a.label} · ${word}`} onClick={() => onPick(a.repo)}
            className={cn('flex h-[24px] max-w-[180px] min-w-0 flex-none items-center gap-1.5 rounded-md px-2 text-xs outline-none transition-colors duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/60',
              on ? 'bg-surface text-text shadow-[0_0_0_1px_var(--color-border)]' : 'text-muted hover:bg-hover hover:text-text')}
            data-testid="app-tab" data-repo={a.repo} data-state={a.state}>
            {a.web ? <AppWindow className="size-3.5 flex-none" aria-hidden /> : <FolderGit2 className="size-3.5 flex-none" aria-hidden />}
            <span className="min-w-0 truncate">{a.label}</span>
            <Dot tone={TONE[a.state] ?? 'neutral'} pulse={a.state === 'starting'} label={word} />
          </button>
        )
      })}
    </div>
  )
}
