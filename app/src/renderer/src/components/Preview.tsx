// The browser pane inline, for a place that shows the app inside a panel instead of beside the card (⌘B). The pane
// itself is BrowserPane: the card's app in the person's own webview, or Claude's browser live, every state in words.
import type { TaskStatus } from '../../../shared/types'
import { offerToComposer } from '../composer'
import { BrowserPane, useAppState } from './BrowserPane'

export function Preview({ s }: { s: TaskStatus }) {
  const task = s.task?.name ?? ''
  const app = useAppState(task)
  return (
    <div className="flex h-[calc(100vh-300px)] min-h-[420px] flex-col overflow-hidden rounded-[10px] border border-border" data-testid="preview">
      <BrowserPane task={task} kind={s.task?.kind === 'review' ? 'review' : 'build'} status={s} app={app}
        onCapture={(shot) => offerToComposer(task, [shot])} />
    </div>
  )
}
