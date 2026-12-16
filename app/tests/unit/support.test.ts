import { describe, expect, it } from 'vitest'
import { parseSupportSaved, SUPPORT_NEVER, supportFileName } from '../../src/shared/support'
import { setupLine } from '../../src/main/crash'

describe('supportFileName', () => {
  it('names the zip by the local date', () => {
    expect(supportFileName(new Date(2026, 11, 6, 23, 59))).toBe('flow-logs-2026-12-06.zip')
    expect(supportFileName(new Date(2027, 0, 15))).toBe('flow-logs-2027-01-15.zip')
  })
})

describe('parseSupportSaved', () => {
  it("reads where the engine saved the zip and what is in it", () => {
    const out = JSON.stringify({ out: '/Users/x/Downloads/flow-logs.zip', days: 7,
      files: [{ name: 'README.txt', bytes: 2004 }, { name: 'runs.jsonl', bytes: 0 }, { name: 7, bytes: 'x' }] })
    expect(parseSupportSaved(`some note\n${out}\n`)).toEqual({ path: '/Users/x/Downloads/flow-logs.zip',
      files: [{ name: 'README.txt', bytes: 2004 }, { name: 'runs.jsonl', bytes: 0 }] })
  })
  it('refuses an answer that does not say where', () => {
    expect(() => parseSupportSaved('{"files": []}')).toThrow('Flow did not say where it saved the logs.')
    expect(() => parseSupportSaved('flow: boom')).toThrow()
  })
})

describe('SUPPORT_NEVER', () => {
  it("names each kind of the person's data the bundle leaves out", () => {
    const words = SUPPORT_NEVER.join(' ').toLowerCase()
    for (const w of ['code', 'plans', 'chats', 'agent', 'pull requests', 'screenshots', 'titles', 'emails', 'tokens', 'passwords', 'test logins'])
      expect(words).toContain(w)
  })
})

describe('setupLine', () => {
  // lib/flowsupport.py SETUP_LINE reads these back from main.log as machines.json's setup results.
  it("says a step's end in the form the support bundle reads", () => {
    expect(setupLine(null, 'github', true)).toBe('github done')
    expect(setupLine(null, 'tools', false, 'brew failed\nmore output')).toBe('tools failed: brew failed')
    expect(setupLine('you@box', 'containers', false)).toBe('machine you@box containers failed: it did not finish')
  })
})
