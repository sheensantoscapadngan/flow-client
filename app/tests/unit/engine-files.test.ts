// Everything the engine reads, or points an agent at, is in the app: a file outside the folders bundle-engine.mjs
// copies is there in this repository and missing in the app people install, where nothing says so.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..', '..', '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8')
const bundled = [.../export const ENGINE = \[([^\]]+)\]/.exec(read('app/scripts/bundle-engine.mjs'))![1].matchAll(/'([^']+)'/g)].map((m) => m[1])

/** The paths under the engine's own folder that its code names: ROOT / "shared" / "STACK.md", SHARED / "STACK.md". */
const named = ['bin/flow', ...readdirSync(join(root, 'lib')).filter((f) => f.endsWith('.py')).map((f) => `lib/${f}`)].flatMap((file) =>
  [...read(file).matchAll(/\b(ROOT|SHARED|SKILLS)((?: \/ "[^"%]+")+)/g)].map(([, base, rest]) =>
    [...(base === 'ROOT' ? [] : [base.toLowerCase()]), ...[...rest.matchAll(/"([^"]+)"/g)].map((m) => m[1])].join('/')))
  // Written by the bundling itself.
  .filter((p) => p !== '.bundled')

describe('the files the engine names', () => {
  it('are found', () => {
    expect(named).toEqual(expect.arrayContaining(['shared/REFERENCE.md', 'shared/STACK.md', 'shared/examples/stack']))
  })

  it('exist, in a folder the app ships', () => {
    expect([...new Set(named)].filter((p) => !existsSync(join(root, p)))).toEqual([])
    expect([...new Set(named)].filter((p) => !bundled.includes(p.split('/')[0]))).toEqual([])
  })
})
