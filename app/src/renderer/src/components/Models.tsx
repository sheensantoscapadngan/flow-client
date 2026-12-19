// Models (design.md section 33): which AI runs what. On Settings, the whole choice: the tools, then one row per role
// from the engine's own table (shared/models.ts): its tool, model and effort, always what runs (Reset hands a chosen
// row back to Flow), Use recommended (what it sets, and why, on hover), and what a tool can't do for those steps. Each change saves at once, on This
// Mac, and Settings gives every other machine the same. Under each role, what it used here over the last 7 days. On a
// machine's page, only what that machine has: its tools, and a step set to one it doesn't have yet, with Set up.
import { ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { changed, MIX, patchFor, roleRow, toolLine, toolOptions, type ModelSpec, type ModelsPatch, type ModelsView, type RoleRow, type ToolId } from '../../../shared/models'
import { flow } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { PANEL, Section, StatusMark } from './MachinePage'

const FIELD = 'h-7 rounded-md border border-border bg-surface px-2 text-[12px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60'

/** The Models section. `machine`: null for This Mac. `onSetUp`: open that machine's setup, where a tool it doesn't
 * have yet is installed and signed in to; left out where the app can't set it up (demo data). `onSaved`: each saved
 * choice, for Settings to give the other machines. `toolsOnly`: a machine's page, which only shows its tools and the
 * steps set to one it doesn't have, and sends choosing to Settings (`onSettings`). */
export function ModelsSection({ machine, where, onSetUp, onSaved, toolsOnly, onSettings }: {
  machine: string | null; where: string; onSetUp?: () => void; onSaved?: (view: ModelsView) => void
  toolsOnly?: boolean; onSettings?: () => void
}) {
  const [view, setView] = useState<ModelsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null)
  useEffect(() => {
    let alive = true
    flow().models(machine).then((r) => {
      if (!alive) return
      if (r.ok && r.value) setView(r.value)
      else setError(r.error ?? 'Flow did not answer.')
    }, (e) => alive && setError(String(e)))
    return () => { alive = false }
  }, [machine])

  const save = useCallback(async (id: string, patch: ModelsPatch) => {
    setSaving(id)
    setRowError(null)
    const r = await flow().setModels(machine, patch)
    setSaving(null)
    if (r.ok && r.value) {
      setView(r.value)
      onSaved?.(r.value)
    } else setRowError({ id, text: r.error ?? 'That was not saved.' })
    return r.ok
  }, [machine, onSaved])

  // A Flow there that has no models yet says so once; one that can't be asked at all shows nothing.
  if (error) {
    if (/can't choose models|cannot choose models|not found|404/i.test(error))
      return null
    return (
      <Section title="Models" testid="models">
        <p className="m-0 rounded-[10px] border border-dashed border-border px-4 py-3 text-[13px] text-muted" data-testid="models-error">{error}</p>
      </Section>
    )
  }
  if (!view) return null
  const setUp = async (tool: ToolId) => {
    // The tool joins the ones used here, so that machine's setup asks for it; then its setup opens.
    if (!view.used.includes(tool) && !(await save(`setup-${tool}`, { tools: [...view.used, tool] }))) return
    onSetUp?.()
  }
  const rows = view.roles.map((r) => roleRow(r, view))
  if (toolsOnly) {
    const missing = rows.filter((r) => r.notSetUp)
    return (
      <Section title="AI tools" testid="models"
        aside={onSettings && (
          <Button variant="link" className="h-auto p-0 text-[12px]" onClick={onSettings} data-testid="models-open-settings">Choose models in Settings</Button>
        )}>
        <ul className={PANEL}>
          <ToolsItem view={view} />
          {missing.map((r) => (
            <li key={r.id} className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-1.5 px-4 py-2 text-[13px]" data-testid="models-role" data-role={r.id}>
              <span className="font-medium">{r.label}</span>
              <span className="text-muted">uses {view.tools.find((t) => t.id === r.notSetUp)?.title ?? r.notSetUp}, which isn't set up on {where}</span>
              {onSetUp && (
                <>
                  <span aria-hidden className="text-faint">·</span>
                  <Button variant="link" className="h-auto p-0 text-[13px]" disabled={saving !== null} onClick={() => void setUp(r.notSetUp!)} data-testid="models-set-up">Set up</Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </Section>
    )
  }
  return (
    <Section title="Models" testid="models"
      aside={<span className="min-w-0 truncate text-[12px] text-muted">Which AI runs each step</span>}>
      <ul className={PANEL}>
        <ToolsItem view={view} />
        {rows.map((row) => (
          <RoleItem key={row.id} row={row} view={view} where={where} busy={saving !== null}
            saving={saving === row.id} error={rowError?.id === row.id ? rowError.text : null}
            onChange={(spec) => void save(row.id, patchFor(view, row.id, spec))}
            onSetUp={onSetUp ? (tool) => void setUp(tool) : undefined} />
        ))}
      </ul>
    </Section>
  )
}

/** The AI tools there: set up, not signed in or not installed, and which aren't used. */
function ToolsItem({ view }: { view: ModelsView }) {
  return (
    <li className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[13px]" data-testid="models-tools">
      <span className="flex-none text-muted">AI tools</span>
      {toolLine(view).map((t) => (
        <span key={t.id} className="flex min-w-0 items-center gap-1.5" data-testid="models-tool" data-tool={t.id} data-state={t.state}>
          <StatusMark tone={t.state === 'ready' ? 'ready' : 'needs'} label={t.state === 'ready' ? 'Set up' : t.state === 'signed-out' ? 'Not signed in' : 'Not installed'} />
          <span>{t.title}</span>
          {t.state !== 'ready' && <span className="text-[12px] text-muted">{t.state === 'signed-out' ? 'not signed in' : 'not installed'}</span>}
          {!t.used && <span className="text-[12px] text-muted">· not used</span>}
        </span>
      ))}
    </li>
  )
}

function RoleItem({ row, view, where, busy, saving, error, onChange, onSetUp }: {
  row: RoleRow; view: ModelsView; where: string; busy: boolean; saving: boolean; error: string | null
  onChange: (spec: ModelSpec | null) => void; onSetUp?: (tool: ToolId) => void
}) {
  const [model, setModel] = useState(row.model)
  // What was last saved, so a pick and the blur after it save once.
  const sent = useRef(row.model)
  useEffect(() => {
    setModel(row.model)
    sent.current = row.model
  }, [row.model])
  const commitModel = (v: string = model) => {
    if (v.trim() === sent.current.trim()) return
    sent.current = v
    onChange(changed(row, 'model', v, view))
  }
  const list = `models-${row.id}`
  const title = (id: ToolId) => view.tools.find((t) => t.id === id)?.title ?? id
  // A model or effort left out is the tool's own: said as the tool deciding, never "default" (the Default row is another).
  const decides = row.tool === MIX ? '' : `${title(row.tool)} decides`
  return (
    <li className="flex min-w-0 flex-col gap-1.5 px-4 py-3 text-[13px]" data-testid="models-role" data-role={row.id} data-set={row.chosen ?? undefined}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2">
        <div className="flex min-w-[200px] flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="font-medium">{row.label}</span>
            {row.chosen && (
              <Button variant="link" className="h-auto p-0 text-[12px] text-muted" disabled={busy} onClick={() => onChange(null)}
                title="Hand this back to Flow's choice" data-testid="models-reset">Reset</Button>
            )}
            {row.recommend && (
              <Button variant="link" className="h-auto p-0 text-[12px] text-muted" disabled={busy} onClick={() => onChange(row.recommend!.spec)}
                title={`Sets ${row.recommend.words}. ${row.recommend.tip}`} data-testid="models-use-recommended" data-code>Use recommended</Button>
            )}
          </span>
          <span className="text-[12px] text-muted">{row.hint}</span>
          {/* What it used here this week, so the effort chosen can be judged (shared/usage.ts). */}
          {row.week && <span className="text-[12px] text-muted" data-testid="models-week">{row.week}</span>}
        </div>
        <div className="flex w-[33rem] max-w-full flex-none flex-wrap items-center gap-2">
          <select className={cn(FIELD, 'w-44')} value={row.tool} disabled={busy} aria-label={`${row.label}: tool`}
            onChange={(e) => onChange(changed(row, 'tool', e.target.value, view))} data-testid="models-tool-select">
            {toolOptions(view, row).map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
          </select>
          {row.tool !== MIX && (
            <>
              <ModelField id={list} label={`${row.label}: model`} value={model} placeholder={decides} suggestions={row.suggestions} disabled={busy}
                onChange={setModel} onCommit={commitModel} />
              {row.efforts.length > 0 && (
                <select className={cn(FIELD, 'w-40')} value={row.effort} disabled={busy} aria-label={`${row.label}: effort`}
                  onChange={(e) => onChange(changed(row, 'effort', e.target.value, view))} data-testid="models-effort">
                  <option value="">{decides}</option>
                  {row.efforts.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              )}
            </>
          )}
        </div>
      </div>
      {row.tool === MIX && <span className="text-[12px] text-muted" data-testid="models-mix">Each review runs on the tool it was made for.</span>}
      {row.notSetUp && (
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-needs" data-testid="models-not-set-up">
          <span>{title(row.notSetUp)} · Not set up on {where}</span>
          {onSetUp && (
            <>
              <span aria-hidden>·</span>
              <Button variant="link" className="h-auto p-0 text-[12px]" disabled={busy} onClick={() => onSetUp(row.notSetUp!)} data-testid="models-set-up">Set up</Button>
            </>
          )}
        </span>
      )}
      {row.warnings.map((w) => <span key={w} className="text-[12px] text-muted" data-testid="models-warning">{w}</span>)}
      {saving && <span className="text-[12px] text-muted">Saving…</span>}
      {error && <span className="text-[12px] text-failed" data-testid="models-row-error">{error}</span>}
    </li>
  )
}

/**
 * The model: typed, or picked from the tool's suggestions in the app's own list (the browser's datalist draws its
 * suggestions bold). Focus or ↓ opens it; typing narrows it; ↓ ↑ Enter pick; Esc closes it; leaving the field saves.
 */
function ModelField({ id, label, value, placeholder, suggestions, disabled, onChange, onCommit }: {
  id: string; label: string; value: string; placeholder: string; suggestions: string[]; disabled: boolean
  onChange: (v: string) => void; onCommit: (v?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [typed, setTyped] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const q = value.trim().toLowerCase()
  // Narrowed by what was typed; the whole list when the field holds a model already (to pick another).
  const shown = typed && q ? suggestions.filter((m) => m.toLowerCase().includes(q)) : suggestions
  const pick = (m: string) => {
    onChange(m)
    setOpen(false)
    setTyped(false)
    onCommit(m)
  }
  // A model's own id is what the person types and picks here, as the tool spells it: the one place it shows
  // (data-code: tests/e2e/engine-words.spec.mts leaves it out, as it does code).
  return (
    <div className="relative" data-code>
      <input ref={input} className={cn(FIELD, 'w-44 pr-6')} value={value} placeholder={placeholder} disabled={disabled} spellCheck={false} autoComplete="off"
        role="combobox" aria-expanded={open && shown.length > 0} aria-controls={id} aria-autocomplete="list" aria-label={label}
        onFocus={() => (setOpen(true), setActive(-1))}
        onChange={(e) => (onChange(e.target.value), setTyped(true), setOpen(true), setActive(-1))}
        onBlur={() => (setOpen(false), setTyped(false), onCommit())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            if (shown.length) setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % shown.length : (a <= 0 ? shown.length : a) - 1))
          } else if (e.key === 'Enter') {
            if (open && active >= 0 && shown[active]) pick(shown[active])
            else input.current?.blur()
          } else if (e.key === 'Escape' && open) {
            e.stopPropagation()
            setOpen(false)
          }
        }} data-testid="models-model" />
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-faint" aria-hidden />
      {open && shown.length > 0 && (
        <div id={id} role="listbox" aria-label={label}
          className="absolute top-[calc(100%+4px)] left-0 z-30 max-h-[240px] min-w-full overflow-y-auto rounded-lg border border-border-strong bg-surface p-1 shadow-xl"
          data-testid="models-model-list">
          {shown.map((m, i) => (
            <div key={m} role="option" aria-selected={i === active || m === value} onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => (e.preventDefault(), pick(m))}
              className={cn('flex h-7 cursor-pointer items-center rounded-md px-2 text-[12px] font-normal text-text', i === active && 'bg-hover')}
              data-testid="models-model-option">{m}</div>
          ))}
        </div>
      )}
    </div>
  )
}
