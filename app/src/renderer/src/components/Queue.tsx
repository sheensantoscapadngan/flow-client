// Cards waiting for room, or for their machine's Flow update (design.md section 13): on the Build board's first column,
// each with why it waits and its place in line, and Cancel. Flow starts one by itself when a slot frees up or the
// update ends; it then shows as a card like any other.
import { useState } from 'react'
import { queuedTileLine, roomDetails, waiting, type QueuedCard } from '../../../shared/machines'
import { endedWith, plainError } from '../../../shared/errors'
import { flow, usePoll } from '../api'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'

/** The cards waiting (and starting, or failed to start), asked every 3 s; nothing on the Review board. */
export function useQueue(on: boolean): [QueuedCard[], () => void] {
  const [queue, refresh] = usePoll(async () => {
    if (!on) return []
    const r = await flow().machines.queue()
    return r.ok ? r.value ?? [] : []
  }, 3000, [on])
  return [waiting(queue ?? []), refresh]
}

export function QueuedTile({ c, onChange }: { c: QueuedCard; onChange: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = c.notes.split('\n')[0] || c.ticket || 'New change'
  const cancel = async () => {
    setBusy(true)
    const r = await flow().machines.cancel(c.id)
    setBusy(false)
    // Why, in plain words (Flow's reason: it already started, or it is gone from the queue), never the queue's id.
    if (!r.ok) setError(plainError(r.error))
    onChange()
  }
  return (
    <div className="tile flex w-full min-w-0 flex-col gap-2 overflow-hidden rounded-[10px] border border-dashed border-border-strong bg-surface p-3"
      data-testid="queued-tile" data-state={c.state} data-id={c.id}>
      <div className="line-clamp-2 text-[13px] font-medium leading-snug [overflow-wrap:anywhere]" title={title}>{title}</div>
      {c.state === 'queued' && (
        <div className="line-clamp-2 text-[11px] text-muted" title={roomDetails(c.reason)} data-testid="queued-reason">
          {queuedTileLine(c)}
        </div>
      )}
      {c.state === 'failed' && <div className="line-clamp-2 text-[11px] text-muted" title={endedWith(c.error) || undefined}>{endedWith(c.error) || 'The card was not made.'}</div>}
      {error && <div className="text-[11px] text-failed">{error}</div>}
      <div className="flex items-center gap-1.5">
        {c.state === 'queued' && <Badge tone="neutral">Queued</Badge>}
        {c.state === 'starting' && <Badge tone="running" pulse>Starting{c.machine ? ` on ${c.machine}` : ''}</Badge>}
        {c.state === 'failed' && <Badge tone="failed">Couldn't start</Badge>}
        <span className="flex-1" />
        {c.state !== 'starting' && (
          <Button variant="ghost" size="sm" loading={busy} onClick={() => void cancel()} data-testid="queued-cancel">
            {c.state === 'failed' ? 'Dismiss' : 'Cancel'}
          </Button>
        )}
      </div>
    </div>
  )
}
