// Setting an AI tool up from Settings (renderer/src/ai-setup.ts), against a stand-in Flow: what stopped a setup is said
// on the tool's row while the tool still needs setting up, and never again once This Mac's tools say it is installed
// and signed in, however that came about (a sign-in in a terminal).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelsView, ToolId } from '../../src/shared/models'

// The engine's own answer for a Mac with Claude Code and Codex (tests/unit/models.test.ts), Codex as the test has it.
const engine = (): ModelsView => JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'models.json'), 'utf8'))
const withCodex = (state: { installed: boolean; signed_in: boolean }, used = false): ModelsView => {
  const v = engine()
  return { ...v, used: used ? ['claude', 'codex'] : ['claude'], used_set: true,
    tools: v.tools.map((t) => (t.id === 'codex' ? { ...t, ...state, used } : t.id === 'claude' ? t : { ...t, used: false })) }
}
const SIGNED_OUT = { installed: true, signed_in: false }
const SIGNED_IN = { installed: true, signed_in: true }

const there = { view: withCodex(SIGNED_OUT), signIn: { ok: false, error: 'The sign-in page was closed before it finished.' } as { ok: boolean; error?: string } }
const api = {
  models: async () => ({ ok: true, value: there.view }),
  setModels: async (_machine: string | null, patch: { tools?: ToolId[] }) => ({ ok: true, value: (there.view = { ...there.view, used: patch.tools ?? there.view.used }) }),
  setup: { run: async () => there.signIn, stop: async () => ({ ok: true }), aiTools: async () => true }
}
vi.mock('../../src/renderer/src/api', () => ({ flow: () => api }))
// The page's other parts listen on the window as they load; none of them is drawn here.
vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
vi.stubGlobal('requestAnimationFrame', () => 0)
const { cancelSetUp, setUpTool, signInTool } = await import('../../src/renderer/src/ai-setup')
const { models, THIS_MAC } = await import('../../src/renderer/src/settings-data')
const { AiToolsSection } = await import('../../src/renderer/src/components/AiTools')

/** Settings read This Mac's tools again, as each time it opens. */
const read = (view: ModelsView) => models.seed(THIS_MAC, (there.view = view))

/** Codex's row under AI tools, as it reads. */
function row() {
  const html = renderToStaticMarkup(createElement(AiToolsSection, { view: models.get(THIS_MAC).value!, onUse: () => {}, error: null }))
  const li = /<li[^>]*data-tool="codex".*?<\/li>/.exec(html)![0]
  const text = (testid: string) => new RegExp(`data-testid="${testid}"[^>]*>(.*?)</(?:span|p)>`).exec(li)?.[1].replace(/<[^>]+>/g, '').trim() ?? null
  return { line: text('ai-tool-line'), error: text('ai-tool-error'), ready: li.includes('data-testid="ai-tool-ready"'), cancel: li.includes('data-testid="ai-tool-cancel"') }
}

describe('a setup of an AI tool that stopped', () => {
  beforeEach(() => {
    cancelSetUp('codex')
    there.signIn = { ok: false, error: 'The sign-in page was closed before it finished.' }
    read(withCodex(SIGNED_OUT))
  })

  it('is said while the tool still needs it, and goes for good once the tool is set up another way', async () => {
    await signInTool('codex', {})
    const failed = row()
    expect(failed.error).toContain('sign-in')
    expect(failed.cancel).toBe(true)
    // Settings opened again, the tool as it was: it stands.
    read(withCodex(SIGNED_OUT))
    expect(row().error).toBe(failed.error)
    // Signed in from a terminal since: the row says how the tool stands, as any other's does, with nothing to cancel.
    read(withCodex(SIGNED_IN))
    expect(row()).toEqual({ line: 'Set up, not used', error: null, ready: true, cancel: false })
    // Signed out again later: that is new, and what stopped the old setup does not come back.
    read(withCodex(SIGNED_OUT))
    expect(row()).toMatchObject({ error: null, ready: false, cancel: false })
    expect(row().line).toMatch(/^Not signed in\./)
  })

  it('an install that stopped goes once the tool is installed, and the row says what is left', async () => {
    read(withCodex({ installed: false, signed_in: false }))
    there.signIn = { ok: false, error: 'npm could not be reached.' }
    setUpTool('codex')
    await vi.waitFor(() => expect(row().error).toBeTruthy())
    // Installed by hand since, not signed in yet: the install is done, and Sign in is the row's own.
    read(withCodex(SIGNED_OUT))
    expect(row()).toMatchObject({ error: null, ready: false, cancel: false })
    expect(row().line).toMatch(/^Not signed in\./)
  })

  it('a choice that was not saved stays, though the tool is installed and signed in: it is still not used', async () => {
    there.signIn = { ok: true }
    read(withCodex(SIGNED_IN))
    const setModels = api.setModels
    api.setModels = async () => ({ ok: false, error: 'settings.json could not be written' }) as never
    await signInTool('codex', {})
    api.setModels = setModels
    const failed = row()
    expect(failed.error).toBeTruthy()
    // Settings read the tools again: set up as it was, and still not used, so why is still said, with Try again.
    read(withCodex(SIGNED_IN))
    expect(row()).toEqual(failed)
    expect(there.view.used).toEqual(['claude'])
  })

  it('leaves a setup that is going on alone, though the tool is set up already', async () => {
    let end = (_r: { ok: boolean }) => {}
    api.setup.run = () => new Promise((ok) => (end = ok))
    const going = signInTool('codex', {})
    await Promise.resolve()
    read(withCodex(SIGNED_IN))
    expect(row().cancel).toBe(true)
    end({ ok: true })
    await going
    expect(row()).toMatchObject({ error: null, ready: true, cancel: false })
    expect(there.view.used).toEqual(['claude', 'codex'])
    api.setup.run = async () => there.signIn
  })
})
