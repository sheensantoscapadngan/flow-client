// What this card used (design.md section 33): in a card's ⋯, a small panel with what the AI tools used for it, by kind
// of work, in plain words ("Testing · 1.2M tokens, about $3.40"), from the engine's counts (shared/usage.ts).
import { useEffect, useState } from 'react'
import { usageLines, type CardUsage } from '../../../shared/usage'
import { flow } from '../api'
import { Sheet } from './behaviour/Side'
import type { MenuItem } from '../ui/menu'

export const USAGE_LABEL = 'What this card used'

/** What this card used for the card's ⋯ (`item`, none where the card's Flow keeps no counts yet); `open` while its panel
 * (UsagePanel) shows. */
export function useCardUsage(offered: boolean): { item: MenuItem | null; open: boolean; close: () => void } {
  const [open, setOpen] = useState(false)
  const item = offered ? { label: USAGE_LABEL, onSelect: () => setOpen(true), testid: 'menu-usage' } : null
  return { item, open, close: () => setOpen(false) }
}

export function UsagePanel({ name, title, onClose }: { name: string; title: string; onClose: () => void }) {
  // undefined while asking; null when the card's Flow keeps no counts yet.
  const [usage, setUsage] = useState<CardUsage | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void flow().usage(name).then((r) => {
      if (!alive) return
      if (r.ok) setUsage(r.value ?? null)
      else setError(r.error ?? 'Flow did not answer.')
    })
    return () => { alive = false }
  }, [name])
  const { rows, total, note } = usageLines(usage)
  return (
    <Sheet title={USAGE_LABEL} sub={title} onClose={onClose} testid="usage-sheet">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 text-[13px]">
        {error ? <p className="m-0 text-failed" data-testid="usage-error">Flow couldn’t say what this card used: {error}</p>
          : usage === undefined ? <p className="m-0 text-muted">Reading what it used…</p>
          : usage === null ? <p className="m-0 text-muted" data-testid="usage-unsupported">The Flow this card runs on doesn’t count what its work uses yet. Update Flow there first.</p>
          : !rows.length ? <p className="m-0 text-muted" data-testid="usage-empty">Nothing counted yet. Flow counts what each step uses as it runs.</p>
          : (
            <>
              <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-[10px] border border-border p-0">
                {[...rows, ...(total ? [total] : [])].map((r) => (
                  <li key={r.id} className="flex min-w-0 flex-col gap-0.5 px-3 py-2" data-testid="usage-row" data-role={r.id}>
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">{r.label}</span>
                      <span data-testid="usage-words">{r.words}</span>
                    </span>
                    <span className="text-[12px] text-muted">{r.time}</span>
                  </li>
                ))}
              </ul>
              {note && <p className="m-0 text-[12px] text-muted" data-testid="usage-note">{note}</p>}
              <p className="m-0 text-[12px] text-muted">The model and effort for each kind of work are chosen in Settings, under Models.</p>
            </>
          )}
      </div>
    </Sheet>
  )
}
