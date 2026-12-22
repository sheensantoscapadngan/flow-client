// Every request that starts work on a card says what it starts in its own words, from the click until its command
// holds the card (shared/intent.ts asked, shared/progress.ts commandWords): the click's own, the place the card's owner
// keeps while it starts, and one saved behind other work. Never the generic "Working on it". A kind of request added
// without words fails here.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { asked, INTENT_KINDS, startsWork, withPending, withSaved, type IntentKind } from '@shared/intent'
import { commandWords } from '@shared/progress'
import { isReply } from '@shared/running'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'

const GENERIC = 'Working on it'
const fixture = (name: string): TaskStatus =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'status', `${name}.json`), 'utf8'))
const card = (): TaskStatus => ({ ...fixture('6-ready-to-test'), next: { action: 'finish', why: 'tested', state: 'ready' } })

// Each kind that starts work on the card (its running code), never Flow's reply in a conversation.
const STARTS = INTENT_KINDS.filter((k) => startsWork(k) && !isReply({ what: { code: startsWork(k)! } }))

const shapes = (kind: IntentKind): [string, TaskStatus][] => [
  ['clicked', withPending(card(), kind, 'c-1')],
  ['starting', { ...card(), entries: [{ id: 'r-c-1', what: { code: startsWork(kind)! }, kind, intent: 'c-1', reserve: true, by: 'you' }] }],
  ['saved', withSaved(card(), kind, 'c-1', { res: 'code', what: { code: 'running.run' } }, {})]
]

describe('a request that starts work', () => {
  it('is every kind Flow starts work for, the build and the review’s alike', () => {
    expect(STARTS).toEqual(expect.arrayContaining(['start.run', 'start.review', 'go_ahead', 'replay.start', 'check.edits', 'done.mark']))
  })

  it.each(STARTS)('%s says what it starts, never the generic line', (kind) => {
    for (const [shape, s] of shapes(kind)) {
      const going = asked(s)
      expect(going, `${kind} ${shape}`).toHaveLength(1)
      expect(commandWords(going[0].command), `${kind} ${shape}: ${going[0].command}`).not.toBe(GENERIC)
      expect(nextView(s).says, `${kind} ${shape}`).not.toContain(GENERIC)
    }
  })

  it('names the starts that read "Working on it" before', () => {
    const says = (kind: IntentKind) => nextView(withPending(card(), kind, 'c-1')).says
    expect(says('go_ahead')).toMatch(/^Setting up the test step\./)
    expect(says('replay.start')).toMatch(/^Replaying the test\./)
    expect(says('check.edits')).toMatch(/^Checking your edits\./)
    expect(says('chat.card_done')).toMatch(/^Checking your edits\./)
    expect(says('done.mark')).toMatch(/^Marking it done\./)
    expect(says('done.merge')).toMatch(/^Merging the pull request\./)
  })
})
