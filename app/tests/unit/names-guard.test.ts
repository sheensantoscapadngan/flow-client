// A card's text is shown with the card's names (shared/display.ts): "A6 covers only an empty cart" reads "the behavior
// “An empty cart shows a hint” covers only an empty cart". A view gets displayText and the rest from useDisplay() (renderer/src/
// names.tsx), which gives them the names of the card it is on, or says it is on no card. Taking them from
// shared/display itself would show the text with whatever names happen to be in force, so no view does.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const renderer = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
const GIVEN = ['displayText', 'plainText', 'displayTitle', 'engineLine', 'plainReason', 'codeSpans']

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : []
  })
}

describe('a view shows a card’s text with the card’s names', () => {
  it('takes displayText and the rest from useDisplay(), never from shared/display', () => {
    const taken: string[] = []
    for (const file of files(renderer)) {
      if (file.endsWith(join('src', 'names.tsx'))) continue
      for (const m of readFileSync(file, 'utf8').matchAll(/import\s*\{([^}]*)\}\s*from\s*'[^']*shared\/display'/g)) {
        const names = m[1].split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0])
        for (const n of names) if (GIVEN.includes(n)) taken.push(`${relative(renderer, file)}: ${n}`)
      }
    }
    expect(taken).toEqual([])
  })

  it('has views to check', () => {
    expect(files(renderer).filter((f) => readFileSync(f, 'utf8').includes('useDisplay()')).length).toBeGreaterThan(20)
  })
})
