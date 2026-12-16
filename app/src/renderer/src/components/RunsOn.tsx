// Where a new change or review runs (design.md section 13): Flow picks the machine with the most room (Auto), and
// this is only a quiet line saying where, "Runs on inference-2", which opens a small menu for the person who wants
// another. Shown only when there are other machines, and nothing while Flow is still looking. The menu opens above
// the line, so it never covers a field. This Mac held back only by Flow's links (its terminal runs another flow) has
// Fix on its line: doctor's own fix (install.sh), then Flow looks again.
import { Check, ChevronDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { linkFix, placeLine, runsOnLabel, type Placement } from '../../../shared/machines'
import { flow } from '../api'
import { cn } from '../ui/cn'
import { Button } from '../ui/button'
import { useHasOtherMachines } from './Machines'
import { useMenu } from '../ui/menu'
import { THIS_MACHINE } from '../os'

export function RunsOn({ repos, value, onChange }: { repos: string[]; value: string; onChange: (m: string) => void }) {
  const others = useHasOtherMachines()
  const [placement, setPlacement] = useState<Placement | null>(null)
  const { open, setOpen, toggle, menu } = useMenu()
  const key = repos.join(',')
  // Flow looks again after a fix (flow home sees the new links by itself).
  const [asked, setAsked] = useState(0)
  const [fixing, setFixing] = useState(false)
  const [fixError, setFixError] = useState<string | null>(null)
  useEffect(() => {
    if (!others || !repos.length) return setPlacement(null)
    let live = true
    void flow().machines.placement(repos).then((r) => live && setPlacement(r.ok ? r.value ?? null : null))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, others, asked])
  const fix = async (item: string) => {
    setFixing(true)
    setFixError(null)
    try {
      const r = await flow().setup.run('rest', { item }, () => {})
      if (!r.ok) setFixError(r.error ?? 'That did not finish.')
      setAsked((n) => n + 1)
    } finally {
      setFixing(false)
    }
  }
  const label = runsOnLabel(placement, value)
  if (!others || !label) return null
  const pick = (m: string) => {
    onChange(m)
    setOpen(false)
  }
  const autoLine = placement?.choice ? 'The one with the most room'
    : placement?.queued ? 'Nothing has room now; it starts by itself when one does' : 'No machine can run it now'
  return (
    <div {...menu} className="flex min-w-0 flex-col items-start gap-1.5 text-[12px] text-muted" data-testid="runs-on">
      {open && (
        <div role="menu" className="w-[440px] max-w-[calc(100vw-80px)] rounded-lg border border-border bg-surface-raised p-1" data-testid="runs-on-menu">
          <Item on={value === 'auto'} title="Auto" line={autoLine} onPick={() => pick('auto')} testid="runs-on-auto" />
          {(placement?.machines ?? []).map((m) => {
            const item = linkFix(m)
            const line = item && fixError ? fixError : placeLine(m)
            return (
              <div key={m.id} className="flex items-center gap-1">
                <Item on={value === m.id} title={m.this ? THIS_MACHINE : m.name} disabled={!m.eligible}
                  line={line} onPick={() => pick(m.id)} testid="runs-on-machine" id={m.id} />
                {item && (
                  <Button size="sm" variant="outline" role="menuitem" disabled={fixing} onClick={() => void fix(item)} data-testid="runs-on-fix">
                    {fixing ? 'Fixing…' : 'Fix'}
                  </Button>
                )}
              </div>
            )
          })}
        </div>
      )}
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={toggle} data-testid="runs-on-button" data-auto={value === 'auto'}
        className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <span className="truncate" data-testid="runs-on-value">{label}</span>
        <ChevronDown className="size-3 flex-none" aria-hidden />
      </button>
    </div>
  )
}

function Item({ on, title, line, disabled, onPick, testid, id }: {
  on: boolean; title: string; line: string; disabled?: boolean; onPick: () => void; testid: string; id?: string
}) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} disabled={disabled} onClick={onPick} data-testid={testid} data-machine={id}
      title={line || undefined}
      className={cn('flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-hover focus-visible:bg-hover disabled:cursor-default disabled:hover:bg-transparent')}>
      <Check className={cn('size-3.5 flex-none', on ? 'text-text' : 'invisible')} aria-hidden />
      {/* One line each, so the menu stays short enough to open in the footer. */}
      <span className={cn('flex-none text-[13px]', disabled ? 'text-muted' : 'text-text')}>{title}</span>
      {line && <span className="min-w-0 flex-1 truncate text-right text-xs text-muted">{line}</span>}
    </button>
  )
}
