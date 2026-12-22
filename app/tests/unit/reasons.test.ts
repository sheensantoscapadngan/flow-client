// Words are the app's (shared/reasons.ts): every reason code the engine sends (lib/flowreasons.json) has the app's own
// sentence, filled from its fields; none leaks an engine name, a placeholder or a missing value; a code the app does
// not know says Flow couldn't do it; and a saved request's line says what it waits for and roughly how long.
import { describe, expect, it, vi } from 'vitest'
import REASONS from '../../../lib/flowreasons.json'
import { engineWords } from '../../src/shared/display'
import { entryLine, etaWords, KNOWN_REASONS, reasonLine, runningWhat, UNKNOWN_REASON, waitingLine, waitLine } from '../../src/shared/reasons'

const CODES = Object.keys(REASONS)
const RUNNING = CODES.filter((c) => c.startsWith('running.'))
const SAMPLE: Record<string, unknown> = { what: { code: 'running.review.test' }, eta_s: 360, step: 'fixes', scenario: 'Checkout keeps the cart', of: 4 }

const clean = (text: string) => {
  expect(text).not.toMatch(/\{|\}|undefined|null|NaN|\[object/)
  expect(engineWords(text)).toEqual([])
  expect(text.trim()).toBe(text)
  expect(text.length).toBeGreaterThan(3)
}

describe('words are the app’s', () => {
  it('has words for every code the engine sends, and for its own', () => {
    expect(CODES.filter((c) => !KNOWN_REASONS.includes(c))).toEqual([])
    expect(KNOWN_REASONS).toContain('failed.offline')
  })

  it('says every code in a plain sentence, with its fields and without them', () => {
    for (const code of CODES) {
      const fields = Object.fromEntries((REASONS as Record<string, { fields: string[] }>)[code].fields.map((f) => [f, SAMPLE[f]]))
      clean(reasonLine({ code, fields }))
      clean(reasonLine({ code }))
    }
  })

  it('names every running code as a noun and as its own line', () => {
    for (const code of RUNNING) {
      clean(runningWhat(code))
      clean(entryLine({ what: { code } }))
    }
    expect(entryLine({ what: { code: 'running.review.writeup' } })).toBe('Writing up the review')
  })

  it('says why a push was refused as the person can act on it, never git’s words', () => {
    const say = (fields: Record<string, unknown>) => reasonLine({ code: 'failed.push_refused', fields })
    expect(say({ why: 'signin', forge: 'github' })).toBe('GitHub refused the push: sign in to GitHub again for this repository’s organization, then try again.')
    expect(say({ why: 'signin' })).toBe('The git host refused the push: sign in to it again, then try again.')
    expect(say({ why: 'permission', forge: 'github' })).toContain('can’t push to this repository')
    expect(say({ why: 'rejected' })).toContain('turned the push down')
    for (const why of ['signin', 'permission', 'rejected', 'other', undefined]) for (const forge of ['github', undefined]) clean(say({ why, forge }))
  })

  it('says why a pull request’s review comments could not be read, never gh’s words', () => {
    const say = (why?: string) => reasonLine({ code: 'failed.threads_unread', fields: { why } })
    expect(say('signin')).toBe('GitHub wouldn’t show the review comments: sign in to GitHub again, then try again.')
    expect(say('limit')).toContain('limiting requests')
    expect(say('network')).toContain('couldn’t be reached')
    for (const why of ['signin', 'limit', 'network', 'other', undefined]) clean(say(why))
  })

  it('says a code it does not know as Flow couldn’t do it, never the code', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(reasonLine({ code: 'failed.something_new' })).toBe(UNKNOWN_REASON)
    expect(reasonLine(null)).toBe(UNKNOWN_REASON)
    warn.mockRestore()
  })

  it('says what work that has started waits its turn for, in one phrase that reads for every running code', () => {
    // The code held by an edit: what the person knows it as.
    for (const code of ['running.chat', 'running.discuss', 'running.run.fixes'])
      expect(waitingLine({ res: 'code', what: { code }, eta_s: 240 })).toBe('Waiting for edits to finish (about 4 min)')
    expect(waitingLine({ res: 'conversation:discuss', what: { code: 'running.discuss' } })).toBe('Waiting for Flow’s reply to finish')
    expect(waitingLine({ res: 'app', what: { code: 'running.review.test' }, eta_s: 20 })).toBe('Waiting for the review’s test pass to finish (under a minute)')
    expect(waitingLine({ res: 'post', what: { code: 'running.pr' } })).toBe('Waiting for the pull request to open')
    for (const code of KNOWN_REASONS.filter((c) => c.startsWith('running.')))
      // Never "Waiting for opening …": a name, then what it has to do.
      expect(waitingLine({ res: 'app', what: { code } }), code).toMatch(/^Waiting for (?!\w+ing )[^·.]+ to (be )?\w+/)
    expect(waitingLine(null)).toBe('Waiting for Flow’s work on this card to finish')
  })

  it('says what a saved request waits for, and roughly how long', () => {
    expect(waitLine({ res: 'app', what: { code: 'running.review.test' }, eta_s: 360 })).toContain('the review’s test pass')
    expect(waitLine({ res: 'app', what: { code: 'running.review.test' }, eta_s: 360 })).toMatch(/about 6 min/)
    for (const res of ['code', 'app', 'browser:whole', 'profile', 'conversation:plan', 'post', 'walkthrough', 'merge-check', 'nothing-known']) {
      clean(waitLine({ res, what: { code: 'running.test' }, eta_s: 90 }))
      clean(waitLine({ res }))
    }
    clean(waitLine(null))
    expect(etaWords(null)).toBe('')
  })
})
