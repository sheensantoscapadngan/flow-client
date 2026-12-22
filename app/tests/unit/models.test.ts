import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'
import { failedSays, failedSwitch } from '@shared/failed'
import { changed, checkLine, offerNote, patchFor, preChecked, refusedModelStop, roleRow, secondLook, specWords, toolLine, toolOptions, wholeModels, type ModelsView } from '@shared/models'

// The engine's own answer (lib/flowmodels.py view()) for a Mac with Claude Code and Codex set up, Gemini not installed.
const engine = (): ModelsView => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'models.json'), 'utf8'))
const role = (v: ModelsView, id: string) => v.roles.find((r) => r.id === id)!
const row = (v: ModelsView, id: string) => roleRow(role(v, id), v)

describe('the Models section (design.md section 33)', () => {
  it("shows the engine's seven roles in its order, each with what runs in its own fields, chosen or not", () => {
    const v = engine()
    expect(v.roles.map((r) => r.label)).toEqual(['Default', 'Building', 'Testing', 'Plan review', 'Code review', 'Second look', 'Write-ups'])
    // Flow's choice shows as what runs: the settings Flow had before roles give Plan review and Write-ups theirs.
    expect(row(v, 'plan_review')).toMatchObject({ tool: 'claude', model: 'fable', effort: '', chosen: null })
    expect(row(v, 'writeups')).toMatchObject({ tool: 'claude', model: 'sonnet', effort: 'xhigh', chosen: null })
    expect(row(v, 'build')).toMatchObject({ tool: 'claude', model: '', effort: '', chosen: null })
    expect(row(v, 'build').efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    // Code review is one tool: unset, the one that didn't build (Codex here), with its efforts. The Second look, the
    // other one.
    expect(row(v, 'code_review')).toMatchObject({ tool: 'codex', model: '', effort: '', chosen: null, hidden: false })
    expect(row(v, 'code_review').efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(row(v, 'second_look')).toMatchObject({ tool: 'claude', chosen: null, hidden: false, instead: null, notSetUp: null })
  })
  it('a change to a row Flow chose keeps what runs and changes only that field; Reset hands it back', () => {
    const v = engine()
    const plan = row(v, 'plan_review')
    expect(changed(plan, 'effort', 'high', v)).toEqual({ runner: 'claude', model: 'fable', effort: 'high' })
    expect(changed(plan, 'model', 'claude-fable-5-2', v)).toEqual({ runner: 'claude', model: 'claude-fable-5-2', effort: null })
    expect(changed(row(v, 'code_review'), 'model', 'gpt-5.5', v)).toEqual({ runner: 'codex', model: 'gpt-5.5', effort: null })
    role(v, 'build').set = { runner: 'codex', model: 'gpt-5.5', effort: null }
    expect(row(v, 'build')).toMatchObject({ tool: 'codex', model: 'gpt-5.5', chosen: 'codex' })
    role(v, 'code_review').set = { runner: 'claude', model: null, effort: null }
    expect(row(v, 'code_review')).toMatchObject({ tool: 'claude', chosen: 'claude' })
  })
  it('recommends only what differs, with the reason, and Use recommended sets exactly that', () => {
    const v = engine()
    expect(row(v, 'default').recommend).toBeNull()
    const build = row(v, 'build')
    // Recommendations name a family by the tool's own moving name, never a version.
    expect(build.recommend).toMatchObject({ words: 'Claude Code · opus · high', spec: { runner: 'claude', model: 'opus', effort: 'high' } })
    expect(build.recommend!.tip).toMatch(/strongest model/)
    // Plan review already runs on the recommended moving name: nothing to recommend.
    expect(row(v, 'plan_review').recommend).toBeNull()
    expect(row(v, 'writeups').recommend!.words).toBe('Claude Code · sonnet')
    // Code review unset already reviews on the tool that didn't build; the Second look recommends Claude Code's Opus.
    expect(row(v, 'code_review').recommend).toBeNull()
    expect(row(v, 'second_look').recommend!.words).toBe('Claude Code · opus')
    role(v, 'build').set = { runner: 'claude', model: 'opus', effort: 'high' }
    expect(row(v, 'build').recommend).toBeNull()
  })
  it('offers only the tools set up on the machine, and says where the others are missing', () => {
    const v = engine()
    expect(toolOptions(v)).toEqual([
      { value: 'claude', label: 'Claude Code', disabled: false },
      { value: 'codex', label: 'Codex', disabled: false },
      { value: 'gemini', label: 'Gemini CLI (not set up)', disabled: true }
    ])
    role(v, 'build').set = { runner: 'gemini', model: null, effort: null }
    expect(row(v, 'build').notSetUp).toBe('gemini')
    expect(row(v, 'default').notSetUp).toBeNull()
  })
  it("a chosen tool's efforts and model suggestions; another tool keeps none of the old one's model or effort", () => {
    const v = engine()
    role(v, 'build').set = { runner: 'codex', model: 'gpt-5.5', effort: 'xhigh' }
    const r = row(v, 'build')
    expect(r.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(r.warnings.join(' ')).toMatch(/Codex can't hold a session in Terminal .* those steps run on Claude/)
    expect(changed(r, 'tool', 'gemini', v)).toEqual({ runner: 'gemini', model: null, effort: null })
    expect(changed(r, 'model', ' gpt-5.5-codex ', v)).toEqual({ runner: 'codex', model: 'gpt-5.5-codex', effort: 'xhigh' })
    expect(changed(r, 'effort', '', v)).toEqual({ runner: 'codex', model: 'gpt-5.5', effort: null })
    role(v, 'build').set = { runner: 'claude', model: null, effort: null }
    // The choices are what the tool itself offers: its moving names first, each with what it stands for today.
    expect(row(v, 'build').suggestions).toEqual(['opus', 'sonnet', 'haiku', 'fable', 'claude-opus-5', 'claude-sonnet-5'])
    expect(row(v, 'build').notes).toMatchObject({ opus: 'follows the newest · now claude-opus-5-5', 'claude-opus-5': 'Opus 5' })
    role(v, 'build').set = { runner: 'gemini', model: null, effort: null }
    expect(row(v, 'build').efforts).toEqual([])
  })
  it('a role on a tool the machine does not use adds that tool, so its checks ask for it', () => {
    const v = engine()
    expect(patchFor(v, 'writeups', { runner: 'claude', model: 'claude-sonnet-5-5 ', effort: null })).toEqual({
      roles: { writeups: { runner: 'claude', model: 'claude-sonnet-5-5', effort: null } } })
    expect(patchFor(v, 'code_review', { runner: 'gemini' })).toEqual({
      roles: { code_review: { runner: 'gemini', model: null, effort: null } }, tools: ['claude', 'codex', 'gemini'] })
    expect(patchFor(v, 'build', null)).toEqual({ roles: { build: null } })
  })
  it("lists the machine's tools: the ones it uses and any other installed there", () => {
    const v = engine()
    expect(toolLine(v)).toEqual([
      { id: 'claude', title: 'Claude Code', state: 'ready', used: true },
      { id: 'codex', title: 'Codex', state: 'ready', used: true }
    ])
    v.tools[2] = { ...v.tools[2], installed: true, signed_in: false }
    expect(toolLine(v)[2]).toEqual({ id: 'gemini', title: 'Gemini CLI', state: 'signed-out', used: false })
  })
  it("setup's first question comes checked with what is set up; with nothing set up, Flow's usual pair", () => {
    expect(preChecked({ codex: { installed: true, signed_in: true }, gemini: { installed: true, signed_in: false } })).toEqual(['codex'])
    expect(preChecked({ claude: { installed: false, signed_in: false } })).toEqual(['claude', 'codex'])
    expect(preChecked(undefined)).toEqual(['claude', 'codex'])
  })
  it('Testing unset shows what runs as Building is set, and offers medium effort only as Use recommended', () => {
    const v = engine()
    role(v, 'build').set = { runner: 'claude', model: null, effort: null }
    // The engine resolves an unset Testing as Building (lib/flowrunners.py `follows`).
    role(v, 'testing').effective = { runner: 'claude', model: null, effort: null, source: 'follows' }
    const t = row(v, 'testing')
    expect(t).toMatchObject({ tool: 'claude', model: '', effort: '', chosen: null })
    expect(t.recommend).toMatchObject({ words: 'Claude Code · opus · medium', spec: { runner: 'claude', model: 'opus', effort: 'medium' } })
    expect(t.recommend!.tip).toMatch(/medium effort is enough and costs less; put it back to high if its verdicts look wrong/)
    expect(patchFor(v, 'testing', t.recommend!.spec)).toEqual({ roles: { testing: { runner: 'claude', model: 'opus', effort: 'medium' } } })
  })
  it('the Second look: shown with a second tool, on another than Code review\'s; with one tool, no row and a Set up', () => {
    const v = engine()
    expect(secondLook(v)).toEqual({ ready: true, on: 'Claude Code', main: 'Codex', setUp: null })
    // Set to Code review's own tool, it runs on the other one, and says why.
    role(v, 'code_review').set = { runner: 'codex', model: null, effort: null }
    role(v, 'second_look').set = { runner: 'codex', model: 'gpt-5.5', effort: null }
    expect(row(v, 'second_look')).toMatchObject({ tool: 'claude', chosen: 'codex',
      instead: 'Set to Codex, which Code review runs on, so it runs on Claude Code.' })
    // With only Claude Code set up the engine has nothing for it to run on: the Models page leaves the row out, and
    // the lanes that need it offer Codex's setup.
    const one = engine()
    one.tools = one.tools.map((t) => (t.id === 'codex' ? { ...t, installed: false, signed_in: false } : t))
    one.used = ['claude']
    role(one, 'code_review').effective = { runner: 'claude', model: null, effort: null, source: 'flow' }
    role(one, 'second_look').effective = null
    role(one, 'second_look').recommended = null
    expect(row(one, 'second_look')).toMatchObject({ hidden: true, notSetUp: null, recommend: null })
    expect(secondLook(one)).toEqual({ ready: false, on: null, main: 'Claude Code', setUp: 'codex' })
    // Set to a tool that isn't installed, a machine's page lists it with Set up.
    role(one, 'second_look').set = { runner: 'codex', model: null, effort: null }
    expect(row(one, 'second_look')).toMatchObject({ hidden: true, notSetUp: 'codex', tool: 'codex' })
    // Only Codex: Set up offers Claude Code. An older Flow has no Second look: nothing to say.
    role(one, 'code_review').effective = { runner: 'codex', model: null, effort: null, source: 'flow' }
    expect(secondLook(one).setUp).toBe('claude')
    expect(secondLook({ ...v, roles: v.roles.filter((r) => r.id !== 'second_look') })).toEqual({ ready: true, on: null, main: 'Codex', setUp: null })
  })
  it('gives another machine every role it has: an older Flow gets no Testing or Second look, which it would refuse', () => {
    const v = engine()
    role(v, 'testing').set = { runner: 'claude', model: 'claude-opus-5-5', effort: 'medium' }
    expect(Object.keys(wholeModels(v).roles!)).toEqual(['default', 'build', 'testing', 'plan_review', 'code_review', 'second_look', 'writeups'])
    expect(Object.keys(wholeModels(v, 28).roles!)).toContain('second_look')
    expect(Object.keys(wholeModels(v, 27).roles!)).toEqual(['default', 'build', 'testing', 'plan_review', 'code_review', 'writeups'])
    expect(Object.keys(wholeModels(v, 25).roles!)).toEqual(['default', 'build', 'plan_review', 'code_review', 'writeups'])
    expect(wholeModels(v, null).roles!.testing).toEqual({ runner: 'claude', model: 'claude-opus-5-5', effort: 'medium' })
  })
  it('says the exact model a role last ran on, unless its field already says it', () => {
    const v = engine()
    // Plan review runs on the moving name; its last run reported the exact model.
    expect(row(v, 'plan_review')).toMatchObject({ model: 'fable', ran: 'Last ran on claude-fable-5-2' })
    expect(row(v, 'build').ran).toBeNull()
    role(v, 'build').set = { runner: 'claude', model: 'claude-opus-5', effort: null }
    role(v, 'build').ran = { runner: 'claude', asked: 'claude-opus-5', model: 'claude-opus-5' }
    expect(row(v, 'build').ran).toBeNull()
    // An engine from before this says nothing.
    delete role(v, 'plan_review').ran
    expect(row(v, 'plan_review').ran).toBeNull()
  })
  it('a role set to an exact model says once when the tool has another for that family, with what Switch sets', () => {
    const v = engine()
    expect(v.roles.every((r) => roleRow(r, v).newer === null)).toBe(true)
    role(v, 'build').set = { runner: 'claude', model: 'claude-opus-5', effort: 'high' }
    role(v, 'build').newer = { model: 'opus', name: 'Opus 5.5', resolves: 'claude-opus-5-5' }
    expect(row(v, 'build').newer).toEqual({ says: 'Claude Code now offers Opus 5.5.', spec: { runner: 'claude', model: 'opus', effort: 'high' } })
    // Nothing changes by itself: the row still shows the model the person chose.
    expect(row(v, 'build')).toMatchObject({ model: 'claude-opus-5', chosen: 'claude' })
  })
  it("a typed model's check: accepted is saved quietly, anything else says why and is not saved", () => {
    const said = (outcome: 'accepted' | 'unknown' | 'unavailable' | 'unchecked', says: string) => checkLine({ runner: 'claude', model: 'm', outcome, says })
    expect(said('accepted', 'Claude Code accepted opus: today it runs as claude-opus-5-5.')).toEqual({
      text: 'Claude Code accepted opus: today it runs as claude-opus-5-5.', tone: 'muted', saved: true, again: false })
    expect(said('unknown', "Claude Code doesn't offer a model named m to this account.")).toEqual({
      text: "Claude Code doesn't offer a model named m to this account. Not saved.", tone: 'needs', saved: false, again: false })
    expect(said('unavailable', "Codex knows m, but it isn't available on your plan.")).toMatchObject({ saved: false, again: false })
    // A check that never got an answer is no verdict: it can be tried again.
    expect(said('unchecked', "Flow couldn't check m with Claude Code: it isn't signed in.")).toMatchObject({ saved: false, again: true, tone: 'needs' })
  })
  it('notes beside a model: what a moving name stands for, else the tool\'s own name', () => {
    expect(offerNote({ id: 'pro', moving: true })).toBe('follows the newest')
    expect(offerNote({ id: 'gpt-5.5', name: 'GPT-5.5' })).toBe('GPT-5.5')
    expect(offerNote({ id: 'm-1', name: 'm-1' })).toBe('')
  })
  it('a run stopped on a refused model names the tool, the model and the role, and switches in one click', () => {
    const m = { role: 'build', label: 'Building', tool: 'claude' as const, model: 'claude-opus-4', to: 'Opus 5.5', switch: { runner: 'claude' as const, model: 'opus', effort: 'high' } }
    expect(refusedModelStop(m, 'Building', 'run')).toEqual({
      says: 'Building stopped: Claude Code no longer accepts claude-opus-4, the model Building is set to.',
      act: { kind: 'model', label: 'Switch Building to Opus 5.5 and try again', doing: 'Switching Building to Opus 5.5…', role: 'build', spec: m.switch, then: 'run' } })
    expect(refusedModelStop({ ...m, to: "Codex's own default" }, 'The review', null).act.label).toBe("Switch Building to Codex's own default")
  })
  it("a card stopped on a refused model says so in its panel: Switch first, Try again beside it", () => {
    const base: TaskStatus = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
    const model = { role: 'build', label: 'Building', tool: 'claude' as const, model: 'claude-opus-4', to: 'Opus 5.5', switch: { runner: 'claude' as const, model: 'opus', effort: null } }
    const stopped = { command: 'run', why: 'failed' as const, error: 'Claude Code no longer accepts claude-opus-4, the model Building is set to', action: 'run', model }
    const v = nextView({ ...base, next: { action: 'run', why: '', state: 'stopped', stopped } })
    expect(v.state).toBe('stopped')
    expect(v.says).toMatch(/ stopped: Claude Code no longer accepts claude-opus-4, the model Building is set to\.$/)
    expect(v.primary).toMatchObject({ kind: 'model', label: 'Switch Building to Opus 5.5 and try again', role: 'build', spec: model.switch, then: 'run' })
    expect(v.secondary).toEqual({ kind: 'action', label: 'Try again', action: 'run' })
    // An engine from before this sends no `model`: the stop reads as it always did.
    const old = nextView({ ...base, next: { action: 'run', why: '', state: 'stopped', stopped: { ...stopped, model: undefined } } })
    expect(old.primary).toEqual({ kind: 'action', label: 'Try again', action: 'run' })
  })
  it('a review that did not finish because its tool refused its model says the same reason, with the same switch', () => {
    const model = { role: 'code_review', label: 'Code review', tool: 'claude' as const, model: 'claude-opus-4', to: 'Opus 5.5', switch: { runner: 'claude' as const, model: 'opus', effort: null } }
    const refused = { lane: 'review-security', name: 'security review', cause: 'model', line: 'model_not_found', log: 'logs/review-security.log',
      says: 'Claude Code no longer accepts claude-opus-4, the model Code review is set to.', model }
    expect(failedSays([refused])).toBe("The security review didn't finish. Claude Code no longer accepts claude-opus-4, the model Code review is set to.")
    expect(failedSwitch([refused], 'review')).toEqual(refusedModelStop(model, 'The review', 'review').act)
    // Any other failure, and an engine from before this, keep Try again.
    expect(failedSwitch([{ ...refused, model: null }], 'review')).toBeNull()
    const base: TaskStatus = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
    const stop = { code: 'review_failed', title: 'Security review did not finish', reviews: [refused] }
    const v = nextView({ ...base, needs_you: [stop], next: { ...base.next!, state: 'needs_you', stopped: null } } as TaskStatus)
    expect(v.says).toContain('Claude Code no longer accepts claude-opus-4, the model Code review is set to.')
    expect(v.primary).toEqual({ kind: 'model', label: 'Switch Code review to Opus 5.5 and try again', doing: 'Switching Code review to Opus 5.5…', role: 'code_review', spec: model.switch, then: 'run' })
    expect(v.secondary).toEqual({ kind: 'details', label: 'Show details' })
    const plain = nextView({ ...base, needs_you: [{ ...stop, reviews: [{ ...refused, model: undefined }] }], next: { ...base.next!, state: 'needs_you', stopped: null } } as TaskStatus)
    expect(plain.primary).toEqual({ kind: 'action', label: 'Try again', action: 'run' })
  })
  it('words a setting as a person reads it', () => {
    expect(specWords({ runner: 'codex', model: null, effort: 'high' }, engine())).toBe('Codex · its default model · high')
  })
})
