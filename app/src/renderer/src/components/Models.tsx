// Models (design.md section 33): which AI runs what. On Settings, the whole choice in three fields, one per kind of work
// from the engine's own table (shared/models.ts): Does the work, Checks the work, Small jobs, each one field for the
// tool and the model together. A choice reaches its own kind of work and nothing else. "Change a single step", closed
// until asked for, lists every step under its kind, with its effort, for the one that should run on something else
// (the plan review on Fable); there the second look can be off too. Each change shows at once, is saved on This Mac,
// and Settings gives every other machine the same. The models to pick come from the tools themselves (the engine asks
// them); a typed one is checked with the tool first and saved only when it accepts it, and one set to an exact model
// says when the tool has another for that family, with Switch to it. On a machine's page, only what that machine has:
// its tools, and what is set to one it doesn't have yet, with Set up.
import { Check } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { checkLine, chosenBy, modelGroups, modelOptions, modelRow, patchFor, setOnTheirOwn, toolLine, withChoices, withEffort,
  type ModelCheck, type ModelChoice, type ModelRow, type ModelSpec, type ModelsPatch, type ModelsView, type SwitchModelAct, type ToolId } from '../../../shared/models'
import { flow } from '../api'
import { useResource } from '../resource'
import { models, settingKey } from '../settings-data'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Select } from '../ui/select'
import { DisclosureRow, PANEL, Section, StatusMark } from './MachinePage'
import { Picker } from './Picker'

/** A card's Switch for a refused model (shared/models.ts SwitchModelAct): its group or step set on the machine the card runs
 * on, said at once, the Models section's own copy kept in step. False, with why in a toast, when it wasn't saved. */
export async function switchModel(machine: string | null, act: SwitchModelAct, toast: (text: string, tone?: 'error' | 'info') => void): Promise<boolean> {
  toast(act.doing, 'info')
  const r = await flow().setModels(machine, { roles: { [act.role]: act.spec } })
  if (r.ok && r.value) models.seed(settingKey(machine), r.value, { own: true })
  else toast(r.error ?? 'That model was not changed.')
  return r.ok
}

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
  const saved = read.value ?? null
  const error = saved ? null : read.error
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null)
  const [open, setOpen] = useState(false)
  // Each choice shows at once, laid over what was last read, and is saved behind it: one after the other, so a second
  // one never undoes the first.
  const [choices, setChoices] = useState<Record<string, ModelChoice>>({})
  const latest = useRef<Record<string, number>>({})
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const view = saved && withChoices(saved, choices)

  const save = useCallback((id: string, patch: ModelsPatch): Promise<boolean> => {
    const mine = latest.current[id] = (latest.current[id] ?? 0) + 1
    setRowError(null)
    if (patch.roles) setChoices((c) => ({ ...c, ...patch.roles }))
    const done = queue.current.then(async () => {
      const r = await flow().setModels(machine, patch)
      if (r.ok && r.value) {
        models.seed(key, r.value, { own: true })
        onSaved?.(r.value)
      } else if (mine === latest.current[id]) setRowError({ id, text: r.error ?? 'That was not saved.' })
      if (mine === latest.current[id]) setChoices(({ [id]: _, ...rest }) => rest)
      return r.ok
    })
    queue.current = done.catch(() => false)
    return done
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
  if (toolsOnly) {
    const missing = view.roles.map((r) => modelRow(r, view)).filter((r) => r.notSetUp)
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
              <span aria-hidden className="text-faint">·</span>
              <span className="text-muted">{view.tools.find((t) => t.id === r.notSetUp)?.title ?? r.notSetUp} isn't set up on {where}</span>
              {onSetUp && (
                <>
                  <span aria-hidden className="text-faint">·</span>
                  <Button variant="link" className="h-auto p-0 text-[13px]" onClick={() => void setUp(r.notSetUp!)} data-testid="models-set-up">Set up</Button>
                </>
              )}
            </li>
          ))}
        </ul>
      </Section>
    )
  }
  const groups = modelGroups(view)
  const steps = groups.some((g) => g.steps.length)
  const item = (row: ModelRow, step: boolean) => (
    <ModelItem key={row.id} row={row} step={step} view={view} where={where} error={rowError?.id === row.id ? rowError.text : null}
      onChange={(choice) => void save(row.id, patchFor(view, row.id, choice, Object.keys(choices).every((id) => id === row.id)))} onCheck={check}
      onSetUp={onSetUp ? (tool) => void setUp(tool) : undefined} />
  )
  return (
    <Section title="Models" testid="models"
      aside={<span className="min-w-0 truncate text-[12px] text-muted">Which AI does what</span>}>
      <ul className={PANEL}>
        <ToolsItem view={view} />
        {groups.map((g) => item(g.row, false))}
        {steps && <DisclosureRow open={open} onToggle={() => setOpen(!open)} label="Change a single step" detail={setOnTheirOwn(groups)} testid="models-steps" />}
        {steps && open && groups.map((g) => (
          <li key={g.row.id} className="min-w-0 pt-3 pb-1.5" data-testid="models-group" data-group={g.row.id}>
            <div className="flex min-h-7 min-w-0 items-center gap-3 px-4 text-[12px] text-muted">
              <span className="min-w-0 flex-1 truncate font-medium">{g.row.label}</span>
              {/* For all of its steps, once a model is set for it: until then each step has the effort Flow picks for it. */}
              {g.row.chosen && <Effort row={g.row} label="Effort" onChange={(effort) => void save(g.row.id, patchFor(view, g.row.id, withEffort(g.row, effort)))} />}
            </div>
            <ul className="m-0 list-none p-0">{g.steps.map((s) => item(s, true))}</ul>
          </li>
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

/** One group (its field is the tool and the model), or one step in the fold (with its effort beside it). */
function ModelItem({ row, step, view, where, error, onChange, onCheck, onSetUp }: {
  row: ModelRow; step: boolean; view: ModelsView; where: string; error: string | null
  onChange: (choice: ModelChoice) => void; onCheck: (tool: ToolId, model: string) => Promise<ModelCheck | null>
  onSetUp?: (tool: ToolId) => void
}) {
  // The check of a typed model: said at once, then the tool's answer. Only the last one asked counts.
  const [checked, setChecked] = useState<{ spec: ModelSpec; result: ModelCheck | null } | null>(null)
  const asked = useRef(0)
  const ask = (spec: ModelSpec) => {
    const mine = ++asked.current
    setChecked({ spec, result: null })
    void onCheck(spec.runner, spec.model!).then((result) => {
      if (mine !== asked.current) return
      // A Flow too old to check saves it as it always did.
      setChecked(result && { spec, result })
      if (!result || result.outcome === 'accepted') onChange(spec)
    })
  }
  const pick = (key: string) => {
    const { choice, check } = chosenBy(key, view.roles.find((r) => r.id === row.id)!)
    if (check) return ask(choice as ModelSpec)
    asked.current++
    setChecked(null)
    onChange(choice)
  }
  const line = checked?.result ? checkLine(checked.result) : null
  const title = (id: ToolId) => view.tools.find((t) => t.id === id)?.title ?? id
  const note = 'flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px]'
  return (
    <li className={cn('flex min-w-0 flex-col gap-1.5 px-4 text-[13px]', step ? 'py-2' : 'py-3')} data-testid="models-role" data-role={row.id} data-set={row.chosen || undefined}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-[200px] flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="font-medium">{row.label}</span>
            {step && row.chosen && row.back && (
              <Button variant="link" className="h-auto p-0 text-[12px] text-muted" onClick={() => pick('back')} data-testid="models-back">{row.back.label}</Button>
            )}
          </span>
          <span className="text-[12px] text-muted">{row.hint}</span>
        </div>
        <ModelPicker row={row} view={view} onPick={pick} onSetUp={onSetUp} />
        {step && <Effort row={row} onChange={(effort) => onChange(withEffort(row, effort))} />}
      </div>
      {row.notSetUp && (
        <span className={cn(note, 'text-needs')} data-testid="models-not-set-up">
          <span>{title(row.notSetUp)} isn't set up on {where}</span>
          {onSetUp && (
            <>
              <span aria-hidden>·</span>
              <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => onSetUp(row.notSetUp!)} data-testid="models-set-up">Set up</Button>
            </>
          )}
        </span>
      )}
      {checked && !line && (
        <span className="text-[12px] text-muted" data-testid="models-check" data-state="checking" data-code>Checking {checked.spec.model} with {title(checked.spec.runner)}…</span>
      )}
      {line && (
        <span className={cn(note, line.tone === 'needs' ? 'text-needs' : 'text-muted')} data-testid="models-check" data-state={checked!.result!.outcome} data-code>
          <span>{line.text}</span>
          {line.again && (
            <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => ask(checked!.spec)} data-testid="models-check-again">Try again</Button>
          )}
        </span>
      )}
      {step && row.ran && !checked && <span className="text-[12px] text-muted" data-testid="models-ran" data-code>{row.ran}</span>}
      {row.newer && (
        <span className={cn(note, 'text-muted')} data-testid="models-newer" data-code>
          <span>{row.newer.says}</span>
          <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => onChange(row.newer!.spec)} data-testid="models-newer-switch">Switch to it</Button>
        </span>
      )}
      {row.warnings.map((w) => <span key={w} className="text-[12px] text-muted" data-testid="models-warning">{w}</span>)}
      {error && <span className="text-[12px] text-failed" data-testid="models-row-error">{error}</span>}
    </li>
  )
}

/** The one field: what runs, and every tool's models to pick from; what isn't listed can be typed. */
function ModelPicker({ row, view, onPick, onSetUp }: { row: ModelRow; view: ModelsView; onPick: (key: string) => void; onSetUp?: (tool: ToolId) => void }) {
  const [query, setQuery] = useState('')
  return (
    <Picker label={`${row.label}: model`} testid="models-pick" className="w-60 max-w-full flex-none" listWidth={320}
      value={<span className={cn('truncate', row.group && !row.chosen && 'text-muted')} data-testid="models-words" data-code>{row.words}</span>}
      placeholder="Search, or type a model" query={query} onQuery={setQuery} onPick={onPick}
      sections={modelOptions(row, view, query).map((s) => ({
        title: s.title,
        items: s.options.map((o) => ({ key: o.key, label: <span data-code>{o.label}</span>, detail: o.detail && <span data-code>{o.detail}</span>,
          trail: o.current && <Check className="size-3.5 text-muted" aria-label="Chosen" /> })),
        note: s.setUp && (
          <span className="flex items-center gap-1.5">
            Not set up
            {onSetUp && <Button variant="link" className="h-auto p-0 text-[12px]" onClick={() => onSetUp(s.setUp!)} data-testid="models-pick-set-up">Set up</Button>}
          </span>
        )
      }))} />
  )
}

/** The effort: what is set, or auto, with what that is today. */
function Effort({ row, label, onChange }: { row: ModelRow; label?: string; onChange: (effort: string) => void }) {
  if (!row.efforts.length) return label ? null : <span className="w-36 flex-none" aria-hidden />
  return (
    <span className="flex flex-none items-center gap-2">
      {label}
      {/* Beside a step's model field, as tall as it. */}
      <Select className={cn('w-36', !label && 'h-9 text-[13px]')} value={row.effort} aria-label={`${row.label}: effort`} onChange={(e) => onChange(e.target.value)} data-testid="models-effort">
        <option value="">{row.auto ? `Auto · ${row.auto}` : 'Auto'}</option>
        {row.efforts.map((x) => <option key={x} value={x}>{x}</option>)}
      </Select>
    </span>
  )
}
