// A start that waits for a machine's Flow to be updated (design.md section 13, "Every machine on this Mac's Flow"): a
// change queued for that machine, a review started there from the inbox or New review. Every place that says so says
// it in the one shared line (shared/waiting.ts), with Cancel beside it; no view words it itself, so they can't drift.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { QueuedCard } from '../../src/shared/machines'
import { queuedLine, queuedTileLine } from '../../src/shared/machines'
import { updateWaitLine, updateWaitThen } from '../../src/shared/waiting'

vi.mock('../../src/renderer/src/api', () => ({ flow: () => ({}), usePoll: () => [[], () => {}] }))
const { QueuedTile } = await import('../../src/renderer/src/components/Queue')

const SRC = join(import.meta.dirname, '../../src')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : /\.tsx?$/.test(f) ? [join(dir, f)] : []))
const sources = files(SRC).filter((f) => f !== join(SRC, 'shared/waiting.ts')).map((f) => [relative(SRC, f), readFileSync(f, 'utf8')] as const)
const read = (f: string) => readFileSync(join(SRC, f), 'utf8')
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

const UPDATING = 'build-box is updating its Flow to 0.5.8'

describe('a start that waits for its machine’s Flow update', () => {
  it('is said in one line, short on a tile and with what happens then where there is room', () => {
    expect(updateWaitLine('build-box')).toBe('Waiting for build-box to finish updating Flow.')
    expect(updateWaitThen('build-box')).toBe('Waiting for build-box to finish updating Flow. It starts there by itself then.')
    // A change queued for that machine, or for the only one placement could pick: on its page and on its tile.
    for (const reason of [UPDATING, 'No machine has room: build-box (updating its Flow to 0.5.8)']) {
      expect(queuedLine(reason)).toBe(updateWaitThen('build-box'))
      expect(queuedTileLine({ reason, position: 2 })).toBe(updateWaitLine('build-box'))
    }
  })

  it('guard: no view words it itself', () => {
    // The sentence's own words: the wait ("to finish updating Flow") and what follows it ("starts there by itself").
    expect(sources.filter(([, text]) => /finish(?:es)? updating|starts there by itself/i.test(text)).map(([f]) => f)).toEqual([])
  })

  it('guard: every place that says it reads the shared line', () => {
    const uses: [string, RegExp[]][] = [
      // The Build board's tile and New change's page, for a queued change.
      ['renderer/src/components/Queue.tsx', [/queuedTileLine\(c\)/]],
      ['renderer/src/components/NewCard.tsx', [/queuedLine\(queued\.reason/]],
      // The inbox's tile and preview, and New review, for a review's start.
      ['renderer/src/components/Inbox.tsx', [/updateWaitLine\(pr\.startWaits/, /updateWaitThen\(pr\.startWaits\)/]],
      ['renderer/src/components/NewReview.tsx', [/updateWaitThen\(l\.machine\)/]]
    ]
    for (const [f, res] of uses) for (const re of res) expect(read(f), `${f} reads ${re}`).toMatch(re)
  })

  it('the Build board’s tile says it, with Cancel beside it', () => {
    const c: QueuedCard = { id: 'Q1', state: 'queued', reason: UPDATING, repos: ['shop'], queued_at: null, machine: null, task: null, error: null,
      ticket: null, notes: 'Archive old orders', on: 'build-box', position: 1 }
    const html = renderToStaticMarkup(createElement(QueuedTile, { c, onChange: () => {} }))
    expect(words(html)).toContain(`${updateWaitLine('build-box')} Queued Cancel`)
    expect(html).toMatch(/<button[^>]*data-testid="queued-cancel"/)
  })
})
