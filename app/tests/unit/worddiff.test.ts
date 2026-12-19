// Before and after boxes (shared/worddiff.ts): what differs marked to the word, a line's end comment on its own line.
import { describe, expect, it } from 'vitest'
import { beforeAfter, splitComment, wordDiff } from '../../src/shared/worddiff'

const marked = (segs: { text: string; on: boolean }[]) => segs.filter((s) => s.on).map((s) => s.text)

describe('a change at the end of a long line', () => {
  const before = 'shop orders export --since 2026-01-01 --format csv --to s3://example-bucket/exports/orders --notify tester@example.com'
  const after = `${before} --reason "<reason>"`

  it('marks only the words that differ', () => {
    const d = beforeAfter(before, after)
    expect(d.before).toHaveLength(1)
    expect(d.after).toHaveLength(1)
    expect(marked(d.before[0].code)).toEqual([])
    expect(marked(d.after[0].code)).toEqual(['--reason "<reason>"'])
    expect(d.after[0].changed).toBe(true)
    expect(d.after[0].code.map((s) => s.text).join('')).toBe(after)
  })

  it('marks a word changed in the middle on both sides', () => {
    const w = wordDiff('shop orders list --limit 10 --sort newest', 'shop orders list --limit 50 --sort newest')
    expect(marked(w.a)).toEqual(['10'])
    expect(marked(w.b)).toEqual(['50'])
  })

  it('keeps equal lines unmarked, and a line with no partner marked whole', () => {
    const d = beforeAfter('GET /orders\nAccept: json', 'GET /orders\nAccept: json\nX-Shop: acme')
    expect(d.before.map((l) => l.changed)).toEqual([false, false])
    expect(d.after.map((l) => [l.changed, l.whole])).toEqual([[false, false], [false, false], [true, true]])
  })
})

describe("a condition written as a comment at a line's end", () => {
  it('is a line of its own, compared on its own', () => {
    expect(splitComment('shop orders export --force  # only when the export is over 10,000 orders')).toEqual({
      code: 'shop orders export --force', comment: '# only when the export is over 10,000 orders'
    })
    expect(splitComment('"limit": 50, // admins only')).toEqual({ code: '"limit": 50,', comment: '// admins only' })
    const d = beforeAfter('shop orders export  # always', 'shop orders export  # only with --force')
    expect(d.after[0].comment?.map((s) => s.text).join('')).toBe('# only with --force')
    expect(marked(d.after[0].comment!)).toEqual(['only with --force'])
    expect(marked(d.after[0].code)).toEqual([])
  })

  it('is never a URL, a fragment, a number in a string or a comment marker alone', () => {
    for (const line of ['GET https://example.com/orders#top', 'curl http://example.com//orders', 'echo "issue # 42 is open"', "say 'a // b'", 'shop orders #42', '# a comment line']) {
      expect(splitComment(line).comment).toBeNull()
    }
  })
})
