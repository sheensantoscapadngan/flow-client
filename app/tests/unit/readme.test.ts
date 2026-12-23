// The README and the docs beside it say only what is there: every link to a file, a picture or a heading in this
// repository resolves, and every button, tab and column the README names (in bold, which it uses for nothing else) has
// that exact label in the app today. A renamed button or a moved page fails here, not in front of a new reader.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..', '..', '..')
const docs = ['README.md', 'REFERENCE.md', 'STACK.md', 'browser/README.md', 'app/README.md',
  ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)]
const read = (file: string) => readFileSync(join(root, file), 'utf8')

/** A page without its code, where a # or a ( means something else. */
const prose = (text: string) => text.replace(/^\s*```[\s\S]*?^\s*```/gm, '').replace(/`[^`\n]*`/g, (m) => m.replace(/[[\]()<>]/g, ' '))

/** The anchors GitHub gives a page's headings. */
function anchors(file: string): Set<string> {
  const seen = new Map<string, number>()
  return new Set([...read(file).replace(/^\s*```[\s\S]*?^\s*```/gm, '').matchAll(/^#{1,6}\s+(.+)$/gm)].map(([, h]) => {
    const slug = h.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-')
    const n = seen.get(slug) ?? 0
    seen.set(slug, n + 1)
    return n ? `${slug}-${n}` : slug
  }))
}

function broken(file: string): string[] {
  const text = prose(read(file))
  const links = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/(?:src|srcset|href)="([^"]+)"/g)].map((m) => m[1])
  return links.filter((to) => !/^[a-z]+:/.test(to)).filter((to) => {
    const [path, hash] = to.split('#')
    const target = path ? relative(root, join(root, dirname(file), path)) : file
    return !existsSync(join(root, target)) || (hash !== undefined && !anchors(target).has(hash))
  })
}

/** What the app's own code says, without its comments. */
const app = ['src/renderer/src', 'src/shared'].flatMap((dir) =>
  (readdirSync(join(root, 'app', dir), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f))
    .map((f) => readFileSync(join(root, 'app', dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ''))).join('\n')
const inApp = (label: string) => new RegExp(`['"\`>}]\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*['"\`<{]`).test(app)

describe('the README and the docs beside it', () => {
  it.each(docs)('%s: every link inside the repository resolves', (file) => {
    expect(broken(file)).toEqual([])
  })

  it('every label the README names is in the app', () => {
    const labels = [...new Set([...prose(read('README.md')).matchAll(/\*\*([^*[\]]+)\*\*/g)].map((m) => m[1].replace(/\s+/g, ' ')))]
    expect(labels.length).toBeGreaterThan(15)
    expect(labels.filter((l) => !inApp(l))).toEqual([])
  })

  it('every picture of the README has a dark one, and words for who cannot see it', () => {
    const pictures = [...read('README.md').matchAll(/<picture>[\s\S]*?<\/picture>/g)].map((m) => m[0])
    expect(pictures.length).toBeGreaterThan(3)
    for (const p of pictures) {
      const [, name] = /src="app\/docs\/ux\/(readme-\w+)-light\.png"/.exec(p) ?? []
      expect(p).toContain(`<source media="(prefers-color-scheme: dark)" srcset="app/docs/ux/${name}-dark.png">`)
      expect(/alt="([^"]*)"/.exec(p)?.[1].length).toBeGreaterThan(60)
    }
  })
})
