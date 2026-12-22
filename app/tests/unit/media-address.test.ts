// A rerun writes its files again under the same names (test-shots/T1-1.png, test-videos/T1.mp4), so every file of a
// test the app shows is addressed with when the result that shows it was seen (shared/page.ts PageFrame `seen`, the
// result's own time; api.ts fileUrl): a new result is read again, never shown from what the window kept of the old one,
// whatever the file's kind and wherever it shows. Every address says its stamp, or why its file needs none
// (WRITTEN_ONCE, READ_EACH_TIME). Invented demo data only.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileUrl, mediaUrl } from '../../src/renderer/src/api'
import { rowMedia, toPage, type Page, type PageFrame } from '../../src/shared/page'
import { yourSteps } from '../../src/shared/step'
import { testsSeen } from '../../src/shared/tests'
import type { TaskStatus } from '../../src/shared/types'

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

})

describe('a test\'s files shown off the Behaviour page', () => {
  const status = (ranAt: string) => ({ test: { status: 'done', scenarios: [
    { id: 'T1', name: 'Exports orders', result: 'pass', ran_at: FIRST, screenshots: ['test-shots/T1-1-list.png'] },
    { id: 'T2', name: 'Refunds an order', result: 'needs-you', note: 'Sign in as a shop owner and refund /orders/42', ran_at: ranAt,
      screenshots: ['test-shots/T2-1-orders.png'], video: 'test-videos/T2.mp4' }] } }) as unknown as TaskStatus

  it('a step waiting on you, and the pictures the walkthrough\'s words name, carry when the result was seen', () => {
    const step = (s: TaskStatus) => yourSteps(s.test).find((x) => x.id === 'T2')!
    expect(step(status(RERUN)).seen).toBe(RERUN)
    expect(fileUrl('shop-export', step(status(RERUN)).video!, step(status(RERUN)).seen)).not.toBe(fileUrl('shop-export', step(status(FIRST)).video!, step(status(FIRST)).seen))
    expect(testsSeen(status(RERUN))).toBe(RERUN)
    expect(testsSeen(status(FIRST))).toBe(FIRST)
  })

  it('evidence another card shows has a new address once it is seen again, live or from the record\'s store', () => {
    const live = { task: 'shop-export', title: 'Export orders', pr: null, finished: false }
    const kept = { ...live, finished: true, repo: 'acme/shop', media: ['test-shots/T1-1-list.png'] }
    for (const card of [live, kept]) {
      const was = mediaUrl(card, 'test-shots/T1-1-list.png', FIRST)!
      const now = mediaUrl(card, 'test-shots/T1-1-list.png', RERUN)!
      expect(now).not.toBe(was)
      expect(now.replace(/[?&]seen=[^&]*/, '')).toBe(was.replace(/[?&]seen=[^&]*/, ''))
    }
  })
})

/** The arguments of a call, split at its own commas (not those inside brackets, strings or templates). */
function args(src: string, open: number): string[] {
  const out: string[] = []
  let depth = 0, quote = '', start = open + 1
  for (let i = open; i < src.length; i++) {
    const ch = src[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch
    else if ('([{'.includes(ch)) depth++
    else if (')]}'.includes(ch) && --depth === 0) return [...out, src.slice(start, i).trim()]
    else if (ch === ',' && depth === 1) out.push(src.slice(start, i).trim()), start = i + 1
  }
  return out
}

describe('every address of a task file in the app', () => {
  const root = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && f !== 'api.ts')
    .map((f) => ({ f, src: readFileSync(join(root, f), 'utf8') }))
    // Task files through the main process (api.ts); a chat's own files have their own address (shared/pane-tabs.ts).
    .filter(({ src }) => /import \{[^}]*\bfileUrl\b[^}]*\} from '(?:\.\.?\/)+api'/.test(src))
  const calls = files.flatMap(({ f, src }) => [...src.matchAll(/\bfileUrl\(/g)].map((m) => ({ at: f, args: args(src, m.index! + 'fileUrl'.length) })))

  it('says when its file was seen, or why it needs no stamp, and never leaves it out', () => {
    expect(calls.length).toBeGreaterThan(15)
    expect(calls.filter((c) => c.args.length !== 3 || /^(null|undefined|''|"")$/.test(c.args[2])).map((c) => `${c.at}: fileUrl(${c.args.join(', ')})`)).toEqual([])
  })
})
