// Which AI runs what on a machine (design.md section 33): the Models section of a machine's page, from
// `flow models --json` there (GET /api/machine/models). The roles, their words and what "Use recommended" picks all
// come from the engine's one table (lib/flowrunners.py ROLES); this file only turns them into what each row shows and
// what a change sends back. Pure, for the tests.
import { weekWords, type UsageSum } from './usage'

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
  /** What it used on this machine over the last 7 days (lib/flowusage.py), null when it ran nothing; an older Flow
   * leaves it out. */
  week?: UsageSum | null
}

export interface ModelsTool {
  id: ToolId
  title: string
  caps: string[]
  efforts: string[]
  /** Model ids to suggest (the field takes any). */
  models: string[]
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
  /** Model ids to suggest for the chosen tool. */
  suggestions: string[]
  /** The recommendation, when it differs from what is set. */
  recommend: { words: string; tip: string; spec: ModelSpec } | null
  /** What the chosen tool can't do for these steps. */
  warnings: string[]
  /** The tool it runs on is not installed or signed in on this machine. */
  notSetUp: ToolId | null
  /** "Last 7 days: 1.2M tokens, about $3.40", so the effort chosen can be judged; null when it ran nothing. */
  week: string | null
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
    // Nothing to recommend when it is already that: set so, or unset and running so today.
    recommend: r.recommended && !same(r.recommended, r.set ?? (r.mixed && r.mixed.length > 1 ? null : r.effective))
      ? { words: specWords(r.recommended, view), tip: r.tip, spec: r.recommended } : null,
    warnings: runs ? r.warnings[runs] ?? [] : [],
    notSetUp: runs && !ready(view.tools.find((t) => t.id === runs)) ? runs : null,
    week: weekWords(r.week)
  }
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

/** The tools setup asks about, in the words it shows them in. */
export const AI_TOOLS: { id: ToolId; title: string; account: string }[] = [
  { id: 'claude', title: 'Claude Code', account: 'Anthropic account' },
  { id: 'codex', title: 'Codex', account: 'OpenAI account' },
  { id: 'gemini', title: 'Gemini CLI', account: 'Google account' }
]
