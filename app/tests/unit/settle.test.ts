// The specs wait for the page to settle in one place (tests/helpers/settle.mts), which leaves endless animations
// alone: a spec that waited on every animation itself hung while a card ran, on the sidebar's pulse. A spec that
// waits on the page's animations itself fails here.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const tests = join(import.meta.dirname, '..')
const specs = ['e2e', 'live'].flatMap((dir) =>
  (readdirSync(join(tests, dir), { recursive: true }) as string[]).filter((f) => /\.m?ts$/.test(f)).map((f) => join(dir, f)))

describe('settle', () => {
  it('every spec waits on the page settling through the helper, never on getAnimations() itself', () => {
    expect(specs.length).toBeGreaterThan(50)
    expect(specs.filter((f) => /getAnimations\(/.test(readFileSync(join(tests, f), 'utf8')))).toEqual([])
  })

  it('the helper leaves an endless animation alone', () => {
    const helper = readFileSync(join(tests, 'helpers', 'settle.mts'), 'utf8')
    expect(helper).toMatch(/\.filter\(\(a\) => a\.effect\?\.getComputedTiming\(\)\.iterations !== Infinity\)/)
  })
})
