// A diagram up close (design.md section 17, "A diagram up close"): the zoom and pan of the full-size view, and which
// part of a Mermaid drawing is under the pointer (a message, an arrow, a box) with the words to quote when it is asked
// about. Pure: the part picking reads the drawing through the few element fields it needs, so it runs on any DOM.

export interface Size {
  w: number
  h: number
}

/** Where the drawing sits in the view: scaled by `scale` from its top left, then moved by `x`, `y` (in pixels). */
export interface View {
  scale: number
  x: number
  y: number
}

export const MIN_SCALE = 0.1
export const MAX_SCALE = 8
/** One press of + or −. */
export const STEP = 1.25

export const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Number.isFinite(s) ? s : 1))

/**
 * The whole drawing in the box with `pad` around it, centred; a small drawing grows to at most `most` times its size,
 * since a tiny diagram blown up to fill a window reads worse than one at twice its size.
 */
export function fitView(content: Size, box: Size, pad = 32, most = 2): View {
  if (content.w <= 0 || content.h <= 0 || box.w <= 0 || box.h <= 0) return { scale: 1, x: 0, y: 0 }
  const scale = clampScale(Math.min((box.w - 2 * pad) / content.w, (box.h - 2 * pad) / content.h, most))
  return { scale, x: (box.w - content.w * scale) / 2, y: (box.h - content.h * scale) / 2 }
}

/** Zooms by `factor`, keeping the point `at` (in the box) where it is: the pointer, or the box's middle for + and −. */
export function zoomAt(v: View, factor: number, at: { x: number; y: number }): View {
  const scale = clampScale(v.scale * factor)
  const k = scale / v.scale
  return { scale, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k }
}

/**
 * How much one wheel event zooms: a pinch on a trackpad sends small steps (and comes as a wheel with ctrl held), a
 * mouse wheel with ⌘ or ctrl sends large ones, which are capped so one notch is a step and not a jump.
 */
export function wheelFactor(deltaY: number, deltaMode = 0): number {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY
  return Math.exp(-Math.max(-50, Math.min(50, px)) * 0.01)
}

/** A drawing's size from its viewBox ("minX minY width height"), or null without one. */
export function viewBoxSize(viewBox: string | null | undefined): Size | null {
  const n = (viewBox ?? '').trim().split(/[\s,]+/).map(Number)
  return n.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? { w: n[2], h: n[3] } : null
}

/** What kind of diagram the Mermaid source draws, in plain words. */
export function diagramKind(code: string): string {
  const first = code.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('%%') && l !== '---') ?? ''
  const word = first.split(/\s/)[0]
  if (/^sequenceDiagram/.test(word)) return 'sequence diagram'
  if (/^(flowchart|graph)$/.test(word)) return 'flow diagram'
  if (/^stateDiagram/.test(word)) return 'state diagram'
  if (/^classDiagram/.test(word)) return 'class diagram'
  if (/^erDiagram/.test(word)) return 'data diagram'
  return 'diagram'
}

/** The part of the page a diagram is in, as the page shows it: a journey's number ("2. ") is the walkthrough's. */
export const placeName = (where?: string) => (where ?? '').trim().replace(/^\d+\.\s+/, '')

/** Where a part asked about is: which diagram, and the part of the page it is in. */
export const diagramWhere = (kind: string, where?: string) => (placeName(where) ? `the ${kind} in “${placeName(where)}”` : `the ${kind}`)

// ------------------------------------------------------------------------------------------------ parts

/** The element fields part picking reads: a browser's Element has them all. */
export interface DNode {
  tagName: string
  parentElement: DNode | null
  previousElementSibling: DNode | null
  nextElementSibling: DNode | null
  textContent: string | null
  children: ArrayLike<DNode>
  getAttribute(name: string): string | null
}

export type PartKind = 'message' | 'participant' | 'note' | 'block' | 'node' | 'group' | 'edge'

/** A part of a drawing: what it is, the words that quote it, and the elements that draw it (to highlight). */
export interface Part<N extends DNode = DNode> {
  kind: PartKind
  label: string
  els: N[]
  /** The same for the same part, whichever of its elements the pointer is on. */
  key: string
}

/** The class the full-size view gives the wide, invisible copy of a thin line that makes it easy to point at. */
export const HIT = 'dg-hit'

const classes = (n: DNode) => (n.getAttribute('class') ?? '').split(/\s+/)
const has = (n: DNode, c: string) => classes(n).includes(c)
const words = (n: DNode | null | undefined) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim()
const et = (n: DNode) => n.getAttribute('data-et')

function* walk<N extends DNode>(root: N): Generator<N> {
  yield root
  for (let i = 0; i < root.children.length; i++) yield* walk(root.children[i] as N)
}
const find = <N extends DNode>(root: N, ok: (n: N) => boolean): N | null => {
  for (const n of walk(root)) if (ok(n)) return n
  return null
}
const findAll = <N extends DNode>(root: N, ok: (n: N) => boolean): N[] => [...walk(root)].filter(ok)

/** At most this many characters of a part's words are quoted (a class's whole member list is not a quote). */
const MOST = 200
const clip = (s: string) => (s.length > MOST ? s.slice(0, MOST - 1).trimEnd() + '…' : s)

/**
 * The part of a Mermaid drawing `target` is in, or null over the background: a sequence diagram's messages (by their
 * arrow or their words), participants (their box, top or bottom, or their life line), notes and loop or alt blocks;
 * a flow or state diagram's boxes, groups and arrows (by the line or its label). A message quotes who sends it to
 * whom; an arrow, the boxes at its two ends, which `ends` finds by where the line starts and stops.
 */
export function partAt<N extends DNode>(target: N, svg: N, ends?: (edge: N) => [N | null, N | null]): Part<N> | null {
  const participantName = (id: string) => words(find(svg, (n) => et(n) === 'participant' && n.getAttribute('data-id') === id)) || id
  // A participant is drawn three times: its box at the top, its life line, and its box again at the bottom (a rect
  // beside its words, in a group of their own).
  const participant = (id: string): Part<N> => ({
    kind: 'participant',
    label: clip(participantName(id)),
    els: findAll(svg, (n) => !has(n, HIT) && (n.getAttribute('data-id') === id && (et(n) === 'participant' || et(n) === 'life-line')
      || (n.getAttribute('name') === id && has(n, 'actor-bottom'))))
      .map((n) => (n.tagName.toLowerCase() === 'rect' && n.parentElement && n.parentElement !== svg ? n.parentElement as N : n)),
    key: `participant:${id}`
  })
  const message = (line: N): Part<N> => {
    const said: N[] = []
    for (let p = line.previousElementSibling as N | null; p && has(p, 'messageText'); p = p.previousElementSibling as N | null) said.unshift(p)
    const text = said.map(words).join(' ')
    const from = line.getAttribute('data-from')
    const to = line.getAttribute('data-to')
    const who = from && to ? (from === to ? participantName(from) : `${participantName(from)} → ${participantName(to)}`) : ''
    return { kind: 'message', label: clip(who && text ? `${who}: ${text}` : text || who), els: [line, ...said], key: `message:${line.getAttribute('data-id') ?? text}` }
  }
  const edge = (path: N): Part<N> | null => {
    const id = path.getAttribute('data-id') ?? ''
    const label = id ? find(svg, (n) => n.tagName.toLowerCase() === 'g' && has(n, 'label') && n.getAttribute('data-id') === id) : null
    const said = words(label)
    const [a, b] = ends?.(path) ?? [null, null]
    const nameOf = (n: N | null) => (n ? nodePart(n)?.label ?? '' : '')
    const [from, to] = [nameOf(a), nameOf(b)]
    const who = from && to ? `${from} → ${to}` : ''
    const text = who && said ? `${who}: ${said}` : said || who
    if (!text) return null
    return { kind: 'edge', label: clip(text), els: [path, ...(label?.parentElement ? [label.parentElement as N] : [])], key: `edge:${id || text}` }
  }
  const nodePart = (n: N): Part<N> | null => {
    let text = words(n)
    // A state diagram's start and end are dots without words.
    if (!text) text = /root_start|_start-/.test(n.getAttribute('id') ?? '') ? 'Start' : /root_end|_end-/.test(n.getAttribute('id') ?? '') ? 'End' : ''
    return text ? { kind: 'node', label: clip(text), els: [n], key: `node:${n.getAttribute('id') ?? text}` } : null
  }
  // A thin line's wide copy stands for the line itself.
  const real = (n: N): N => {
    if (!has(n, HIT)) return n
    const id = n.getAttribute('data-id')
    return (id && find(svg, (x) => !has(x, HIT) && et(x) === et(n) && x.getAttribute('data-id') === id)) || n
  }

  for (let n: N | null = real(target); n && n !== svg; n = n.parentElement as N | null) {
    const kind = et(n)
    if (kind === 'message') return message(n)
    if (has(n, 'messageText')) {
      let next = n.nextElementSibling as N | null
      while (next && has(next, 'messageText')) next = next.nextElementSibling as N | null
      return next && et(next) === 'message' ? message(next) : { kind: 'message', label: clip(words(n)), els: [n], key: `message:${words(n)}` }
    }
    if (kind === 'participant' || kind === 'life-line') return n.getAttribute('data-id') ? participant(n.getAttribute('data-id')!) : null
    if (has(n, 'actor-bottom') && n.getAttribute('name')) return participant(n.getAttribute('name')!)
    // The words of a bottom box sit beside its rect, not in it.
    const bottom = n.tagName.toLowerCase() === 'g' ? Array.from(n.children).find((c) => has(c, 'actor-bottom') && c.getAttribute('name')) : undefined
    if (bottom) return participant(bottom.getAttribute('name')!)
    if (kind === 'note') {
      const text = words(n)
      return text ? { kind: 'note', label: clip(text), els: [n], key: `note:${n.getAttribute('data-id') ?? text}` } : null
    }
    if (kind === 'control-structure') {
      const head = findAll(n, (x) => has(x, 'labelText')).map(words).join(' ')
      const cond = findAll(n, (x) => has(x, 'loopText')).map((x) => words(x).replace(/^\[(.*)\]$/, '$1')).filter(Boolean).join(', ')
      const text = [head, cond].filter(Boolean).join(': ')
      return text ? { kind: 'block', label: clip(text), els: [n], key: `block:${n.getAttribute('data-id') ?? text}` } : null
    }
    if (kind === 'edge') return edge(n)
    if (n.tagName.toLowerCase() === 'g') {
      // An arrow's label (its own group, apart from the line) stands for the arrow.
      const labelled = has(n, 'edgeLabel') ? find(n, (x) => x !== n && has(x, 'label') && !!x.getAttribute('data-id')) : has(n, 'label') && n.getAttribute('data-id') ? n : null
      if (labelled) {
        const id = labelled.getAttribute('data-id')
        const path = find(svg, (x) => !has(x, HIT) && et(x) === 'edge' && x.getAttribute('data-id') === id)
        return path ? edge(path) : null
      }
      if (has(n, 'node')) return nodePart(n)
      if (has(n, 'cluster')) {
        const text = words(find(n, (x) => has(x, 'cluster-label')) ?? n)
        return text ? { kind: 'group', label: clip(text), els: [n], key: `group:${n.getAttribute('id') ?? text}` } : null
      }
    }
  }
  return null
}

/** How far a point is from a box (0 inside it). */
export function distanceTo(p: { x: number; y: number }, r: { left: number; top: number; right: number; bottom: number }): number {
  const dx = Math.max(r.left - p.x, 0, p.x - r.right)
  const dy = Math.max(r.top - p.y, 0, p.y - r.bottom)
  return Math.hypot(dx, dy)
}

/** The box nearest the point within `most` pixels, as its index, or -1: the box an arrow starts or ends at. */
export function nearestBox(p: { x: number; y: number }, boxes: { left: number; top: number; right: number; bottom: number }[], most = 40): number {
  let best = -1
  let at = most
  boxes.forEach((b, i) => {
    const d = distanceTo(p, b)
    if (d <= at) (best = i), (at = d)
  })
  return best
}

// ------------------------------------------------------------------------------------------------ the bar at a part

/** Half the width of the bar a part offers on a review (Ask, Raise as finding), and its height with the gap to the part. */
const BAR_HALF = 110
const BAR_ROOM = 46

/**
 * Where the bar at a clicked part goes in the view `box` (all in window pixels; the answer in the box's own): the
 * middle of the part's pieces, kept inside the box's sides; over the part when there is room under the view's header
 * (`head` high), else under it, and never past the box's bottom.
 */
export function barAt(pieces: { left: number; top: number; right: number; bottom: number }[], box: { left: number; top: number; width: number; height: number }, head: number): { x: number; y: number; below: boolean } {
  const l = Math.min(...pieces.map((p) => p.left))
  const r = Math.max(...pieces.map((p) => p.right))
  const t = Math.min(...pieces.map((p) => p.top)) - box.top
  const b = Math.max(...pieces.map((p) => p.bottom)) - box.top
  const x = Math.min(Math.max((l + r) / 2 - box.left, BAR_HALF), Math.max(BAR_HALF, box.width - BAR_HALF))
  if (t - head >= BAR_ROOM) return { x, y: Math.min(t, box.height), below: false }
  return { x, y: Math.min(Math.max(b, head), box.height - BAR_ROOM), below: true }
}
