// Models (design.md section 33): which AI runs what. On Settings, the whole choice: the tools, then one row per role
// from the engine's own table (shared/models.ts): its tool, model and effort, always what runs (Reset hands a chosen
// row back to Flow; the Second look shows only where a tool other than Code review's is set up), Use recommended (what it sets, and why, on hover), and what a tool can't do for those steps. Each change saves at once, on This
// Mac, and Settings gives every other machine the same. The models to pick come from the tool itself (the engine asks
// it); a typed one is checked with the tool first and saved only when it accepts it, a row says the exact model its
// last run reported, and one set to an exact model says when the tool has another for that family, with Switch to it. On a machine's page, only what that machine has: its tools,
// and a step set to one it doesn't have yet, with Set up.
import { ChevronDown } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { changed, checkLine, patchFor, roleRow, toolLine, toolOptions, type ModelCheck, type ModelSpec, type ModelsPatch, type ModelsView, type RoleRow, type SwitchModelAct, type ToolId } from '../../../shared/models'
import { flow } from '../api'
import { useResource } from '../resource'
import { models, settingKey } from '../settings-data'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { useFloat } from '../ui/float'
import { Select } from '../ui/select'
import { PANEL, Section, StatusMark } from './MachinePage'

/** A card's Switch for a refused model (shared/models.ts SwitchModelAct): the role set on the machine the card runs
 * on, said at once, the Models page's own copy kept in step. False, with why in a toast, when it wasn't saved. */
export async function switchModel(machine: string | null, act: SwitchModelAct, toast: (text: string, tone?: 'error' | 'info') => void): Promise<boolean> {
  toast(act.doing, 'info')
  const r = await flow().setModels(machine, { roles: { [act.role]: act.spec } })
  if (r.ok && r.value) models.seed(settingKey(machine), r.value, { own: true })
  else toast(r.error ?? 'That model was not changed.')
  return r.ok
}

const FIELD = 'h-7 rounded-md border border-border bg-surface px-2 text-[12px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60'

/** The Models section. `machine`: null for This Mac. `onSetUp`: open that machine's setup, where a tool it doesn't
 * have yet is installed and signed in to; left out where the app can't set it up (demo data). `onSaved`: each saved
 * choice, for Settings to give the other machines. `toolsOnly`: a machine's page, which only shows its tools and the
 * steps set to one it doesn't have, and sends choosing to Settings (`onSettings`). */
export function ModelsSection({ machine, where, onSetUp, onSaved, toolsOnly, onSettings }: {
  machine: string | null; where: string; onSetUp?: () => void; onSaved?: (view: ModelsView) => void
  toolsOnly?: boolean; onSettings?: () => void
}) {
  // What was last read shows at once (settings-data.ts), and each open reads it again behind it.
  const key = settingKey(machine)
  const read = useResource(models, key, { every: null, arg: undefined, fresh: true })
  const view = read.value ?? null
  const error = view ? null : read.error
  const [saving, setSaving] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null)

  const save = useCallback(async (id: string, patch: ModelsPatch) => {
    setSaving(id)
    setRowError(null)
    const r = await flow().setModels(machine, patch)
    setSaving(null)
    if (r.ok && r.value) {
      models.seed(key, r.value, { own: true })
      onSaved?.(r.value)
    } else setRowError({ id, text: r.error ?? 'That was not saved.' })
    return r.ok
  }, [machine, key, onSaved])

  // A typed model is asked of the tool on that machine. A call that fails is no verdict on the model: it says why.
  const check = useCallback(async (runner: ToolId, model: string): Promise<ModelCheck | null> => {
    const r = await flow().checkModel(machine, runner, model)
    if (r.ok) return r.value ?? null
    return { runner, model, outcome: 'unchecked', says: r.error ?? `Flow couldn't check ${model}.` }
  }, [machine])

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
        {rows.filter((row) => !row.hidden).map((row) => (
          <RoleItem key={row.id} row={row} view={view} where={where} busy={saving !== null}
            saving={saving === row.id} error={rowError?.id === row.id ? rowError.text : null}
            onChange={(spec) => void save(row.id, patchFor(view, row.id, spec))} onCheck={check}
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

function RoleItem({ row, view, where, busy, saving, error, onChange, onCheck, onSetUp }: {
  row: RoleRow; view: ModelsView; where: string; busy: boolean; saving: boolean; error: string | null
  onChange: (spec: ModelSpec | null) => void; onCheck: (tool: ToolId, model: string) => Promise<ModelCheck | null>
  onSetUp?: (tool: ToolId) => void
}) {
  const [model, setModel] = useState(row.model)
  // What was last saved, so a pick and the blur after it save once.
  const sent = useRef(row.model)
  // The check of what was typed: said at once, then the tool's answer. Only the last one asked counts.
  const [checked, setChecked] = useState<{ model: string; result: ModelCheck | null } | null>(null)
  const asked = useRef(0)
  useEffect(() => {
    setModel(row.model)
    sent.current = row.model
  }, [row.model])
  const commitModel = (v: string = model) => {
    const typed = v.trim()
    if (typed === sent.current.trim()) return
    sent.current = v
    const spec = changed(row, 'model', v, view)
    const mine = ++asked.current
    // Nothing typed is the tool's own choice: nothing to check.
    if (!typed) return (setChecked(null), onChange(spec))
    const tool = row.tool
    setChecked({ model: typed, result: null })
    void onCheck(tool, typed).then((result) => {
      if (mine !== asked.current) return
      // A Flow too old to check saves it as it always did.
      setChecked(result ? { model: typed, result } : null)
      if (!result || result.outcome === 'accepted') onChange(spec)
    })
  }
  const line = checked?.result ? checkLine(checked.result) : null
  const list = `models-${row.id}`
  const title = (id: ToolId) => view.tools.find((t) => t.id === id)?.title ?? id
  // A model or effort left out is the tool's own: said as the tool deciding, never "default" (the Default row is another).
  const decides = `${title(row.tool)} decides`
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
        </div>
        <div className="flex w-[33rem] max-w-full flex-none flex-wrap items-center gap-2">
          <Select className="w-44" value={row.tool} disabled={busy} aria-label={`${row.label}: tool`}
            onChange={(e) => onChange(changed(row, 'tool', e.target.value, view))} data-testid="models-tool-select">
            {toolOptions(view).map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
          </Select>
          <ModelField id={list} label={`${row.label}: model`} value={model} placeholder={decides} suggestions={row.suggestions} notes={row.notes} disabled={busy}
            onChange={(v) => (setModel(v), checked?.result && setChecked(null))} onCommit={commitModel} />
          {row.efforts.length > 0 && (
            <Select className="w-40" value={row.effort} disabled={busy} aria-label={`${row.label}: effort`}
              onChange={(e) => onChange(changed(row, 'effort', e.target.value, view))} data-testid="models-effort">
              <option value="">{decides}</option>
              {row.efforts.map((x) => <option key={x} value={x}>{x}</option>)}
            </Select>
          )}
        </div>
      </div>
      {row.instead && <span className="text-[12px] text-muted" data-testid="models-instead">{row.instead}</span>}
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
      {checked && !line && (
        <span className="text-[12px] text-muted" data-testid="models-check" data-state="checking" data-code>Checking {checked.model} with {title(row.tool)}…</span>
      )}
      {line && (
        <span className={cn('flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px]', line.tone === 'needs' ? 'text-needs' : 'text-muted')}
          data-testid="models-check" data-state={checked!.result!.outcome} data-code>
          <span>{line.text}</span>
          {line.again && (
            <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => ((sent.current = row.model), commitModel(checked!.model))}
              data-testid="models-check-again">Try again</Button>
          )}
        </span>
      )}
      {row.ran && !checked && <span className="text-[12px] text-muted" data-testid="models-ran" data-code>{row.ran}</span>}
      {row.newer && (
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-muted" data-testid="models-newer" data-code>
          <span>{row.newer.says}</span>
          <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => onChange(row.newer!.spec)} data-testid="models-newer-switch">Switch to it</Button>
        </span>
      )}
      {row.warnings.map((w) => <span key={w} className="text-[12px] text-muted" data-testid="models-warning">{w}</span>)}
      {saving && <span className="text-[12px] text-muted">Saving…</span>}
      {error && <span className="text-[12px] text-failed" data-testid="models-row-error">{error}</span>}
    </li>
  )
}

/**
 * The model: typed (any id the tool accepts), or picked from what the tool offers, in the app's own list (the browser's datalist draws its
 * suggestions bold). Focus or ↓ opens it; typing narrows it; ↓ ↑ Enter pick; Esc closes it; leaving the field saves.
 */
function ModelField({ id, label, value, placeholder, suggestions, notes, disabled, onChange, onCommit }: {
  id: string; label: string; value: string; placeholder: string; suggestions: string[]; notes: Record<string, string>; disabled: boolean
  onChange: (v: string) => void; onCommit: (v?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [typed, setTyped] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const q = value.trim().toLowerCase()
  // Narrowed by what was typed; the whole list when the field holds a model already (to pick another).
  const shown = typed && q ? suggestions.filter((m) => m.toLowerCase().includes(q)) : suggestions
  const float = useFloat(open && shown.length > 0, { want: 240, width: 'content' })
  const pick = (m: string) => {
    onChange(m)
    setOpen(false)
    setTyped(false)
    onCommit(m)
  }
  // A model's own id is what the person types and picks here, as the tool spells it: the one place it shows
  // (data-code: tests/e2e/engine-words.spec.mts leaves it out, as it does code).
  return (
    <div {...float.field} className="relative" data-code>
      <input ref={input} className={cn(FIELD, 'w-44 pr-6')} value={value} placeholder={placeholder} disabled={disabled} spellCheck={false} autoComplete="off"
        role="combobox" aria-expanded={open && shown.length > 0} aria-controls={id} aria-autocomplete="list" aria-label={label}
        onFocus={() => (setOpen(true), setActive(-1))}
        // Still in the field after a pick or Esc: a click opens it again.
        onClick={() => !open && (setOpen(true), setActive(-1))}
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
        <div {...float.list} id={id} role="listbox" aria-label={label}
          className="rounded-lg border border-border-strong bg-surface p-1 shadow-xl"
          data-testid="models-model-list">
          {shown.map((m, i) => (
            <div key={m} role="option" aria-selected={i === active || m === value} onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => (e.preventDefault(), pick(m))}
              className={cn('flex h-7 cursor-pointer items-center gap-2 whitespace-nowrap rounded-md px-2 text-[12px] font-normal text-text', i === active && 'bg-hover')}
              data-testid="models-model-option" data-model={m}>
              <span>{m}</span>
              {notes[m] && <span className="text-muted">{notes[m]}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
