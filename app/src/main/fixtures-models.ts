// The demo's Models section (design.md section 33): each demo machine's `flow models --json`, from the engine's own
// answer for a Mac with Claude Code and Codex (fixtures/models.json, written by lib/flowmodels.py's view(), with what
// the demo's tools offer and what two roles last ran on). A change is kept for the session; what a role then runs is
// what it was set to, and the two review roles follow the engine's rule for them (reviews below). A typed model is checked as the engine would: one the tool offers is accepted, as is any other
// but a name with "typo" in it (the tool doesn't offer it) or ending "-lab" (not on the plan).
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

/** The engine's `follows` (lib/flowrunners.py ROLES): Testing, while unset, runs as Building is set (its row shows
 * the test pass). */
const FOLLOWS: Record<string, string> = { testing: 'build' }

/** An unset role that follows another shows what that one is set to, as the engine resolves it. */
function follow(view: ModelsView, base: ModelsView) {
  for (const [id, leader] of Object.entries(FOLLOWS)) {
    const r = view.roles.find((x) => x.id === id)
    const l = view.roles.find((x) => x.id === leader)
    if (!r || !l || r.set) continue
    r.effective = l.set ? { ...l.set, source: 'follows' } : base.roles.find((x) => x.id === id)!.effective
  }
}

/** The engine's one rule for the two review roles (lib/flowrunners.py role_spec): Code review, unset, reviews on a
 * tool other than Building's, and the Second look runs on a tool other than Code review's that is installed there,
 * or nowhere (no effective, no recommendation). */
function reviews(view: ModelsView) {
  const role = (id: string) => view.roles.find((r) => r.id === id)!
  const here = TOOLS.filter((t) => view.tools.find((x) => x.id === t)?.installed)
  const usable = here.filter((t) => view.tools.find((x) => x.id === t)?.signed_in)
  const build = role('build').effective?.runner ?? view.used[0]
  const reviewer = (tools: ToolId[]) => SECOND.find((t) => tools.includes(t) && t !== build) ?? (tools.includes(build) ? build : tools[0])
  const opus = (t: ToolId | undefined): ModelSpec | null => (t ? { runner: t, model: t === 'claude' ? 'opus' : null, effort: null } : null)
  const code = role('code_review')
  const dflt = role('default').set
  const name = reviewer(TOOLS.filter((t) => view.used.includes(t)))
  if (!code.set) code.effective = dflt?.runner === name ? { ...dflt, source: 'default' } : { runner: name, model: null, effort: null, source: 'flow' }
  code.recommended = usable.length ? opus(reviewer(usable)) : null
  const second = role('second_look')
  const main = code.effective!.runner
  const others = here.filter((t) => view.used.includes(t) && t !== main)
  second.effective = second.set && others.includes(second.set.runner) ? { ...second.set, source: 'role' }
    : others.length ? { runner: others[0], model: null, effort: null, source: 'flow' } : null
  second.recommended = opus(usable.find((t) => t !== main))
}

/** The engine's `newer` (lib/flowmodels.py current): a role set to an exact model whose family's moving name stands for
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
    if (!view.used.includes('claude')) {
      // Codex alone: every role runs on it.
      for (const r of view.roles) {
        r.effective = { runner: view.used[0], model: null, effort: null, source: 'flow' }
        r.recommended = { runner: view.used[0], model: null, effort: null }
      }
    }
    if (machine === 'mini') {
      // Building was set to Codex, whose sign-in there has since gone: the row says so, with Set up.
      const build = view.roles.find((r) => r.id === 'build')!
      build.set = { runner: 'codex', model: null, effort: 'high' }
      build.effective = { ...build.set, source: 'role' }
      follow(view, view)
    }
    reviews(view)
    return view
  }

  get(machine: string | null): ModelsView {
    const key = machine ?? 'local'
    if (!this.views.has(key)) this.views.set(key, this.base(key))
    return structuredClone(this.views.get(key)!)
  }

  set(machine: string | null, patch: ModelsPatch): ModelsView {
    const view = this.get(machine)
    for (const [id, spec] of Object.entries(patch.roles ?? {})) {
      const r = view.roles.find((x) => x.id === id)
      if (!r) throw new Error(`No role ${id}.`)
      const original = this.base(machine ?? 'local').roles.find((x) => x.id === id)!
      r.set = spec ? { runner: spec.runner, model: spec.model ?? null, effort: spec.effort ?? null } : null
      const natural = { runner: view.used.includes('claude') ? 'claude' as const : view.used[0], model: null, effort: null, source: 'flow' }
      r.effective = spec ? { ...r.set!, source: 'role' } : original.set ? natural : original.effective
      r.newer = newer(view, r.set)
      // What it last ran on is said only while the role is set as it was then.
      r.ran = !spec && !original.set ? original.ran : null
    }
    follow(view, this.base(machine ?? 'local'))
    if (patch.tools) {
      if (!patch.tools.length) throw new Error('Choose at least one AI tool.')
      view.used = patch.tools
      view.tools = view.tools.map((t) => ({ ...t, used: patch.tools!.includes(t.id) }))
    }
    reviews(view)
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
