// The screenshots the person takes, as the helper sends them (main/screenshots.ts), with programs standing in for it.
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { pictureFrames, Screenshots } from '../../src/main/screenshots'

const dir = mkdtempSync(join(tmpdir(), 'flow-screenshots-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const helper = (name: string, body: string) => {
  const p = join(dir, name)
  writeFileSync(p, `#!/bin/sh\n${body}\n`)
  chmodSync(p, 0o755)
  return p
}
const frame = (bytes: number[]) => {
  const b = Buffer.alloc(4 + bytes.length)
  b.writeUInt32BE(bytes.length)
  b.set(bytes, 4)
  return b
}

describe('the pictures in the helper\'s output', () => {
  const given = (chunks: Buffer[]) => {
    const got: number[][] = []
    const take = pictureFrames((png) => void got.push([...png]))
    for (const c of chunks) take(c)
    return got
  }
  const two = Buffer.concat([frame([1, 2, 3]), frame([4])])
  it('are each whole, however the output is cut', () => {
    expect(given([two])).toEqual([[1, 2, 3], [4]])
    for (let n = 1; n < two.length; n++) expect(given([two.subarray(0, n), two.subarray(n)])).toEqual([[1, 2, 3], [4]])
    expect(given([...two].map((b) => Buffer.from([b])))).toEqual([[1, 2, 3], [4]])
  })
  it('are none until one is whole', () => {
    expect(given([two.subarray(0, 6)])).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('the helper that waits for screenshots', () => {
  it('gives each one while it is wanted, and is ended when it is not', async () => {
    const got: number[][] = []
    const ended = join(dir, 'ended')
    const s = new Screenshots(() => helper('waits', `[ "$*" = "--screenshots" ] || exit 64\nprintf '\\000\\000\\000\\002ab'\ntrap 'echo > ${ended}; exit 0' TERM\nwhile :; do sleep 0.05; done`),
      (png) => void got.push([...png]), () => {})
    s.set(true)
    s.set(true)
    await vi.waitFor(() => expect(got).toEqual([[97, 98]]), 5000)
    s.set(false)
    await vi.waitFor(() => expect(existsSync(ended)).toBe(true), 5000)
  })
  it('is started again when it ends by itself, and not once it is not wanted', async () => {
    const said: string[] = []
    let starts = 0
    const s = new Screenshots(() => (starts++, helper('ends', 'exit 1')), () => {}, (l) => void said.push(l), 20)
    s.set(true)
    await vi.waitFor(() => expect(starts).toBeGreaterThan(2), 5000)
    s.set(false)
    const now = starts
    await new Promise((done) => setTimeout(done, 400))
    expect(starts).toBe(now)
    expect(said[0]).toBe('watching for screenshots ended (1)')
  })
  it('is left alone where this copy of the app has none', () => {
    expect(() => new Screenshots(() => null, () => {}, () => {}).set(true)).not.toThrow()
  })
})
