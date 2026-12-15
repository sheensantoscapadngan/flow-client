import { describe, expect, it } from 'vitest'
import { answerMessage, cardTitle, codeSpans, displayText, displayTitle, engineWords, noTicks, plainReason, plainText, sentenceCase } from '../../src/shared/display'

describe('display text without engine IDs', () => {
  it('finds every kind of engine ID, and nothing in plain words', () => {
    expect(engineWords('BUG-1 and CDX-1@8bcf29, Q1: x, T3, plan:Q2, d7c13f8').map((w) => w.name)).toEqual(
      ['finding key', 'finding key', 'question ID', 'scenario ID', 'plan: prefix', 'commit hash'])
    expect(engineWords('An admin exports 2,400 members in 4.2 s; HTTP-only cookies; a deadbeef value; UTF-8; Closes ENG-131')).toEqual([])
  })

  it('takes the IDs out and mends the sentence', () => {
    expect(displayText('problem for BUG-1.')).toBe('problem.')
    expect(displayText('No limit on the new route (LNA-2)')).toBe('No limit on the new route')
    expect(displayText('Q1: round half up')).toBe('round half up')
    expect(displayText('T1 An admin exports the list')).toBe('An admin exports the list')
    expect(displayText('Off by one (BUG-1, CDX-1) in average()')).toBe('Off by one in average()')
    // A bracket left with only the words that joined its IDs goes whole (proof run F23).
    expect(displayText('Exports are capped (T2 to T6).')).toBe('Exports are capped.')
    expect(displayText('The link expires after a day (see BUG-2).')).toBe('The link expires after a day.')
    expect(displayText('Covered twice (BUG-1, CDX-1 and T3), then shipped')).toBe('Covered twice, then shipped')
    expect(displayText('Kept (See T2 or T4; also Q1)')).toBe('Kept')
    // Words of its own keep the bracket; a word that only starts like a joining one is not one.
    expect(displayText('Capped (seen in T2)')).toBe('Capped (seen)')
    expect(displayText('Capped (tolerance T2)')).toBe('Capped (tolerance)')
    expect(displayText('Fixes you decided: BUG-1@8bcf29, CDX-2')).toBe('Fixes you decided')
    expect(displayText('1 new commit since d7c13f8')).toBe('1 new commit since')
    expect(displayText('Keep `BUG-1` in code spans')).toBe('Keep `BUG-1` in code spans')
    expect(displayText('Closes ENG-131.')).toBe('Closes ENG-131.')
    expect(displayText('it returns 0 now, `calc.js:2`.')).toBe('it returns 0 now, `calc.js:2`.')
    expect(displayText('A problem for BUG-1, in `CDX-2`: kept')).toBe('A problem, in `CDX-2`: kept')
    expect(displayText('**T1:** An admin exports the list')).toBe('An admin exports the list')
    expect(displayText('A **bold** word stays')).toBe('A **bold** word stays')
    expect(displayText(null)).toBe('')
    // A label that starts the next sentence leaves no ".: behind (the proof card's plan answer).
    expect(displayText('Q1: yes, it says "Organization name is required". Q2: inline in each page.'))
      .toBe('yes, it says "Organization name is required". inline in each page.')
    expect(displayText('so a chained message never shows (Add Organization still says so, T7)')).toBe('so a chained message never shows (Add Organization still says so)')
  })

  it('puts a title in sentence case unless it starts with code', () => {
    expect(sentenceCase('off by one')).toBe('Off by one')
    expect(sentenceCase('average() is off by one')).toBe('average() is off by one')
    expect(sentenceCase('calc.js rounds early')).toBe('calc.js rounds early')
    expect(displayTitle('BUG-1: off by one')).toBe('Off by one')
  })

  it('reads a plan answer back without its ID', () => {
    expect(answerMessage('Q1: Round half up (for “How should totals round?”)')).toEqual({ question: 'How should totals round?', answer: 'Round half up' })
    expect(answerMessage('Q2: Keep it')).toEqual({ question: null, answer: 'Keep it' })
    expect(answerMessage('Why Q1?')).toBeNull()
  })
})

describe('cardTitle', () => {
  it('keeps a short title as it is', () => {
    expect(cardTitle('Export members as CSV')).toBe('Export members as CSV')
  })
  it('makes a request into a name: its first sentence, at most eight words', () => {
    expect(cardTitle('On a fresh instance, the admin sign-up’s second step ("Create your organization") shows an error when the name is empty. It should say what is wrong.'))
      .toBe('On a fresh instance, the admin sign-up’s second…')
    expect(cardTitle('Say the organization name is required at sign-up.\n\nNotes: the form already validates the email.'))
      .toBe('Say the organization name is required at sign-up')
  })
  it('drops the backticks of a code span: a title shows no code', () => {
    expect(cardTitle('Strip `Proxy-Authorization` on cross-origin redirects')).toBe('Strip Proxy-Authorization on cross-origin redirects')
  })
})

describe('code spans where code cannot show', () => {
  it('a title or chip keeps the words, without backticks or engine IDs', () => {
    expect(plainText('Test of ‘`GenericResourceNameSchema` is unchanged’ (T3)')).toBe('Test of ‘GenericResourceNameSchema is unchanged’')
    expect(noTicks('Strip `Proxy-Authorization` for T2')).toBe('Strip Proxy-Authorization for T2')
  })
  it('a row gets the code apart, to show as code', () => {
    expect(codeSpans('In v1 (`/admin/signup`) and v2 (T2)')).toEqual([{ text: 'In v1 (', code: false }, { text: '/admin/signup', code: true }, { text: ') and v2', code: false }])
    expect(codeSpans('')).toEqual([])
  })
})

describe('a plain reason', () => {
  it('keeps the first plain sentence of a note, without code, file paths or the machinery under the app', () => {
    // The card the user met (2026-12-14).
    expect(plainReason('Signed-out v2 routes are v1-only for everyone (LEGACY_ONLY_ROUTES in web/src/routes/legacy.ts), and preview mode returns before the API call… the slot\'s Vite dev server was cold-compiling the v2 graph (nginx 504s).'))
      .toBe('Signed-out v2 routes are v1-only for everyone, and preview mode returns before the API call.')
    // A sentence with machinery in it keeps its plain clause.
    expect(plainReason('the page needs a signed-in owner, and the dev server timed out (504s) on the first load'))
      .toBe('The page needs a signed-in owner.')
    // Leading sentences that are all machinery are passed over.
    expect(plainReason('nginx answered 504s while Vite compiled. The export email only goes to a real inbox.')).toBe('The export email only goes to a real inbox.')
    // Code in every form goes: a path, a file, a constant, camelCase, snake_case, a call, a code span, a request.
    for (const code of ['src/app/page.tsx', 'legacy.ts', 'LEGACY_ONLY_ROUTES', 'isPreviewMode', 'preview_mode', 'render()', '`useFlag`', 'POST /api/signup'])
      expect(plainReason(`It stops at ${code} before saving anything.`), code).toBeNull()
  })

  it("says nothing rather than only that Flow couldn't, or nothing plain", () => {
    expect(plainReason('Flow couldn\'t run the test “v2 signup”: the live page sends signed-out people to the v1 form.'))
      .toBe('The live page sends signed-out people to the v1 form.')
    expect(plainReason('Flow could not run it.')).toBeNull()
    expect(plainReason('ECONNREFUSED on port 5173')).toBeNull()
    expect(plainReason('')).toBeNull()
    expect(plainReason(null)).toBeNull()
    // Engine IDs go as everywhere else; words that only look technical stay.
    expect(plainReason('T3 needs 500 members in the organisation, which this data does not have.')).toBe('Needs 500 members in the organisation, which this data does not have.')
  })
})
