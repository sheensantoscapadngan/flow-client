// The demo's Review lanes (design.md section 34): the engine's own lanes, presets and what runs when nobody chose
// (fixtures/lanes.json, written by lib/flowlanes.py's view() with nothing set), with each change kept for the session as
// `flow lanes set` keeps it in machine.json.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Lane, LanePreset, LanesPatch, LanesView, LaneRunsOn } from '../shared/lanes'

interface Own { id: string; name: string; look_for: string; runs_on: LaneRunsOn }

export class DemoLanes {
  private builtin: Lane[]
  private presets: LanePreset[]
  /** What runs where nobody chose: the engine's default preset's lanes. */
  private fallback: string[]
  private max: number
  private chosen: { default: string[] | null; repos: Record<string, string[]> } = { default: null, repos: {} }
  private own: Own[] = []

  constructor(dir: string) {
    const data = JSON.parse(readFileSync(join(dir, 'lanes.json'), 'utf8')) as Pick<LanesView, 'lanes' | 'presets' | 'default' | 'custom_max'>
    this.builtin = data.lanes
    this.presets = data.presets
    this.fallback = data.default.on
    this.max = data.custom_max
  }

  private all(): Lane[] {
    return [...this.builtin, ...this.own.map((o) => ({ id: `review-lane-${o.id}`, name: o.name, says: o.look_for, custom: true, look_for: o.look_for, runs_on: o.runs_on }))]
  }

  private clean(ids: string[]): string[] {
    return this.all().map((l) => l.id).filter((id) => ids.includes(id))
  }

  private lanesFor(repo: string | null): string[] {
    const key = repo ? Object.keys(this.chosen.repos).find((k) => k.toLowerCase() === repo.toLowerCase()) : undefined
    const list = key ? this.chosen.repos[key] : this.chosen.default
    const ids = list ? this.clean(list) : []
    return ids.length ? ids : [...this.fallback]
  }

  private presetOf(ids: string[]): string | null {
    const builtin = new Set(ids.filter((id) => this.builtin.some((l) => l.id === id)))
    return this.presets.find((p) => p.lanes.length === builtin.size && p.lanes.every((id) => builtin.has(id)))?.id ?? null
  }

  view(repos: string[]): LanesView {
    const def = this.lanesFor(null)
    const names = [...new Set([...repos, ...Object.keys(this.chosen.repos).sort()])]
    return {
      lanes: this.all(),
      presets: this.presets,
      default: { on: def, preset: this.presetOf(def) },
      repos: names.map((repo) => {
        const on = this.lanesFor(repo)
        return { repo, own: Object.keys(this.chosen.repos).some((k) => k.toLowerCase() === repo.toLowerCase()), on, preset: this.presetOf(on) }
      }),
      custom_max: this.max,
      stored: { ...this.chosen, custom: this.own }
    }
  }

  set(patch: LanesPatch, repos: string[]): LanesView {
    const scope = ('scope' in patch && patch.scope) || 'default'
    const put = (ids: string[]) => {
      const clean = this.clean(ids)
      if (!clean.length) throw new Error('keep at least one lane on')
      if (scope === 'default') this.chosen.default = clean
      else this.chosen.repos[scope] = clean
    }
    // The demo keeps one setting for every machine, so another machine taking This Mac's changes nothing.
    if ('replace' in patch) return this.view(repos)
    if ('add' in patch) {
      const name = patch.add.name.trim()
      if (!name || !patch.add.look_for.trim()) throw new Error('give the lane a name and what to look for')
      if (this.all().some((l) => l.name.toLowerCase() === name.toLowerCase())) throw new Error(`there is already a lane called ${name}`)
      if (this.own.length >= this.max) throw new Error(`at most ${this.max} lanes of your own`)
      const was = this.lanesFor(scope === 'default' ? null : scope)
      const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'lane'
      this.own.push({ id, name, look_for: patch.add.look_for.trim(), runs_on: patch.add.runs_on === 'second' ? 'second' : 'main' })
      put([...was, `review-lane-${id}`])
    } else if ('edit' in patch) {
      const o = this.own.find((x) => `review-lane-${x.id}` === patch.edit.id)
      if (!o) throw new Error(`no lane of your own called ${patch.edit.id}`)
      if (patch.edit.name !== undefined) o.name = patch.edit.name.trim()
      if (patch.edit.look_for !== undefined) o.look_for = patch.edit.look_for.trim()
      if (patch.edit.runs_on !== undefined) o.runs_on = patch.edit.runs_on
    } else if ('remove' in patch) {
      this.own = this.own.filter((x) => `review-lane-${x.id}` !== patch.remove)
      if (this.chosen.default) this.chosen.default = this.chosen.default.filter((x) => x !== patch.remove)
      for (const k of Object.keys(this.chosen.repos)) this.chosen.repos[k] = this.chosen.repos[k].filter((x) => x !== patch.remove)
    } else if ('inherit' in patch) {
      for (const k of Object.keys(this.chosen.repos)) if (k.toLowerCase() === scope.toLowerCase()) delete this.chosen.repos[k]
    } else if ('preset' in patch) {
      const p = this.presets.find((x) => x.id === patch.preset)
      if (!p) throw new Error('no such preset')
      put(p.lanes)
    } else {
      put(patch.on)
    }
    return this.view(repos)
  }
}
