// The bar at the top of the window that asks whether Flow may notify the person, and says what came of it (design.md
// "Notifications"): only on a Mac, never over the update bar, and gone for good with Not now.
import { Bell, BellOff } from 'lucide-react'
import { flow } from '../api'
import { HELD, setNotices, useNotices } from '../notices'
import { Button } from '../ui/button'

export function NoticeBar() {
  const bar = useNotices()?.bar
  if (!bar) return null
  const Icon = bar === 'blocked' ? BellOff : Bell
  return (
    <div className="flex flex-none items-center gap-3 border-b border-border px-4 py-1.5 text-[12px]" data-testid="notice-bar" data-bar={bar}>
      <Icon className="size-3.5 flex-none text-muted" aria-hidden />
      {/* As tall with no button in it: nothing moves as macOS is answered. */}
      <span className="flex min-h-7 min-w-0 flex-1 items-center">
        {bar === 'ask' ? 'Get notified when a card needs you, even with Flow in the background.' : `${HELD[bar].says}. ${HELD[bar].todo}`}
      </span>
      {bar !== 'asking' && (
        <span className="flex flex-none items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setNotices(bar === 'ask' ? { on: false } : { hushed: true })} data-testid="notice-bar-no">Not now</Button>
          {bar === 'ask' ? <Button variant="default" size="sm" onClick={() => setNotices({ on: true })} data-testid="notice-bar-on">Turn on</Button>
            : <Button variant="default" size="sm" onClick={() => void flow().notices.systemSettings()} data-testid="notice-bar-system">Open System Settings</Button>}
        </span>
      )}
    </div>
  )
}
