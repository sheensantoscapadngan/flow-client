// Review lanes (design.md section 34): which of Flow's reviews run on a change, for every repository or one, and
// lanes of the person's own in plain words. The engine's view (`flow lanes --json`, lib/flowlanes.py) as the Settings
// page shows it, and the one change each control sends (`flow lanes set`).

export interface Lane {
  /** The review stage: "review-bugs", "gate", "review-lane-rate-limits". */
  id: string
  name: string
  /** What it looks at, in a line; for one's own, what it looks for. */
  says: string
  custom: boolean
  look_for?: string
  /** Where it runs: on the main reviewer (Code review's tool), or on the Second look's other tool (Bugs, second look,
   * and a lane of one's own set there). Absent from an older engine: the main reviewer. */
  runs_on?: LaneRunsOn
}

/** Where a lane runs (lib/flowlanes.py RUNS_ON). */
export type LaneRunsOn = 'main' | 'second'

export interface LanePreset {
  id: 'thorough' | 'standard' | 'quick' | string
  name: string
  says: string
  lanes: string[]
}

export interface LaneChoice {
  on: string[]
  /** The preset these built-in lanes are, or null for lanes picked one by one (Custom). */
  preset: string | null
}

export interface RepoLanes extends LaneChoice {
  repo: string
  /** It has a choice of its own; otherwise it follows the default. */
  own: boolean
}

export interface LanesView {
  lanes: Lane[]
  presets: LanePreset[]
  /** Every repository's choice; with nothing set, the engine's default preset (Standard). */
  default: LaneChoice
  repos: RepoLanes[]
  custom_max: number
  /** The setting as kept, for every other machine to take as it is ({ replace: stored }). */
  stored: Record<string, unknown>
}

/** Where a change applies: every repository ("default"), or one as owner/name. */
export type LaneScope = 'default' | string

export type LanesPatch =
  | { scope?: LaneScope; on: string[] }
  | { scope?: LaneScope; preset: string }
  | { scope: LaneScope; inherit: true }
  | { scope?: LaneScope; add: { name: string; look_for: string; runs_on?: LaneRunsOn } }
  | { edit: { id: string; name?: string; look_for?: string; runs_on?: LaneRunsOn } }
  | { remove: string }
  | { replace: Record<string, unknown> }

/** The choice shown for a scope: the default's, or a repository's (its own, or the default it follows). */
export function choiceFor(view: LanesView, scope: LaneScope): LaneChoice & { own: boolean } {
  if (scope === 'default') return { ...view.default, own: true }
  const r = view.repos.find((x) => x.repo.toLowerCase() === scope.toLowerCase())
  return r ? { on: r.on, preset: r.preset, own: r.own } : { ...view.default, own: false }
}

/** Turning one lane on or off there: the lanes that then run. At least one stays on (the engine refuses none). */
export function toggled(on: string[], id: string, wanted: boolean): string[] {
  return wanted ? [...new Set([...on, id])] : on.filter((x) => x !== id)
}

/** "Standard", "Quick, plus Rate limits", or "Custom" for lanes picked one by one: the choice's name. */
export function choiceLine(view: LanesView, c: LaneChoice): string {
  const own = new Set(view.lanes.filter((l) => l.custom).map((l) => l.id))
  const extra = c.on.filter((id) => own.has(id)).map((id) => view.lanes.find((l) => l.id === id)?.name ?? id)
  const preset = view.presets.find((p) => p.id === c.preset)
  if (preset) return preset.name + (extra.length ? `, plus ${extra.join(', ')}` : '')
  return 'Custom'
}

/** What the choice runs, in a line under the presets: the preset's own line, or "6 lanes, picked one by one." */
export function choiceSays(view: LanesView, c: LaneChoice): string {
  return view.presets.find((p) => p.id === c.preset)?.says ?? `${c.on.length} ${c.on.length === 1 ? 'lane' : 'lanes'}, picked one by one.`
}

/** The lanes a choice runs on the Second look (Bugs, second look, and one's own set there), which a review skips where
 * no second AI tool is set up (shared/models.ts secondLook). */
export function onSecondLook(view: LanesView, c: LaneChoice): Lane[] {
  return view.lanes.filter((l) => l.runs_on === 'second' && c.on.includes(l.id))
}

/** What Settings says under the presets when those lanes can't run here, so it shows without opening the lanes one by
 * one: "Bugs, second look needs a second AI tool: a review skips it until one is set up". */
export function skippedHere(lanes: Lane[]): string {
  if (lanes.length === 1) return `${lanes[0].name} needs a second AI tool: a review skips it until one is set up`
  const more = lanes.length - 1
  return `${lanes[0].name} and ${more} more ${more === 1 ? 'lane' : 'lanes'} need a second AI tool: a review skips them until one is set up`
}

/** The repositories Settings offers a choice for: each card's, by GitHub's owner/name when it has one, else its
 * folder's name (the engine matches either); a folder that is one of those owner/names' last part goes with it. */
export function laneRepos(tasks: { repo?: string | null; pr?: { url: string } | null; repos?: { name: string; github: string | null }[] }[]): string[] {
  const github: string[] = []
  const folders: string[] = []
  for (const t of tasks) {
    for (const r of t.repos ?? []) (r.github ? github : folders).push(r.github ?? r.name)
    const fromPr = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(t.pr?.url ?? '')?.[1]
    if (fromPr) github.push(fromPr)
    else if (t.repo && !t.repos?.length) folders.push(t.repo)
  }
  const out: string[] = []
  const seen = new Set<string>()
  const add = (n: string) => !seen.has(n.toLowerCase()) && (seen.add(n.toLowerCase()), out.push(n))
  github.forEach(add)
  const last = new Set(github.map((g) => g.split('/').pop()!.toLowerCase()))
  folders.filter((f) => !last.has(f.toLowerCase())).forEach(add)
  return out.sort((a, b) => a.localeCompare(b))
}
