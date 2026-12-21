import { describe, expect, it } from 'vitest'
import { authorWords, descriptionGist, finishedDetail, readAuthorOpen, reviewersLine, storeAuthorOpen, toPrDetails } from '../../src/shared/github'

describe('a finished card in words', () => {
  const pr = (extra: object) => toPrDetails({ url: 'https://github.com/acme/app/pull/42', number: 42, state: 'open', ...extra })
  it('says what became of the PR', () => {
    expect(finishedDetail(pr({ state: 'merged' }))).toBe('Finished · PR #42 merged')
    expect(finishedDetail(pr({ review_decision: 'APPROVED' }))).toBe('Finished · PR #42 approved')
    expect(finishedDetail(pr({}))).toBe('Finished · PR #42 open')
    expect(finishedDetail(null)).toBe('Finished')
  })
})

describe("a task's PR as status has it", () => {
  it('reads what GitHub says from `details`, beside flow\'s own fields', () => {
    const d = toPrDetails({ url: 'https://github.com/acme/core/pull/12', number: 12, state: 'open', source: 'flow',
      details: { body: '## Context\nWhy.', review_decision: 'approved', checks: { state: 'passing', total: 2, passing: 2 }, additions: 12 } })
    expect([d?.number, d?.body, d?.reviewDecision, d?.checks?.state, d?.additions]).toEqual([12, '## Context\nWhy.', 'approved', 'passing', 12])
  })
})

describe('who reviewed, in words beside their faces (QA fresh P5)', () => {
  const r = (login: string, state: string | null, name: string | null = null) => ({ login, name, avatar: null, bot: false, team: false, state })
  it('groups the reviewers by what each did', () => {
    expect(reviewersLine([r('priya', 'approved'), r('sam', 'commented')])).toBe('Priya approved, Sam commented')
    expect(reviewersLine([r('devon', 'pending', 'Devon Park')])).toBe('Devon is reviewing')
    expect(reviewersLine([r('a', 'requested'), r('b', null)])).toBe('A and B are reviewing')
    expect(reviewersLine([r('a', 'changes_requested'), r('b', 'changes_requested'), r('c', 'changes_requested')])).toBe('A, B and 1 more asked for changes')
  })
})

describe('"The author says": collapsed by default, a few lines of its words, the choice kept', () => {
  const body = '## Summary\nAdds **scheduled** rotation.\n\n- Admins set an interval.\n\n## Testing\nRan `npm test`.'
  it('collapsed, shows the first words without the Markdown; open, all of it with a way to fold it back', () => {
    expect(authorWords(body, false)).toEqual({ kind: 'preview', gist: 'Adds scheduled rotation. Admins set an interval. Ran npm test.' })
    expect(authorWords(body, true)).toEqual({ kind: 'full', folds: true })
  })
  it('says the author left it empty, open or not', () => {
    expect(authorWords('', false)).toEqual({ kind: 'none' })
    expect(authorWords('  \n', true)).toEqual({ kind: 'none' })
  })
  it('shows a description with no words to preview as it is, with nothing to fold', () => {
    expect(authorWords('![screen](https://example.com/a.png)', false)).toEqual({ kind: 'full', folds: false })
    expect(authorWords('![screen](https://example.com/a.png)', true)).toEqual({ kind: 'full', folds: false })
  })
  it('is collapsed until the person opens it once, and reads back what it stored', () => {
    expect(readAuthorOpen(null)).toBe(false)
    expect(readAuthorOpen(undefined)).toBe(false)
    expect(readAuthorOpen('anything else')).toBe(false)
    expect(readAuthorOpen(storeAuthorOpen(true))).toBe(true)
    expect(readAuthorOpen(storeAuthorOpen(false))).toBe(false)
  })
})

describe('"The author says" collapsed: the description without its Markdown', () => {
  it('keeps the words, drops headings, marks, comments, images and code blocks, and keeps a link\'s text and a code span\'s words', () => {
    const body = [
      '## Summary',
      '<!-- say what it does -->',
      'Adds **scheduled** rotation for [Postgres](https://example.com/pg) credentials.',
      '',
      '- Admins set an _interval_ per secret.',
      '- [x] The old password works until the new one is confirmed',
      '> Closes ABC-123.',
      '```sh',
      'npm test',
      '```',
      '![screen](https://example.com/a.png)',
      '---',
      '## Testing',
      'Ran `npm test`.'
    ].join('\n')
    expect(descriptionGist(body)).toBe('Adds scheduled rotation for Postgres credentials. Admins set an interval per secret. The old password works until the new one is confirmed. Closes ABC-123. Ran npm test.')
  })
  it('is empty for a template left unfilled', () => {
    expect(descriptionGist('## Summary\n\n<!-- what and why -->\n\n## Testing\n')).toBe('')
  })
})
