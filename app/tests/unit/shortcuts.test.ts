import { describe, expect, it } from 'vitest'
import { appShortcut } from '../../src/shared/shortcuts'

const press = (key: string, mods: Partial<{ meta: boolean; control: boolean; alt: boolean; shift: boolean }> = {}, type = 'keyDown') =>
  appShortcut({ type, key, meta: false, control: false, alt: false, shift: false, ...mods })

describe('Flow shortcuts pressed in the pane', () => {
  it('takes ⌘T, ⌘B, ⌘N, ⌘1, ⌘2, ⌘3, ⌘, and ⌘\ from the page, and leaves it ⌘K for its own search', () => {
    for (const k of ['t', 'b', 'n', '1', '2', '3', ',', '\\']) expect(press(k, { meta: true })).toBe(k)
    expect(press('T', { meta: true })).toBe('t')
    expect(press('k', { meta: true })).toBeNull()
  })
  it('leaves the page every other key, the same keys without ⌘ alone, and key-ups', () => {
    expect(press('c', { meta: true })).toBeNull()
    expect(press('t')).toBeNull()
    expect(press('t', { meta: true, shift: true })).toBeNull()
    expect(press('b', { meta: true, alt: true })).toBeNull()
    expect(press('k', { meta: true, control: true })).toBeNull()
    expect(press('t', { meta: true }, 'keyUp')).toBeNull()
  })
})
