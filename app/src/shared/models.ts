// Which AI runs what on a machine (design.md section 33): the Models section of Settings, from `flow models --json`
// there (GET /api/machine/models). Three groups (Does the work, Checks the work, Small jobs), each with its steps; the
// groups, their words and what Flow picks all come from the engine's one table (lib/flowrunners.py ROLES); this file
// only turns them into what each row shows and what a change sends back. The models to choose from come from each tool,
// asked by the engine (lib/flowmodels.py): Flow keeps no list of its own, here or there. Pure, for the tests.

export type ToolId = 'claude' | 'codex' | 'antigravity' | 'gemini'

/** Whether Flow offers a tool: every one, but Gemini CLI only where it is installed or used already. Google moved its own
 * accounts from it to Antigravity, so nobody new is sent there, and nobody who works with it loses it. */
export const offered = (id: ToolId, here: { installed?: boolean; used?: boolean } | null | undefined) => id !== 'gemini' || Boolean(here?.installed || here?.used)

/** What runs a step: the tool, and its model and effort (null: the tool's own default). */
export interface ModelSpec {
  runner: ToolId
  model?: string | null
  effort?: string | null
}

/** A group's or a step's setting: a tool and model, an effort, or both. The effort is a choice of its own: with no
 * `runner`, the model stays what it is without the setting. */
export interface ModelSetting {
  runner?: ToolId | null
  model?: string | null
  effort?: string | null
}

/** The second look turned off, as the engine keeps it. */
export const OFF = { runner: 'off' } as const

/** What a change sets one to: a setting, null for back to what it follows, or off (the second look alone). */
export type ModelChoice = ModelSetting | null | typeof OFF

/** One group or one of its steps, as the engine gives it. */
export interface ModelsRole {
  id: string
  /** The group a step is in; null on a group's own row. Absent from an older engine, whose seven roles have none. */
  group?: string | null
  label: string
  hint: string
  /** What this machine's settings say, or null: a step follows its group, a group what the engine chooses for it. */
  set: ModelSetting | null
  /** What runs today: `source` stage | role (the step is set) | group (its group is) | flow. Null for the second look
   * where it is off, or where no other model than the checker's is set up. */
  effective: (ModelSpec & { source: string }) | null
  /** What it would run on with nothing set on it. Absent from an older engine. */
  pick?: (ModelSpec & { source: string }) | null
  /** The second look: one more look at bugs, by another model than the one that checks. `off`: turned off. */
  second?: boolean
  off?: boolean
  /** Per tool: what it can't do for these steps, in plain lines. */
  warnings: Partial<Record<ToolId, string[]>>
  /** The last run, while it is still set as it was then: the exact model the tool reported (null when the tool
   * reports none). */
  ran?: { runner: ToolId; asked?: string | null; model?: string | null } | null
  /** The person chose an exact model, and the tool now has another for that family: what to move to (`model`: the
   * family's moving name, or the model the tool says replaces it) and its name. */
  newer?: { model: string; name: string; resolves?: string | null } | null
}

/** On a card's stop (bin/flow model_stop_view): the run's tool refused the model set for a step or its group (`role`,
 * `label`). `switch`: that one's setting on its family's current model (the tool's moving name, or its own default), in
 * `to`'s words. */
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

/** The seven roles a Flow before the groups (lib/flowops.py API_LEVEL 33) has, and since when: it refuses a setting
 * naming anything else. */
const GROUPS_SINCE = 33
/** Since when a Flow knows Antigravity: one from before refuses a setting or a list of tools that names it. */
const ANTIGRAVITY_SINCE = 34
const OLD_ROLES: Record<string, number> = { default: 0, build: 0, testing: 26, plan_review: 0, code_review: 0, second_look: 28, writeups: 0 }

/** The whole setting as this view has it, for another machine to take as it is: every group and step (null where
 * nothing is set) and, when chosen here, the tools something runs on: one used here that nothing runs on yet is not
 * asked of a machine that may not have it. `api`: that machine's level, when known. One from before the
 * groups gets the same choice in the roles it has: there an unset plan review and unset write-ups follow the work, so
 * they are given what they run on here. */
export function wholeModels(view: ModelsView, api?: number | null): ModelsPatch {
  const knows = (t: ToolId | null | undefined) => t !== 'antigravity' || typeof api !== 'number' || api >= ANTIGRAVITY_SINCE
  const running = view.used.filter((t) => toolRuns(view, t).length)
  const used = (running.length ? running : view.used).filter(knows)
  const tools = view.used_set && used.length ? { tools: used } : {}
  // What is set to a tool that Flow doesn't know is left to it there, its effort kept.
  const kept = (s: ModelSetting | null) => (knows(s?.runner) ? s : s?.effort ? { effort: s.effort } : null)
  if (typeof api !== 'number' || api >= GROUPS_SINCE)
    return { roles: Object.fromEntries(view.roles.map((r) => [r.id, r.off ? OFF : kept(r.set)])), ...tools }
  const row = (id: string) => view.roles.find((r) => r.id === id)
  const plain = (e: ModelSpec | null | undefined): ModelSpec | null => (e && knows(e.runner) ? { runner: e.runner, model: e.model ?? null, effort: e.effort ?? null } : null)
  // An effort alone means nothing there: with the tool and model it is for.
  const setting = (id: string): ModelSpec | null => {
    const r = row(id)
    return r?.set?.runner ? plain(r.set as ModelSpec) : r?.set ? plain(r.effective) : null
  }
  const small = row('writeups')
  const given: Record<string, ModelSpec | null> = {
    code_review: setting('review_lanes') ?? setting('code_review'),
    plan_review: setting('plan_review') ?? setting('code_review'),
    writeups: setting('writeups') ?? (setting('default') && plain(small?.effective) ? { ...plain(small?.effective)!, effort: null } : null)
  }
  return {
    roles: Object.fromEntries(Object.entries(OLD_ROLES).filter(([id, since]) => api >= since && row(id))
      .map(([id]) => [id, id in given ? given[id] : setting(id)])),
    ...tools
  }
}

/** A change from the page: groups and steps to set (null puts one back), and the tools used here. */
export interface ModelsPatch {
  roles?: Record<string, ModelChoice>
  tools?: ToolId[]
}

export const ready = (t: ModelsTool | undefined) => Boolean(t?.installed && t?.signed_in)

const titleOf = (view: ModelsView, id: ToolId) => view.tools.find((t) => t.id === id)?.title ?? AI_TOOLS.find((t) => t.id === id)?.title ?? id

/** The second look here (lib/flowrunners.py: another model than the one that checks the code): whether it can run or was
 * turned off (`off`), what it runs on (`on`) and the main reviewer (`main`), in words; and when it can't, the tool
 * Set up offers: the first, in Flow's order, that isn't the main reviewer's. Ready, with nothing to set up, where this
 * Flow has no second look at all (an older one). Bugs, second look and lanes of one's own set to run there say so in
 * Settings' lane list. */
export function secondLook(view: ModelsView | null | undefined): { ready: boolean; off: boolean; on: string | null; main: string | null; setUp: ToolId | null } {
  const row = view?.roles.find((r) => r.id === 'second_look')
  const reviewer = (view?.roles.find((r) => r.id === 'review_lanes') ?? view?.roles.find((r) => r.id === 'code_review'))?.effective
  const main = view && reviewer ? modelWords(reviewer, view) : null
  if (!view || !row) return { ready: true, off: false, on: null, main, setUp: null }
  if (row.off) return { ready: true, off: true, on: null, main, setUp: null }
  if (row.effective) return { ready: true, off: false, on: modelWords(row.effective, view), main, setUp: null }
  return { ready: false, off: false, on: null, main, setUp: AI_TOOLS.map((t) => t.id).find((t) => t !== reviewer?.runner) ?? null }
}

/** A model as a person says it: "Opus" for the name that follows the newest one, "Opus 5" for an exact one the tool
 * names, else its id as typed. */
export function modelName(id: string, tool: ModelsTool | undefined): string {
  const offer = tool?.offers?.find((m) => m.id === id)
  if (offer?.moving) return id[0].toUpperCase() + id.slice(1)
  return offer?.name || id
}

/** "Claude Code · Opus"; the tool alone where the model is its own choice, as a sentence says it. */
export function modelWords(spec: ModelSpec, view: ModelsView): string {
  const tool = view.tools.find((t) => t.id === spec.runner)
  return [titleOf(view, spec.runner), spec.model && modelName(spec.model, tool)].filter(Boolean).join(' · ')
}

/** The same where a model is chosen: "Claude Code (default)" is its own default model. */
const choiceWords = (spec: ModelSpec, view: ModelsView) => (spec.model ? modelWords(spec, view) : defaultName(titleOf(view, spec.runner)))
const defaultName = (title: string) => `${title} (default)`

const sameModel = (a: ModelSetting | null | undefined, b: ModelSetting | null | undefined) =>
  Boolean(a && b) && a!.runner === b!.runner && (a!.model || null) === (b!.model || null)

/** Whether a row with nothing set on it runs on what its group runs on. */
function followsGroup(r: ModelsRole, view: ModelsView): boolean {
  const group = r.group ? view.roles.find((x) => x.id === r.group) : null
  return Boolean(group && !r.second && (!r.pick || sameModel(r.pick, group.effective)))
}

/** What one group or step shows (design.md section 33): what runs, set or not. */
export interface ModelRow {
  id: string
  label: string
  hint: string
  /** The label of the step's group; null on a group's own row. */
  group: string | null
  /** What runs, in words, or that nothing does. */
  words: string
  /** What runs: the tool and model; null where nothing does. */
  runs: ModelSpec | null
  /** Set here (a model, an effort or both), rather than what it runs on by itself. */
  chosen: boolean
  /** The model is set here. */
  own: boolean
  /** For a step that follows its group: the first choice in its list, "Same as Checks the work", and what that is. Null on
   * a group, and on a step that runs on another model than its group's by itself: there the list ticks what runs, and
   * picking what it runs on by itself puts it back (patchFor). */
  back: { label: string; words: string } | null
  second: boolean
  /** The efforts the tool takes, and the one set ('' for auto; `auto`: what that is today, when Flow says; on a group,
   * only where it is the same for every step that follows it). */
  efforts: string[]
  effort: string
  auto: string | null
  /** "Last ran on claude-opus-5-5": the exact model the tool reported, when it isn't the one set. */
  ran: string | null
  /** The tool has another model for the family of the one chosen: the line, and what Switch sets. */
  newer: { says: string; spec: ModelSpec } | null
  /** What the tool set here can't do for these steps. */
  warnings: string[]
  /** The tool set here (or, on a group, the one it runs on) is not installed or signed in on this machine. */
  notSetUp: ToolId | null
}

export function modelRow(r: ModelsRole, view: ModelsView): ModelRow {
  const group = r.group ? view.roles.find((x) => x.id === r.group) ?? null : null
  // Set to a model that can't run (the second look on what already checks), another one runs: the row says what runs.
  const runs = r.off ? null : r.effective ?? (r.set?.runner ? (r.set as ModelSpec) : null)
  const tool = view.tools.find((t) => t.id === runs?.runner)
  const pick = r.pick ?? null
  const own = Boolean(r.off || r.set?.runner)
  const kept = Boolean(r.set?.runner) && sameModel(r.set, runs)
  const efforts = runs ? tool?.efforts ?? [] : []
  const effort = r.set?.effort && efforts.includes(r.set.effort) ? r.set.effort : ''
  return {
    id: r.id,
    label: r.label,
    hint: r.hint,
    group: group?.label ?? null,
    words: r.off ? 'Off' : runs ? choiceWords(runs, view) : 'Needs a second AI tool',
    runs: runs ? { runner: runs.runner, model: runs.model ?? null, effort: runs.effort ?? null } : null,
    chosen: Boolean(r.off || r.set),
    own,
    back: followsGroup(r, view) ? { label: `Same as ${group!.label}`, words: pick ? choiceWords(pick, view) : '' } : null,
    second: Boolean(r.second),
    efforts,
    effort,
    auto: effort ? null : autoEffort(r, view),
    ran: r.ran?.model && r.ran.model !== runs?.model ? `Last ran on ${r.ran.model}` : null,
    newer: r.newer && kept ? { says: `${tool?.title ?? runs!.runner} now offers ${r.newer.name}.`, spec: { ...r.set, runner: runs!.runner, model: r.newer.model } } : null,
    warnings: kept && runs ? r.warnings[runs.runner] ?? [] : [],
    notSetUp: runs && (r.set?.runner || !group) && !ready(tool) ? runs.runner : null
  }
}

/** The effort a row runs at with none set on it, when Flow says; for a group, only where every step that follows it
 * runs at the same (the small jobs don't, and testing never runs above medium, which its own row says). */
function autoEffort(r: ModelsRole, view: ModelsView): string | null {
  if (r.group || !r.effective) return r.effective?.effort ?? null
  const steps = view.roles.filter((x) => x.group === r.id && !x.second && !x.set?.effort && x.id !== 'testing')
  return steps.every((x) => (x.effective?.effort ?? null) === (r.effective!.effort ?? null)) ? r.effective.effort ?? null : null
}

/** The section's rows: each group, with its steps under it. An older engine's seven roles are seven groups. */
export function modelGroups(view: ModelsView): { row: ModelRow; steps: ModelRow[] }[] {
  return view.roles.filter((r) => !r.group).map((g) => ({ row: modelRow(g, view), steps: view.roles.filter((r) => r.group === g.id).map((r) => modelRow(r, view)) }))
}

/** What the closed "Change a single step" says: how many are set on their own. */
export function setOnTheirOwn(groups: { steps: ModelRow[] }[]): string {
  const n = groups.flatMap((g) => g.steps).filter((s) => s.chosen).length
  return n ? `${n} set on ${n === 1 ? 'its' : 'their'} own` : ''
}

/** One choice in a row's list. `key` is what onPick gets (chosenBy turns it into a setting). */
export interface ModelOption {
  key: string
  label: string
  detail?: string
  current?: boolean
}

/** A row's list: first, untitled, the group a step follows (or Off, for the second look), then each tool's models as the tool
 * offers them, narrowed by what is typed; last, a name no tool offers can be tried on each. What runs is ticked, whether it
 * was set or not. A tool that isn't set up on the machine offers nothing (`setUp`). */
export function modelOptions(row: ModelRow, view: ModelsView, query = ''): { title: string; options: ModelOption[]; setUp: ToolId | null }[] {
  const q = query.trim().toLowerCase()
  const hit = (...words: (string | null | undefined)[]) => !q || words.some((w) => w?.toLowerCase().includes(q))
  const now = row.own || !row.back ? row.runs : null
  const first: ModelOption[] = [
    ...(row.back ? [{ key: 'back', label: row.back.label, ...(row.back.words ? { detail: row.back.words } : {}), current: !row.own }] : []),
    ...(row.second ? [{ key: 'off', label: 'Off', detail: 'Bugs get one look', current: row.own && !row.runs }] : [])
  ].filter((o) => hit(o.label))
  const known = view.tools.some((t) => ready(t) && (t.offers ?? []).some((m) => m.id.toLowerCase() === q || m.name?.toLowerCase() === q))
  return [
    { title: '', options: first, setUp: null },
    ...view.tools.filter((t) => offered(t.id, { installed: t.installed, used: view.used.includes(t.id) })).map((t) => {
      if (!ready(t)) return { title: t.title, options: [], setUp: q ? null : t.id }
      const offers = t.offers ?? t.models.map((id): ModelOffer => ({ id }))
      const here = now?.runner === t.id
      const own = here && now?.model && !offers.some((m) => m.id === now.model) ? [{ id: now.model } as ModelOffer] : []
      const options = [
        ...(hit(t.title, 'default') ? [{ key: t.id, label: defaultName(t.title), detail: `The model ${t.title} is set to`, current: here && !now?.model }] : []),
        ...[...offers, ...own].filter((m) => hit(t.title, m.id, m.name, m.resolves)).map((m) => ({ key: `${t.id}:${m.id}`, label: modelName(m.id, t),
          ...(offerNote(m) ? { detail: offerNote(m) } : {}), current: here && now?.model === m.id }))
      ]
      return { title: t.title, options, setUp: null }
    }),
    { title: 'Not in the list', setUp: null, options: q && !known ? view.tools.filter(ready).map((t) => (
      { key: `try:${t.id}:${query.trim()}`, label: `Try ${query.trim()} on ${t.title}`, detail: `Checked with ${t.title} first` })) : [] }
  ].filter((s) => s.options.length || s.setUp)
}

/** What picking a model sets: `check` where the tool is asked about a typed one first. The effort set stays, unless the
 * tool picked doesn't take it. */
export function chosenBy(key: string, r: ModelsRole, view: ModelsView): { choice: ModelChoice; check: boolean } {
  const effort = r.set?.effort ?? null
  if (key === 'back') return { choice: effort ? { effort } : null, check: false }
  if (key === 'off') return { choice: OFF, check: false }
  const [, tried, runner, model] = new RegExp(`^(try:)?(${TOOL_IDS.join('|')})(?::(.*))?$`).exec(key)!
  const takes = view.tools.find((t) => t.id === runner)?.efforts ?? []
  return { choice: { runner: runner as ToolId, model: model || null, effort: effort && takes.includes(effort) ? effort : null }, check: Boolean(tried) }
}

/** A row's setting with another effort ('' for auto): the model stays as it is, set here or not. */
export function withEffort(r: ModelsRole, effort: string): ModelSetting | null {
  if (r.set?.runner) return { runner: r.set.runner, model: r.set.model ?? null, effort: effort || null }
  return effort ? { effort } : null
}

/** The view with a change laid over it, shown at once while it is saved: the row set, and the steps that follow it.
 * What Flow then picks for the rest comes with the engine's answer. */
export function withChoices(view: ModelsView, roles: Record<string, ModelChoice>): ModelsView {
  const next = structuredClone(view)
  for (const [id, choice] of Object.entries(roles)) {
    const r = next.roles.find((x) => x.id === id)
    if (!r) continue
    const before = r.set
    r.set = choice && choice.runner !== 'off' ? choice : null
    if (r.second) r.off = choice?.runner === 'off'
    if (!sameModel(before, r.set)) r.ran = r.newer = null
    r.effective = r.off ? null : runsOn(r.set, r.pick ?? r.effective, r.group ? 'role' : 'group')
    const effort = r.set?.effort ?? null
    const moved = effort !== (before?.effort ?? null)
    for (const step of next.roles.filter((x) => x.group === id && (r.set || moved))) {
      // The model reaches every step but the second look, which runs on another by its nature; the effort reaches all.
      const pick = runsOn(step.second ? null : r.set, step.pick ?? step.effective, 'group')
      step.pick = pick && { ...pick, effort: stepEffort(step.id, moved || effort ? effort : pick.effort ?? null, next.tools.find((t) => t.id === pick.runner)?.efforts ?? []) }
      const was = step.effective
      step.effective = step.off ? null : runsOn(step.set, step.pick, 'role')
      if (!sameModel(was, step.effective)) step.ran = null
    }
  }
  return next
}

/** What runs with `set` laid over what runs without it. */
function runsOn(set: ModelSetting | null, without: (ModelSpec & { source: string }) | null, source: string): (ModelSpec & { source: string }) | null {
  if (set?.runner) return { runner: set.runner, model: set.model ?? null, effort: set.effort ?? without?.effort ?? null, source }
  return without && { ...without, effort: set?.effort ?? without.effort ?? null }
}

/** The effort a step has from its group, on a tool that takes `efforts` (in its order): testing runs at medium at the
 * most (lib/flowrunners.py lower). */
export function stepEffort(id: string, effort: string | null, efforts: string[]): string | null {
  const most = efforts.indexOf('medium')
  if (id !== 'testing' || most < 0) return effort
  return effort && efforts.includes(effort) && efforts.indexOf(effort) < most ? effort : 'medium'
}

/** Beside a model in the list: "Follows the newest, now Opus 5.5" for a moving name, else its id where the tool also
 * gives it a name. */
export function offerNote(m: ModelOffer): string {
  if (m.moving) return m.name || m.resolves ? `Follows the newest, now ${m.name || m.resolves}` : 'Follows the newest'
  return m.name && m.name !== m.id ? m.id : ''
}

/** What a typed model's check shows under its row. Only an accepted model is saved; the rest say so. */
export function checkLine(c: ModelCheck): { text: string; tone: 'muted' | 'needs'; saved: boolean; again: boolean } {
  const saved = c.outcome === 'accepted'
  return { text: saved ? c.says : `${c.says} Not saved.`, tone: saved ? 'muted' : 'needs', saved, again: c.outcome === 'unchecked' }
}

/** What a change to one row sends: its new setting (null: back to what it follows), and, when it names a tool this
 * machine doesn't use yet, that tool added to the ones it uses (so its checks ask for it). A row that follows no group
 * says only what runs, so set to the model it runs on by itself that is no setting at all: what looks the same is the same.
 * `settled` false while another row's change is still being saved: what this one runs on by itself may move with it, so
 * the choice is sent as it was made. */
export function patchFor(view: ModelsView, id: string, choice: ModelChoice, settled = true): ModelsPatch {
  if (!choice || choice.runner === 'off') return { roles: { [id]: choice } }
  const effort = choice.effort || null
  const alone = effort ? { effort } : null
  if (!choice.runner) return { roles: { [id]: alone } }
  const clean = { runner: choice.runner, model: choice.model?.trim() || null, effort }
  const r = view.roles.find((x) => x.id === id)
  if (settled && r?.pick && !followsGroup(r, view) && sameModel(clean, r.pick)) return { roles: { [id]: alone } }
  return { roles: { [id]: clean }, ...(view.used.includes(clean.runner) ? {} : { tools: [...view.used, clean.runner] }) }
}

/** What runs on a tool, by the Models section's own names: each group whose steps follow it there, and each step that
 * runs there while its group runs on another. */
export function toolRuns(view: ModelsView, id: ToolId): string[] {
  const on = (r: ModelsRole) => r.effective?.runner === id
  return view.roles.filter((r) => !r.group).flatMap((g) => (on(g) ? [g] : view.roles.filter((s) => s.group === g.id && on(s))).map((r) => r.label))
}

/** One AI tool in Settings: whether it is used and set up, and what it does, said under its name. */
export interface ToolRow {
  id: ToolId
  title: string
  used: boolean
  state: 'ready' | 'signed-out' | 'missing'
  line: string
  /** It is used, and nothing can run on it until it is set up. */
  needs: boolean
}

/** Every AI tool Flow works with (offered), whether it is on this machine or not. */
export function toolRows(view: ModelsView): ToolRow[] {
  const here = (id: ToolId) => ({ installed: view.tools.find((x) => x.id === id)?.installed, used: view.used.includes(id) })
  return AI_TOOLS.filter((t) => offered(t.id, here(t.id))).map(({ id, title, account }) => {
    const t = view.tools.find((x) => x.id === id)
    const used = view.used.includes(id)
    const state = ready(t) ? 'ready' : t?.installed ? 'signed-out' : 'missing'
    const runs = toolRuns(view, id)
    const what = state === 'signed-out' ? 'Not signed in' : 'Not set up'
    const line = state !== 'ready' ? (used && runs.length ? `${what}. Waiting on it: ${listed(runs)}` : `${what}. Uses your ${account}`)
      : !used ? 'Set up, not used' : runs.length ? runs.join(' · ') : 'Nothing runs on it yet: pick it below, under Models'
    return { id, title: t?.title ?? title, used, state, line, needs: used && state !== 'ready' && runs.length > 0 }
  })
}

/** The change that stops using a tool: what is set to it goes back to what it follows, each effort kept, so its work
 * moves to the tools still used. Null for the last one: Flow needs one. */
export function withoutTool(view: ModelsView, id: ToolId): ModelsPatch | null {
  const tools = view.used.filter((t) => t !== id)
  if (!tools.length) return null
  return { roles: Object.fromEntries(view.roles.filter((r) => r.set?.runner === id).map((r) => [r.id, r.set!.effort ? { effort: r.set!.effort } : null])), tools }
}

/** The view with other tools used, shown at once while it is saved; what then runs where comes with the answer. */
export function withTools(view: ModelsView, tools: ToolId[] | null): ModelsView {
  return tools ? { ...view, used: tools, tools: view.tools.map((t) => ({ ...t, used: tools.includes(t.id) })) } : view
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
  const have = TOOL_IDS.filter((t) => tools?.[t]?.installed && tools?.[t]?.signed_in)
  return have.length ? have : ['claude', 'codex']
}

/** A stop on a refused model, as the card's panel says it: the reason naming the tool, the model and what it is set for,
 * and the one click that switches it and starts the same step again (`action`, when the step can be started again). */
export function refusedModelStop(m: RefusedModel, what: string, action: string | null): { says: string; act: SwitchModelAct } {
  const tool = AI_TOOLS.find((t) => t.id === m.tool)?.title ?? m.tool
  return { says: `${what} stopped: ${tool} no longer accepts ${m.model}, the model set for “${m.label}”.`, act: switchModelAct(m, action) }
}

/** The one click for a refused model, wherever it is said (a card's stop, a review that did not finish): what it was
 * set for moved to its family's current model, then `action` started again when there is one. */
export function switchModelAct(m: RefusedModel, action: string | null): SwitchModelAct {
  return { kind: 'model', label: `Switch to ${m.to}${action ? ' and try again' : ''}`, doing: `Switching to ${m.to}…`,
    role: m.role, spec: m.switch, then: action }
}

/** The panel's button for a refused model: set the group or step (`role`) to `spec`, then start the step again. */
export interface SwitchModelAct {
  kind: 'model'
  label: string
  /** Said at once on the click, while the setting is saved. */
  doing: string
  role: string
  spec: ModelSpec
  /** The step to start again once the model is switched; null when it can't be started from here. */
  then: string | null
}

/** The AI tools Flow works with, in its order, in the words it shows them in: the one list of them in the app. `name`: as
 * the owner of a sign-in ("Claude's sign-in"); `bin`: the program it runs as; `npm`: it comes from npm, so installing it
 * needs Node. */
export const AI_TOOLS: { id: ToolId; title: string; name: string; account: string; bin: string; npm?: boolean }[] = [
  { id: 'claude', title: 'Claude Code', name: 'Claude', account: 'Anthropic account', bin: 'claude' },
  { id: 'codex', title: 'Codex', name: 'Codex', account: 'OpenAI account', bin: 'codex', npm: true },
  { id: 'antigravity', title: 'Antigravity', name: 'Antigravity', account: 'Google account', bin: 'agy' },
  { id: 'gemini', title: 'Gemini CLI', name: 'Gemini', account: 'Gemini API key', bin: 'gemini', npm: true }
]
export const TOOL_IDS: ToolId[] = AI_TOOLS.map((t) => t.id)

/** Whether something the engine or a check says is one of them. */
export const isTool = (id: unknown): id is ToolId => TOOL_IDS.includes(id as ToolId)

/** A tool as the owner of its sign-in: "Claude". */
export const accountName = (id: unknown): string | undefined => AI_TOOLS.find((t) => t.id === id)?.name

/** "a", "a and b", "a, b and c". */
const listed = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** What a group or step is, in setup's words: the ones a person picks tools for first, then the rest, said only of a
 * tool that does none of those. */
const PART: [string, string[]][] = [
  ['build', ['plans', 'builds']],
  ['code_review', ['reviews every change']],
  ['second_look', ['gives every change a second look at bugs']]
]
const OTHER_PART: [string, string][] = [
  ['default', 'answers your chats'], ['chat', 'answers your chats'], ['testing', 'tests your changes'], ['setup', 'gets your app running'],
  ['plan_review', 'reviews your plans'], ['review_lanes', 'reviews every change'], ['walkthrough_check', 'checks the write-ups'],
  ['writeups', 'writes up your changes'], ['walkthrough', 'writes up your changes'], ['drafts', 'drafts your comments'], ['small_checks', 'does the small checks']
]

/**
 * What one AI tool does for the person, said on setup's sign-in step: from the groups and steps each tool runs (doctor's
 * agents.chosen `roles`, by lib/flowrunners.py's rule, the one the Models section shows), so it follows their settings
 * and never assumes a mix they didn't choose. "Codex checks every plan and change, with your OpenAI account." An older
 * Flow that doesn't say: only the account.
 */
export function toolPart(id: ToolId, roles: Partial<Record<ToolId, string[]>> | null | undefined): string {
  const t = AI_TOOLS.find((x) => x.id === id) ?? { title: id, account: 'account' }
  const mine = roles?.[id]
  if (!roles || !mine) return `${t.title} works with your ${t.account}.`
  const parts = PART.filter(([r]) => mine.includes(r)).flatMap(([r, words]) => (r === 'code_review' && mine.includes('plan_review') ? ['checks every plan and change'] : words))
  const rest = [...new Set(OTHER_PART.filter(([r]) => mine.includes(r)).map(([, words]) => words))]
  const said = listed(parts.length ? parts : rest)
  return said ? `${t.title} ${said}, with your ${t.account}.`
    : `Nothing runs on ${t.title} until you pick it in Settings, under Models. It signs in with your ${t.account}.`
}

/** Setup's AI tools question, in words true whichever tools are chosen (lib/flowrunners.py's rule). It says nothing
 * about how many: one tool or three, Flow works the same, and each sign-in says what that tool does (toolPart). */
export const AI_TOOLS_WHY = 'Which AI tools do you use? Flow sets up only those, and runs everything on them.'
