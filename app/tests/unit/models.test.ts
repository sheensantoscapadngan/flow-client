import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { changed, patchFor, preChecked, roleRow, specWords, toolLine, toolOptions, type ModelsView } from '@shared/models'

// The engine's own answer (lib/flowrunners.py view()) for a Mac with Claude Code and Codex set up, Gemini not installed.
const engine = (): ModelsView => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'models.json'), 'utf8'))
const row = (v: ModelsView, id: string) => roleRow(v.roles.find((r) => r.id === id)!, v)

describe('the Models section (design.md section 33)', () => {
  it("shows the engine's five roles in its order, each with what runs today", () => {
    const v = engine()
    expect(v.roles.map((r) => r.label)).toEqual(['Default', 'Building', 'Plan review', 'Code review', 'Write-ups'])
    expect(row(v, 'plan_review').today).toBe('Claude Code · fable')
    expect(row(v, 'code_review').today).toBe('Claude Code and Codex, each review on the tool it was made for')
    expect(row(v, 'build').tool).toBe('')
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
    v.roles[1].set = { runner: 'claude', model: 'claude-opus-5-5', effort: 'high' }
    expect(row(v, 'build').recommend).toBeNull()
  })
  it('offers only the tools set up on the machine, and says where the others are missing', () => {
    const v = engine()
    expect(toolOptions(v)).toEqual([
      { value: '', label: 'Same as default', disabled: false },
      { value: 'claude', label: 'Claude Code', disabled: false },
      { value: 'codex', label: 'Codex', disabled: false },
      { value: 'gemini', label: 'Gemini CLI (not set up)', disabled: true }
    ])
    v.roles[1].set = { runner: 'gemini', model: null, effort: null }
    expect(row(v, 'build').notSetUp).toBe('gemini')
    expect(row(v, 'default').notSetUp).toBeNull()
  })
  it("a chosen tool's efforts and model suggestions; another tool keeps none of the old one's model or effort", () => {
    const v = engine()
    v.roles[1].set = { runner: 'codex', model: 'gpt-5.5', effort: 'xhigh' }
    const r = row(v, 'build')
    expect(r.efforts).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(r.warnings.join(' ')).toMatch(/Codex can't hold a session in Terminal .* those steps run on Claude/)
    expect(changed(r, 'tool', 'gemini', v)).toEqual({ runner: 'gemini', model: null, effort: null })
    expect(changed(r, 'model', ' gpt-5.5-codex ', v)).toEqual({ runner: 'codex', model: 'gpt-5.5-codex', effort: 'xhigh' })
    expect(changed(r, 'effort', '', v)).toEqual({ runner: 'codex', model: 'gpt-5.5', effort: null })
    expect(changed(r, 'tool', '', v)).toBeNull()
    v.roles[1].set = { runner: 'claude', model: null, effort: null }
    expect(row(v, 'build').suggestions).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'])
    v.roles[1].set = { runner: 'gemini', model: null, effort: null }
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
  it('words a setting as a person reads it', () => {
    expect(specWords({ runner: 'codex', model: null, effort: 'high' }, engine())).toBe('Codex · its default model · high')
  })
})
