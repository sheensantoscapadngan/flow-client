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
  /** What this machine's settings say, or null for Flow's own choice. */
  set: ModelSpec | null
  /** What Flow runs today: `source` stage | role | follows | default | flow. Null only for the Second look where no
   * tool other than Code review's is set up: its lane can't run there. */
  effective: (ModelSpec & { source: string }) | null
  /** The Second look: another tool than Code review's, for Bugs, second look and lanes of one's own set to run there.
   * Absent from an older engine, which has no such role. */
  second?: boolean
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
  /** The tools this person uses here ("agent_tools", else the ones installed here; none: Claude Code). */
  used: ToolId[]
  used_set?: boolean
}

/** The roles a Flow before this API level (lib/flowops.py API_LEVEL) doesn't have: it refuses a setting naming one. */
export const ROLE_SINCE: Record<string, number> = { testing: 26, second_look: 28 }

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

/** The tool picker's options: each tool, those not set up on the machine not choosable (said in the option). */
export function toolOptions(view: ModelsView): { value: string; label: string; disabled: boolean }[] {
  return view.tools.map((t) => ({ value: t.id, label: ready(t) ? t.title : `${t.title} (not set up)`, disabled: !ready(t) }))
}

const titleOf = (view: ModelsView, id: ToolId) => view.tools.find((t) => t.id === id)?.title ?? AI_TOOLS.find((t) => t.id === id)?.title ?? id

/** Whether the Second look can run here (lib/flowrunners.py: a tool other than Code review's, installed and used),
 * the tool it runs on (`on`) and the main reviewer's (`main`, Code review's), in words; and when it can't, the tool
 * Set up offers: the first, in Flow's order, that isn't Code review's. Ready, with nothing to set up, where this Flow
 * has no Second look at all (an older one). Bugs, second look and lanes of one's own set to run there say
 * so in Settings' lane list. */
export function secondLook(view: ModelsView | null | undefined): { ready: boolean; on: string | null; main: string | null; setUp: ToolId | null } {
  const row = view?.roles.find((r) => r.id === 'second_look')
  const reviewer = view?.roles.find((r) => r.id === 'code_review')?.effective?.runner
  const main = view && reviewer ? titleOf(view, reviewer) : null
  if (!view || !row) return { ready: true, on: null, main, setUp: null }
  if (row.effective) return { ready: true, on: titleOf(view, row.effective.runner), main, setUp: null }
  return { ready: false, on: null, main, setUp: AI_TOOLS.map((t) => t.id).find((t) => t !== reviewer) ?? null }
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
  /** What runs, as the three fields show it: the tool, its model and effort ('' where the tool's own default runs).
   * Set or not, the fields always say what runs. */
  tool: ToolId
  model: string
  effort: string
  /** The tool chosen for this row, or null while Flow chooses (Reset puts it back). */
  chosen: ToolId | null
  /** The Second look with no other tool than Code review's set up: nothing runs, so the Models page leaves the row
   * out (Settings' lane list says so, with Set up). A machine's page still lists it when set to a tool not set up. */
  hidden: boolean
  /** The Second look set to a tool it can't run on now, so it runs on another: why, in words. */
  instead: string | null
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
  const eff = r.effective
  // The Second look runs elsewhere than set when its tool is Code review's or isn't installed here (the engine's
  // rule): the fields say what runs, and a line says why.
  const moved = Boolean(r.second && r.set && eff && eff.runner !== r.set.runner)
  // What runs: what is set, else what Flow runs today (from Default, or the settings Flow had before roles).
  const shown: ModelSpec = (moved ? eff : r.set ?? eff) ?? { runner: view.used[0] ?? 'claude' }
  const runs = shown.runner
  const tool = view.tools.find((t) => t.id === runs)
  const reviewer = view.roles.find((x) => x.id === 'code_review')?.effective?.runner
  return {
    id: r.id,
    label: r.label,
    hint: r.hint,
    tool: runs,
    model: shown.model ?? '',
    effort: shown.effort ?? '',
    chosen: r.set?.runner ?? null,
    hidden: Boolean(r.second && !eff),
    instead: moved ? `Set to ${titleOf(view, r.set!.runner)}, which ${r.set!.runner === reviewer ? 'Code review runs on' : 'isn\'t installed here'}, so it runs on ${titleOf(view, runs)}.` : null,
    efforts: tool?.efforts ?? [],
    suggestions: tool?.models ?? [],
    notes: Object.fromEntries((tool?.offers ?? []).map((m) => [m.id, offerNote(m)]).filter(([, note]) => note)),
    ran: r.ran?.model && r.ran.model !== shown.model ? `Last ran on ${r.ran.model}` : null,
    newer: r.set && r.newer && !moved ? { says: `${tool?.title ?? r.set.runner} now offers ${r.newer.name}.`, spec: { ...r.set, model: r.newer.model } } : null,
    // Nothing to recommend when it is already that: set so, or unset and running so today.
    recommend: r.recommended && !same(r.recommended, r.set ?? eff)
      ? { words: specWords(r.recommended, view), tip: r.tip, spec: r.recommended } : null,
    warnings: r.warnings[runs] ?? [],
    notSetUp: (eff || r.set) && !ready(tool) ? runs : null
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
 * as it runs, with the one change. Another tool keeps no model or effort of the old one's. */
export function changed(row: RoleRow, field: 'tool' | 'model' | 'effort', value: string, view: ModelsView): ModelSpec | null {
  if (field === 'tool') return value ? { runner: value as ToolId, model: null, effort: null } : null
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

/** "a", "a and b", "a, b and c". */
const listed = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** What a role does, in setup's words: the three a person picks tools for first, then the rest. */
const PART: [string, string[]][] = [
  ['build', ['plans', 'builds']],
  ['code_review', ['reviews every change']],
  ['second_look', ['gives every change a second look at bugs']]
]
const OTHER_PART: [string, string][] = [
  ['default', 'answers your chats'], ['testing', 'tests your changes'], ['plan_review', 'reviews your plans'],
  ['writeups', 'writes up your changes']
]

/**
 * What one AI tool does for the person, said on setup's sign-in step: from the roles each tool runs (doctor's
 * agents.chosen `roles`, by lib/flowrunners.py's rule, the one the Models page shows), so it follows their settings
 * and never assumes a mix they didn't choose. "Codex reviews every change, as the main reviewer, with your OpenAI
 * account." An older Flow that doesn't say: only the account.
 */
export function toolPart(id: ToolId, roles: Partial<Record<ToolId, string[]>> | null | undefined): string {
  const t = AI_TOOLS.find((x) => x.id === id) ?? { title: id, account: 'account' }
  const mine = roles?.[id]
  if (!roles || !mine) return `${t.title} works with your ${t.account}.`
  // "As the main reviewer" only where another tool takes the second look; with one tool, it simply reviews.
  const main = mine.includes('code_review') && Object.values(roles).some((r) => r?.includes('second_look'))
  const parts = PART.filter(([r]) => mine.includes(r)).flatMap(([, words]) => words)
  const rest = OTHER_PART.filter(([r]) => mine.includes(r)).map(([, words]) => words)
  const said = parts.length ? listed(parts) + (main ? ', as the main reviewer' : '') : listed(rest)
  return said ? `${t.title} ${said}, with your ${t.account}.`
    : `Nothing runs on ${t.title} until you pick it for a role in Settings. It signs in with your ${t.account}.`
}

/** Setup's AI tools question, in words true whichever tools are chosen (lib/flowrunners.py's rule). */
export const AI_TOOLS_WHY = 'Which AI tools do you use? Flow sets up only those, and runs everything on them. ' +
  'With two or more, every change also gets a second look at its bugs from another one.'
