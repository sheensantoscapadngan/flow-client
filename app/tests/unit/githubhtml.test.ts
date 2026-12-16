import { describe, expect, it } from 'vitest'
import { githubMarkdown } from '../../src/shared/githubhtml'

describe('githubMarkdown', () => {
  it('drops bot markers and badges and keeps what they say', () => {
    const body = [
      '<!-- review_bot_summary:0 -->',
      '<!-- review_bot_run:1234 -->',
      '<a href=""><img alt="checks" src="https://bot.example.com/badges/Checks.svg?v=2" height="16"></a> Safety check',
      'This change looks safe to merge.',
      '<details><summary><strong>What was checked</strong></summary>',
      '',
      '- The removed option was only used by the settings page.',
      '</details>',
      '<sub>Reviews (3) · Last reviewed commit: <a href="https://github.com/o/r/commit/abc">"tidy: drop unused option"</a> · Reviewed by a bot</sub>',
      '<!-- review-bot:1234:summary:0 -->',
    ].join('\n')
    const md = githubMarkdown(body)
    expect(md).not.toMatch(/<|-->/)
    expect(md).toContain('Safety check')
    expect(md).toContain('**What was checked**')
    expect(md).toContain('- The removed option was only used by the settings page.')
    expect(md).toContain('["tidy: drop unused option"](https://github.com/o/r/commit/abc)')
  })

  it('turns headings with badge links into a heading of their text', () => {
    const md = githubMarkdown('<h2>Confidence Score: 5/5<a href="https://bot.example.com/x?a=1&amp;b=2"><picture><source media="(prefers-color-scheme: dark)" srcset="x.svg"><img alt="Retrigger" src="y.svg"></picture></a></h2>\n\n[Low impact] The change looks safe.')
    expect(md).toBe('## Confidence Score: 5/5\n\n[Low impact] The change looks safe.')
  })

  it('drops a comment that is only a marker', () => {
    expect(githubMarkdown('<!-- tracker-linkback --> <p><a href="https://tracker.example.com/i/ABC-123">ABC-123</a></p>')).toBe('[ABC-123](https://tracker.example.com/i/ABC-123)')
  })

  it('leaves code and plain text alone', () => {
    expect(githubMarkdown('Use `<details>` here: Array<string> & co')).toBe('Use `<details>` here: Array<string> & co')
    const fenced = '```html\n<!-- keep -->\n<b>x</b>\n```'
    expect(githubMarkdown(`<b>bold</b>\n\n${fenced}`)).toBe(`**bold**\n\n${fenced}`)
    expect(githubMarkdown('No HTML at all.')).toBe('No HTML at all.')
  })
})
