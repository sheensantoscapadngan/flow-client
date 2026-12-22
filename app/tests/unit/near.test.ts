// Heavy things on a long page mount near the part in view, one per slice of the main thread (renderer/src/ui/near.tsx):
// nothing mounts before it comes near, what is in view mounts before what is only near, each in the order it came
// there, one that scrolls away before its turn waits until it comes near again, and one that goes before its turn never
// mounts.
import { describe, expect, it, vi } from 'vitest'
import { createNear, type Nearness, type Watcher } from '../../src/renderer/src/ui/near'

function setup() {
  let say: (el: Element, at: Nearness) => void = () => {}
  const watched = new Set<Element>()
  const watcher: Watcher = (on) => {
    say = on
    return { watch: (el) => void watched.add(el), unwatch: (el) => void watched.delete(el) }
  }
  const slices: (() => void)[] = []
  const near = createNear({ watcher, later: (fn) => void slices.push(fn) })
  const mounted: string[] = []
  const el = (name: string) => {
    const e = { name } as unknown as Element
    return { e, release: near.add(e, () => void mounted.push(name)) }
  }
  /** Runs the slice waiting, if any: what it mounts runs in it. */
  const slice = () => slices.shift()?.()
  return { watched, slices, slice, el, mounted, at: (x: { e: Element }, n: Nearness) => say(x.e, n) }
}

describe('mounting near the part in view', () => {
  it('mounts nothing until it comes near, then one per slice, in the order they came near', () => {
    const t = setup()
    const [a, b, c] = [t.el('a'), t.el('b'), t.el('c')]
    expect(t.watched.size).toBe(3)
    expect(t.slices).toHaveLength(0)
    t.at(c, 1)
    t.at(a, 1)
    // One slice at a time: the next is asked for only once this one has run.
    expect(t.slices).toHaveLength(1)
    t.slice()
    expect(t.mounted).toEqual(['c'])
    expect(t.slices).toHaveLength(1)
    t.slice()
    expect(t.mounted).toEqual(['c', 'a'])
    expect(t.slices).toHaveLength(0)
    // What mounted is no longer watched; what never came near still is.
    expect([...t.watched]).toEqual([b.e])
  })

  it('mounts what is in view before what is only near', () => {
    const t = setup()
    const [above, seen1, seen2, below] = [t.el('above'), t.el('seen1'), t.el('seen2'), t.el('below')]
    t.at(above, 1)
    t.at(seen1, 2)
    t.at(below, 1)
    t.at(seen2, 2)
    for (let i = 0; i < 4; i++) t.slice()
    expect(t.mounted).toEqual(['seen1', 'seen2', 'above', 'below'])
  })

  it('leaves one that went away before its turn until it comes near again', () => {
    const t = setup()
    const [a, b] = [t.el('a'), t.el('b')]
    t.at(a, 2)
    t.at(b, 1)
    t.at(a, 0)
    t.slice()
    expect(t.mounted).toEqual(['b'])
    expect(t.slices).toHaveLength(0)
    t.at(a, 1)
    t.slice()
    expect(t.mounted).toEqual(['b', 'a'])
  })

  it('never mounts one released before its turn, nor one twice', () => {
    const t = setup()
    const [a, b] = [t.el('a'), t.el('b')]
    t.at(a, 2)
    t.at(b, 2)
    a.release()
    expect(t.watched.has(a.e)).toBe(false)
    t.slice()
    t.slice()
    expect(t.mounted).toEqual(['b'])
    // Said near again after it mounted (a late observer entry): nothing more.
    t.at(b, 2)
    t.slice()
    expect(t.mounted).toEqual(['b'])
  })

  it('takes many near at once one slice each, so no slice mounts more than one', () => {
    const t = setup()
    const els = Array.from({ length: 40 }, (_, i) => t.el(`f${i}`))
    for (const x of els) t.at(x, 2)
    for (let i = 1; i <= 40; i++) {
      t.slice()
      expect(t.mounted).toHaveLength(i)
    }
    expect(t.slices).toHaveLength(0)
  })

  it('mounts at once where nothing says what is in view', () => {
    const later = vi.fn((fn: () => void) => fn())
    const near = createNear({ watcher: (on) => ({ watch: (el) => on(el, 2), unwatch: () => {} }), later })
    const mount = vi.fn()
    near.add({} as Element, mount)
    expect(mount).toHaveBeenCalledTimes(1)
  })
})
