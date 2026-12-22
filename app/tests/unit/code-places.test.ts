// Places in the code (design.md section 17, components/CodePlaces.tsx): nowhere in the app is one shown until asked
// for. A row's places render folded, through the one shared component, its control saying how many and that it is
// closed; and no view draws a place in the code any other way.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CodeMention, placeName, placesLabel, placeWhere, useCodePlaces, type PlaceGroup } from '../../src/renderer/src/components/CodePlaces'

function Row({ groups }: { groups: PlaceGroup[] }) {
  const code = useCodePlaces(groups)
  return createElement('div', code.row, createElement('p', null, 'Validate the order once'), code.toggle, code.list)
}
const render = (groups: PlaceGroup[]) => renderToStaticMarkup(createElement(Row, { groups }))

describe('a row’s places in the code', () => {
  it('are folded behind one quiet control that says how many and that it is closed', () => {
    const html = render([
      { label: 'In the code', places: [{ path: 'web/src/checkout.ts', line: 12, end: 18, open: () => {} }, { repo: 'api', path: 'orders/orders.go', line: 42 }] },
      { label: 'The code it copies', places: [{ path: 'web/src/cart.ts', line: 4 }] }
    ])
    expect(html).toContain('data-code-row=""')
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*aria-label="3 places in the code"[^>]*data-testid="code-places-toggle"/)
    for (const hidden of ['checkout.ts', 'orders.go', 'cart.ts', 'In the code', 'data-testid="code-place"', 'data-testid="code-places"', 'data-repo'])
      expect(html).not.toContain(hidden)
  })

  it('says one place in the singular, and a row with none has no control at all', () => {
    expect(render([{ places: [{ path: 'web/src/checkout.ts', line: 12 }] }])).toContain('aria-label="1 place in the code"')
    expect(placesLabel(2)).toBe('2 places in the code')
    expect(render([{ label: 'In the code', places: [] }])).toBe('<div data-code-row=""><p>Validate the order once</p></div>')
  })

  it('names a place by its file and lines, and in full on hover', () => {
    expect(placeName({ path: 'web/src/checkout.ts', line: 12, end: 18 })).toBe('checkout.ts:12-18')
    expect(placeName({ path: 'checkout.ts' })).toBe('checkout.ts')
    expect(placeWhere({ repo: 'api', path: 'orders/orders.go', line: 42 })).toBe('api:orders/orders.go:42')
  })

  it('a reference in the prose says "code", and its file only in Details by area', () => {
    const p = { path: 'web/src/checkout.ts', line: 12, open: () => {} }
    const prose = renderToStaticMarkup(createElement(CodeMention, { p, named: false }))
    expect(prose).toMatch(/<span class="truncate">code<\/span>/)
    expect(prose).not.toContain('checkout.ts:12<')
    expect(renderToStaticMarkup(createElement(CodeMention, { p, named: true }))).toContain('>checkout.ts:12</span>')
  })
})

const RENDERER = join(__dirname, '../../src/renderer/src')
const SHARED = join(RENDERER, 'components/CodePlaces.tsx')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []))
const views = files(RENDERER).filter((f) => f !== SHARED).map((f) => [relative(RENDERER, f), readFileSync(f, 'utf8')] as const)
const drawing = (re: RegExp) => views.filter(([, text]) => re.test(text)).map(([f]) => f)

describe('every place in the code', () => {
  it('is drawn by the shared component, and by no view of its own', () => {
    // The `</>` mark is the place's chip and its control: drawn there only.
    expect(drawing(/\bCodeXml\b/)).toEqual([])
    // The chips views drew for themselves are gone.
    expect(drawing(/\b(RefChip|FileChip|ChoiceRef)\b/)).toEqual([])
    // No view names a file at its line itself (`orders.go:42`): placeName does, for the chip, the code sheet and labels.
    expect(drawing(/split\('\/'\)\.(?:pop\(\)|at\(-1\))[^;\n]*\bline\b/)).toEqual([])
  })
})
