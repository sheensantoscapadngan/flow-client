// The README and the docs beside it say only what is there: every link to a file, a picture or a heading in this
// repository resolves, and every button, tab and column that the README and How Flow works name (in bold, which they use
// for nothing else) has that exact label in the app today. A renamed button or a moved page fails here, not in front of
// a new reader. They are about the app, the one way people use Flow: no command of the engine under it is in them. And
// they are about the reader and their own software: the example the pictures show is never told as a story around them.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..', '..', '..')
const docs = ['README.md', 'shared/REFERENCE.md', 'shared/STACK.md', 'browser/README.md', 'app/README.md', 'app/docs/reviews.md',
  ...readdirSync(join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`)]
/** What someone who uses Flow reads. */
const people = ['README.md', 'docs/how-it-works.md']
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

/** Labels of macOS itself, named where the docs say how to tell which Mac you have and what to turn on: not the app's. */
const MACOS = ['About This Mac', 'Chip', 'Processor', 'Accessibility', 'Screen Recording', 'Screen & System Audio Recording']

describe('the README and the docs beside it', () => {
  it.each(docs)('%s: every link inside the repository resolves', (file) => {
    expect(broken(file)).toEqual([])
  })

  it('every label they name is in the app', () => {
    const labels = [...new Set([...prose(people.map(read).join('\n')).matchAll(/\*\*([^*[\]]+)\*\*/g)].map((m) => m[1].replace(/\s+/g, ' ')))]
    expect(labels.length).toBeGreaterThan(15)
    expect(labels.filter((l) => !inApp(l) && !MACOS.includes(l))).toEqual([])
  })

  it('neither tells people to run a command', () => {
    for (const file of people) expect(read(file)).not.toMatch(/`flow |```/)
  })

  it.each(people)('%s: the example stays in the pictures', (file) => {
    const told = read(file).replace(/<img[^>]*>/g, '')
    expect(told.match(/\b(Kim|Sam|Acme|members?|admins?|reports?|orders?|shops?|Monday)\b/gi) ?? []).toEqual([])
  })

  it.each(people)('%s: every picture of the app has a dark one, and words for who cannot see it', (file) => {
    const pictures = [...read(file).matchAll(/<picture>[\s\S]*?<\/picture>/g)].map((m) => m[0])
    expect(pictures.length).toBeGreaterThan(5)
    for (const p of pictures) {
      const [, light, kind] = /src="((?:\.\.\/)?app\/docs\/ux\/readme-\w+)-light\.(png|webp)"/.exec(p) ?? []
      expect(p).toContain(`<source media="(prefers-color-scheme: dark)" srcset="${light}-dark.${kind}">`)
      expect(/alt="([^"]*)"/.exec(p)?.[1].length).toBeGreaterThan(60)
    }
  })
})
