import { describe, expect, it } from 'vitest'
import { alsoShownBy, failWords, findingFor, shownByName } from '@shared/proofrow'
import { saysCodeCheck } from '@shared/showit'
import type { RecEvidence } from '@shared/record'
import type { Finding } from '@shared/types'

const ev = (id: string, kind: RecEvidence['kind'], more: Partial<RecEvidence> = {}): RecEvidence => ({
  id, kind, title: id, proves: [], result: 'holds', observed: '', media: [], at: null, fresh: true,
  scenario: kind === 'scenario' ? id.replace('test:', '') : null, url: null, card: null, ...more
})

describe('also shown by', () => {
  // The proof card: three tests shown in full under A2, A2 and A5, and named again on nearly every row.
  const v1 = ev('test:T1', 'scenario', { title: 'Empty name, v1' })
  const v2 = ev('test:T2', 'scenario', { title: 'Empty name, v2' })
  const bad = ev('test:T5', 'scenario', { title: 'Disallowed character' })
  const own = ev('test:T3', 'scenario', { title: 'Spaces only' })
  const codex = ev('codex:rules', 'codex')
  const contract = ev('contract:C1', 'contract')
  const home = new Map([['test:T1', 'A2'], ['test:T2', 'A2'], ['test:T5', 'A5'], ['test:T3', 'A3'], ['codex:rules', 'A1'], ['contract:C1', 'A1']])

  it('names, on one line, each test shown in full under another row, in the row’s order and once', () => {
    expect(alsoShownBy([own, v1, codex, v2, contract, bad, v1], home, 'A3').map(shownByName)).toEqual(['Empty name, v1', 'Empty name, v2', 'Disallowed character'])
  })

  it('never names the row’s own proof, nor what cannot be watched', () => {
    expect(alsoShownBy([v1, v2, codex, contract], home, 'A2')).toEqual([])
    expect(alsoShownBy([codex, contract], home, 'A3')).toEqual([])
  })

  it('names what you saw as such', () => {
    const saw = ev('obs:1', 'observation', { title: 'The page said so' })
    expect(alsoShownBy([saw], new Map([['obs:1', 'A1']]), 'A2').map(shownByName)).toEqual(['What you saw'])
  })
})

describe('checked against the code', () => {
  const codex = ev('codex:rules', 'codex')
  const video = ev('test:T1', 'scenario', { media: [{ kind: 'video', path: 'test-videos/T1.webm' }] })

  it('is said only where it is the only proof, and the chip does not already say it', () => {
    // Beside a test with a video it is noise; beside a failing test too.
    expect(saysCodeCheck('proven', [codex, video])).toBe(false)
    expect(saysCodeCheck('fails', [codex, ev('test:T4', 'scenario', { result: 'fails' })])).toBe(false)
    // All there is: the chip says "Found in the code".
    expect(saysCodeCheck('unproven', [codex])).toBe(false)
    // The test went out of date: the code check is what is left.
    expect(saysCodeCheck('stale', [codex, { ...video, fresh: false }])).toBe(true)
  })

  it('always says a check of the code that found it fails, or could not confirm it', () => {
    expect(saysCodeCheck('fails', [{ ...codex, result: 'fails' }, video])).toBe(true)
    expect(saysCodeCheck('unproven', [{ ...codex, result: 'unsure' }])).toBe(true)
  })
})

describe('why a test failed', () => {
  // The sandbox's "Search your notes": a search for "list" with 3 matches showed nothing.
  const raw = '200 with no results and no navigation; db.searchNotes at offset 0 returns the 3 notes'

  it('leads with the engine’s plain words, the raw lines under Details', () => {
    const w = failWords(ev('test:T2', 'scenario', {
      result: 'fails', observed: raw, expected: 'searching "list" shows your 3 matching notes',
      sawPlain: 'The page showed no results and no Older or Newer links.', why: 'Page 1 skips the first ten matches, so a search with 3 matches shows nothing.'
    }))
    expect(w).toEqual({
      expected: 'Searching "list" shows your 3 matching notes',
      happened: 'The page showed no results and no Older or Newer links',
      why: 'Page 1 skips the first ten matches, so a search with 3 matches shows nothing',
      raw: `Saw: ${raw}`
    })
  })

  it('keeps status lines and function names out of the words, falling back on the test’s checks', () => {
    const w = failWords(ev('test:T2', 'scenario', { result: 'fails', observed: raw, expected: '200 with the 3 notes' }), [
      { what: 'the 3 matching notes show', result: 'fail', actual: 'no notes show' },
      { what: 'the heading shows the words', result: 'pass' }
    ])
    expect(w.expected).toBe('The 3 matching notes show')
    expect(w.happened).toBe('No notes show')
    expect(w.why).toBeNull()
    expect(w.raw).toBe(`Expected: 200 with the 3 notes\nSaw: ${raw}`)
  })

  it('says it did not do what was expected when nothing reads as words', () => {
    const w = failWords(ev('test:T4', 'scenario', { result: 'fails', observed: '<h1>Results for "<img src=x>"</h1> is sent raw', expected: 'the term is shown as text' }))
    expect(w.expected).toBe('The term is shown as text')
    expect(w.happened).toBe('It didn’t do that')
    expect(w.raw).toContain('<h1>')
  })

  const f = (key: string, more: Partial<Finding>): Finding => ({ key, id: key, severity: 'high', title: key, ...more })

  it('names the finding the review found where the test points, never the test’s own failure', () => {
    const own = f('TEST-1', { review: 'test', title: 'T2 search fails end to end', file: 'app/notes.js', line: 40 })
    const cause = f('BUG-1', { review: 'correctness', title: 'Search skips the first ten matches', file: 'app/notes.js', line: 52 })
    const far = f('BUG-2', { review: 'correctness', title: 'Something else', file: 'app/notes.js', line: 300 })
    expect(findingFor([own, far, cause], { file: 'app/notes.js', line: 45 })?.title).toBe('Search skips the first ten matches')
    expect(findingFor([own, far], { file: 'app/notes.js', line: 45 })).toBeNull()
    expect(findingFor([own, cause], null)).toBeNull()
  })
})
