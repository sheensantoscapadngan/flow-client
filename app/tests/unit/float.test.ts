// Which side of its field a list opens at (ui/float.ts).
import { describe, expect, it } from 'vitest'
import { sideOf } from '../../src/renderer/src/ui/float'

describe('a list that floats at its field', () => {
  it('opens under it when it fits there, even with more room above', () => {
    expect(sideOf({ top: 500, bottom: 536 }, 900, 300)).toEqual({ up: false, height: 300 })
  })
  it('opens above when it does not fit under it and there is more room above', () => {
    expect(sideOf({ top: 700, bottom: 736 }, 900, 300)).toEqual({ up: true, height: 300 })
  })
  it('takes the larger side and scrolls when it fits on neither', () => {
    expect(sideOf({ top: 100, bottom: 136 }, 400, 300)).toEqual({ up: false, height: 248 })
    expect(sideOf({ top: 240, bottom: 276 }, 400, 300)).toEqual({ up: true, height: 224 })
  })
})
