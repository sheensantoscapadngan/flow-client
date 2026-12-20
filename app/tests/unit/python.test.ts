// Which Python runs flow (src/main/python.ts), what the app and This Mac's page say when none is new enough
// (shared/checks.ts), and the walkthrough that stopped part way (shared/behaviour.ts stoppedLine, partStopped).
import { describe, expect, it } from 'vitest'
import { choosePython, MIN_PYTHON, newEnough, parseVersion, pythonCandidates, pythonItem, pythonProblem, type PythonTry } from '../../src/main/python'
import { stoppedDemo } from '../../src/main/fixtures-docstopped'
import { describe as describeCheck } from '../../src/shared/checks'
import { partStopped, stoppedLine, toWalkthrough } from '../../src/shared/behaviour'

const versions = (m: Record<string, string | null>) => async (cmd: string): Promise<PythonTry> => ({ cmd, version: m[cmd] ?? null })

describe('the Python that runs flow', () => {
  it('needs the version bin/flow does', () => {
    expect(MIN_PYTHON).toEqual([3, 8])
    expect(newEnough('3.8.0')).toBe(true)
    expect(newEnough('3.13.1')).toBe(true)
    expect(newEnough('3.7.9')).toBe(false)
    expect(newEnough('2.7.18')).toBe(false)
    expect(newEnough(null)).toBe(false)
    expect(parseVersion('3.9.6\n')).toEqual([3, 9, 6])
    expect(parseVersion('Python 3.9.6')).toBeNull()
  })

  it("tries the shell's python3, then the system's, then versioned names newest first", () => {
    const mac = pythonCandidates('darwin', () => true)
    expect(mac.slice(0, 3)).toEqual(['python3', '/usr/bin/python3', 'python3.14'])
    expect(mac.at(-1)).toBe('python3.8')
    // Before the Command Line Tools, a Mac's /usr/bin/python3 only pops up Apple's installer.
    expect(pythonCandidates('darwin', () => false)).not.toContain('/usr/bin/python3')
    expect(pythonCandidates('linux', () => false)[1]).toBe('/usr/bin/python3')
  })

  it("passes over a version manager's older python3 for a newer one", async () => {
    const c = await choosePython(['python3', '/usr/bin/python3', 'python3.12'], versions({ python3: '3.7.9', '/usr/bin/python3': '3.9.6' }))
    expect(c.python).toBe('/usr/bin/python3')
    expect(c.tried.map((t) => t.cmd)).toEqual(['python3', '/usr/bin/python3'])
  })

  it('says plainly when none is new enough: the newest found, and what flow needs', async () => {
    const c = await choosePython(['python3', '/usr/bin/python3', 'python3.12'], versions({ python3: '3.6.15', '/usr/bin/python3': '3.7.9' }))
    expect(c.python).toBeNull()
    expect(pythonProblem(c.tried)).toBe('Flow needs Python 3.8 or newer, and the newest Python here is Python 3.7.9 (/usr/bin/python3). Install a newer Python, then check again.')
    expect(pythonProblem([{ cmd: 'python3', version: null }])).toMatch(/^Flow needs Python 3\.8 or newer, and there is no python3 here\./)
    // This Mac's page: the Python row says it is too old, not "Installed.".
    const row = describeCheck(pythonItem(c.tried))
    expect(row).toMatchObject({ title: 'Python', text: 'Python 3.7.9 is too old. Flow needs Python 3.8 or newer.', own: true })
    expect(row.detail).toMatch(/Install a newer Python/)
  })

  it("names the Python running flow on This Mac's page, from doctor", () => {
    const row = describeCheck({ level: 'ok', area: 'tools', message: 'Python 3.9.6 runs flow (/usr/bin/python3)', fix: null, id: 'tool.python3', required: true })
    expect(row.text).toBe('Python 3.9.6 runs Flow.')
    // bin/flow's own refusal (`doctor --json` on an older Python) reads the same as the app's.
    const refused = describeCheck({ level: 'fail', area: 'tools', message: 'Python 3.7.9 runs flow, and flow needs Python 3.8 or newer', fix: 'x', id: 'tool.python3', required: true })
    expect(refused.text).toBe('Python 3.7.9 is too old. Flow needs Python 3.8 or newer.')
  })
})

const raw = {
  overview: 'o', sections: [{ id: 'risk', title: 'Risks', md: '' }],
  chapters: [{ id: 'G1', title: 'Checkout', md: 'one' }, { id: 'G2', title: 'Orders', md: '_could not_', missing: true }]
}

describe('a walkthrough its last build left unwritten', () => {
  it('is whole without a record of what stopped', () => {
    const w = toWalkthrough(raw)!
    expect(w.stopped).toBeNull()
    expect(stoppedLine(w)).toBeNull()
    expect(w.chapters.map((c) => c.missing)).toEqual([false, true])
  })

  it('says why the whole build stopped, in a sentence', () => {
    const w = toWalkthrough({ ...raw, stopped: { reason: "the walkthrough stopped: AttributeError: 'str' object has no attribute 'removesuffix'", parts: {} } })!
    expect(stoppedLine(w)).toBe("The walkthrough stopped: AttributeError: 'str' object has no attribute 'removesuffix'.")
    expect(partStopped(w, 'G2')).toBe(stoppedLine(w))
  })

  it('names each part that could not be written by its place on the page, and its own reason in its place', () => {
    const w = toWalkthrough({ ...raw, stopped: { reason: null, parts: { G2: 'its writer stopped before it finished; see /logs/doc-chapter-2.log', risk: 'its writer gave back nothing; see /logs/doc-risk.log' } } })!
    expect(stoppedLine(w)).toBe('2 parts of the walkthrough could not be written: chapter 2, Orders; Risks.')
    // The terminal's log path stays out of the page.
    expect(partStopped(w, 'G2')).toBe('Its writer stopped before it finished.')
    expect(partStopped(w, 'G1')).toBeNull()
  })

  it("an older build's record of a part the walkthrough no longer has says nothing", () => {
    // A 0.5.2 walkthrough.json: its overview and manual tests failed, parts the page no longer has.
    const w = toWalkthrough({ ...raw, stopped: { reason: null, parts: { overview: 'its writer gave back nothing', testing: 'it stopped', G2: 'it stopped' } } })!
    expect(stoppedLine(w)).toBe('One part of the walkthrough could not be written: chapter 2, Orders.')
    expect(toWalkthrough({ ...raw, stopped: { reason: null, parts: { overview: 'its writer gave back nothing' } } })!.stopped).toBeNull()
  })

  it('the demo data stops part way only for the card named, and is whole again once written again', () => {
    process.env.FLOW_APP_DEMO_DOC_STOPPED = 'demo-card'
    try {
      expect(stoppedDemo('other', raw, false)).toBe(raw)
      const w = toWalkthrough(stoppedDemo('demo-card', raw, false))!
      expect(stoppedLine(w)).toBe('One part of the walkthrough could not be written: chapter 2, Orders.')
      expect(stoppedDemo('demo-card', raw, true)).toBe(raw)
    } finally {
      delete process.env.FLOW_APP_DEMO_DOC_STOPPED
    }
  })
})
