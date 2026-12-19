import { describe, expect, it } from 'vitest'
import { costWords, timeWords, toCardUsage, tokenWords, usageLines, usageWords, weekWords } from '@shared/usage'
import { demoUsage } from '../../src/main/fixtures-usage'

// The engine's answer (lib/flowusage.py card_view) for a card that was built, tested and reviewed.
const answer = {
  roles: [
    { id: 'build', label: 'Building', tokens: 2_350_000, cost: 6.12, unpriced: false, runs: 9, seconds: 2460 },
    { id: 'testing', label: 'Testing', tokens: 1_210_000, cost: 3.4, unpriced: false, runs: 3, seconds: 1140 },
    { id: 'code_review', label: 'Code review', tokens: 1_480_000, cost: 1.96, unpriced: true, runs: 11, seconds: 1320 }
  ],
  total: { tokens: 5_040_000, cost: 11.48, unpriced: true, runs: 23, seconds: 4920 }
}

describe('what a card used, in plain words (design.md section 33)', () => {
  it('rounds tokens the way a person reads them', () => {
    expect([0, 1, 820, 1000, 4500, 9960, 45_210, 999_499, 999_999, 1_234_567, 12_345_678].map(tokenWords)).toEqual([
      '0 tokens', '1 token', '820 tokens', '1K tokens', '4.5K tokens', '10K tokens', '45K tokens', '999K tokens',
      '1M tokens', '1.2M tokens', '12M tokens'])
  })
  it('says a cost as about, at least when some runs had none, and nothing when none had one', () => {
    expect(costWords(3.4)).toBe('about $3.40')
    expect(costWords(3.4, true)).toBe('at least $3.40')
    expect(costWords(150.2)).toBe('about $150')
    expect(costWords(0.001)).toBe('under $0.01')
    expect(costWords(0.001, true)).toBeNull()
    expect(costWords(null)).toBeNull()
    expect(usageWords({ tokens: 1_210_000, cost: 3.4, unpriced: false })).toBe('1.2M tokens, about $3.40')
    expect(usageWords({ tokens: 70_000, cost: null, unpriced: true })).toBe('70K tokens')
  })
  it('says how long the work ran, roughly', () => {
    expect([0, 40, 61, 1140, 3600, 3930, 7300].map(timeWords)).toEqual([
      '0 seconds', '40 seconds', '1 minute', '19 minutes', '1 hour', '1 hour 6 minutes', '2 hours 2 minutes'])
  })
  it('lists each kind of work, then the whole, and says why a cost can be short', () => {
    const { rows, total, note } = usageLines(toCardUsage(answer))
    expect(rows.map((r) => `${r.label}: ${r.words}`)).toEqual([
      'Building: 2.4M tokens, about $6.12', 'Testing: 1.2M tokens, about $3.40', 'Code review: 1.5M tokens, at least $1.96'])
    expect(rows[1].time).toBe('19 minutes of work')
    expect(total).toMatchObject({ label: 'In all', words: '5M tokens, at least $11.48' })
    expect(note).toMatch(/Some tools don’t say what a run cost/)
    // Nothing raw: no stage ids, no paths, no tool names.
    expect(JSON.stringify({ rows, total, note })).not.toMatch(/review-|replay-setup|usage\.jsonl|\/|Codex|Claude|Gemini/)
  })
  it('one kind of work needs no total; a card with nothing counted shows nothing', () => {
    expect(usageLines(toCardUsage({ roles: [answer.roles[1]], total: answer.roles[1] })).total).toBeNull()
    expect(usageLines(toCardUsage({ roles: [], total: {} }))).toEqual({ rows: [], total: null, note: null })
    expect(usageLines(null).rows).toEqual([])
  })
  it('reads a malformed answer as nothing rather than failing', () => {
    expect(toCardUsage(null)).toEqual({ roles: [], total: { tokens: 0, cost: null, unpriced: false, runs: 0, seconds: 0 } })
    const odd = toCardUsage({ roles: [{ id: 'testing', label: 'Testing', tokens: 'many', cost: -1 }, 'x', { id: 3 }], total: [] })
    expect(odd.roles).toEqual([{ id: 'testing', label: 'Testing', tokens: 0, cost: null, unpriced: false, runs: 0, seconds: 0 }])
    expect(usageLines(odd).rows).toEqual([])
  })
  it("the Models page's week line", () => {
    expect(weekWords({ tokens: 4_100_000, cost: 11.2, unpriced: false, runs: 12, seconds: 4300 })).toBe('Last 7 days: 4.1M tokens, about $11.20')
    expect(weekWords(null)).toBeNull()
    expect(weekWords({ tokens: 0, cost: null, unpriced: false, runs: 0, seconds: 0 })).toBeNull()
  })
  it("the demo's cards grow what they used with how far they got", () => {
    expect(demoUsage('build', 0).roles.map((r) => r.id)).toEqual(['default', 'build', 'plan_review'])
    const finished = demoUsage('build', 6)
    expect(finished.roles.map((r) => r.id)).toEqual(['default', 'build', 'testing', 'plan_review', 'code_review', 'writeups'])
    expect(finished.total.tokens).toBe(finished.roles.reduce((n, r) => n + r.tokens, 0))
    expect(demoUsage('review', 0).roles.map((r) => r.id)).toEqual(['default', 'code_review', 'writeups'])
  })
})
