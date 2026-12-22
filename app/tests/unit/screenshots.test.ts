// The specs' screenshots are never caught mid-fade (tests/helpers/screenshot.mts): a control fading in under the
// pointer was once caught half drawn in a tracked screenshot. Every screenshot goes through the one helper, which
// finishes every animation and transition first, so a spec that takes one itself fails here.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const tests = join(import.meta.dirname, '..')
const specs = ['e2e', 'live'].flatMap((dir) =>
  (readdirSync(join(tests, dir), { recursive: true }) as string[]).filter((f) => /\.m?ts$/.test(f)).map((f) => join(dir, f)))

describe('screenshots', () => {
  it('every spec takes its screenshots through the helper, never with .screenshot( itself', () => {
    expect(specs.length).toBeGreaterThan(50)
    expect(specs.filter((f) => /\.screenshot\(/.test(readFileSync(join(tests, f), 'utf8')))).toEqual([])
  })

  it('the helper finishes animations and transitions before it captures', () => {
    const helper = readFileSync(join(tests, 'helpers', 'screenshot.mts'), 'utf8')
    expect(helper).toMatch(/\.screenshot\(\{ path, animations: 'disabled'/)
  })
})
