// Which AI runs what on a machine (design.md section 33): the Models section of a machine's page, from
// `flow models --json` there (GET /api/machine/models). The roles, their words and what "Use recommended" picks all
// come from the engine's one table (lib/flowrunners.py ROLES); this file only turns them into what each row shows and
// what a change sends back. The models to choose from come from each tool, asked by the engine (lib/flowmodels.py):
// Flow keeps no list of its own, here or there. Pure, for the tests.

export type ToolId = 'claude' | 'codex' | 'gemini'

/** A role's setting: the tool, and its model and effort (null: the tool's own default). */
export interface ModelSpec {
  runner: ToolId
  model?: string | null
  effort?: string | null
}

export interface ModelsRole {
  id: string
  label: string
  hint: string
  tip: string
  /** Code review: unset, each review runs on the tool it was made for (Flow's mix). */
  mix: boolean
  /** What this machine's settings say, or null for Flow's own choice. */
  set: ModelSpec | null
  /** What Flow runs today: `source` stage | role | default | mix | flow. */
  effective: ModelSpec & { source: string }
  /** Flow's mix, unset: the tools its reviews run on. */
  mixed: ToolId[] | null
  /** What "Use recommended" sets, from the tools set up here; null when none is. */
  recommended: ModelSpec | null
  /** Per tool: what it can't do for this role's steps, in plain lines. */
  warnings: Partial<Record<ToolId, string[]>>
  /** The role's last run, while it is still set as it was then: the exact model the tool reported (null when the
   * tool reports none). Absent from an older engine. */
  ran?: { runner: ToolId; asked?: string | null; model?: string | null } | null
  /** The person chose an exact model, and the tool now has another for that family: what to move to (`model`: the
   * family's moving name, or the model the tool says replaces it) and its name. */
  newer?: { model: string; name: string; resolves?: string | null } | null
}

/** On a card's stop (bin/flow model_stop_view): the run's tool refused the model a role is set to. `switch`: the
 * role's setting on its family's current model (the tool's moving name, or its own default), in `to`'s words. */
export interface RefusedModel {
  role: string
  label: string
  tool: ToolId
  model: string
  to: string
  switch: ModelSpec
}

/** One model a tool offers (lib/flowmodels.py): `moving` follows the newest of its family, and `resolves` is the exact
 * model it stands for today, when the tool says. */
export interface ModelOffer {
  id: string
  name?: string | null
  resolves?: string | null
  moving?: boolean
}

/** Whether a tool accepts a model (`flow models check`): `says` is the plain line; `runs_as` the exact model a moving
 * name runs as today. `unchecked`: the check never got an answer (not signed in, no network), no verdict on the model. */
export interface ModelCheck {
  runner: ToolId
  model: string
  outcome: 'accepted' | 'unknown' | 'unavailable' | 'unchecked'
  says: string
  runs_as?: string | null
}

export interface ModelsTool {
  id: ToolId
  title: string
  caps: string[]
  efforts: string[]
  /** The models the tool offers, as ids (the field takes any the tool accepts). */
  models: string[]
  /** The same with each one's name and what a moving name stands for today. Absent from an older engine. */
  offers?: ModelOffer[]
  /** `tool`: asked of the tool itself; `fallback`: it couldn't be asked, so Flow's own short list. */
  models_from?: 'tool' | 'fallback'
  installed?: boolean
  signed_in?: boolean
  used?: boolean
}

export interface ModelsView {
  roles: ModelsRole[]
  tools: ModelsTool[]
  /** The tools this person uses here ("agent_tools", else Flow's usual pair). */
  used: ToolId[]
  used_set?: boolean
}

/** The roles a Flow before this API level (lib/flowops.py API_LEVEL) doesn't have: it refuses a setting naming one. */
export const ROLE_SINCE: Record<string, number> = { testing: 26 }

/** The whole setting as this view has it, for another machine to take as it is: every role (null where Flow
 * chooses) and, when chosen here, the tools used. `api`: that machine's level, when known; the roles it doesn't have
 * yet are left out (its own steps for them keep running as they did there). */
export function wholeModels(view: ModelsView, api?: number | null): ModelsPatch {
  const knows = (id: string) => typeof api !== 'number' || api >= (ROLE_SINCE[id] ?? 0)
  return {
    roles: Object.fromEntries(view.roles.filter((r) => knows(r.id)).map((r) => [r.id, r.set])),
    ...(view.used_set ? { tools: view.used } : {})
  }
}

/** A change from the page: roles to set (null puts one back to Flow's choice), and the tools used here. */
export interface ModelsPatch {
  roles?: Record<string, ModelSpec | null>
  tools?: ToolId[]
}

export const ready = (t: ModelsTool | undefined) => Boolean(t?.installed && t?.signed_in)

/** The tool picker's value for Code review's mix: each review on the tool it was made for. */
export const MIX = 'mix'

/** The tool picker's options: Code review's mix first where the row has one, then each tool, those not set up on the
 * machine not choosable. */
export function toolOptions(view: ModelsView, row?: Pick<RoleRow, 'mix'>): { value: string; label: string; disabled: boolean }[] {
  return [
    ...(row?.mix ? [{ value: MIX, label: row.mix, disabled: false }] : []),
    ...view.tools.map((t) => ({ value: t.id, label: ready(t) ? t.title : `${t.title} (not set up)`, disabled: !ready(t) }))
  ]
}

/** "Claude Code · claude-opus-5-5 · high"; a model left out is the tool's own. */
export function specWords(spec: ModelSpec | null | undefined, view: ModelsView): string {
  if (!spec) return ''
  const tool = view.tools.find((t) => t.id === spec.runner)?.title ?? spec.runner
  return [tool, spec.model || 'its default model', spec.effort].filter(Boolean).join(' · ')
}

const same = (a: ModelSpec | null | undefined, b: ModelSpec | null | undefined) =>
  Boolean(a && b) && a!.runner === b!.runner && (a!.model || null) === (b!.model || null) && (a!.effort || null) === (b!.effort || null)

export interface RoleRow {
  id: string
  label: string
  hint: string
  /** What runs, as the three fields show it: the tool (MIX for Code review's mix), its model and effort ('' where
   * the tool's own default runs). Set or not, the fields always say what runs. */
  tool: ToolId | typeof MIX
  model: string
  effort: string
  /** The tool chosen for this row, or null while Flow chooses (Reset puts it back). */
  chosen: ToolId | null
  /** Code review's mix in words ("Claude Code and Codex"), when the row can take it; null otherwise. */
  mix: string | null
  /** The efforts the chosen tool takes (none: no effort picker). */
  efforts: string[]
  /** The models the chosen tool offers, as ids. */
  suggestions: string[]
  /** Beside a suggestion: what a moving name stands for today, else the tool's own name for it. */
  notes: Record<string, string>
  /** "Last ran on claude-opus-5-5": the exact model the tool reported, when the field doesn't already say it. */
  ran: string | null
  /** The tool has another model for the family of the one chosen: the line, and what Switch sets. */
  newer: { says: string; spec: ModelSpec } | null
  /** The recommendation, when it differs from what is set. */
  recommend: { words: string; tip: string; spec: ModelSpec } | null
  /** What the chosen tool can't do for these steps. */
  warnings: string[]
  /** The tool it runs on is not installed or signed in on this machine. */
  notSetUp: ToolId | null
}

/** One role's row: what it is set to, what runs today, the recommendation and what to warn about. */
export function roleRow(r: ModelsRole, view: ModelsView): RoleRow {
  const mixing = !r.set && Boolean(r.mixed && r.mixed.length > 1)
  const runs = r.set?.runner ?? (mixing ? null : r.effective.runner)
  // What runs: what is set, else what Flow runs today (from Default, or the settings Flow had before roles).
  const shown = r.set ?? r.effective
  const tool = view.tools.find((t) => t.id === shown.runner)
  const pair = r.mixed && r.mixed.length > 1 ? r.mixed : view.used.length > 1 ? view.used : null
  return {
    id: r.id,
    label: r.label,
    hint: r.hint,
    tool: mixing ? MIX : shown.runner,
    model: mixing ? '' : shown.model ?? '',
    effort: mixing ? '' : shown.effort ?? '',
    chosen: r.set?.runner ?? null,
    mix: r.mix && pair ? pair.map((id) => view.tools.find((t) => t.id === id)?.title ?? id).join(' and ') : null,
    efforts: mixing ? [] : tool?.efforts ?? [],
    suggestions: mixing ? [] : tool?.models ?? [],
    notes: mixing ? {} : Object.fromEntries((tool?.offers ?? []).map((m) => [m.id, offerNote(m)]).filter(([, note]) => note)),
    ran: !mixing && r.ran?.model && r.ran.model !== shown.model ? `Last ran on ${r.ran.model}` : null,
    newer: r.set && r.newer ? { says: `${tool?.title ?? r.set.runner} now offers ${r.newer.name}.`, spec: { ...r.set, model: r.newer.model } } : null,
    // Nothing to recommend when it is already that: set so, or unset and running so today.
    recommend: r.recommended && !same(r.recommended, r.set ?? (r.mixed && r.mixed.length > 1 ? null : r.effective))
      ? { words: specWords(r.recommended, view), tip: r.tip, spec: r.recommended } : null,
    warnings: runs ? r.warnings[runs] ?? [] : [],
    notSetUp: runs && !ready(view.tools.find((t) => t.id === runs)) ? runs : null
  }
}

/** Beside a model in the list: "follows the newest · now claude-opus-5-5" for a moving name, else the tool's name. */
export function offerNote(m: ModelOffer): string {
  if (m.moving) return m.resolves ? `follows the newest · now ${m.resolves}` : 'follows the newest'
  return m.name && m.name !== m.id ? m.name : ''
}

/** What a typed model's check shows under its row. Only an accepted model is saved; the rest say so. */
export function checkLine(c: ModelCheck): { text: string; tone: 'muted' | 'needs'; saved: boolean; again: boolean } {
  const saved = c.outcome === 'accepted'
  return { text: saved ? c.says : `${c.says} Not saved.`, tone: saved ? 'muted' : 'needs', saved, again: c.outcome === 'unchecked' }
}

/** What a change to one row sends: the role's new setting (null when back to Flow's choice), and, when it names a
 * tool this machine doesn't use yet, that tool added to the ones it uses (so its checks ask for it). */
export function patchFor(view: ModelsView, role: string, spec: ModelSpec | null): ModelsPatch {
  const clean = spec ? { runner: spec.runner, model: spec.model?.trim() || null, effort: spec.effort || null } : null
  const patch: ModelsPatch = { roles: { [role]: clean } }
  if (clean && !view.used.includes(clean.runner)) patch.tools = [...view.used, clean.runner]
  return patch
}

/** A row's new setting after one of its fields changed, from what its fields show: a row Flow chose becomes chosen
 * as it runs, with the one change. Another tool keeps no model or effort of the old one's; Code review's mix is Flow's
 * own choice (null). */
export function changed(row: RoleRow, field: 'tool' | 'model' | 'effort', value: string, view: ModelsView): ModelSpec | null {
  if (field === 'tool') {
    if (!value || value === MIX) return null
    return { runner: value as ToolId, model: null, effort: null }
  }
  if (row.tool === MIX) return null
  const tool = view.tools.find((t) => t.id === row.tool)
  const effort = field === 'effort' ? value : row.effort
  return {
    runner: row.tool,
    model: field === 'model' ? value.trim() || null : row.model || null,
    effort: effort && tool?.efforts.includes(effort) ? effort : null
  }
}

/** The tools line on a machine's page: each tool, and whether it is used, set up, or neither. */
export function toolLine(view: ModelsView): { id: ToolId; title: string; state: 'ready' | 'signed-out' | 'missing'; used: boolean }[] {
  return view.tools
    .filter((t) => t.installed || view.used.includes(t.id))
    .map((t) => ({ id: t.id, title: t.title, used: view.used.includes(t.id),
      state: ready(t) ? 'ready' : t.installed ? 'signed-out' : 'missing' }))
}

/** Setup's first question: which tools come pre-checked (installed and signed in; none of them: Flow's usual pair). */
export function preChecked(tools: Partial<Record<ToolId, { installed?: boolean; signed_in?: boolean }>> | undefined): ToolId[] {
  const order: ToolId[] = ['claude', 'codex', 'gemini']
  const have = order.filter((t) => tools?.[t]?.installed && tools?.[t]?.signed_in)
  return have.length ? have : ['claude', 'codex']
}

/** A stop on a refused model, as the card's panel says it: the reason naming the tool, the model and the role, and the
 * one click that switches the role and starts the same step again (`action`, when the step can be started again). */
export function refusedModelStop(m: RefusedModel, what: string, action: string | null): { says: string; act: SwitchModelAct } {
  const tool = AI_TOOLS.find((t) => t.id === m.tool)?.title ?? m.tool
  return { says: `${what} stopped: ${tool} no longer accepts ${m.model}, the model ${m.label} is set to.`, act: switchModelAct(m, action) }
}

/** The one click for a refused model, wherever it is said (a card's stop, a review that did not finish): the role set
 * to its family's current model, then `action` started again when there is one. */
export function switchModelAct(m: RefusedModel, action: string | null): SwitchModelAct {
  return { kind: 'model', label: `Switch ${m.label} to ${m.to}${action ? ' and try again' : ''}`, doing: `Switching ${m.label} to ${m.to}…`,
    role: m.role, spec: m.switch, then: action }
}

/** The panel's button for a refused model: set the role to `spec`, then start the step again. */
export interface SwitchModelAct {
  kind: 'model'
  label: string
  /** Said at once on the click, while the setting is saved. */
  doing: string
  role: string
  spec: ModelSpec
  /** The step to start again once the role is switched; null when it can't be started from here. */
  then: string | null
}

/** The tools setup asks about, in the words it shows them in. */
export const AI_TOOLS: { id: ToolId; title: string; account: string }[] = [
  { id: 'claude', title: 'Claude Code', account: 'Anthropic account' },
  { id: 'codex', title: 'Codex', account: 'OpenAI account' },
  { id: 'gemini', title: 'Gemini CLI', account: 'Google account' }
]
