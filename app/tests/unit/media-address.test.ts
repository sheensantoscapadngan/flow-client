// A rerun writes its files again under the same names (test-shots/T1-1.png, test-videos/T1.mp4), so every file the
// Behaviour page shows is addressed with when the check that shows it was seen (shared/page.ts PageFrame `seen`, the
// result's own time; api.ts fileUrl): a new result is read again, never shown from what the window kept of the old one,
// whatever the file's kind. Invented demo data only.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileUrl } from '../../src/renderer/src/api'
import { rowMedia, toPage, type Page, type PageFrame } from '../../src/shared/page'

const FIRST = '2026-12-10T11:00:00'
const RERUN = '2026-12-10T12:30:00'

/** A page whose T1 check shows a file of every kind: a screenshot with its Before, a poster, a command's recording
 * with the base branch's beside it, and a video; T2's shows a screenshot. */
const raw = (t1At: string) => ({
  v: 1,
  observations: {
    'T1/c1': { scenario: 'T1', result: 'works', what: 'The export lists every order', at: t1At, video: 'test-videos/T1.mp4',
      frames: [
        { kind: 'shot', src: 'test-shots/T1-1-list.png', obs: 'T1/c1', base: { kind: 'shot', src: 'before-shots/B1-1-list.png', before: 'B1' } },
        { kind: 'poster', src: 'test-videos/T1.jpg', obs: 'T1/c1' },
        { kind: 'cast', src: 'test-casts/T1-export.cast', command: 'shop orders export', exit: 0, obs: 'T1/c1',
          base: { kind: 'cast', src: 'test-casts/T1-export.base.cast', exit: 0 } }
      ] },
    'T2/c1': { scenario: 'T2', result: 'works', what: 'An empty shop exports nothing', at: FIRST,
      frames: [{ kind: 'shot', src: 'test-shots/T2-1-empty.png', obs: 'T2/c1' }] }
  },
  working: [{ key: 'scenario:T1', title: 'Shoppers export their orders', obs: ['T1/c1', 'T2/c1'],
    frames: [{ kind: 'shot', src: 'test-shots/T1-1-list.png', obs: 'T1/c1' }, { kind: 'shot', src: 'test-shots/T2-1-empty.png', obs: 'T2/c1' }] }],
  action: { row: 'scenario:T1', frames: [{ kind: 'shot', src: 'test-shots/T1-1-list.png', obs: 'T1/c1' }], video: 'test-videos/T1.mp4' }
})

/** Every address the page gives a file, by where it is shown and the test it is of, as the page's components build them. */
function addresses(p: Page): Record<string, string> {
  const out: Record<string, string> = {}
  const frame = (where: string, f: PageFrame) => {
    const of = p.observations[f.obs]?.scenario
    for (const [part, x] of [['', f], ['before', f.base?.frame], ['cast', f.cast], ['cast-base', f.cast?.base]] as const) {
      if (x?.src) out[`${of} ${where} ${part} ${x.src}`] = fileUrl('shop-export', x.src, x.seen)
    }
  }
  for (const o of Object.values(p.observations)) {
    o.frames.forEach((f, i) => frame(`check ${o.id} #${i}`, f))
    if (o.video) out[`${o.scenario} check ${o.id} video`] = fileUrl('shop-export', o.video, o.at)
  }
  for (const row of [...p.working, ...p.broken]) {
    row.frames.forEach((f, i) => frame(`row ${row.key} #${i}`, f))
    for (const v of rowMedia(p, row).videos) out[`${v.scenario} row ${row.key} video`] = fileUrl('shop-export', v.src, v.seen)
  }
  p.action?.frames.forEach((f, i) => frame(`action #${i}`, f))
  return out
}

describe('the address of a file the page shows', () => {
  const was = addresses(toPage(raw(FIRST))!)
  const now = addresses(toPage(raw(RERUN))!)

  it('carries when its check was seen, on every kind of file', () => {
    expect(Object.keys(was)).toHaveLength(13)
    for (const [key, url] of Object.entries(was)) expect(url, key).toMatch(/\?seen=2026-12-10T11%3A00%3A00$/)
  })

  it('is new for every file of a rerun check, though the rerun wrote the same files, and the same for the rest', () => {
    expect(Object.keys(now)).toEqual(Object.keys(was))
    for (const key of Object.keys(was)) {
      expect(now[key].split('?')[0], key).toBe(was[key].split('?')[0])
      if (key.startsWith('T1 ')) expect(now[key], key).not.toBe(was[key])
      else expect(now[key], key).toBe(was[key])
    }
  })

  it('is built with its stamp wherever the Behaviour page shows a file', () => {
    const dir = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src', 'components', 'behaviour', 'page')
    const calls = readdirSync(dir).filter((f) => f.endsWith('.tsx'))
      .flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/fileUrl\(([^()]*(?:\([^()]*\))?[^()]*)\)/g)].map((m) => `${f}: ${m[1]}`))
    expect(calls.length).toBeGreaterThan(4)
    expect(calls.filter((c) => c.split(',').length < 3)).toEqual([])
  })
})
