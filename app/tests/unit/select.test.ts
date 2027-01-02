// What a press of Ask from anywhere's shortcut gets from the helper that reads highlighted text (main/select.ts),
// with programs standing in for it.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { SelectionReader } from '../../src/main/select'

const dir = mkdtempSync(join(tmpdir(), 'flow-select-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const helper = (name: string, body: string) => {
  const p = join(dir, name)
  writeFileSync(p, `#!/bin/sh\n${body}\n`)
  chmodSync(p, 0o755)
  return p
}

const readSelection = (p: string, log: (l: string) => void, wait?: number) => new SelectionReader(log, wait).read(p)

describe.skipIf(process.platform === 'win32')('reading the highlighted text', () => {
  const answer = `printf '%s' '{"app":"Notes","text":"Orders ship free."}'`

  it('takes the answer as soon as it is whole, while the helper still sees to the clipboard', async () => {
    const t = Date.now()
    expect(await readSelection(helper('lingers', `${answer}\nexec 1>&-\nsleep 2`), () => {})).toEqual({ quote: { app: 'Notes', text: 'Orders ship free.' }, blocked: false })
    expect(Date.now() - t).toBeLessThan(1500)
  })
  it('ends a helper that still watches the clipboard when it is the person\'s again, or on the next press', async () => {
    const mark = join(dir, 'watched')
    const lingers = helper('watches', `${answer}\nexec 1>&-\nsleep 0.4\necho yes >> ${mark}`)
    const r = new SelectionReader(() => {})
    await r.read(lingers)
    r.end()
    await r.read(lingers)
    await r.read(lingers)
    await new Promise((done) => setTimeout(done, 900))
    // Only the last one was left to run to its end.
    expect(readFileSync(mark, 'utf8')).toBe('yes\n')
  })
  it('is nothing when nothing was highlighted', async () => {
    expect(await readSelection(helper('none', `printf '%s' '{"app":"Notes","text":""}'`), () => {})).toEqual({ quote: null, blocked: false })
  })
  it('says when macOS does not allow it', async () => {
    const said: string[] = []
    expect(await readSelection(helper('refused', 'exit 3'), (l) => said.push(l))).toEqual({ quote: null, blocked: true })
    expect(said).toEqual([])
  })
  it('is nothing, and logged, when the helper fails, is missing or hangs', async () => {
    const said: string[] = []
    const log = (l: string) => void said.push(l)
    const nothing = { quote: null, blocked: false }
    expect(await readSelection(helper('fails', 'exit 1'), log)).toEqual(nothing)
    expect(await readSelection(join(dir, 'missing'), log)).toEqual(nothing)
    expect(await readSelection(helper('hangs', 'exec sleep 30'), log, 100)).toEqual(nothing)
    expect(said).toEqual(['1', 'ENOENT', 'SIGTERM'].map((w) => `reading the highlighted text failed (${w})`))
  })
})
