// The engine writes its lines for a terminal: they end on the log to read, name Flow's files by their file names, and
// say which `flow` command to type. The app shows none of that (design.md section 57): flowWords (shared/display.ts)
// says it in words, and engineLine and the rest are built on it. tests/unit/flow-words-guard.test.ts walks every
// other wording of engine text with the same messages.
import { describe, expect, it } from 'vitest'
import { lastLine, type LastAttempt } from '@shared/attempt'
import { baseLine, toBase } from '@shared/base'
import { plainError as appError } from '@shared/browser'
import { reasonText } from '@shared/chatchanges'
import { engineClause, engineLine, engineReason, flowWords, lastSaid, noMachinePaths, plainReason } from '@shared/display'
import { couldnt, plainError, sentence } from '@shared/errors'
import { failedSays, failedWhy } from '@shared/failed'
import { addError } from '@shared/machines'
import { plainStop } from '@shared/nextcontext'
import { noPaths, toWorking } from '@shared/progress'
import { errorLine } from '@shared/stages'

const CARD = '/Users/tester/work/shop-coupons'

describe('a pointer to a path goes whole', () => {
  it('at the end of a clause, after any mark', () => {
    expect(engineLine(`the plan review failed; see ${CARD}/logs/plan-review-20270101-101500.log`)).toBe('The plan review failed')
    expect(flowWords(`the implement agent exited with code 1; see ${CARD}/logs/implement-20270101-101500.log`)).toBe('the implement agent exited with code 1')
    expect(flowWords(`the check failed, see ${CARD}/logs/check.log`)).toBe('the check failed')
    expect(flowWords('the home page did not start; see ~/.cache/flow/home.log')).toBe('the home page did not start')
    expect(flowWords('it stopped; see /work/shop-coupons/logs/test-20270101-101500.log')).toBe('it stopped')
  })

  it('in brackets of its own, and inside a bracket that says more', () => {
    expect(flowWords(`the test pass stopped before writing test-report.md (see ${CARD}/logs/test-20270101-101500.log). Its progress is kept`))
      .toBe('the test pass stopped before writing the test report. Its progress is kept')
    expect(flowWords(`How it works (its writer stopped before it finished; see ${CARD}/logs/doc.log)`)).toBe('How it works (its writer stopped before it finished)')
    expect(flowWords("'pages' is a list of pages (see STACK.md)")).toBe("'pages' is a list of pages")
  })

  it('as a sentence of its own, and where it names what is there', () => {
    expect(flowWords(`finding confirmation failed: the findings will be shown; rerun to try again. See ${CARD}/logs/confirm.log`))
      .toBe('finding confirmation failed: the findings will be shown; rerun to try again.')
    expect(flowWords(`It stopped. See ${CARD}/logs/a.log. Try again later.`)).toBe('It stopped. Try again later.')
    expect(flowWords(`It stopped, so see the log at ${CARD}/logs/a.log for details.`)).toBe('It stopped.')
    expect(flowWords(`See ${CARD}/logs/a.log`)).toBe('')
  })

  it('whatever the file is, and with spaces in the path', () => {
    expect(flowWords('the build failed; see /Users/tester/src/shop/config.json')).toBe('the build failed')
    expect(engineLine('the build failed; see /Users/tester/My Projects/shop/logs/run-1.log')).toBe('The build failed')
    expect(flowWords('the build failed (see /Users/tester/My Projects/shop/logs/run-1.log). Try again.')).toBe('the build failed. Try again.')
    expect(flowWords('It stopped. See /Users/tester/My Big Projects/shop/logs/run-1.log. Try again later.')).toBe('It stopped. Try again later.')
    expect(flowWords('the build failed; see /Users/tester/My Projects/shop/logs/run-1.log for details')).toBe('the build failed')
  })

  it('leaves a sentence that only has "see" in it, a route, and a pointer to something else', () => {
    expect(flowWords('You can see /orders/42 in the app')).toBe('You can see /orders/42 in the app')
    for (const route of ['/orders/42', '/api/v1/orders', '/healthz/ready'])
      for (const said of [`the total is wrong; see ${route}`, `it answered 500 (see ${route})`, `It answered 500. See ${route}.`, `see the report at ${route}`])
        expect(flowWords(said), said).toBe(said)
    expect(flowWords('it stopped; see logs/test-20270101-101500.log')).toBe('it stopped; see logs/test-20270101-101500.log')
    expect(engineLine('run `flow approve` first, then see finish-report.md')).toBe('Run approve first, then see the final check')
    expect(flowWords('the total is wrong; see src/cart.ts:12')).toBe('the total is wrong; see src/cart.ts:12')
  })
})

describe('a path that is Flow’s is said in words', () => {
  it('a file of Flow’s, by what it is', () => {
    expect(flowWords(`the finish agent did not write ${CARD}/finish-report.md; see ${CARD}/logs/finish-20270101-101500.log`)).toBe('the finish agent did not write the final check')
    expect(flowWords(`could not read ${CARD}/plan-review-1a2b3c4d.md`)).toBe('could not read the plan review')
    expect(flowWords('could not read ~/.cache/flow/connect/build-box.log')).toBe('could not read its log')
    expect(flowWords(`could not read ${CARD}/review-security@payments.md`)).toBe('could not read the security review')
    expect(flowWords(`${CARD}/autofix/round-2/report.md is empty`)).toBe('the review fixes report is empty')
  })

  it('a folder of Flow’s own, and what is in it', () => {
    expect(flowWords('no backups in /Users/tester/.config/flow/.fix-backups')).toBe('no backups in Flow’s backups')
    expect(flowWords('set "flow_origin" in ~/.config/flow/machine.json')).toBe('set "flow_origin" in this machine’s settings')
    expect(flowWords("/Users/tester/.config/flow/repos/shop/stack/stack.json: 'pages' is a list")).toBe("how the app runs: 'pages' is a list")
    expect(flowWords('could not write /Users/tester/.local/state/flow/link/hosts.json')).toBe('could not write Flow’s list of machines')
    expect(flowWords('nothing in /Users/tester/.cache/flow/incoming')).toBe('nothing in Flow’s own files')
    expect(flowWords('spawn /Users/tester/Library/Application Support/Flow/engine/0a1b2c3/bin/flow EACCES')).toBe('spawn Flow EACCES')
    expect(flowWords('spawn /home/tester/.config/Flow/engine/0a1b2c3/bin/flow EACCES')).toBe('spawn Flow EACCES')
  })

  it('every other path stays as written', () => {
    for (const own of ['src/cart.ts:12', '/Users/tester/src/shop/src/cart.ts', '/Users/tester/src/shop/src/cart.ts:12:4', 'docs/plan.md', '/Users/tester/src/shop/config.json',
      'https://example.com/orders/42', '~/src/shop', 'GET /orders/42 answered 500', '/Users/tester/src/shop/fixtures/state.json', '/Users/tester/src/shop/docs/plan.md:3',
      '/Users/tester/src/engine/abcdef12/render.ts', '/Users/tester/src/shop/logs/app.log', `${CARD}/state.json`, '/Users/tester/src/shop/install.sh', '/Users/tester/src/shop/report.md'])
      expect(flowWords(`it failed at ${own} today`), own).toBe(`it failed at ${own} today`)
  })

  it('an app’s routes stay in every wording, also where paths on this machine go', () => {
    expect(noPaths('GET /orders/42 returns 404 for a deleted order')).toBe('GET /orders/42 returns 404 for a deleted order')
    expect(noPaths('POST /api/v1/orders answered 500')).toBe('POST /api/v1/orders answered 500')
    expect(noPaths('/orders/42')).toBe('/orders/42')
    expect(noPaths('/healthz/ready answers 200')).toBe('/healthz/ready answers 200')
    expect(appError('GET /api/v1/orders answered 500')).toBe('GET /api/v1/orders answered 500')
    expect(toWorking({ command: 'test', step: 1, of: 2, detail: { unit: 'scenarios', items: [{ id: 'T1', name: 'GET /orders/42 returns 404 for a deleted order', state: 'running' }, { id: 'T2', name: '/orders/42', state: 'waiting' }] } })
      ?.detail?.items.map((i) => i.name)).toEqual(['GET /orders/42 returns 404 for a deleted order', '/orders/42'])
    for (const words of [flowWords, noMachinePaths, noPaths, (s: string) => engineClause(s), (s: string) => engineLine(s), plainStop, errorLine, sentence, appError])
      for (const route of ['/orders/42', '/api/v1/orders', '/healthz/ready']) expect(words(`it failed at ${route} today`).toLowerCase(), route).toContain(`it failed at ${route} today`)
    // and a path on this machine goes where a line never shows one
    for (const own of ['/Users/tester/src/shop/src/cart.ts', '~/src/shop', '/home/tester/shop', '/private/tmp/shop-1', '/tmp/shop/run', '/var/folders/ab/T', '/opt/shop/bin', '/Volumes/work/shop',
      '/root/shop', '/etc/hosts', '/usr/local/bin/node', '/work/shop/logs/run-1.log'])
      expect(noMachinePaths(`it failed at ${own} today`), own).toBe('it failed at today')
    expect(noPaths('it failed at /Users/tester/src/shop/src/cart.ts today')).toBe('it failed at today')
  })
})

describe('a file of Flow’s named alone is said in words', () => {
  it('with the word before it, never twice and never with a capital mid-sentence', () => {
    expect(flowWords('the plan review has not approved this plan.md')).toBe('the plan review has not approved this plan')
    expect(flowWords('its plan.md is older than the code')).toBe('its plan is older than the code')
    expect(flowWords('plan.md is not complete')).toBe('the plan is not complete')
    expect(flowWords('The plan.md is not complete, and the plan.md says so')).toBe('The plan is not complete, and the plan says so')
    expect(flowWords("plan.md's final JSON block is not valid JSON")).toBe("the plan's final JSON block is not valid JSON")
    expect(flowWords('read `plan.md` first')).toBe('read the plan first')
    expect(flowWords('its /Users/tester/.config/flow/config.json has a mistake')).toBe('Flow’s settings has a mistake')
    expect(flowWords(`this ${CARD}/finish-report.md is empty`)).toBe('this final check is empty')
    expect(engineLine('plan.md is not complete yet')).toBe('The plan is not complete yet')
  })

  it('each by what it is', () => {
    const words: Record<string, string> = {
      'plan-review.md': 'the plan review', 'plan-review-0a1b2c3d.md': 'the plan review', 'findings.md': 'the findings', 'test-report.md': 'the test report',
      'test-report.html': 'the test report', 'test-record.json': 'the test record', 'before-report.md': 'the report on how it was before',
      'finish-report.md': 'the final check', 'autofix-report.md': 'the review fixes report', 'walkthrough.md': 'the walkthrough', 'pr.md': 'the pull request description',
      'progress.json': 'its progress', 'state.json': 'its progress', 'triage-notes.md': 'the notes on the findings', 'ui-feedback.md': 'the notes on the screens',
      'review-security.md': 'the security review', 'review-security@payments.md': 'the security review', 'review-cross-repo.md': 'the cross repo review',
      'review-merge@0a1b2c3d.md': 'the merge check', 'review-lane-rate-limits.md': 'the rate limits review', 'deviations.md': 'what the build changed from the plan',
      'plan.md': 'the plan', 'machine.json': 'this machine’s settings', 'STACK.md': 'the notes on how the app runs'
    }
    for (const [name, said] of Object.entries(words)) {
      expect(flowWords(`could not read ${name}.`), name).toBe(`could not read ${said}.`)
      if (!['plan.md', 'progress.json', 'state.json'].includes(name)) expect(flowWords(`could not read ${CARD}/${name}.`), name).toBe(`could not read ${said}.`)
    }
    expect(flowWords('review-security@payments.md: findings must be a list')).toBe('the security review: findings must be a list')
  })

  it('a name anyone has is Flow’s only under Flow’s own folders', () => {
    const words: Record<string, string> = {
      'config.json': 'Flow’s settings', 'config.example.json': 'Flow’s settings', 'repo.json': 'the repository’s settings', 'stack.json': 'how the app runs',
      'hosts.json': 'Flow’s list of machines', '.fix-backups': 'Flow’s backups', 'install.sh': 'the install script', 'report.md': 'the report', 'home.log': 'Flow’s log',
      'browser.log': 'the browser’s log', 'connect-build-box.log': 'its log', 'plan.md': 'the plan', 'state.json': 'its progress'
    }
    for (const [name, said] of Object.entries(words)) {
      for (const dir of ['/Users/tester/.config/flow', '~/.cache/flow/stack', '/home/tester/.local/state/flow/link'])
        expect(flowWords(`could not read ${dir}/${name}.`), `${dir}/${name}`).toBe(`could not read ${said}.`)
      for (const dir of ['/Users/tester/src/shop', '/Users/tester/src/flow', '/Users/tester/src/engine/abcdef12', CARD])
        expect(flowWords(`could not read ${dir}/${name}.`), `${dir}/${name}`).toBe(`could not read ${dir}/${name}.`)
    }
  })

  it('the person’s own files stay as written, named alone too', () => {
    for (const same of ['Error: config.json: Unexpected token }', 'sh: install.sh: command not found', 'config.json with a missing key is rejected', 'report.md is empty',
      'hosts.json lists two hosts', 'review-checklist.md is out of date', 'docs/review-process.md is out of date', 'write to tester@example.md', 'usability@checkout.md is missing',
      'repo.json and stack.json are read at startup', 'home.log and browser.log are rotated daily', 'it keeps its .fix-backups', 'logs/app.log grows without bound',
      'the engine in /Users/tester/src/engine/abcdef12/render.ts draws it', 'docs/plan.md is the repository’s own', 'fixtures/state.json is loaded first'])
      expect(flowWords(same), same).toBe(same)
    expect(engineLine('config.json with a missing key is rejected')).toBe('config.json with a missing key is rejected')
    expect(engineLine('Error: config.json: Unexpected token }')).toBe('Error: config.json: Unexpected token }')
    expect(sentence('sh: install.sh: command not found')).toBe('Sh: install.sh: command not found.')
    expect(noPaths('config.json with a missing key is rejected')).toBe('config.json with a missing key is rejected')
    // a note that names a file is code, as ever: nothing plain is left of it
    expect(plainReason('The app reads config.json at startup and it was missing.')).toBeNull()
  })
})

describe('a `flow` command is the step it is', () => {
  it('in code marks, and the engine’s own lines that name one without', () => {
    expect(flowWords('run `flow approve` first')).toBe('run approve first')
    expect(flowWords('the plan has open decisions: settle them (`flow plan`)')).toBe('the plan has open decisions: settle them')
    expect(flowWords('Answer its findings (`flow plan-answer`, or the Plan review rows in the app), and Flow revises the plan')).toBe('Answer its findings, and Flow revises the plan')
    expect(flowWords('flow stack could not start a slot. If every slot is in use, free one or take one over yourself with `flow stack up --slot N`, then rerun.'))
      .toBe('Flow could not start the app. If other cards’ apps are running, stop one, then try again.')
    expect(flowWords(`flow stack reset failed; see ${CARD}/logs/reset.log`)).toBe('Flow could not reset the app’s data')
    expect(flowWords('flow status --json shop-coupons failed: it printed nothing')).toBe('Flow status failed: it printed nothing')
    expect(flowWords('no connection for acme: connect it with `flow connections connect acme`')).toBe('no connection for acme: connect it in Settings')
    expect(flowWords(`there is no task in ${CARD}`)).toBe('this card’s folder is no longer there')
  })

  it('leaves the word where it is not a command', () => {
    for (const plain of ['the flow of the page is clear', 'Flow reviews it', 'a data flow that runs twice'])
      expect(flowWords(plain)).toBe(plain)
  })
})

describe('the whole line', () => {
  const asked = `The plan review has not approved this plan.md: see ${CARD}/plan-review.md. 2 of its findings still need your answer: PLAN-1 (Coupons can be applied twice); PLAN-2 (The total rounds down), or approve anyway with \`flow approve --skip-plan-review\`.`

  it('of a plan review that asks reads as a sentence, with no path, file name, command or id', () => {
    expect(flowWords(asked)).toBe('The plan review has not approved this plan. 2 of its findings still need your answer: PLAN-1 (Coupons can be applied twice); PLAN-2 (The total rounds down).')
    const line = engineLine(asked)
    expect(line).toBe('The plan review has not approved this plan. 2 of its findings still need your answer: (Coupons can be applied twice); (The total rounds down).')
    expect(line).not.toMatch(/this the plan|The plan:|PLAN-|\.md|\/Users|flow approve/)
  })

  it('is left exactly as it is when nothing in it is Flow’s', () => {
    for (const same of ['the worktree has uncommitted changes: commit them.', 'a: b; c, d .. e', 'wait…  two spaces', 'It said "no" (twice): ', ''])
      expect(flowWords(same)).toBe(same)
    expect(flowWords(null)).toBe('')
  })

  it('is tidy where something went: no empty brackets, no mark left hanging', () => {
    expect(flowWords(`it stopped (see ${CARD}/logs/a.log).`)).toBe('it stopped.')
    expect(flowWords(`it stopped: see ${CARD}/logs/a.log.`)).toBe('it stopped.')
    expect(flowWords(`it stopped; see ${CARD}/logs/a.log; try again`)).toBe('it stopped; try again')
    expect(flowWords(`see ${CARD}/logs/a.log.`)).toBe('')
  })

  it('said twice is the same', () => {
    for (const once of [flowWords(asked), flowWords(`the plan review failed; see ${CARD}/logs/plan-review-20270101-101500.log`), flowWords('no backups in ~/.config/flow/.fix-backups')])
      expect(flowWords(once)).toBe(once)
  })
})

describe('what is built on it', () => {
  it('engineClause keeps the first letter, engineReason is one short line with no mark at its end', () => {
    expect(engineClause(`the plan review failed; see ${CARD}/logs/plan-review-20270101-101500.log`)).toBe('the plan review failed')
    expect(engineReason(`\nthe merge stopped (pid 4120): plan.md is missing.\nTraceback`)).toBe('the merge stopped: the plan is missing')
    expect(engineReason(null)).toBe('')
    expect(engineReason(`x ${'y'.repeat(300)}`)).toHaveLength(198)
  })

  it('lastSaid is what a program printed last, without the engine’s own prefix', () => {
    expect(lastSaid('Traceback\n  File "x"\nflow: the plan review failed\n\n')).toBe('the plan review failed')
    expect(lastSaid('')).toBe('')
    expect(lastSaid(null)).toBe('')
  })

  it('plainReason keeps a sentence whose only code was a file of Flow’s or the log to read', () => {
    expect(plainReason(`The test pass stopped before writing test-report.md (see ${CARD}/logs/test-20270101-101500.log).`)).toBe('The test pass stopped before writing the test report.')
    expect(plainReason(`The walkthrough was not written; see ${CARD}/logs/doc.log`)).toBe('The walkthrough was not written.')
  })
})

describe('words that were only where a log is', () => {
  const only = `see ${CARD}/logs/plan-review-20270101-101500.log`
  const attempt = (command: string, error: string): LastAttempt => ({ command, why: 'failed', error, ran: 60, log: null, resume: null, startOver: null })
  const last = (command: string, error: string) => lastLine(attempt(command, error), (e) => errorLine(plainStop(e)))

  it('leave each line its sentence without a reason, never an empty one', () => {
    expect(flowWords(only)).toBe('')
    expect(last('approve', only)).toBe('The plan review failed')
    expect(last('run', `See ${CARD}/logs/implement-20270101-101500.log.`)).toBe('The last build failed')
    expect(failedWhy({ lane: 'review-security', name: 'security review', line: only })).toBe('')
    expect(failedWhy({ lane: 'review-security', name: 'security review', says: only })).toBe('')
    expect(failedWhy({ lane: 'review-security', name: 'security review', says: only, line: 'unexpected token at line 3' })).toBe('It ended with: unexpected token at line 3.')
    expect(failedSays([{ lane: 'review-security', name: 'security review', line: only }])).toBe("The security review didn't finish.")
    expect(addError(only).line).toBe('It did not finish.')
    expect(reasonText(only)).toBe('It didn’t start.')
    expect(reasonText('')).toBe('')
    expect(plainError(new Error(only))).toBe('Flow ran into a problem. Try again.')
    expect(plainError('')).toBe('')
    expect(couldnt('start the build', '')).toBe("Couldn't start the build.")
    expect(toWorking({ command: 'run', step: 1, of: 2, skipped: [{ step: 2, why: only }] })?.skipped).toEqual([{ step: 2, why: 'Flow skipped this step.' }])
    const repo = { name: 'shop', base: 'main', base_ref: 'origin/main', primary: true, behind: 2, ahead: 1, conflicts: false, files: [], github: null, fetched_at: 1, fetch_error: null, error: null }
    expect(baseLine(toBase({ repos: [repo], update: { state: 'failed', error: only, repos: [] } }))?.note).toBe('The last update stopped before it finished.')
  })

  it('an error that says what the line says is said once, with or without "the"', () => {
    expect(last('approve', 'the plan review failed: boom')).toBe('The plan review failed: boom')
    expect(last('approve', 'plan review failed: boom')).toBe('The plan review failed: boom')
    expect(last('approve', `the plan review failed; see ${CARD}/logs/plan-review-20270101-101500.log`)).toBe('The plan review failed')
    expect(last('run', 'build failed: the tool could not start')).toBe('The last build failed: the tool could not start')
    expect(last('run', 'the tool could not start')).toBe('The last build failed: the tool could not start')
  })
})

describe('a long run of spaces', () => {
  it('is looked at once, not from each of its spaces', () => {
    const long = (gap: string) => `the plan review failed;${gap.repeat(20_000)}see ${CARD}/logs/a.log${gap.repeat(20_000)}(it stopped)${gap.repeat(20_000)}and /orders/42`
    for (const gap of [' ', '\t']) {
      const began = performance.now()
      for (const words of [flowWords, noMachinePaths, noPaths, (s: string) => engineLine(s), (s: string) => engineReason(s), sentence, plainStop]) words(long(gap))
      expect(performance.now() - began).toBeLessThan(400)
    }
  })
})
