// The demo's Models section (design.md section 33): each demo machine's `flow models --json`, from the engine's own
// answer for a Mac with Claude Code and Codex (fixtures/models.json, written by lib/flowmodels.py's view(), with what
// the demo's tools offer and what two steps last ran on). A change is kept for the session, and what then runs follows
// the engine's rule (settle below). A typed model is checked as the engine would: one the tool offers is accepted, as
// is any other but a name with "typo" in it (the tool doesn't offer it) or ending "-lab" (not on the plan).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelCheck, ModelSpec, ModelsPatch, ModelsRole, ModelsView, ToolId } from '../shared/models'

const TOOLS: ToolId[] = ['claude', 'codex', 'gemini']
/** The engine's orders (lib/flowrunners.py): the primary tool, and the reviewer of what another tool built. */
const SECOND: ToolId[] = ['codex', 'gemini', 'claude']

/** Each demo machine's tools: This Mac has Claude Code and Codex; mini has Gemini too, signed in; inference-2 only Codex. */
const MACHINE_TOOLS: Record<string, Partial<Record<ToolId, { installed: boolean; signed_in: boolean }>>> = {
  local: { claude: { installed: true, signed_in: true }, codex: { installed: true, signed_in: true } },
  mini: { claude: { installed: true, signed_in: true }, codex: { installed: true, signed_in: false }, gemini: { installed: true, signed_in: true } },
  'inference-2': { codex: { installed: true, signed_in: true } }
}

/** The engine's one rule (lib/flowrunners.py resolve): a step's own setting, else its group's, else the engine's own
 * choice, which for the work is the main tool, for the checks another tool than the one that builds, for the small jobs
 * the light model of the work's tool, and for the second look another tool than the one that reviews the code, or none. */
function settle(view: ModelsView) {
  const role = (id: string) => view.roles.find((r) => r.id === id)!
  const here = TOOLS.filter((t) => view.used.includes(t) && view.tools.find((x) => x.id === t)?.installed)
  const from = (spec: ModelSpec, source: string) => ({ runner: spec.runner, model: spec.model ?? null, effort: spec.effort ?? null, source })
  const work = role('default').set ?? { runner: here[0] ?? 'claude' }
  const light = (id: string, runner: ToolId) => from({ runner, ...(runner === 'claude' ? { model: 'sonnet', effort: id === 'small_checks' ? 'low' : 'xhigh' } : {}) }, 'flow')
  const checker = SECOND.find((t) => here.includes(t) && t !== (role('build').set ?? work).runner) ?? work.runner
  const flow = (id: string) => id === 'default' ? from({ runner: here[0] ?? 'claude' }, 'flow')
    : id === 'code_review' ? from(checker === work.runner ? work : { runner: checker }, 'flow') : light('walkthrough', work.runner)
  for (const g of view.roles.filter((r) => !r.group)) {
    g.pick = flow(g.id)
    g.effective = g.set ? from(g.set, 'group') : g.pick
    for (const r of view.roles.filter((x) => x.group === g.id && !x.second)) {
      const own = g.id === 'writeups' && !g.set ? light(r.id, work.runner) : g.effective
      const lower = r.id === 'testing' && own.effort !== 'low' && view.tools.find((t) => t.id === own.runner)?.efforts.includes('medium')
      r.pick = lower ? { ...own, effort: 'medium' } : own
      r.effective = r.set ? from(r.set, 'role') : r.pick
    }
  }
  const second = role('second_look')
  const reviewer = role('review_lanes').effective!
  const other = here.find((t) => t !== reviewer.runner)
  const again = reviewer.model === 'fable' ? 'opus' : 'fable'
  second.pick = other ? from({ runner: other }, 'flow') : reviewer.runner === 'claude' && here.length ? from({ runner: 'claude', model: again }, 'flow') : null
  const looks = second.set && here.includes(second.set.runner) && (second.set.runner !== reviewer.runner || (second.set.model && second.set.model !== reviewer.model))
  second.effective = second.off ? null : looks ? from(second.set!, 'role') : second.pick
}

/** The engine's `newer` (lib/flowmodels.py current): one set to an exact model whose family's moving name stands for
 * another model today. */
function newer(view: ModelsView, spec: ModelSpec | null): ModelsRole['newer'] {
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
    const used = TOOLS.filter((t) => tools[t]?.installed)
    view.used = machine === 'mini' ? ['claude', 'gemini'] : used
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
      r.set = choice && choice.runner !== 'off' ? { runner: choice.runner, model: choice.model ?? null, effort: choice.effort ?? null } : null
      if (r.second) r.off = choice?.runner === 'off'
      r.newer = newer(view, r.set)
    }
    if (patch.tools) {
      if (!patch.tools.length) throw new Error('Choose at least one AI tool.')
      view.used = patch.tools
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
