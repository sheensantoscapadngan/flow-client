// The demo's Models section (design.md section 33): each demo machine's `flow models --json`, from the engine's own
// answer for a Mac with Claude Code and Codex (fixtures/models.json, written by lib/flowmodels.py's view(), with what
// the demo's tools offer and what two steps last ran on). A change is kept for the session, and what then runs follows
// the engine's rule (settle below). A typed model is checked as the engine would: one the tool offers is accepted, as
// is any other but a name with "typo" in it (the tool doesn't offer it) or ending "-lab" (not on the plan).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stepEffort, TOOL_IDS, type ModelCheck, type ModelSetting, type ModelSpec, type ModelsPatch, type ModelsRole, type ModelsView, type ToolId } from '../shared/models'

/** The engine's orders (lib/flowrunners.py): the primary tool (TOOL_IDS), and the reviewer of what another tool built. */
const SECOND: ToolId[] = ['codex', 'antigravity', 'gemini', 'claude']

/** Each demo machine's tools: This Mac has Claude Code and Codex (FLOW_APP_DEMO_GEMINI=1: and Gemini CLI, not signed in);
 * mini has Gemini CLI too, signed in; inference-2 only Codex. */
const MACHINE_TOOLS: Record<string, Partial<Record<ToolId, { installed: boolean; signed_in: boolean }>>> = {
  local: { claude: { installed: true, signed_in: true }, codex: { installed: true, signed_in: true },
    ...(process.env.FLOW_APP_DEMO_GEMINI ? { gemini: { installed: true, signed_in: false } } : {}) },
  mini: { claude: { installed: true, signed_in: true }, codex: { installed: true, signed_in: false }, gemini: { installed: true, signed_in: true } },
  'inference-2': { codex: { installed: true, signed_in: true } }
}

/** The models and efforts Flow uses on Claude Code for some rows (config.defaults.json claude_models). */
const ON_CLAUDE: Record<string, { model: string; effort?: string }> = {
  plan_review: { model: 'fable' }, walkthrough_check: { model: 'opus' },
  writeups: { model: 'sonnet', effort: 'xhigh' }, walkthrough: { model: 'sonnet', effort: 'xhigh' },
  drafts: { model: 'sonnet', effort: 'xhigh' }, small_checks: { model: 'sonnet', effort: 'low' }
}

/** The engine's one rule (lib/flowrunners.py resolve): a step's own setting, else its group's, else the engine's own
 * choice, which for the work is the main tool, for the checks another tool than the one that builds, for the small jobs
 * the light model of the work's tool, and for the second look another tool than the one that reviews the code, or none.
 * The effort is a choice of its own by the same rule (effort_for), wherever the model comes from. tests/unit/models.test.ts
 * holds it to the engine's answers. */
function settle(view: ModelsView) {
  const role = (id: string) => view.roles.find((r) => r.id === id)!
  const efforts = (runner: ToolId) => view.tools.find((t) => t.id === runner)?.efforts ?? []
  const here = TOOL_IDS.filter((t) => view.used.includes(t) && view.tools.find((x) => x.id === t)?.installed)
  const main = here[0] ?? view.used[0] ?? 'claude'
  const model = (r: ModelsRole): ModelSpec | null => (r.set?.runner ? { runner: r.set.runner, model: r.set.model ?? null } : null)
  const said = (r: ModelsRole, runner: ToolId) => (r.set?.effort && efforts(runner).includes(r.set.effort) ? r.set.effort : null)
  const work = role('default')
  const works = model(work) ?? { runner: main }
  /** What a row runs on `spec`, picked by `source`; `own`: with the row's own effort. */
  const runs = (r: ModelsRole, spec: ModelSpec, source: string, own: boolean) => {
    const flows = spec.runner === 'claude' ? ON_CLAUDE[r.id] : undefined
    // The work's own setting, where Flow puts a check on the same tool (a second look there is on a model of its own).
    const base = source === 'flow' && !spec.model && (r.group ?? r.id) === 'code_review' && spec.runner === works.runner ? work.set : null
    const group = r.group ? said(role(r.group), spec.runner) : null
    return {
      runner: spec.runner,
      model: spec.model ?? (source === 'flow' ? flows?.model ?? base?.model : null) ?? null,
      effort: (own ? said(r, spec.runner) : null) ?? stepEffort(r.id, group ?? (flows ? flows.effort : base?.effort) ?? null, efforts(spec.runner)),
      source
    }
  }
  const builds = (model(role('build')) ?? works).runner
  const checker = SECOND.find((t) => here.includes(t) && t !== builds) ?? (view.used.includes(builds) ? builds : main)
  for (const g of view.roles.filter((r) => !r.group)) {
    const flow: ModelSpec = { runner: g.id === 'default' ? main : g.id === 'code_review' ? checker : works.runner }
    for (const r of [g, ...view.roles.filter((x) => x.group === g.id && !x.second)]) {
      const above = r === g ? null : model(g)
      const own = model(r)
      r.pick = runs(r, above ?? flow, above ? 'group' : 'flow', false)
      r.effective = own ? runs(r, own, r.group ? 'role' : 'group', true) : runs(r, above ?? flow, r.pick.source, true)
    }
  }
  const second = role('second_look')
  const reviewer = role('review_lanes').effective!
  const other = here.find((t) => t !== reviewer.runner)
  const picked: ModelSpec | null = other ? { runner: other }
    : reviewer.runner === 'claude' && here.length ? { runner: 'claude', model: reviewer.model === 'fable' ? 'opus' : 'fable' } : null
  const own = model(second)
  const looks = own && here.includes(own.runner) && (own.runner !== reviewer.runner || (own.model && own.model !== reviewer.model))
  second.pick = picked && runs(second, picked, 'flow', false)
  second.effective = second.off ? null : looks ? runs(second, own, 'role', true) : picked && runs(second, picked, 'flow', true)
}

/** The engine's `newer` (lib/flowmodels.py current): one set to an exact model whose family's moving name stands for
 * another model today. */
function newer(view: ModelsView, spec: ModelSetting | null): ModelsRole['newer'] {
  const offers = view.tools.find((t) => t.id === spec?.runner)?.offers ?? []
  if (!spec?.model || offers.some((m) => m.id === spec.model && m.moving)) return null
  const family = offers.filter((m) => m.moving && `-${spec.model}-`.includes(`-${m.id}-`)).sort((a, b) => b.id.length - a.id.length)[0]
  return family?.resolves && family.resolves !== spec.model ? { model: family.id, name: family.name ?? family.id, resolves: family.resolves } : null
}

export class DemoModels {
  private views = new Map<string, ModelsView>()

  constructor(private dir: string) {}

  private base(machine: string): ModelsView {
    const view = JSON.parse(readFileSync(join(this.dir, 'models.json'), 'utf8')) as ModelsView
    const tools = MACHINE_TOOLS[machine] ?? MACHINE_TOOLS.local
    const used = TOOL_IDS.filter((t) => tools[t]?.installed)
    view.used = machine === 'mini' ? ['claude', 'gemini'] : used
    // This Mac's Gemini CLI is there and not one of the tools chosen.
    if (machine === 'local' && tools.gemini) Object.assign(view, { used: ['claude', 'codex'], used_set: true })
    view.tools = view.tools.map((t) => ({ ...t, installed: false, signed_in: false, ...tools[t.id], used: view.used.includes(t.id) }))
    if (machine === 'mini') {
      // The work was set to Codex, whose sign-in there has since gone: the page says so, with Set up.
      view.roles.find((r) => r.id === 'build')!.set = { runner: 'codex', model: null, effort: 'high' }
    }
    settle(view)
    return view
  }

  get(machine: string | null): ModelsView {
    const key = machine ?? 'local'
    if (!this.views.has(key)) this.views.set(key, this.base(key))
    return structuredClone(this.views.get(key)!)
  }

  set(machine: string | null, patch: ModelsPatch): ModelsView {
    const view = this.get(machine)
    const base = this.base(machine ?? 'local')
    for (const [id, choice] of Object.entries(patch.roles ?? {})) {
      const r = view.roles.find((x) => x.id === id)
      if (!r) throw new Error(`No step ${id}.`)
      r.set = !choice || choice.runner === 'off' || (!choice.runner && !choice.effort) ? null
        : { runner: choice.runner ?? null, model: choice.model ?? null, effort: choice.effort ?? null }
      if (r.second) r.off = choice?.runner === 'off'
      r.newer = newer(view, r.set)
    }
    if (patch.tools) {
      if (!patch.tools.length) throw new Error('Choose at least one AI tool.')
      view.used = patch.tools
      view.used_set = true
      view.tools = view.tools.map((t) => ({ ...t, used: patch.tools!.includes(t.id) }))
    }
    settle(view)
    // What one last ran on is said only while it is still set to run on that.
    for (const r of view.roles) {
      const ran = base.roles.find((x) => x.id === r.id)!.ran
      r.ran = ran && ran.runner === r.effective?.runner && ran.asked === r.effective.model ? ran : null
    }
    this.views.set(machine ?? 'local', view)
    return structuredClone(view)
  }

  /** This Mac's tool as setting it up leaves it (fixtures-setup.ts). */
  have(tool: ToolId, state: { installed?: boolean; signed_in?: boolean }) {
    const view = this.get(null)
    Object.assign(view.tools.find((t) => t.id === tool)!, state)
    settle(view)
    this.views.set('local', view)
  }

  check(machine: string | null, runner: ToolId, model: string): ModelCheck {
    const view = this.get(machine)
    const tool = view.tools.find((t) => t.id === runner)!
    const hit = tool.offers?.find((m) => m.id === model || m.resolves === model)
    const said = (outcome: ModelCheck['outcome'], says: string, runs_as: string | null = null): ModelCheck => ({ runner, model, outcome, says, runs_as })
    if (hit?.id === model && hit.moving && hit.resolves) return said('accepted', `${tool.title} accepted ${model}: today it runs as ${hit.resolves}.`, hit.resolves)
    if (!hit && /typo/.test(model)) return said('unknown', `${tool.title} doesn't offer a model named ${model} to this account. Check the spelling, or pick one it offers.`)
    if (!hit && /-lab$/.test(model)) return said('unavailable', `${tool.title} knows ${model}, but it isn't available on your plan.`)
    if (!hit) {
      // Accepted: offered from then on, as the engine remembers what a tool accepted.
      tool.models.push(model)
      tool.offers = [...(tool.offers ?? []), { id: model, name: null, resolves: null, moving: false }]
      this.views.set(machine ?? 'local', view)
    }
    return said('accepted', `${tool.title} accepted ${model}.`)
  }
}
