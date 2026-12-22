// A view that takes its tab over (renderer/src/ui/tab-view.tsx) marks the tab and the tab's block that holds it while
// it shows, and one line of CSS hides the tab's other blocks. Never a `:has()` over the tab: with one, every change in
// the tab made the browser look through all of it again, and a Behaviour page of terminal recordings (each measures its
// letters by writing them into the page) took seconds to draw and to come back to.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { takeOver } from '../../src/renderer/src/ui/tab-view'

class Fake {
  attrs = new Set<string>()
  constructor(public parentElement: Fake | null, private tab = false) {}
  closest(sel: string): Fake | null {
    expect(sel).toBe('.tab-view')
    for (let e: Fake | null = this; e; e = e.parentElement) if (e.tab) return e
    return null
  }
  setAttribute(name: string) { this.attrs.add(name) }
  removeAttribute(name: string) { this.attrs.delete(name) }
}
const take = (view: Fake) => takeOver(view as unknown as Element)

describe('a view that takes its tab over', () => {
  it('marks the tab and the block of the tab that holds it, and unmarks both when it goes', () => {
    const tab = new Fake(null, true)
    const page = new Fake(tab)
    const other = new Fake(tab)
    const view = new Fake(new Fake(page))
    const undo = take(view)
    expect([...tab.attrs]).toEqual(['data-full'])
    expect([...page.attrs]).toEqual(['data-full-holder'])
    expect(other.attrs.size).toBe(0)
    expect(view.attrs.size).toBe(0)
    undo()
    expect(tab.attrs.size + page.attrs.size).toBe(0)
  })

  it('is its own block when the tab holds it directly', () => {
    const tab = new Fake(null, true)
    const view = new Fake(tab)
    take(view)
    expect([...view.attrs]).toEqual(['data-full-holder'])
  })

  it('does nothing outside a tab', () => {
    const top = new Fake(null)
    const view = new Fake(top)
    take(view)()
    expect(top.attrs.size + view.attrs.size).toBe(0)
  })

  it('hides the other blocks by those marks, never by a :has() over the tab', () => {
    const css = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src', 'styles.css'), 'utf8')
    const rules = css.split('}').map((r) => r.replace(/\/\*[\s\S]*?\*\//g, '').trim()).filter((r) => r.includes('.tab-view'))
    expect(rules.map((r) => r.split('{')[0].trim())).toEqual(['.tab-view[data-full] > :not([data-full-holder])'])
    expect(rules.join('\n')).not.toContain(':has(')
  })
})
