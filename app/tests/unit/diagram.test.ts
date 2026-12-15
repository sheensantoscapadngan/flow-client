// A diagram up close (design.md section 17): zoom and fit stay in bounds and keep the point under the pointer still,
// and the part under the pointer in a Mermaid drawing (a message, a participant, a note, a loop, a box, an arrow) is
// named in the words a question about it should quote. The drawings are cut down from what Mermaid 11 draws.
import { describe, expect, it } from 'vitest'
import {
  barAt, clampScale, diagramKind, diagramWhere, distanceTo, fitView, HIT, MAX_SCALE, MIN_SCALE, nearestBox, partAt, viewBoxSize, wheelFactor, zoomAt,
  type DNode
} from '../../src/shared/diagram'

// ------------------------------------------------------------------------------------------------ a tiny DOM

interface N extends DNode {
  parentElement: N | null
  previousElementSibling: N | null
  nextElementSibling: N | null
  children: N[]
  attrs: Record<string, string>
  text: string
}

/** An element: its tag, its attributes, and its children (elements, or its own words). */
function h(tag: string, attrs: Record<string, string> = {}, kids: (N | string)[] = []): N {
  const children = kids.filter((k): k is N => typeof k !== 'string')
  const own = kids.filter((k): k is string => typeof k === 'string').join('')
  const n: N = {
    tagName: tag, attrs, text: own, children,
    parentElement: null, previousElementSibling: null, nextElementSibling: null,
    get textContent() { return own + children.map((c) => c.textContent).join('') },
    getAttribute: (name) => attrs[name] ?? null
  }
  children.forEach((c, i) => {
    c.parentElement = n
    c.previousElementSibling = children[i - 1] ?? null
    c.nextElementSibling = children[i + 1] ?? null
  })
  return n
}

const byAttr = (root: N, name: string, value: string): N => {
  const stack = [root]
  while (stack.length) {
    const n = stack.shift()!
    if (n.attrs[name] === value) return n
    stack.push(...n.children)
  }
  throw new Error(`no ${name}=${value}`)
}

// ------------------------------------------------------------------------------------------------ a sequence diagram

function sequence() {
  const actorBottom = h('g', {}, [h('rect', { class: 'actor actor-bottom', name: 'API' }), h('text', { class: 'actor actor-box' }, [h('tspan', {}, ['Acme API'])])])
  const apiTop = h('g', {}, [
    h('line', { id: 'actor2', class: 'actor-line 200', 'data-et': 'life-line', 'data-id': 'API' }),
    h('g', { id: 'root-2', 'data-et': 'participant', 'data-id': 'API' }, [h('rect', { class: 'actor actor-top', name: 'API' }), h('text', { class: 'actor actor-box' }, [h('tspan', {}, ['Acme API'])])])
  ])
  const appTop = h('g', {}, [
    h('line', { id: 'actor1', class: 'actor-line 200', 'data-et': 'life-line', 'data-id': 'App' }),
    h('g', { id: 'root-1', 'data-et': 'participant', 'data-id': 'App' }, [h('rect', { class: 'actor actor-top', name: 'App' }), h('text', { class: 'actor actor-box' }, [h('tspan', {}, ['Members page'])])])
  ])
  const note = h('g', { 'data-et': 'note', 'data-id': 'i4' }, [h('rect', { class: 'note' }), h('text', { class: 'noteText' }, [h('tspan', {}, ['a note here'])])])
  const loop = h('g', { 'data-et': 'control-structure', 'data-id': 'i7' }, [
    h('line', { class: 'loopLine' }), h('polygon', { class: 'labelBox' }), h('text', { class: 'labelText' }, ['loop']), h('text', { class: 'loopText' }, [h('tspan', {}, ['[every page]'])])
  ])
  const svg = h('svg', { id: 'mseq' }, [
    actorBottom, apiTop, appTop, note, loop,
    h('text', { class: 'messageText' }, ['POST /search?q=x']),
    h('line', { class: 'messageLine0', 'data-et': 'message', 'data-id': 'i2', 'data-from': 'App', 'data-to': 'API' }),
    h('line', { class: HIT, 'data-et': 'message', 'data-id': 'i2', 'data-from': 'App', 'data-to': 'API' }),
    h('text', { class: 'sequenceNumber' }, ['2']),
    h('text', { class: 'messageText' }, ['checks the role']),
    h('path', { class: 'messageLine0', 'data-et': 'message', 'data-id': 'i3', 'data-from': 'API', 'data-to': 'API' })
  ])
  return svg
}

describe('a sequence diagram', () => {
  const svg = sequence()
  it('names a message by its arrow, its wide copy or its words, with who sends it to whom', () => {
    const line = byAttr(svg, 'data-id', 'i2')
    const words = line.previousElementSibling!
    const hit = line.nextElementSibling!
    for (const target of [line, words, hit]) {
      const p = partAt(target, svg)!
      expect(p.kind).toBe('message')
      expect(p.label).toBe('Members page → Acme API: POST /search?q=x')
      expect(p.els).toEqual([line, words])
      expect(p.key).toBe('message:i2')
    }
  })
  it('names a message to oneself once', () => {
    expect(partAt(byAttr(svg, 'data-id', 'i3'), svg)!.label).toBe('Acme API: checks the role')
  })
  it('names a participant from its top box, its life line or its bottom box, and lights all three', () => {
    const top = byAttr(svg, 'id', 'root-2')
    const life = byAttr(svg, 'id', 'actor2')
    const bottom = svg.children[0]
    for (const target of [top.children[1].children[0], life, bottom.children[0], bottom.children[1]]) {
      const p = partAt(target, svg)!
      expect(p.kind).toBe('participant')
      expect(p.label).toBe('Acme API')
      expect(new Set(p.els)).toEqual(new Set([bottom, life, top]))
    }
  })
  it('names a note by its words, and a loop by its kind and condition', () => {
    expect(partAt(byAttr(svg, 'data-id', 'i4').children[0], svg)).toMatchObject({ kind: 'note', label: 'a note here' })
    expect(partAt(byAttr(svg, 'data-id', 'i7').children[1], svg)).toMatchObject({ kind: 'block', label: 'loop: every page' })
  })
  it('is nothing over the background', () => {
    expect(partAt(svg, svg)).toBeNull()
    expect(partAt(svg.children[2], svg)).toBeNull()
  })
})

// ------------------------------------------------------------------------------------------------ a flow diagram

function flowchart() {
  const label = (s: string) => h('g', { class: 'label' }, [h('foreignObject', {}, [h('div', {}, [h('span', { class: 'nodeLabel' }, [h('p', {}, [s])])])])])
  const edgeLabel = (id: string, s: string) => h('g', { class: 'edgeLabel' }, [h('g', { class: 'label', 'data-id': id }, [h('foreignObject', {}, [h('div', {}, [h('span', { class: 'edgeLabel' }, s ? [h('p', {}, [s])] : [])])])])])
  return h('svg', { id: 'mflow', class: 'flowchart' }, [
    h('g', { class: 'root' }, [
      h('g', { class: 'clusters' }, [h('g', { class: 'cluster', id: 'mflow-G' }, [h('rect'), h('g', { class: 'cluster-label' }, [h('foreignObject', {}, [h('p', {}, ['Group one'])])])])]),
      h('g', { class: 'edgePaths' }, [
        h('path', { id: 'mflow-L_A_S_0', class: 'flowchart-link', 'data-et': 'edge', 'data-id': 'L_A_S_0' }),
        h('path', { class: HIT, 'data-et': 'edge', 'data-id': 'L_A_S_0' }),
        h('path', { id: 'mflow-L_S_A_0', class: 'flowchart-link', 'data-et': 'edge', 'data-id': 'L_S_A_0' })
      ]),
      h('g', { class: 'edgeLabels' }, [edgeLabel('L_A_S_0', '1. asks support'), edgeLabel('L_S_A_0', '')]),
      h('g', { class: 'nodes' }, [
        h('g', { class: 'node default', id: 'mflow-flowchart-A-0' }, [h('rect', { class: 'basic label-container' }), label('Admin')]),
        h('g', { class: 'node default', id: 'mflow-flowchart-S-1' }, [h('rect', { class: 'basic label-container' }), label('Support')])
      ])
    ])
  ])
}

describe('a flow diagram', () => {
  const svg = flowchart()
  const node = (id: string) => byAttr(svg, 'id', id)
  // Where each arrow starts and stops, as the full-size view finds it by the line's ends.
  const ends = (edge: N): [N | null, N | null] => (edge.attrs['data-id'] === 'L_A_S_0' ? [node('mflow-flowchart-A-0'), node('mflow-flowchart-S-1')] : [node('mflow-flowchart-S-1'), node('mflow-flowchart-A-0')])

  it('names a box by its words, from its shape or its words', () => {
    const admin = node('mflow-flowchart-A-0')
    const words = admin.children[1].children[0].children[0].children[0].children[0]
    for (const target of [admin.children[0], words]) expect(partAt(target, svg)).toMatchObject({ kind: 'node', label: 'Admin', els: [admin] })
  })
  it('names an arrow by the boxes at its ends and its label, from the line, its wide copy or the label', () => {
    const path = byAttr(svg, 'id', 'mflow-L_A_S_0')
    const lbl = svg.children[0].children[2].children[0]
    const p = lbl.children[0].children[0].children[0].children[0].children[0]
    for (const target of [path, path.nextElementSibling!, p]) {
      const part = partAt(target, svg, ends)!
      expect(part.kind).toBe('edge')
      expect(part.label).toBe('Admin → Support: 1. asks support')
      expect(part.els).toEqual([path, lbl])
    }
  })
  it('names an arrow without a label by its ends alone, and its label alone without them', () => {
    expect(partAt(byAttr(svg, 'id', 'mflow-L_S_A_0'), svg, ends)!.label).toBe('Support → Admin')
    expect(partAt(byAttr(svg, 'id', 'mflow-L_A_S_0'), svg)!.label).toBe('1. asks support')
    expect(partAt(byAttr(svg, 'id', 'mflow-L_S_A_0'), svg)).toBeNull()
  })
  it('names a group by its title', () => {
    expect(partAt(byAttr(svg, 'id', 'mflow-G').children[0], svg)).toMatchObject({ kind: 'group', label: 'Group one' })
  })
  it('names a state diagram\'s start and end dots', () => {
    const start = h('g', { class: 'node default', id: 'mstate-state-root_start-0' }, [h('circle')])
    const end = h('g', { class: 'node default', id: 'mstate-state-root_end-3' }, [h('circle')])
    const s = h('svg', {}, [h('g', { class: 'nodes' }, [start, end])])
    expect(partAt(start.children[0], s)!.label).toBe('Start')
    expect(partAt(end.children[0], s)!.label).toBe('End')
  })
  it('quotes at most 200 characters', () => {
    const long = h('g', { class: 'node', id: 'n' }, ['x'.repeat(500)])
    const s = h('svg', {}, [long])
    expect(partAt(long, s)!.label).toHaveLength(200)
  })
})

// ------------------------------------------------------------------------------------------------ zoom, fit and words

describe('zoom and fit', () => {
  it('keeps the scale within bounds', () => {
    expect(clampScale(100)).toBe(MAX_SCALE)
    expect(clampScale(0)).toBe(MIN_SCALE)
    expect(clampScale(Number.NaN)).toBe(1)
    expect(clampScale(1.5)).toBe(1.5)
  })
  it('fits the whole drawing, centred, with room around it', () => {
    const v = fitView({ w: 1000, h: 500 }, { w: 800, h: 600 }, 32)
    expect(v.scale).toBeCloseTo(736 / 1000)
    expect(v.x).toBeCloseTo((800 - 736) / 2)
    expect(v.y).toBeCloseTo((600 - 500 * 0.736) / 2)
  })
  it('grows a small drawing to at most twice its size, and does nothing without a size', () => {
    expect(fitView({ w: 100, h: 50 }, { w: 1200, h: 800 }).scale).toBe(2)
    expect(fitView({ w: 0, h: 0 }, { w: 1200, h: 800 })).toEqual({ scale: 1, x: 0, y: 0 })
  })
  it('zooms about a point, which stays where it was', () => {
    const v = { scale: 1, x: 10, y: 20 }
    const at = { x: 300, y: 200 }
    const z = zoomAt(v, 2, at)
    expect(z.scale).toBe(2)
    // The drawing's point under `at` before ((at - v) / scale) is still under it after.
    expect((at.x - z.x) / z.scale).toBeCloseTo((at.x - v.x) / v.scale)
    expect((at.y - z.y) / z.scale).toBeCloseTo((at.y - v.y) / v.scale)
    expect(zoomAt({ scale: MAX_SCALE, x: 0, y: 0 }, 2, at)).toEqual({ scale: MAX_SCALE, x: 0, y: 0 })
  })
  it('zooms in on a pinch outwards and out on a pinch inwards, a mouse notch a step at most', () => {
    expect(wheelFactor(-10)).toBeGreaterThan(1)
    expect(wheelFactor(10)).toBeLessThan(1)
    expect(wheelFactor(1000)).toBeCloseTo(Math.exp(-0.5))
    expect(wheelFactor(3, 1)).toBeCloseTo(Math.exp(-0.48))
  })
  it('reads a drawing\'s size from its viewBox', () => {
    expect(viewBoxSize('-50 -10 728 497')).toEqual({ w: 728, h: 497 })
    expect(viewBoxSize('0,0,10,20')).toEqual({ w: 10, h: 20 })
    expect(viewBoxSize(null)).toBeNull()
    expect(viewBoxSize('0 0 0 10')).toBeNull()
  })
  it('finds the box an arrow ends at, near enough', () => {
    const boxes = [{ left: 0, top: 0, right: 10, bottom: 10 }, { left: 100, top: 0, right: 110, bottom: 10 }]
    expect(distanceTo({ x: 5, y: 5 }, boxes[0])).toBe(0)
    expect(distanceTo({ x: 13, y: 14 }, boxes[0])).toBe(5)
    expect(nearestBox({ x: 95, y: 5 }, boxes)).toBe(1)
    expect(nearestBox({ x: 55, y: 5 }, boxes)).toBe(-1)
  })
})

describe('which diagram', () => {
  it('says what kind of diagram it is in plain words', () => {
    expect(diagramKind('sequenceDiagram\n  A->>B: hi')).toBe('sequence diagram')
    expect(diagramKind('%% a comment\nflowchart LR\n A --> B')).toBe('flow diagram')
    expect(diagramKind('graph TD')).toBe('flow diagram')
    expect(diagramKind('stateDiagram-v2')).toBe('state diagram')
    expect(diagramKind('erDiagram')).toBe('data diagram')
    expect(diagramKind('pie')).toBe('diagram')
  })
  it('names where it is', () => {
    expect(diagramWhere('sequence diagram', 'An export, from the click to the file')).toBe('the sequence diagram in “An export, from the click to the file”')
    expect(diagramWhere('flow diagram')).toBe('the flow diagram')
    expect(diagramWhere('flow diagram', '2. Where an export starts')).toBe('the flow diagram in “Where an export starts”')
  })
})

describe('the bar at a part', () => {
  const box = { left: 100, top: 50, width: 800, height: 600 }
  it('sits over the part, in the middle of its pieces', () => {
    const bar = barAt([{ left: 400, top: 300, right: 500, bottom: 320 }, { left: 300, top: 310, right: 420, bottom: 312 }], box, 44)
    expect(bar).toEqual({ x: 300, y: 250, below: false })
  })
  it('goes under a part too near the header, and stays inside the sides', () => {
    expect(barAt([{ left: 90, top: 100, right: 120, bottom: 130 }], box, 44)).toEqual({ x: 110, y: 80, below: true })
    expect(barAt([{ left: 880, top: 400, right: 950, bottom: 420 }], box, 44).x).toBe(690)
  })
  it('never goes past the bottom', () => {
    const bar = barAt([{ left: 400, top: 60, right: 500, bottom: 900 }], box, 44)
    expect(bar.below).toBe(true)
    expect(bar.y).toBe(554)
  })
})
