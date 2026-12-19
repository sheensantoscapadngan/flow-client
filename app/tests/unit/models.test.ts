import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changed, MIX, patchFor, preChecked, roleRow, specWords, toolLine, toolOptions, wholeModels, type ModelsView } from '@shared/models'

// The engine's own answer (lib/flowrunners.py view()) for a Mac with Claude Code and Codex set up, Gemini not installed.
const engine = (): ModelsView => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'models.json'), 'utf8'))
const role = (v: ModelsView, id: string) => v.roles.find((r) => r.id === id)!
const row = (v: ModelsView, id: string) => roleRow(role(v, id), v)

describe('the Models section (design.md section 33)', () => {
  it("shows the engine's six roles in its order, each with what runs in its own fields, chosen or not", () => {
    const v = engine()
    expect(v.roles.map((r) => r.label)).toEqual(['Default', 'Building', 'Testing', 'Plan review', 'Code review', 'Write-ups'])
    // Flow's choice shows as what runs: the settings Flow had before roles give Plan review and Write-ups theirs.
    expect(row(v, 'plan_review')).toMatchObject({ tool: 'claude', model: 'fable', effort: '', chosen: null })
    expect(row(v, 'writeups')).toMatchObject({ tool: 'claude', model: 'sonnet', effort: 'xhigh', chosen: null })
    expect(row(v, 'build')).toMatchObject({ tool: 'claude', model: '', effort: '', chosen: null })
    expect(row(v, 'build').efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    // Code review's mix: its own choice in the tool field, with no model or effort.
    expect(row(v, 'code_review')).toMatchObject({ tool: MIX, model: '', effort: '', mix: 'Claude Code and Codex', efforts: [] })
    expect(row(v, 'build').mix).toBeNull()
  })
  it('a change to a row Flow chose keeps what runs and changes only that field; the mix and Reset hand it back', () => {
    const v = engine()
    const plan = row(v, 'plan_review')
    expect(changed(plan, 'effort', 'high', v)).toEqual({ runner: 'claude', model: 'fable', effort: 'high' })
    expect(changed(plan, 'model', 'claude-fable-5-2', v)).toEqual({ runner: 'claude', model: 'claude-fable-5-2', effort: null })
    expect(changed(row(v, 'code_review'), 'tool', MIX, v)).toBeNull()
    role(v, 'build').set = { runner: 'codex', model: 'gpt-5.5', effort: null }
    expect(row(v, 'build')).toMatchObject({ tool: 'codex', model: 'gpt-5.5', chosen: 'codex' })
    role(v, 'code_review').set = { runner: 'codex', model: null, effort: null }
    role(v, 'code_review').mixed = null
    expect(row(v, 'code_review')).toMatchObject({ tool: 'codex', mix: 'Claude Code and Codex', chosen: 'codex' })
  })
  it('recommends only what differs, with the reason, and Use recommended sets exactly that', () => {
    const v = engine()
    expect(row(v, 'default').recommend).toBeNull()
    const build = row(v, 'build')
    expect(build.recommend).toMatchObject({ words: 'Claude Code · claude-opus-5-5 · high', spec: { runner: 'claude', model: 'claude-opus-5-5', effort: 'high' } })
    expect(build.recommend!.tip).toMatch(/strongest model/)
    expect(row(v, 'plan_review').recommend!.words).toBe('Claude Code · claude-fable-5-2')
    expect(row(v, 'writeups').recommend!.words).toBe('Claude Code · claude-sonnet-5-5')
    expect(row(v, 'code_review').recommend!.spec.runner).toBe('codex')
    role(v, 'build').set = { runner: 'claude', model: 'claude-opus-5-5', effort: 'high' }
    expect(row(v, 'build').recommend).toBeNull()
  })
  it('offers only the tools set up on the machine, and says where the others are missing', () => {
    const v = engine()
    expect(toolOptions(v, row(v, 'build'))).toEqual([
      { value: 'claude', label: 'Claude Code', disabled: false },
      { value: 'codex', label: 'Codex', disabled: false },
      { value: 'gemini', label: 'Gemini CLI (not set up)', disabled: true }
    ])
    role(v, 'build').set = { runner: 'gemini', model: null, effort: null }
    expect(row(v, 'build').notSetUp).toBe('gemini')
    expect(row(v, 'default').notSetUp).toBeNull()
    expect(toolOptions(v, row(v, 'code_review'))[0]).toEqual({ value: MIX, label: 'Claude Code and Codex', disabled: false })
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
    expect(changed(r, 'tool', MIX, v)).toBeNull()
    role(v, 'build').set = { runner: 'claude', model: null, effort: null }
    expect(row(v, 'build').suggestions).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'])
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
    expect(t.recommend).toMatchObject({ words: 'Claude Code · claude-opus-5-5 · medium', spec: { runner: 'claude', model: 'claude-opus-5-5', effort: 'medium' } })
    expect(t.recommend!.tip).toMatch(/medium effort is enough and costs less; put it back to high if its verdicts look wrong/)
    expect(patchFor(v, 'testing', t.recommend!.spec)).toEqual({ roles: { testing: { runner: 'claude', model: 'claude-opus-5-5', effort: 'medium' } } })
  })
  it("says each role's last 7 days here, so its effort can be judged; nothing for a role that ran nothing", () => {
    const v = engine()
    expect(row(v, 'testing').week).toBe('Last 7 days: 4.1M tokens, about $11.20')
    expect(row(v, 'code_review').week).toBe('Last 7 days: 5.9M tokens, at least $7.80')
    role(v, 'testing').week = null
    expect(row(v, 'testing').week).toBeNull()
    delete role(v, 'writeups').week
    expect(row(v, 'writeups').week).toBeNull()
  })
  it('gives another machine every role it has: an older Flow gets no Testing, which it would refuse', () => {
    const v = engine()
    role(v, 'testing').set = { runner: 'claude', model: 'claude-opus-5-5', effort: 'medium' }
    expect(Object.keys(wholeModels(v).roles!)).toEqual(['default', 'build', 'testing', 'plan_review', 'code_review', 'writeups'])
    expect(Object.keys(wholeModels(v, 26).roles!)).toContain('testing')
    expect(Object.keys(wholeModels(v, 25).roles!)).toEqual(['default', 'build', 'plan_review', 'code_review', 'writeups'])
    expect(wholeModels(v, null).roles!.testing).toEqual({ runner: 'claude', model: 'claude-opus-5-5', effort: 'medium' })
  })
  it('words a setting as a person reads it', () => {
    expect(specWords({ runner: 'codex', model: null, effort: 'high' }, engine())).toBe('Codex · its default model · high')
  })
})
