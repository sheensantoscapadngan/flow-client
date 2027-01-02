// What a press of Ask from anywhere's shortcut gets from the helper that reads highlighted text and takes a picture of
// the window (main/select.ts), with programs standing in for it.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { SelectionReader } from '../../src/main/select'
import { NOTHING } from '../../src/shared/overlay'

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
  const answer = `printf '%s' '{"app":"Notes","text":"Orders ship free.","allowed":true,"window":42,"pictures":true}'`
  const window = { id: 42, app: 'Notes' }

  it('takes the answer as soon as it is whole, while the helper still sees to the clipboard', async () => {
    const t = Date.now()
    expect(await readSelection(helper('lingers', `${answer}\nexec 1>&-\nsleep 2`), () => {})).toEqual({ quote: { app: 'Notes', text: 'Orders ship free.' }, blocked: false, window, pictures: true })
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
  it('is the window alone when nothing was highlighted, and says what macOS does not allow', async () => {
    const said: string[] = []
    const none = (allowed: boolean, pictures: boolean) => helper(`none-${allowed}-${pictures}`, `printf '%s' '${JSON.stringify({ app: 'Notes', text: '', allowed, window: 42, pictures })}'`)
    expect(await readSelection(none(true, true), (l) => said.push(l))).toEqual({ quote: null, blocked: false, window, pictures: true })
    expect(await readSelection(none(false, false), (l) => said.push(l))).toEqual({ quote: null, blocked: true, window, pictures: false })
    expect(said).toEqual([])
  })
  it('is nothing, and logged, when the helper fails, is missing or hangs', async () => {
    const said: string[] = []
    const log = (l: string) => void said.push(l)
    expect(await readSelection(helper('fails', 'exit 1'), log)).toEqual(NOTHING)
    expect(await readSelection(join(dir, 'missing'), log)).toEqual(NOTHING)
    expect(await readSelection(helper('hangs', 'exec sleep 30'), log, 100)).toEqual(NOTHING)
    expect(said).toEqual(['1', 'ENOENT', 'SIGTERM'].map((w) => `reading the highlighted text failed (${w})`))
  })
})

describe.skipIf(process.platform === 'win32')('a picture of the window', () => {
  const taken = (p: string, log: (l: string) => void = () => {}, wait?: number) => new SelectionReader(log).picture(p, 42, wait)

  it('is of the window the press was made at, whole', async () => {
    // More than a pipe holds at once.
    const p = helper('draws', `[ "$*" = "--picture 42" ] || exit 64\nhead -c 300000 /dev/zero`)
    expect((await taken(p))?.length).toBe(300_000)
  })
  it('is none, and logged, when the helper has none, is missing or hangs', async () => {
    const said: string[] = []
    const log = (l: string) => void said.push(l)
    expect(await taken(helper('closed', 'exit 1'), log)).toBeNull()
    expect(await taken(helper('cut-short', 'printf half; exit 1'), log)).toBeNull()
    expect(await taken(join(dir, 'missing'), log)).toBeNull()
    expect(await taken(helper('stuck', 'exec sleep 30'), log, 100)).toBeNull()
    expect(said).toEqual(['1', '1', 'ENOENT', 'SIGTERM'].map((w) => `taking a picture of the window failed (${w})`))
  })
  it('is allowed when macOS says so to the helper', async () => {
    const r = new SelectionReader(() => {})
    expect(await r.pictures(helper('may', '[ "$*" = "--pictures" ]'))).toBe(true)
    expect(await r.pictures(helper('may-not', 'exit 3'))).toBe(false)
  })
})
