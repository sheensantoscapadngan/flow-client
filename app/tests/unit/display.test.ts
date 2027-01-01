import { describe, expect, it } from 'vitest'
import { answerMessage, cardShown, cardTitle, codeSpans, displayText, displayTitle, engineWords, engineLine, isInternalName, nameIds, nameOf, noTicks, plainReason, plainText, sentenceCase, shownCard, withNames } from '../../src/shared/display'

describe('display text without engine IDs', () => {
  it('finds every kind of engine ID, and nothing in plain words', () => {
    expect(engineWords('BUG-1 and CDX-1@8bcf29, Q1: x, T3, plan:Q2, d7c13f8').map((w) => w.name)).toEqual(
      ['finding key', 'finding key', 'question ID', 'scenario ID', 'plan: prefix', 'commit hash'])
    expect(engineWords('An admin exports 2,400 members in 4.2 s; HTTP-only cookies; a deadbeef value; UTF-8; Closes ENG-131')).toEqual([])
  })

  it('finds every other internal name: item IDs, subjects, stage keys, Flow files, skills, models, commands, variables', () => {
    const names = (t: string) => engineWords(t).map((w) => `${w.name}: ${w.match}`)
    expect(names('RP1, DC1, AC1, F2, R1, B4, C2, P3 and Q4')).toEqual(
      ['item ID: RP1', 'item ID: DC1', 'item ID: AC1', 'item ID: F2', 'item ID: R1', 'item ID: B4', 'item ID: C2', 'item ID: P3', 'item ID: Q4'])
    expect(names('rec:1 note:1 review_fix_loop:F2 followup:T1')).toEqual(
      ['scenario ID: T1', 'decision subject: rec:1', 'decision subject: note:1', 'decision subject: review_fix_loop:F2', 'decision subject: followup:T1', 'stage key: review_fix_loop'])
    expect(names('plan_review ran; see findings.md and autofix/round-2/report.md')).toEqual(
      ['stage key: plan_review', "Flow's own file: findings.md", "Flow's own file: autofix/round-2/report.md"])
    expect(names('walkthrough-doc on claude-fable-5-2; run flow followup with FLOW_APP_DATA set')).toEqual(
      ['skill name: walkthrough-doc', 'model name: claude-fable-5-2', 'flow command: flow followup', 'environment variable: FLOW_APP_DATA'])
    // The second look on a decision (0.5.1) is a skill's name too; "a second look" in words is not.
    expect(names('second-look judged it')).toEqual(['skill name: second-look'])
    expect(engineWords('Worth a second look')).toEqual([])
    // Plain words, and real names that only look like an ID, stay.
    expect(engineWords('Uploads go to S3; the plan holds; Flow reviews it; the data flow is clear; review the findings; a 4K screen')).toEqual([])
  })

  it('takes a review comment\'s GitHub id out of a decision, as a discussion once wrote it', () => {
    expect(engineWords('Rename Export to Download. Answers review comment r1234567890.').map((w) => w.name)).toEqual(['review comment id'])
    expect(displayText('Rename Export to Download. Answers review comment r1234567890.')).toBe('Rename Export to Download.')
    expect(displayText('Keep the old name (comment r2233445566) for now')).toBe('Keep the old name for now')
    // A short version number is a name, not an id.
    expect(displayText('Use r2 of the API')).toBe('Use r2 of the API')
    expect(engineWords('Use r2 of the API')).toEqual([])
  })

  it('names a thing by its name, never its ID', () => {
    expect(nameOf('An admin exports the list', 'A test')).toBe('An admin exports the list')
    for (const id of ['T2', 'F2', 'RP1', 'plan:Q4', 'review_fix_loop:F2', 'rec:1', 'plan_review', 'plan.md', 'BUG-1@8bcf29', '', null, undefined])
      expect(nameOf(id, 'A test'), String(id)).toBe('A test')
    expect(nameOf('`average()` returns 0', 'A test')).toBe('`average()` returns 0')
    expect(nameOf('(T3, F2)', 'A test')).toBe('A test')
    expect(isInternalName('S3')).toBe(true)
    expect(isInternalName('Uploads go to S3')).toBe(false)
  })

  it("says the engine's terminal lines in the app's words", () => {
    expect(engineLine('plan.md is not complete yet: answer Q2 first')).toBe('The plan is not complete yet: answer first')
    expect(engineLine('the plan has open decisions: settle them (`flow plan`)')).toBe('The plan has open decisions: settle them')
    expect(engineLine('run `flow approve` first, then see finish-report.md')).toBe('Run approve first, then see the final check')
    expect(engineLine('no open decision `rec:1`; `average()` is unchanged')).toBe('No open decision; average() is unchanged')
  })

  it('takes subjects, two-letter IDs and labelled one-letter IDs out', () => {
    expect(displayText('Decided on plan-review:R1: keep it')).toBe('Decided: keep it')
    expect(displayText('Raised as raise:RP1 in the walkthrough')).toBe('Raised as in the walkthrough')
    expect(displayText('The export is capped (F2, R1).')).toBe('The export is capped.')
    expect(displayText('F2: The total is wrong')).toBe('The total is wrong')
    expect(displayText('T2 · waiting')).toBe('waiting')
    expect(displayText('DC1 settled how totals round')).toBe('settled how totals round')
    // A one-letter name that is not a label stays: a P1 incident, an S3 bucket.
    expect(displayText('A P1 incident on the S3 bucket (S3)')).toBe('A P1 incident on the S3 bucket (S3)')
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

// The last guard: an id the chat could not name reads as what it is, never as the id.
describe('ids a chat reply still names', () => {
  it('reads each as a plain noun by its kind', () => {
    expect(nameIds('| Saving a rule | drop | same finding as D12 |')).toBe('| Saving a rule | drop | same finding as an earlier point |')
    expect(nameIds('See BUG-1@ab12cd and CDX-3, then T4 and X2.')).toBe('See another finding and another finding, then a test and a test.')
    expect(nameIds('As decided in plan:Q2 and rec:4 (Q3), RK1 and raise:RP2 stay.')).toBe('As decided in a decision and a decision (a question), a risk and a point worth raising stay.')
    // What the e2e guard's demo reply says (engine-words.spec.mts): every id in it is one the guard catches, and none is left.
    const reply = '| The file skips members who left | same problem as D2 |\n| No header row | fixed by D1, checked by T1 |\n| The link | see BUG-1 and RK1 |\n\nI would keep plan:Q2; the answer to Q1: still holds.'
    expect(engineWords(reply).length).toBeGreaterThan(5)
    expect(engineWords(nameIds(reply))).toEqual([])
  })

  it('leaves prose full of numbers and ordinary words as written', () => {
    const prose = 'Paragraph 1 of answer 2. Step 3 of 4: 1, 2, 3 and 10 out of 100 orders; version 2.1 on 1 May; 1st, 2nd, #2, (1), 2x, 1-2, A to D, a T-shirt, Q and A, an MP3, UTF-8, ENG-131.'
    expect(nameIds(prose)).toBe(prose)
  })

  it('leaves code, code blocks and link targets alone', () => {
    expect(nameIds('`T4` and ```\nD2\n``` stay')).toBe('`T4` and ```\nD2\n``` stay')
    expect(nameIds('[the empty cart](#flow/decisions/D2 "x")')).toBe('[the empty cart](#flow/decisions/D2 "x")')
    expect(nameIds('[D2](#flow/decisions/D2)')).toBe('[an earlier point](#flow/decisions/D2)')
  })
})

// A sentence that names an id says the thing's name there (the person, 2027-01-01: "nobody knows about these codes").
// Taking the id out left "covers only an empty cart" and "and miss it"; a one-letter id (A6) stayed as it was.
describe('a card’s sentence names its ids in words', () => {
  const names = { A6: 'An empty cart shows a hint', A18: 'The total includes tax', T8: 'A coupon is applied once', T9: 'An expired coupon is refused',
    'PLAN-2': 'The refund is not covered', Q1: 'Which orders are exported', D2: 'The link lasts a day', 'BUG-1': 'An empty file has no header' }

  it('says what the thing is and its short name, where the id stood', () => {
    expect(displayText('A6 covers only a cart with nothing in it. A18 says the total includes tax.', names))
      .toBe('The behavior “An empty cart shows a hint” covers only a cart with nothing in it. The behavior “The total includes tax” says the total includes tax.')
    expect(displayText('The page shows this. T8 and T9 cover a coupon.', names))
      .toBe('The page shows this. The test “A coupon is applied once” and the test “An expired coupon is refused” cover a coupon.')
    expect(displayText('An order can ship with nothing in it, against A6.', names)).toBe('An order can ship with nothing in it, against the behavior “An empty cart shows a hint”.')
    expect(displayText('PLAN-2 covers what is left, as Q1 and D2 say; see BUG-1@8bcf29.', names))
      .toBe('The finding “The refund is not covered” covers what is left, as the question “Which orders are exported” and the point “The link lasts a day” say; see the finding “An empty file has no header”.')
  })

  it('does not say what it is twice', () => {
    expect(displayText('Add that case to test T8, and to behaviors A6 and A18.', names))
      .toBe('Add that case to test “A coupon is applied once”, and to behaviors “An empty cart shows a hint” and “The total includes tax”.')
    // One the card does not know, where the sentence says what it is: the id goes, the sentence stays whole.
    expect(displayText('The test T97 fails, as the finding PLAN-40 says.', names)).toBe('The test fails, as the finding says.')
  })

  it('says an id the card does not know as what it is, never as the id', () => {
    expect(displayText('T97 misses it, and PLAN-40 says so. It goes against A40 and Q9.', names)).toBe('A test misses it, and another finding says so. It goes against a behavior and a question.')
    // A letter the card names nothing with is a word of the sentence: an A4 page on a card with no behaviours.
    expect(displayText('Print it on A4, at P1 priority, from S3.', { T8: 'A coupon is applied once' })).toBe('Print it on A4, at P1 priority, from S3.')
  })

  it('still takes out an id that only labels something', () => {
    expect(displayText('A6: an empty cart shows a hint (T8, T9)', names)).toBe('an empty cart shows a hint')
    expect(displayText('**T8:** a coupon used twice', names)).toBe('a coupon used twice')
    expect(displayText('Covered (see PLAN-2).', names)).toBe('Covered.')
  })

  it('leaves code as written, and ordinary words', () => {
    expect(displayText('`A6` is the constant; A6 is the rule.', names)).toBe('`A6` is the constant; the behavior “An empty cart shows a hint” is the rule.')
    expect(displayText('An A60 road, a T-shirt, UTF-8 and ENG-131 stay.', names)).toBe('An A60 road, a T-shirt, UTF-8 and ENG-131 stay.')
    // A letter and a number that is a real name where it stands: a cell, a paper size, a range.
    expect(displayText('The header is in cell A6, on A6 paper, over A6:B9.', names)).toBe('The header is in cell A6, on A6 paper, over A6:B9.')
    expect(displayText('It also breaks A19, in cell A19.', names)).toBe('It also breaks a behavior, in cell A19.')
  })

  it('no engine name is left in a sentence shown with its card’s names', () => {
    const said = 'A6 and T8 disagree, as PLAN-2 says (Q1); D2 was fixed by BUG-1, unlike A40, T97 and PLAN-40.'
    expect(engineWords(said).length).toBeGreaterThan(6)
    expect(engineWords(displayText(said, names))).toEqual([])
  })

  it('is what every function shows, given the names or built inside withNames', () => {
    expect(plainText('`code` against A6', names)).toBe('code against the behavior “An empty cart shows a hint”')
    expect(displayTitle('against T8', names)).toBe('Against the test “A coupon is applied once”')
    expect(engineLine('the build stopped on T8', names)).toBe('The build stopped on the test “A coupon is applied once”')
    expect(plainReason('T8 needs a coupon that is not in this data.', names)).toBe('The test “A coupon is applied once” needs a coupon that is not in this data.')
    expect(codeSpans('A6 reads `limit`', names)).toEqual([{ text: 'The behavior “An empty cart shows a hint” reads ', code: false }, { text: 'limit', code: true }])
    expect(withNames(names, () => displayText('against A6'))).toBe('against the behavior “An empty cart shows a hint”')
    // Outside it, and with no names, a text reads as it always did.
    expect(displayText('problem for BUG-1.')).toBe('problem.')
    expect(withNames(names, () => withNames(null, () => displayText('against A6')))).toBe('against A6')
  })

  it('is what a text built under the card on screen shows, when it is given no names and none are in force', () => {
    cardShown(names)
    try {
      expect(displayText('against A6')).toBe('against the behavior “An empty cart shows a hint”')
      // Names given, or in force, come first: another card's tile, a name being made, a text on no card.
      expect(displayText('against A6', { A6: 'Exports are queued' })).toBe('against the behavior “Exports are queued”')
      expect(withNames({ A6: 'Exports are queued' }, () => displayText('against A6'))).toBe('against the behavior “Exports are queued”')
      expect(displayText('against A6', null)).toBe('against A6')
      expect(withNames(null, () => displayText('against A6'))).toBe('against A6')
    } finally {
      cardShown(null)
    }
    expect(shownCard()).toBeNull()
    expect(displayText('against A6')).toBe('against A6')
  })
})
