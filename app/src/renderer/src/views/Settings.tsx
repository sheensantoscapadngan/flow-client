// Settings (design.md section 34): one setup for every machine. Models (which AI runs each step) and Review lanes
// (which reviews run on a change, for every repository or one, and lanes of one's own); Testing (whether Flow sets up a
// blocked test by itself, design.md section 19); then Troubleshooting (Flow's own
// logs for its developer, components/Troubleshooting.tsx); last, About Flow (this app's version and its update, section 35). Each change saves on This Mac
// at once and goes to every other machine that answers, so a card runs the same wherever it runs; a machine that
// didn't take it says so here, with Try again. A machine's own page keeps only what is about that machine: its checks,
// its AI tools, and what runs there.
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { choiceFor, choiceLine, laneRepos, toggled, type Lane, type LaneScope, type LanesPatch, type LanesView } from '../../../shared/lanes'
import { wholeModels, type ModelsView } from '../../../shared/models'
import type { MachineEntry } from '../../../shared/machines'
import { AUTO_SHOW_MAX } from '../../../shared/showit'
import type { TestingSettings } from '../../../shared/unblock'
import type { TaskSummary } from '../../../shared/types'
import { flow } from '../api'
import { useMachines } from '../components/Machines'
import { PANEL, Section } from '../components/MachinePage'
import { ModelsSection } from '../components/Models'
import { Troubleshooting } from '../components/Troubleshooting'
import { AboutFlow } from '../components/Update'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { cn } from '../ui/cn'
import { Page, PageHeader } from '../ui/page'
import { THIS_MACHINE } from '../os'

const FIELD = 'rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60'

/** The other machines a setting goes to: linked, answering, and running a Flow the app can talk to. */
export function otherMachines(list: MachineEntry[] | undefined): { id: string; name: string }[] {
  return (list ?? []).filter((m) => !m.this && m.reachable && m.capacity).map((m) => ({ id: m.id, name: m.name }))
}

/** Gives every other machine This Mac's whole setting: Models and Review lanes, as they are. Returns the machines that
 * didn't take it, with why. */
export async function giveEveryMachine(others: { id: string; name: string }[], what: { models?: ModelsView; lanes?: LanesView; testing?: TestingSettings }) {
  const failed: { name: string; error: string }[] = []
  await Promise.all(others.map(async (m) => {
    const errors: string[] = []
    if (what.models) {
      const r = await flow().setModels(m.id, wholeModels(what.models))
      if (!r.ok) errors.push(r.error ?? 'Models were not saved.')
    }
    if (what.lanes) {
      const r = await flow().setLanes(m.id, { replace: what.lanes.stored }, [])
      if (!r.ok) errors.push(r.error ?? 'Review lanes were not saved.')
    }
    if (what.testing) {
      const r = await flow().setTesting(m.id, what.testing)
      if (!r.ok) errors.push(r.error ?? 'Testing was not saved.')
    }
    if (errors.length) failed.push({ name: m.name, error: errors[0] })
  }))
  return failed
}

/**
 * Keeps every linked machine on This Mac's settings without anyone opening Settings: when a machine answers for the
 * first time this session (a new one, or one back from sleep), it gets what This Mac has set of Models and Review lanes.
 * Demo data keeps one setting for all, so it has nothing to give.
 */
export function useSettingsEverywhere(enabled: boolean) {
  const [machines] = useMachines()
  const given = useRef(new Set<string>())
  const others = otherMachines(machines)
  const due = others.filter((m) => !given.current.has(m.id))
  const key = due.map((m) => m.id).join(',')
  useEffect(() => {
    if (!enabled || !due.length) return
    due.forEach((m) => given.current.add(m.id))
    void (async () => {
      const [models, lanes, testing] = await Promise.all([flow().models(null), flow().lanes(null, []), flow().testing(null)])
      // Only what This Mac has set: a Mac with nothing chosen never wipes what a server was given by hand. Testing is
      // on unless someone turned it off, so only off is given.
      const what = {
        models: models.ok && models.value && (models.value.used_set || models.value.roles.some((r) => r.set)) ? models.value : undefined,
        lanes: lanes.ok && lanes.value && Object.keys(lanes.value.stored ?? {}).length ? lanes.value : undefined,
        testing: testing.ok && testing.value && (!testing.value.auto_setup || testing.value.auto_show === false) ? testing.value : undefined
      }
      if (!what.models && !what.lanes && !what.testing) return
      // One that didn't take it is asked again when it next answers.
      const failed = new Set((await giveEveryMachine(due, what)).map((f) => f.name))
      due.filter((m) => failed.has(m.name)).forEach((m) => given.current.delete(m.id))
    })()
    // `due` is read through `key`: it changes exactly when a machine is new to this session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key])
}

export function Settings({ tasks }: { tasks: TaskSummary[] | undefined }) {
  const [machines] = useMachines()
  const others = useMemo(() => otherMachines(machines), [machines])
  const [failed, setFailed] = useState<{ name: string; error: string }[]>([])
  const [retrying, setRetrying] = useState(false)
  const latest = useRef<{ models?: ModelsView; lanes?: LanesView; testing?: TestingSettings }>({})
  const give = useCallback(async (what: { models?: ModelsView; lanes?: LanesView; testing?: TestingSettings }) => {
    latest.current = { ...latest.current, ...what }
    if (others.length) setFailed(await giveEveryMachine(others, what))
  }, [others])
  const retry = async () => {
    setRetrying(true)
    const [models, lanes, testing] = await Promise.all([flow().models(null), flow().lanes(null, []), flow().testing(null)])
    setFailed(await giveEveryMachine(others, { models: models.ok ? models.value : undefined, lanes: lanes.ok ? lanes.value : undefined,
      testing: testing.ok && testing.value ? testing.value : undefined }))
    setRetrying(false)
  }
  // "This Mac and mini", "This Mac, mini and build-box", or a count past three.
  const names = [THIS_MACHINE, ...others.map((m) => m.name)]
  const where = names.length > 4 ? `${THIS_MACHINE} and ${others.length} other machines`
    : names.length === 1 ? THIS_MACHINE : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return (
    <Page narrow data-testid="settings">
      <PageHeader title="Settings" />
      <p className="mt-0 mb-5 px-1 text-[13px] text-muted" data-testid="settings-where">
        The same on every machine. Changes save at once and apply to {where}.
      </p>
      {failed.length > 0 && (
        <div className="mb-5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] border border-border bg-surface px-4 py-2.5 text-[13px]" role="status" data-testid="settings-not-everywhere">
          <span className="size-1.5 flex-none rounded-full bg-needs" aria-hidden />
          <span className="min-w-0 flex-1">
            {failed.map((f) => f.name).join(', ')} didn't take the last change. <span className="text-muted">{failed[0].error}</span>
          </span>
          <Button size="sm" loading={retrying} onClick={() => void retry()} data-testid="settings-retry">Try again</Button>
        </div>
      )}
      <ModelsSection machine={null} where={THIS_MACHINE} onSaved={(models) => void give({ models })} />
      <LanesSection tasks={tasks} onSaved={(lanes) => void give({ lanes })} />
      <TestingSection onSaved={(testing) => void give({ testing })} />
      <Troubleshooting />
      <AboutFlow />
    </Page>
  )
}

/**
 * Testing: whether Flow sets up a blocked test by itself after a pass (a stand-in, a client or script of its own, a
 * container) before it becomes the person's step. Hidden when This Mac's Flow is too old to have it.
 */
function TestingSection({ onSaved }: { onSaved: (testing: TestingSettings) => void }) {
  const [value, setValue] = useState<TestingSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    flow().testing(null).then((r) => alive && r.ok && r.value && setValue(r.value), () => {})
    return () => { alive = false }
  }, [])
  if (!value) return null
  // Both go with every change, so a Flow that knows only the first still takes it.
  const toggle = async (patch: Partial<TestingSettings>) => {
    setSaving(true)
    setError(null)
    const r = await flow().setTesting(null, { ...value, ...patch })
    setSaving(false)
    if (r.ok && r.value) {
      setValue(r.value)
      onSaved(r.value)
    } else setError(r.error ?? 'That was not saved.')
  }
  return (
    <Section title="Testing" testid="testing">
      <ul className={PANEL}>
        <li className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-[13px]" data-testid="testing-auto-setup">
          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
            <Checkbox className="mt-0.5" checked={value.auto_setup} disabled={saving} onChange={(e) => void toggle({ auto_setup: e.target.checked })}
              data-testid="testing-auto-setup-toggle" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">Set up a blocked test by itself</span>
              <span className="text-[12px] text-muted">
                When a test needs something Flow can build, such as a stand-in service, a client or a container, Flow sets it up for that change and tests again before asking you. It still asks first when it needs your account, a device, a secret or a decision.
              </span>
            </span>
          </label>
        </li>
        {value.auto_show !== undefined && (
          <li className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-[13px]" data-testid="testing-auto-show">
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
              <Checkbox className="mt-0.5" checked={value.auto_show} disabled={saving} onChange={(e) => void toggle({ auto_show: e.target.checked })}
                data-testid="testing-auto-show-toggle" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium">Show behaviours working by itself</span>
                <span className="text-[12px] text-muted">
                  When a change's behaviours are only found in the code, Flow tests them in the app with screenshots once the code has been quiet for a while, once for each version of the code. Up to {AUTO_SHOW_MAX} at a time; for more, it asks you first.
                </span>
              </span>
            </label>
          </li>
        )}
      </ul>
      {error && <p className="mt-2 mb-0 px-1 text-[12px] text-failed" role="alert" data-testid="testing-error">{error}</p>}
    </Section>
  )
}

/** Review lanes: for every repository or one, a preset or lanes picked one by one, and lanes of one's own. */
function LanesSection({ tasks, onSaved }: { tasks: TaskSummary[] | undefined; onSaved: (view: LanesView) => void }) {
  const repos = useMemo(() => laneRepos(tasks ?? []), [tasks])
  const repoKey = repos.join('\n')
  const [view, setView] = useState<LanesView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<LaneScope>('default')
  const [saving, setSaving] = useState(false)
  const [rowError, setRowError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    let alive = true
    flow().lanes(null, repos).then((r) => {
      if (!alive) return
      if (r.ok && r.value) setView(r.value)
      else setError(r.error ?? 'Flow did not answer.')
    }, (e) => alive && setError(String(e)))
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoKey])

  const save = async (patch: LanesPatch) => {
    setSaving(true)
    setRowError(null)
    const r = await flow().setLanes(null, patch, repos)
    setSaving(false)
    if (r.ok && r.value) {
      setView(r.value)
      onSaved(r.value)
      return true
    }
    setRowError(r.error ?? 'That was not saved.')
    return false
  }

  if (error) {
    return (
      <Section title="Review lanes" testid="lanes">
        <p className="m-0 rounded-[10px] border border-dashed border-border px-4 py-3 text-[13px] text-muted" data-testid="lanes-error">{error}</p>
      </Section>
    )
  }
  if (!view) return null
  const choice = choiceFor(view, scope)
  const at = scope === 'default' ? {} : { scope }
  const own = view.lanes.filter((l) => l.custom)
  const repoChoices = view.repos
  return (
    <Section title="Review lanes" testid="lanes"
      aside={<span className="min-w-0 truncate text-[12px] text-muted">Which reviews run on a change</span>}>
      <ul className={PANEL}>
        <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 text-[13px]" data-testid="lanes-scope-row">
          <span className="flex-none text-muted">For</span>
          <select className="h-7 max-w-[260px] min-w-0 rounded-md border border-border bg-surface px-2 text-[12px] text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
            value={scope} onChange={(e) => (setScope(e.target.value), setRowError(null))} aria-label="Which repositories" data-testid="lanes-scope">
            <option value="default">Every repository</option>
            {repoChoices.map((r) => <option key={r.repo} value={r.repo}>{r.repo}{r.own ? ' · its own' : ''}</option>)}
          </select>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted" data-testid="lanes-choice">
            {scope === 'default'
              ? `${choiceLine(view, choice)}, unless a repository has its own`
              : choice.own ? choiceLine(view, choice) : `Follows every repository's: ${choiceLine(view, choice)}. A change here gives it its own.`}
          </span>
          {scope !== 'default' && choice.own && (
            <Button variant="link" className="text-[12px] text-muted" disabled={saving} onClick={() => void save({ scope, inherit: true })} data-testid="lanes-inherit">
              Follow every repository's
            </Button>
          )}
        </li>
        <li className="flex min-w-0 flex-col gap-2 px-4 py-3 text-[13px]" data-testid="lanes-presets">
          <div className="segmented self-start" role="radiogroup" aria-label="Preset">
            {view.presets.map((p) => (
              <button key={p.id} type="button" role="radio" aria-checked={choice.preset === p.id} className={cn(choice.preset === p.id && 'on')} disabled={saving}
                onClick={() => choice.preset !== p.id && void save({ ...at, preset: p.id })} data-testid="lanes-preset" data-preset={p.id}>
                {p.name}
              </button>
            ))}
          </div>
          <span className="text-[12px] text-muted" data-testid="lanes-preset-says">
            {view.presets.find((p) => p.id === choice.preset)?.says ?? 'Lanes picked one by one.'}
          </span>
        </li>
        {view.lanes.map((l) => (
          <LaneItem key={l.id} lane={l} on={choice.on.includes(l.id)} last={choice.on.length === 1 && choice.on[0] === l.id} busy={saving}
            onToggle={(want) => void save({ ...at, on: toggled(choice.on, l.id, want) })}
            onEdit={l.custom ? (edit) => save({ edit: { id: l.id, ...edit } }) : undefined}
            onRemove={l.custom ? () => void save({ remove: l.id }) : undefined} />
        ))}
        <li className="flex min-w-0 flex-col gap-2 px-4 py-2.5 text-[13px]" data-testid="lanes-add-row">
          {adding ? (
            <LaneForm action="Add" busy={saving} onCancel={() => setAdding(false)}
              onKeep={async (name, look_for) => (await save({ ...at, add: { name, look_for } })) && setAdding(false)} />
          ) : (
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
              <Button variant="ghost" size="sm" className="-ml-2" disabled={saving || own.length >= view.custom_max} onClick={() => setAdding(true)} data-testid="lanes-add">
                <Plus /> Add a lane
              </Button>
              <span className="text-[12px] text-muted">
                {own.length >= view.custom_max ? `At most ${view.custom_max} of your own.` : 'A review of your own, in plain words: what it should look for.'}
              </span>
            </div>
          )}
        </li>
      </ul>
      {rowError && <p className="mt-2 mb-0 px-1 text-[12px] text-failed" data-testid="lanes-error-line">{rowError}</p>}
      <p className="mt-2 mb-0 px-1 text-[12px] text-muted">From the next review on. A review already done keeps the lanes it ran.</p>
    </Section>
  )
}

function LaneItem({ lane, on, last, busy, onToggle, onEdit, onRemove }: {
  lane: Lane; on: boolean; last: boolean; busy: boolean; onToggle: (on: boolean) => void
  onEdit?: (edit: { name: string; look_for: string }) => Promise<boolean>; onRemove?: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  if (editing && onEdit) {
    return (
      <li className="px-4 py-2.5" data-testid="lane" data-lane={lane.id}>
        <LaneForm action="Save" name={lane.name} lookFor={lane.look_for ?? lane.says} busy={busy} onCancel={() => setEditing(false)}
          onKeep={async (name, look_for) => (await onEdit({ name, look_for })) && setEditing(false)} />
      </li>
    )
  }
  return (
    <li className="group flex min-w-0 items-start gap-3 px-4 py-2.5 text-[13px]" data-testid="lane" data-lane={lane.id} data-on={on || undefined}>
      <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
        <Checkbox className="mt-0.5" checked={on} disabled={busy || last} onChange={(e) => onToggle(e.target.checked)}
          title={last ? 'At least one lane stays on' : undefined} data-testid="lane-toggle" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className={cn('font-medium', !on && 'text-muted')}>{lane.name}{lane.custom && <span className="ml-1.5 text-[12px] font-normal text-muted">Yours</span>}</span>
          <span className="line-clamp-2 text-[12px] text-muted">{lane.says}</span>
        </span>
      </label>
      {onEdit && onRemove && (removing ? (
        <span className="flex flex-none items-center gap-2 text-[12px]" data-testid="lane-removing">
          <span className="text-muted">Remove it everywhere?</span>
          <Button variant="link" className="text-[12px] text-failed" disabled={busy} onClick={onRemove} data-testid="lane-remove-yes">Remove</Button>
          <Button variant="link" className="text-[12px] text-muted" onClick={() => setRemoving(false)}>Keep</Button>
        </span>
      ) : (
        <span className="flex flex-none items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <Button variant="ghost" size="icon" aria-label={`Edit ${lane.name}`} disabled={busy} onClick={() => setEditing(true)} data-testid="lane-edit"><Pencil /></Button>
          <Button variant="ghost" size="icon" aria-label={`Remove ${lane.name}`} disabled={busy} onClick={() => setRemoving(true)} data-testid="lane-remove"><Trash2 /></Button>
        </span>
      ))}
    </li>
  )
}

function LaneForm({ action, name: name0 = '', lookFor: look0 = '', busy, onKeep, onCancel }: {
  action: string; name?: string; lookFor?: string; busy: boolean
  onKeep: (name: string, lookFor: string) => Promise<unknown>; onCancel: () => void
}) {
  const [name, setName] = useState(name0)
  const [look, setLook] = useState(look0)
  const ready = name.trim() && look.trim()
  const keep = () => ready && void onKeep(name.trim(), look.trim())
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="lane-form"
      onKeyDown={(e) => {
        if (e.key === 'Escape') (e.preventDefault(), onCancel())
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) (e.preventDefault(), keep())
      }}>
      <input className={cn(FIELD, 'max-w-[320px]')} value={name} maxLength={40} autoFocus placeholder="Name, e.g. Rate limits" aria-label="Lane name"
        onChange={(e) => setName(e.target.value)} data-testid="lane-name" />
      <textarea className={cn(FIELD, 'resize-y')} rows={3} value={look} maxLength={1000} aria-label="What it looks for"
        placeholder="What it should look for, e.g. Every new public endpoint has a rate limit, and a test that hits it."
        onChange={(e) => setLook(e.target.value)} data-testid="lane-look-for" />
      <div className="flex items-center gap-2">
        <Button variant="default" size="sm" loading={busy} disabled={!ready} onClick={keep} kbd="⌘↵" data-testid="lane-keep">{action}</Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}
