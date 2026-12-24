import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'
import { failedSays, failedSwitch } from '@shared/failed'
import { DemoModels } from '../../src/main/fixtures-models'
import { checkLine, chosenBy, modelGroups, modelName, modelOptions, modelRow, offerNote, OFF, patchFor, preChecked, refusedModelStop, secondLook, setOnTheirOwn, toolLine, toolPart, toolRows, toolRuns, wholeModels, withChoices, withEffort, withoutTool, withTools, type ModelChoice, type ModelsView, type ToolId } from '@shared/models'

// The engine's own answer (lib/flowmodels.py view()) for a Mac with Claude Code and Codex set up, and neither of Google's
// tools installed.
const engine = (): ModelsView => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'models.json'), 'utf8'))
const role = (v: ModelsView, id: string) => v.roles.find((r) => r.id === id)!
const row = (v: ModelsView, id: string) => modelRow(role(v, id), v)
/** What picking a line of a row's list sets. */
const pick = (v: ModelsView, id: string, key: string) => chosenBy(key, role(v, id), v)
/** Sets one as the engine answers: what runs is what is set, and the steps of a group follow it. */
const set = (v: ModelsView, id: string, spec: ModelChoice) => withChoices(v, { [id]: spec })
const tools = (v: ModelsView, id: ToolId, state: { installed?: boolean; signed_in?: boolean }): ModelsView =>
  ({ ...v, tools: v.tools.map((t) => (t.id === id ? { ...t, ...state } : t)) })
const keys = (v: ModelsView, id: string, query = '') => modelOptions(row(v, id), v, query).flatMap((s) => s.options.map((o) => o.key))
/** What a row's list ticks. */
const ticked = (v: ModelsView, id: string) => modelOptions(row(v, id), v).flatMap((s) => s.options.filter((o) => o.current).map((o) => o.key))

describe('the Models section (design.md section 33)', () => {
  it('three kinds of work, one field each, with every step under its own', () => {
    const v = engine()
    const groups = modelGroups(v)
    expect(groups.map((g) => [g.row.label, g.row.words, g.row.hint])).toEqual([
      ['Does the work', 'Claude Code (default)', 'Plans, builds, fixes, tests, and chats with you.'],
      ['Checks the work', 'Codex (default)', 'Reviews the plan, the code, and what Flow writes up.'],
      ['Small jobs', 'Claude Code · Sonnet', 'Write-ups, summaries and wording.']
    ])
    expect(groups.map((g) => g.steps.map((s) => s.label))).toEqual([
      ['Planning and building', 'Testing', 'Chats', 'Setup and repairs'],
      ['Plan review', 'Code review', 'Write-up check', 'Second look at bugs'],
      ['Walkthrough', 'Comment drafts', 'Wording and small checks']
    ])
    expect(setOnTheirOwn(groups)).toBe('')
    // Nothing is set: every step says what it runs on, and its effort is auto, with what Flow uses today.
    expect(row(v, 'testing')).toMatchObject({ words: 'Claude Code (default)', chosen: false, effort: '', auto: 'medium', group: 'Does the work' })
    expect(row(v, 'small_checks')).toMatchObject({ words: 'Claude Code · Sonnet', auto: 'low' })
    expect(row(v, 'second_look')).toMatchObject({ words: 'Claude Code (default)', second: true, back: null })
    // Only a step that follows its group has something to go back to; no row is said to be Flow's choice.
    expect(groups.map((g) => g.row.back)).toEqual([null, null, null])
    expect(JSON.stringify(v.roles.map((r) => [modelRow(r, v), modelOptions(modelRow(r, v), v)]))).not.toMatch(/Flow's pick/i)
  })
  it('one step set on its own: the plan review on Fable, every other check where it was, and one click back', () => {
    let v = set(engine(), 'code_review', { runner: 'codex', model: 'gpt-5.5', effort: null })
    expect(row(v, 'plan_review')).toMatchObject({ words: 'Codex · GPT-5.5', chosen: false, back: { label: 'Same as Checks the work', words: 'Codex · GPT-5.5' } })
    const { choice } = pick(v, 'plan_review', 'claude:fable')
    expect(choice).toEqual({ runner: 'claude', model: 'fable', effort: null })
    v = set(v, 'plan_review', choice)
    expect(row(v, 'plan_review')).toMatchObject({ words: 'Claude Code · Fable', chosen: true, back: { label: 'Same as Checks the work' } })
    expect(row(v, 'review_lanes').words).toBe('Codex · GPT-5.5')
    expect(setOnTheirOwn(modelGroups(v))).toBe('1 set on its own')
    expect(setOnTheirOwn(modelGroups(set(v, 'testing', { runner: 'codex' })))).toBe('2 set on their own')
    expect(pick(v, 'plan_review', 'back')).toEqual({ choice: null, check: false })
    expect(row(set(v, 'plan_review', null), 'plan_review')).toMatchObject({ words: 'Codex · GPT-5.5', chosen: false })
  })
  it('a step that runs on another model than its group by itself never says "Same as": its list ticks what runs', () => {
    const v = engine()
    // Claude Code alone, working on Opus: the plan review is still Fable's.
    Object.assign(role(v, 'code_review'), { effective: { runner: 'claude', model: 'opus', source: 'flow' }, pick: { runner: 'claude', model: 'opus', source: 'flow' } })
    Object.assign(role(v, 'plan_review'), { effective: { runner: 'claude', model: 'fable', source: 'flow' }, pick: { runner: 'claude', model: 'fable', source: 'flow' } })
    expect(row(v, 'plan_review').back).toBeNull()
    expect(ticked(v, 'plan_review')).toEqual(['claude:fable'])
  })
  it("the list: each tool's own models by name, what runs ticked, and what isn't set up", () => {
    const v = engine()
    const [claude, codex, antigravity, ...others] = modelOptions(row(v, 'default'), v)
    expect(ticked(v, 'default')).toEqual(['claude'])
    expect(ticked(v, 'writeups')).toEqual(['claude:sonnet'])
    expect(claude.title).toBe('Claude Code')
    expect(claude.options.map((o) => [o.key, o.label, o.detail])).toEqual([
      ['claude', 'Claude Code (default)', 'The model Claude Code is set to'], ['claude:opus', 'Opus', 'Follows the newest, now Opus 5.5'], ['claude:sonnet', 'Sonnet', 'Follows the newest, now Sonnet 5.5'],
      ['claude:haiku', 'Haiku', 'Follows the newest, now Haiku 5.5'], ['claude:fable', 'Fable', 'Follows the newest, now Fable 5.2'],
      ['claude:claude-opus-5', 'Opus 5', 'claude-opus-5'], ['claude:claude-sonnet-5', 'Sonnet 5', 'claude-sonnet-5']])
    expect(codex.options.map((o) => o.label)).toEqual(['Codex (default)', 'GPT-5.5', 'GPT-5.5 mini'])
    expect(antigravity).toEqual({ title: 'Antigravity', options: [], setUp: 'antigravity' })
    // Gemini CLI is named only where it is installed or used.
    expect(others).toEqual([])
    const titles = (view: ModelsView) => modelOptions(row(view, 'default'), view).map((s) => s.title)
    expect(titles(tools(v, 'gemini', { installed: true }))).toEqual(['Claude Code', 'Codex', 'Antigravity', 'Gemini CLI'])
    expect(titles({ ...v, used: ['claude', 'gemini'] })).toContain('Gemini CLI')
    // What is set is marked, a typed one too.
    const own = set(v, 'default', { runner: 'claude', model: 'claude-opus-4-9' })
    expect(ticked(own, 'default')).toEqual(['claude:claude-opus-4-9'])
    // A step that follows its group says so first, and only that is ticked.
    expect(keys(v, 'plan_review')[0]).toBe('back')
    expect(ticked(v, 'plan_review')).toEqual(['back'])
    // Only the second look can be off.
    expect(keys(v, 'second_look').slice(0, 2)).toEqual(['off', 'claude'])
    expect(ticked(v, 'second_look')).toEqual(['claude'])
    expect(keys(v, 'plan_review')).not.toContain('off')
  })
  it('typing narrows it by tool, name or id; a name no tool offers is tried with the one picked, and checked first', () => {
    const v = engine()
    expect(keys(v, 'default', 'fable')).toEqual(['claude:fable'])
    expect(keys(v, 'default', 'codex')).toEqual(['codex', 'codex:gpt-5.5', 'codex:gpt-5.5-mini', 'try:claude:codex', 'try:codex:codex'])
    expect(keys(v, 'default', ' gpt-9 ')).toEqual(['try:claude:gpt-9', 'try:codex:gpt-9'])
    expect(modelOptions(row(v, 'default'), v, 'gpt-9')).toMatchObject([{ title: 'Not in the list', options: [{}, { label: 'Try gpt-9 on Codex', detail: 'Checked with Codex first' }] }])
    expect(pick(v, 'default', 'try:codex:gpt-9')).toEqual({ choice: { runner: 'codex', model: 'gpt-9', effort: null }, check: true })
  })
  it('an effort is a choice of its own: any row has one, it stays with another model, and it never changes the model', () => {
    let v = set(engine(), 'default', { runner: 'claude', model: 'opus', effort: 'high' })
    expect(row(v, 'default')).toMatchObject({ words: 'Claude Code · Opus', effort: 'high', auto: null })
    expect(pick(v, 'default', 'claude:sonnet').choice).toEqual({ runner: 'claude', model: 'sonnet', effort: 'high' })
    // Another tool keeps it where it takes it, and only there.
    expect(pick(v, 'default', 'codex:gpt-5.5').choice).toEqual({ runner: 'codex', model: 'gpt-5.5', effort: 'high' })
    expect(pick(v, 'default', 'antigravity:gemini-4-neon').choice).toEqual({ runner: 'antigravity', model: 'gemini-4-neon', effort: 'high' })
    expect(pick(v, 'default', 'gemini').choice).toEqual({ runner: 'gemini', model: null, effort: null })
    expect(withEffort(role(v, 'default'), '')).toEqual({ runner: 'claude', model: 'opus', effort: null })
    // Every step runs at it, testing at medium at the most.
    expect(row(v, 'build')).toMatchObject({ words: 'Claude Code · Opus', effort: '', auto: 'high', chosen: false })
    expect(row(v, 'testing')).toMatchObject({ effort: '', auto: 'medium' })
    // Set alone, the model stays what it was, and the row still follows its group.
    v = set(v, 'build', withEffort(role(v, 'build'), 'low'))
    expect(role(v, 'build').set).toEqual({ effort: 'low' })
    expect(row(v, 'build')).toMatchObject({ words: 'Claude Code · Opus', effort: 'low', chosen: true, own: false })
    expect(ticked(v, 'build')).toEqual(['back'])
    expect(setOnTheirOwn(modelGroups(v))).toBe('1 set on its own')
    expect(pick(v, 'build', 'claude:fable').choice).toEqual({ runner: 'claude', model: 'fable', effort: 'low' })
    expect(withEffort(role(v, 'build'), '')).toBeNull()
    expect(role(set(v, 'default', { runner: 'claude', model: 'opus' }), 'chat').effective).toMatchObject({ model: 'opus', effort: null })
    // Flow's own effort for a step never becomes the person's by picking a model.
    expect(pick(engine(), 'writeups', 'claude:haiku').choice).toEqual({ runner: 'claude', model: 'haiku', effort: null })
    expect(withEffort(role(engine(), 'testing'), 'high')).toEqual({ effort: 'high' })
  })
  it("a group's auto names an effort only where every step that follows it runs at that one", () => {
    expect(row(engine(), 'default')).toMatchObject({ effort: '', auto: null })
    // The walkthrough and the drafts run extra high, the small checks low.
    expect(row(engine(), 'writeups')).toMatchObject({ effort: '', auto: null })
    expect(row(set(engine(), 'small_checks', { effort: 'medium' }), 'writeups').auto).toBe('xhigh')
  })
  it("the demo follows the engine's own rule, whatever is set and whichever tools are used", () => {
    const demo = (roles: Record<string, ModelChoice>, tools: ToolId[]) => {
      const d = new DemoModels(join(import.meta.dirname, '..', '..', 'fixtures'))
      d.have('antigravity', { installed: true, signed_in: true })
      return d.set('local', { roles, tools }).roles
    }
    const cases: { roles: Record<string, ModelChoice>; tools: ToolId[] }[] = [
      {}, { default: { runner: 'claude', model: 'opus', effort: 'high' } }, { default: { effort: 'high' } }, { default: { runner: 'codex', effort: 'high' } },
      { default: { runner: 'codex', model: 'gpt-5.5' }, build: { runner: 'claude' } }, { code_review: { effort: 'low' } }, { code_review: { runner: 'claude', model: 'fable', effort: 'max' } },
      { code_review: { runner: 'claude' }, plan_review: { runner: 'claude', model: 'fable' }, second_look: { runner: 'claude', model: 'opus', effort: 'high' } },
      { writeups: { effort: 'low' }, drafts: { effort: 'high' } }, { writeups: { runner: 'codex', effort: 'xhigh' }, small_checks: { runner: 'claude', model: 'haiku' } },
      { testing: { effort: 'max' }, default: { effort: 'low' } }, { default: { effort: 'max' }, second_look: OFF }, { second_look: { effort: 'high' } },
      { default: { runner: 'antigravity', model: 'gemini-4-neon', effort: 'high' } }, { code_review: { runner: 'antigravity' }, second_look: { runner: 'antigravity' } }
    ].flatMap((roles) => ([['claude', 'codex'], ['claude'], ['codex'], ['antigravity'], ['claude', 'antigravity'], ['claude', 'codex', 'antigravity']] as ToolId[][]).map((tools) => ({ roles: roles as Record<string, ModelChoice>, tools })))
    const root = join(import.meta.dirname, '..', '..', '..')
    const engineSays = JSON.parse(execFileSync('python3', ['-c', [
      'import json, sys', 'sys.path.insert(0, "lib")', 'import flowrunners as fr', 'defaults = json.load(open("config.defaults.json"))',
      'status = {t: {"installed": t != "gemini", "signed_in": True} for t in fr.TOOLS}',
      'print(json.dumps([fr.view(dict(defaults, agents=fr.apply_patch({}, c["roles"]), agent_tools=c["tools"]), status)["roles"] for c in json.load(sys.stdin)]))'
    ].join('\n')], { cwd: root, input: JSON.stringify(cases), encoding: 'utf8' })) as ModelsView['roles'][]
    const runs = (e: ModelsView['roles'][number]['effective']) => (e ? `${e.runner} ${e.model} ${e.effort} (${e.source})` : 'nothing')
    const said = (roles: ModelsView['roles']) => roles.map((r) => `${r.id}: ${runs(r.effective)}, unset ${runs(r.pick ?? null)}, set ${JSON.stringify(r.set)}${r.off ? ', off' : ''}`)
    cases.forEach((c, i) => expect(said(demo(c.roles, c.tools)), JSON.stringify(c)).toEqual(said(engineSays[i])))
  })
  it('says where a tool is missing: on what is set to it, never again on each step that follows', () => {
    const v = set(engine(), 'code_review', { runner: 'gemini' })
    expect(v.roles.filter((r) => modelRow(r, v).notSetUp).map((r) => r.id)).toEqual(['code_review'])
    expect(row(set(engine(), 'drafts', { runner: 'gemini' }), 'drafts').notSetUp).toBe('gemini')
  })
  it("what a tool can't do is said where that tool was chosen, not on what follows or what Flow picked", () => {
    const v = set(engine(), 'default', { runner: 'codex' })
    expect(row(v, 'default').warnings.join(' ')).toMatch(/Codex can't hold a session in Terminal .* those steps run on Claude/)
    expect(row(v, 'build').warnings).toEqual([])
    expect(row(engine(), 'code_review').warnings).toEqual([])
  })
  it('one set to a tool the machine does not use adds that tool, so its checks ask for it', () => {
    const v = engine()
    expect(patchFor(v, 'writeups', { runner: 'claude', model: 'claude-sonnet-5-5 ', effort: null })).toEqual({
      roles: { writeups: { runner: 'claude', model: 'claude-sonnet-5-5', effort: null } } })
    expect(patchFor(v, 'code_review', { runner: 'gemini' })).toEqual({
      roles: { code_review: { runner: 'gemini', model: null, effort: null } }, tools: ['claude', 'codex', 'gemini'] })
    expect(patchFor(v, 'code_review', { runner: 'antigravity' })).toMatchObject({ tools: ['claude', 'codex', 'antigravity'] })
    expect(patchFor(v, 'build', null)).toEqual({ roles: { build: null } })
    expect(patchFor(v, 'second_look', OFF)).toEqual({ roles: { second_look: { runner: 'off' } } })
  })
  it('picking what a row runs on by itself puts it back, so what looks the same is the same; a step that follows its group can still be set to it', () => {
    const v = set(engine(), 'code_review', { runner: 'claude', model: 'opus' })
    expect(patchFor(v, 'code_review', pick(v, 'code_review', 'codex').choice)).toEqual({ roles: { code_review: null } })
    expect(patchFor(v, 'writeups', pick(v, 'writeups', 'claude:sonnet').choice)).toEqual({ roles: { writeups: null } })
    expect(patchFor(withChoices(v, { second_look: OFF }), 'second_look', { runner: 'claude' })).toEqual({ roles: { second_look: null } })
    // While another row's change is on its way, what this one runs on by itself may move: sent as chosen.
    expect(patchFor(v, 'code_review', { runner: 'codex' }, false).roles).toEqual({ code_review: { runner: 'codex', model: null, effort: null } })
    // An effort is a choice of its own, and stays one.
    expect(patchFor(v, 'default', { runner: 'claude', effort: 'high' }).roles).toEqual({ default: { effort: 'high' } })
    expect(patchFor(v, 'plan_review', { effort: 'high' }).roles).toEqual({ plan_review: { effort: 'high' } })
    expect(patchFor(v, 'plan_review', { runner: 'claude', model: 'opus' }).roles).toEqual({ plan_review: { runner: 'claude', model: 'opus', effort: null } })
  })
  it("lists the machine's tools: the ones it uses and any other installed there", () => {
    const v = engine()
    expect(toolLine(v)).toEqual([
      { id: 'claude', title: 'Claude Code', state: 'ready', used: true },
      { id: 'codex', title: 'Codex', state: 'ready', used: true }
    ])
    expect(toolLine(tools(v, 'antigravity', { installed: true }))[2]).toEqual({ id: 'antigravity', title: 'Antigravity', state: 'signed-out', used: false })
  })
  it('AI tools: every tool has a row, set up or not, saying what it does in the same words as the rows below it', () => {
    const v = engine()
    const lines = (view: ModelsView) => toolRows(view).map((t) => [t.id, t.used, t.state, t.line])
    expect(lines(v)).toEqual([
      ['claude', true, 'ready', 'Does the work · Second look at bugs · Small jobs'],
      ['codex', true, 'ready', 'Checks the work'],
      ['antigravity', false, 'missing', 'Not set up. Uses your Google account']
    ])
    // Gemini CLI's is there where it is installed or used, so nobody new is sent to it and nobody loses it.
    const has = (view: ModelsView) => toolRows(view).map((t) => t.id)
    expect(has(tools(v, 'gemini', { installed: true }))).toEqual(['claude', 'codex', 'antigravity', 'gemini'])
    expect(has({ ...v, used: ['claude', 'gemini'] })).toEqual(['claude', 'codex', 'antigravity', 'gemini'])
    // A group set to another tool still names the one step left on this one.
    const small = set(v, 'writeups', { runner: 'codex' })
    expect(toolRuns(small, 'codex')).toEqual(['Checks the work', 'Small jobs'])
    // Signed out with work on it: said, and what waits. Signed out with none: only said.
    const out = (id: ToolId) => tools(v, id, { installed: true, signed_in: false })
    expect(toolRows(out('codex'))[1]).toMatchObject({ state: 'signed-out', needs: true, line: 'Not signed in. Waiting on it: Checks the work' })
    expect(toolRows(out('antigravity'))[2]).toMatchObject({ state: 'signed-out', needs: false, line: 'Not signed in. Uses your Google account' })
    expect(toolRows(out('gemini'))[3]).toMatchObject({ state: 'signed-out', needs: false, line: 'Not signed in. Uses your Gemini API key' })
    // Used with nothing on it yet, and set up but not used.
    const ready: ModelsView = { ...v, tools: v.tools.map((t) => ({ ...t, installed: true, signed_in: true })) }
    expect(toolRows(ready)[2]!.line).toBe('Set up, not used')
    expect(toolRows(withTools(ready, ['claude', 'codex', 'antigravity']))[2]!.line).toBe('Nothing runs on it yet: pick it below, under Models')
  })
  it('AI tools: one stopped gives back what was set to it, efforts kept, and the last one stays', () => {
    let v = set(engine(), 'code_review', { runner: 'codex', model: 'gpt-5.5', effort: 'high' })
    v = set(v, 'testing', { runner: 'codex' })
    expect(withoutTool(v, 'codex')).toEqual({ roles: { code_review: { effort: 'high' }, testing: null }, tools: ['claude'] })
    expect(withoutTool({ ...v, used: ['codex'] }, 'codex')).toBeNull()
  })
  it('a tool used here that nothing runs on yet is not asked of the other machines', () => {
    const v: ModelsView = { ...engine(), used_set: true, used: ['claude', 'codex', 'gemini'] }
    expect(wholeModels(v, 33).tools).toEqual(['claude', 'codex'])
    expect(wholeModels(set(v, 'writeups', { runner: 'gemini' }), 33).tools).toEqual(['claude', 'codex', 'gemini'])
    expect(wholeModels({ ...v, used_set: false }, 33)).not.toHaveProperty('tools')
  })
  it('another machine whose Flow is older than Antigravity is given everything but it, efforts kept; a newer one all of it', () => {
    let v: ModelsView = { ...tools(engine(), 'antigravity', { installed: true, signed_in: true }), used_set: true, used: ['claude', 'antigravity'] }
    v = set(v, 'default', { runner: 'claude', model: 'opus' })
    v = set(v, 'code_review', { runner: 'antigravity', model: 'gemini-4-neon', effort: 'high' })
    v = set(v, 'writeups', { runner: 'antigravity' })
    expect(wholeModels(v, 34)).toMatchObject({ roles: { code_review: { runner: 'antigravity', model: 'gemini-4-neon', effort: 'high' } }, tools: ['claude', 'antigravity'] })
    const older = wholeModels(v, 33)
    expect(older).toMatchObject({ roles: { default: { runner: 'claude', model: 'opus' }, code_review: { effort: 'high' }, writeups: null }, tools: ['claude'] })
    // Before the groups too; and with nothing it knows left to use, its own choice of tools stays.
    for (const api of [32, 33]) expect(JSON.stringify(wholeModels(v, api))).not.toContain('antigravity')
    expect(wholeModels({ ...v, used: ['antigravity'] }, 33)).not.toHaveProperty('tools')
  })
  it("setup's first question comes checked with what is set up; with nothing set up, Flow's usual pair", () => {
    expect(preChecked({ codex: { installed: true, signed_in: true }, gemini: { installed: true, signed_in: false } })).toEqual(['codex'])
    expect(preChecked({ claude: { installed: false, signed_in: false } })).toEqual(['claude', 'codex'])
    expect(preChecked({ claude: { installed: true, signed_in: true }, antigravity: { installed: true, signed_in: true } })).toEqual(['claude', 'antigravity'])
    expect(preChecked(undefined)).toEqual(['claude', 'codex'])
  })
  it('the second look: on another model, off, or waiting for a second tool', () => {
    const v = engine()
    expect(secondLook(v)).toEqual({ ready: true, off: false, on: 'Claude Code', main: 'Codex', setUp: null })
    // With one tool, another of its models: both are named, so it never reads as the same one twice.
    Object.assign(role(v, 'review_lanes'), { effective: { runner: 'claude', model: 'opus', source: 'flow' } })
    Object.assign(role(v, 'second_look'), { effective: { runner: 'claude', model: 'fable', source: 'flow' } })
    expect(secondLook(v)).toMatchObject({ on: 'Claude Code · Fable', main: 'Claude Code · Opus' })
    // Set to what already checks, another one runs, and the row says what runs.
    role(v, 'second_look').set = { runner: 'claude', model: 'opus' }
    expect(row(v, 'second_look')).toMatchObject({ words: 'Claude Code · Fable', chosen: true, effort: '' })
    const off = withChoices(engine(), { second_look: OFF })
    expect(row(off, 'second_look')).toMatchObject({ words: 'Off', runs: null, chosen: true, efforts: [], notSetUp: null, back: null })
    expect(ticked(off, 'second_look')).toEqual(['off'])
    expect(secondLook(off)).toEqual({ ready: true, off: true, on: null, main: 'Codex', setUp: null })
    expect(row(withChoices(off, { second_look: null }), 'second_look')).toMatchObject({ words: 'Claude Code (default)', chosen: false })
    // Codex alone has no other model to look with: the row says so, and the lanes that need it offer a second tool.
    const one = engine()
    Object.assign(role(one, 'second_look'), { effective: null, pick: null })
    expect(row(one, 'second_look')).toMatchObject({ words: 'Needs a second AI tool', chosen: false, runs: null })
    expect(secondLook(one)).toEqual({ ready: false, off: false, on: null, main: 'Codex', setUp: 'claude' })
    expect(secondLook({ ...v, roles: v.roles.filter((r) => r.id !== 'second_look') })).toMatchObject({ ready: true, on: null, setUp: null })
  })
  it('gives another machine the whole choice; one from before the groups gets it in the roles it has', () => {
    let v = withChoices(engine(), { plan_review: { runner: 'claude', model: 'fable' }, second_look: OFF })
    const all = wholeModels(v, 33).roles!
    expect(Object.keys(all)).toEqual(v.roles.map((r) => r.id))
    expect(all).toMatchObject({ plan_review: { runner: 'claude', model: 'fable' }, second_look: { runner: 'off' }, review_lanes: null })
    expect(wholeModels(v, null)).toEqual(wholeModels(v, 33))
    // There the second look can't be off, and the steps have no place: neither is sent.
    expect(wholeModels(v, 32).roles).toEqual({ default: null, build: null, testing: null, plan_review: { runner: 'claude', model: 'fable', effort: null }, code_review: null, second_look: null, writeups: null })
    expect(Object.keys(wholeModels(v, 27).roles!)).toEqual(['default', 'build', 'testing', 'plan_review', 'code_review', 'writeups'])
    expect(Object.keys(wholeModels(v, 25).roles!)).toEqual(['default', 'build', 'plan_review', 'code_review', 'writeups'])
    // There a plan review and write-ups left alone would follow the work: they are given what they run on here.
    v = withChoices(engine(), { default: { runner: 'claude', model: 'opus', effort: 'high' }, code_review: { runner: 'codex', model: null, effort: null } })
    expect(wholeModels(v, 32).roles).toEqual({ default: { runner: 'claude', model: 'opus', effort: 'high' }, build: null, testing: null,
      plan_review: { runner: 'codex', model: null, effort: null }, code_review: { runner: 'codex', model: null, effort: null }, second_look: null,
      writeups: { runner: 'claude', model: 'sonnet', effort: null } })
    // The lanes set on their own are what Code review was there.
    expect(wholeModels(withChoices(v, { review_lanes: { runner: 'claude', model: 'fable' } }), 32).roles!.code_review).toEqual({ runner: 'claude', model: 'fable', effort: null })
    // An effort alone means nothing there: it goes with the model it is for.
    expect(wholeModels(withChoices(engine(), { build: { effort: 'high' } }), 32).roles!.build).toEqual({ runner: 'claude', model: null, effort: 'high' })
    expect(wholeModels(withChoices(engine(), { build: { effort: 'high' } }), 33).roles!.build).toEqual({ effort: 'high' })
  })
  it('a change shows at once, with the steps that follow it, before the engine answers', () => {
    const v = withChoices(engine(), { code_review: { runner: 'claude', model: 'fable', effort: 'high' } })
    expect([row(v, 'code_review'), row(v, 'plan_review'), row(v, 'review_lanes')].map((r) => [r.words, r.chosen])).toEqual([
      ['Claude Code · Fable', true], ['Claude Code · Fable', false], ['Claude Code · Fable', false]])
    expect(row(v, 'default').words).toBe('Claude Code (default)')
    expect(engine().roles.every((r) => r.set === null)).toBe(true)
  })
  it('says the exact model a step last ran on, unless it is the one set', () => {
    const v = engine()
    expect(row(v, 'walkthrough').ran).toBe('Last ran on claude-sonnet-5-5')
    expect(row(v, 'build').ran).toBeNull()
    const own = set(v, 'build', { runner: 'claude', model: 'claude-opus-5' })
    role(own, 'build').ran = { runner: 'claude', asked: 'claude-opus-5', model: 'claude-opus-5' }
    expect(row(own, 'build').ran).toBeNull()
  })
  it('one set to an exact model says when the tool has another for that family, with what Switch sets', () => {
    const v = engine()
    expect(v.roles.every((r) => modelRow(r, v).newer === null)).toBe(true)
    const own = set(v, 'default', { runner: 'claude', model: 'claude-opus-5', effort: 'high' })
    role(own, 'default').newer = { model: 'opus', name: 'Opus 5.5', resolves: 'claude-opus-5-5' }
    expect(row(own, 'default')).toMatchObject({ words: 'Claude Code · Opus 5',
      newer: { says: 'Claude Code now offers Opus 5.5.', spec: { runner: 'claude', model: 'opus', effort: 'high' } } })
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
  it('notes beside a model: what a moving name stands for, else its id beside the tool\'s name for it', () => {
    expect(offerNote({ id: 'pro', moving: true })).toBe('Follows the newest')
    expect(offerNote({ id: 'gpt-5.5', name: 'GPT-5.5' })).toBe('gpt-5.5')
    expect(offerNote({ id: 'm-1', name: 'm-1' })).toBe('')
    expect(modelName('claude-made-up-1', engine().tools[0])).toBe('claude-made-up-1')
  })
  it('a run stopped on a refused model names the tool, the model and what it is set for, and switches in one click', () => {
    const m = { role: 'default', label: 'Does the work', tool: 'claude' as const, model: 'claude-opus-4', to: 'Opus 5.5', switch: { runner: 'claude' as const, model: 'opus', effort: 'high' } }
    expect(refusedModelStop(m, 'Building', 'run')).toEqual({
      says: 'Building stopped: Claude Code no longer accepts claude-opus-4, the model set for “Does the work”.',
      act: { kind: 'model', label: 'Switch to Opus 5.5 and try again', doing: 'Switching to Opus 5.5…', role: 'default', spec: m.switch, then: 'run' } })
    expect(refusedModelStop({ ...m, to: "Codex's own default" }, 'The review', null).act.label).toBe("Switch to Codex's own default")
  })
  it("a card stopped on a refused model says so in its panel: Switch first, Try again beside it", () => {
    const base: TaskStatus = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
    const model = { role: 'build', label: 'Planning and building', tool: 'claude' as const, model: 'claude-opus-4', to: 'Opus 5.5', switch: { runner: 'claude' as const, model: 'opus', effort: null } }
    const stopped = { command: 'run', why: 'failed' as const, error: 'Claude Code no longer accepts claude-opus-4, the model set for “Planning and building”', action: 'run', model }
    const v = nextView({ ...base, next: { action: 'run', why: '', state: 'stopped', stopped } })
    expect(v.state).toBe('stopped')
    expect(v.says).toMatch(/ stopped: Claude Code no longer accepts claude-opus-4, the model set for “Planning and building”\.$/)
    expect(v.primary).toMatchObject({ kind: 'model', label: 'Switch to Opus 5.5 and try again', role: 'build', spec: model.switch, then: 'run' })
    expect(v.secondary).toEqual({ kind: 'action', label: 'Try again', action: 'run' })
    // An engine from before this sends no `model`: the stop reads as it always did.
    const old = nextView({ ...base, next: { action: 'run', why: '', state: 'stopped', stopped: { ...stopped, model: undefined } } })
    expect(old.primary).toEqual({ kind: 'action', label: 'Try again', action: 'run' })
  })
  it('a review that did not finish because its tool refused its model says the same reason, with the same switch', () => {
    const model = { role: 'code_review', label: 'Checks the work', tool: 'claude' as const, model: 'claude-opus-4', to: 'Opus 5.5', switch: { runner: 'claude' as const, model: 'opus', effort: null } }
    const refused = { lane: 'review-security', name: 'security review', cause: 'model', line: 'model_not_found', log: 'logs/review-security.log',
      says: 'Claude Code no longer accepts claude-opus-4, the model set for “Checks the work”.', model }
    expect(failedSays([refused])).toBe("The security review didn't finish. Claude Code no longer accepts claude-opus-4, the model set for “Checks the work”.")
    expect(failedSwitch([refused], 'review')).toEqual(refusedModelStop(model, 'The review', 'review').act)
    // Any other failure, and an engine from before this, keep Try again.
    expect(failedSwitch([{ ...refused, model: null }], 'review')).toBeNull()
    const base: TaskStatus = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', '6-ready-to-test.json'), 'utf8'))
    const stop = { code: 'review_failed', title: 'Security review did not finish', reviews: [refused] }
    const v = nextView({ ...base, needs_you: [stop], next: { ...base.next!, state: 'needs_you', stopped: null } } as TaskStatus)
    expect(v.says).toContain('Claude Code no longer accepts claude-opus-4, the model set for “Checks the work”.')
    expect(v.primary).toEqual({ kind: 'model', label: 'Switch to Opus 5.5 and try again', doing: 'Switching to Opus 5.5…', role: 'code_review', spec: model.switch, then: 'run' })
    expect(v.secondary).toEqual({ kind: 'details', label: 'Show details' })
    const plain = nextView({ ...base, needs_you: [{ ...stop, reviews: [{ ...refused, model: undefined }] }], next: { ...base.next!, state: 'needs_you', stopped: null } } as TaskStatus)
    expect(plain.primary).toEqual({ kind: 'action', label: 'Try again', action: 'run' })
  })
  it("setup says each tool's part from what it runs, an older Flow's roles too", () => {
    const both = { claude: ['default', 'build', 'testing', 'chat', 'setup', 'second_look', 'writeups', 'walkthrough'], codex: ['code_review', 'plan_review', 'review_lanes', 'walkthrough_check'], gemini: ['drafts'] }
    expect(toolPart('claude', both)).toBe('Claude Code plans, builds and gives every change a second look at bugs, with your Anthropic account.')
    expect(toolPart('codex', both)).toBe('Codex checks every plan and change, with your OpenAI account.')
    expect(toolPart('gemini', both)).toBe('Gemini CLI drafts your comments, with your Gemini API key.')
    expect(toolPart('codex', { claude: ['build'], codex: ['default', 'chat', 'walkthrough'] })).toBe('Codex answers your chats and writes up your changes, with your OpenAI account.')
    expect(toolPart('antigravity', { antigravity: ['review_lanes'] })).toMatch(/, with your Google account\.$/)
    expect(toolPart('gemini', { gemini: [] })).toMatch(/^Nothing runs on Gemini CLI until you pick it in Settings, under Models\./)
  })
})
