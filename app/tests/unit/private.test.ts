// Private details kept out of what Flow posts (design.md section 54, shared/private.ts): what went up is what the card
// shows, with how many details Flow replaced - on a reply, on a round's reply, and on an open pull request.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { privateCount, privateNote } from '@shared/private'
import { toAddress } from '@shared/address'
import { reviewConversations } from '@shared/rounds'
import { reviewView } from '@shared/review'
import { nextView } from '@shared/stages'
import { apiError } from '@shared/errors'
import { engineWords } from '@shared/display'
import type { TaskStatus } from '@shared/types'
import { DemoRounds } from '../../src/main/fixtures-rounds'

const FIX = join(import.meta.dirname, '..', '..', 'fixtures')
const build = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))
const review = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'review', 'status', `${name}.json`), 'utf8'))

describe('private details replaced before a post', () => {
  it('says how many in one plain line, and nothing when none were', () => {
    expect(privateNote(1)).toBe('Flow replaced 1 private detail before posting.')
    expect(privateNote(3)).toBe('Flow replaced 3 private details before posting.')
    for (const none of [0, undefined, null, -1, Number.NaN]) expect(privateNote(none)).toBeNull()
    expect([privateCount(2), privateCount('2'), privateCount(undefined), privateCount(0)]).toEqual([2, 0, 0, 0])
  })

  it('a reply that went up keeps the text as posted and its count', () => {
    const view = toAddress({ pr: { number: 7, url: 'https://github.com/acme/shop/pull/7' }, threads: [], waiting: [], problems: [],
      answered: [{ key: 'a', text: 'Agreed with user@example.com.', url: null, private: 1 }, { key: 'b', text: 'Done.', url: null }] })
    expect(view.answered.map((a) => [a.text, a.private])).toEqual([['Agreed with user@example.com.', 1], ['Done.', 0]])
  })

  it("a round's reply says so under what you posted", () => {
    const s = new DemoRounds().over(review('8-followup'), true, 21)
    const points = s.followup!.points
    const first = points.find((p) => (p.replied ?? []).length) ?? points[0]
    const round = first.replied?.[0]?.round ?? first.history[0].round + 1
    first.replied = [{ round, text: 'Agreed with user@example.com.', url: null, resolved: false, private: 1 }]
    const turns = reviewConversations(reviewView(s)).flatMap((c) => c.turns)
    expect(turns.filter((t) => t.note).map((t) => [t.text, t.note])).toEqual([['Agreed with user@example.com.', 'Flow replaced 1 private detail before posting.']])
  })

  it('an open pull request says so on its card, and not once it is merged', () => {
    const open = { ...build('7-finished'), pr: { url: 'https://github.com/acme/shop/pull/42', title: 'Fix the average', private: 2 } } as TaskStatus
    expect(nextView(open).notes.map((n) => n.text)).toContain('Flow replaced 2 private details before posting.')
    expect(nextView({ ...open, pr: { ...open.pr!, private: 0 } }).notes.map((n) => n.text).join(' ')).not.toContain('private')
    expect(nextView({ ...open, pr: { ...open.pr!, state: 'merged' } }).notes.map((n) => n.text).join(' ')).not.toContain('private')
  })

  it('a check that could not run is said in plain words, and the skill is never named', () => {
    expect(apiError(409, JSON.stringify({ error: 'refused', reason: 'failed.private_check', fields: {} })))
      .toBe('The check for private details couldn’t run, so nothing was posted. Your draft is kept. Try again.')
    expect(engineWords('Running private-details on the draft').map((w) => w.match)).toContain('private-details')
  })
})
