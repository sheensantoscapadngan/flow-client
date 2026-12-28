// A busy button shows one loader (ui/button.tsx): its spinner takes the place of its icon. The guard for the principle
// behind it, by reading the code: the button draws the spinner, so nothing that uses `loading` adds one of its own.
// tests/e2e/row-pane.spec.mts counts them on the screen as a replay starts.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Play } from 'lucide-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button } from '../../src/renderer/src/ui/button'

const root = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))

/** Each `<Button … loading=…>…</Button>` in a file, whole. */
const busyButtons = (source: string) => source.match(/<Button\b(?:(?!<Button\b|<\/Button>)[\s\S])*?\bloading=(?:(?!<\/Button>)[\s\S])*<\/Button>/g) ?? []

describe('a busy button', () => {
  it('draws one spinner, and hides the icon it stands in for', () => {
    const render = (loading: boolean) => renderToStaticMarkup(createElement(Button, { loading }, createElement(Play), 'Start it'))
    expect(render(true).match(/animate-spin/g)).toHaveLength(1)
    expect(render(true)).toContain('~svg]:hidden')
    expect(render(false)).not.toContain('animate-spin')
    expect(render(false)).not.toContain('~svg]:hidden')
  })

  it('is never given a second spinner by the place that uses it', () => {
    const found = files.flatMap((f) => busyButtons(readFileSync(join(root, f), 'utf8')).map((b) => ({ f, b })))
    expect(found.length).toBeGreaterThan(40)
    expect(found.filter(({ b }) => /<Loader\w*\b|animate-spin/.test(b)).map(({ f, b }) => `${f}: ${b.slice(0, 120)}`)).toEqual([])
  })
})
