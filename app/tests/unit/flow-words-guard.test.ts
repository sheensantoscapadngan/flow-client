// Nothing the app shows a person names a path into Flow's own folders, a file of Flow's by its file name, or a `flow`
// command (design.md section 57). One place says those in words (shared/display.ts flowWords), and every wording of
// engine text is built on it. The guard for the principle: the engine's messages, as it writes them for a terminal,
// go through every one of those wordings and none lets one through; and, by reading the code, no view shows an
// `.error`, `.message` or `.reason` as it came.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { failedWith } from '@shared/attachments'
import { lastLine, type LastAttempt } from '@shared/attempt'
import { baseLine, toBase } from '@shared/base'
import { plainError as appError, toAppState } from '@shared/browser'
import { reasonText } from '@shared/chatchanges'
import { describe as checkWords } from '@shared/checks'
import { engineClause, engineLine, engineReason, flowWords, noMachinePaths, plainReason } from '@shared/display'
import { apiError, couldnt, endedWith, plainError, reasonWords, sentence } from '@shared/errors'
import { failedSays, failedWhy } from '@shared/failed'
import { addError } from '@shared/machines'
import { plainStop } from '@shared/nextcontext'
import { noPaths, toWorking } from '@shared/progress'
import { replayPhase } from '@shared/replay'
import { setupView } from '@shared/stacksetup'
import { errorLine } from '@shared/stages'
import type { StreamLine } from '@shared/types'

const CARD = '/Users/tester/work/shop-coupons'
const LOG = `${CARD}/logs/implement-20270101-101500.log`
const SETTINGS = '/Users/tester/.config/flow'

// What the engine and the programs it runs say, in the shapes they say it (bin/flow's FlowErrors, lib/flowapi.py's
// answers, a process that did not start), with invented names.
const SAID = [
  `the plan review failed; see ${CARD}/logs/plan-review-20270101-101500.log`,
  `The plan review has not approved this plan.md: see ${CARD}/plan-review.md. 2 of its findings still need your answer: PLAN-1 (Coupons can be applied twice); PLAN-2 (The total rounds down), or approve anyway with \`flow approve --skip-plan-review\`.`,
  `the implement agent exited with code 1; see ${LOG}`,
  `the test pass stopped before writing test-report.md (see ${LOG}). Its progress is kept: run \`flow test\` to continue where it stopped`,
  `the finish agent did not write ${CARD}/finish-report.md; see ${LOG}`,
  `the implement agent did not write deviations.md; see ${LOG}`,
  `the review-fix agent did not write autofix-report.md; see ${LOG}`,
  `the before pass stopped before writing before-report.md (see ${LOG})`,
  `security review wrote no report; see ${LOG}`,
  `finding confirmation failed: the findings will be shown; rerun to try again. See ${LOG}`,
  `Flow couldn't resolve the conflicts in shop (2 files); see ${LOG}`,
  'review-security@payments.md: findings must be a list',
  'plan-review-0a1b2c3d.md: verdict must be approve or revise',
  "plan.md's final JSON block is not valid JSON",
  'plan.md is not complete yet: settle them in `flow plan`',
  'flow stack could not start a slot. If every slot is in use, free one or take one over yourself with `flow stack up --slot N`, then rerun.',
  `flow stack reset failed; see ${LOG}`,
  `there is no task in ${CARD}`,
  'no flow origin for build-box: add one, or set "flow_origin" in machine.json',
  `no private folder at ${SETTINGS}`,
  `no backups in ${SETTINGS}/.fix-backups`,
  `${SETTINGS}/repos/shop/stack/stack.json: 'pages' is a list of pages (see STACK.md)`,
  `the home page did not start; see /Users/tester/.cache/flow/home.log`,
  'the SSH proxy to build-box did not start; see ~/.cache/flow/connect/build-box.log',
  'spawn /Users/tester/Library/Application Support/Flow/engine/0a1b2c3/bin/flow EACCES',
  `OSError: [Errno 13] Permission denied: '${SETTINGS}/config.json'`,
  'no connection for acme: connect it with `flow connections connect acme`',
  `the decision check failed; see ${CARD}/.app-logs/check-20270101.log`,
  `flow status --json shop-coupons failed: could not read ${CARD}/test-record.json`,
  `the build failed; see /Users/tester/My Projects/shop-coupons/logs/implement-20270101-101500.log`,
  `the merge check of shop wrote no report; see /work/shop-coupons/logs/merge-check-20270101-101500.log`,
  `Traceback (most recent call last):\n  File "${SETTINGS}/x.py", line 3\nflow: the plan review failed; see ${LOG}`
]

// What is the person's own and only looks like Flow's: their files with names anyone has, their paths, their app's
// routes. Each with what must still be there, as written, after any wording; `machine`: a path on this machine,
// which the wordings for a line that never shows one (noPaths and the like) take out.
const OWN: { said: string; keeps: string[]; machine?: boolean }[] = [
  { said: 'Error: config.json: Unexpected token }', keeps: ['config.json'] },
  { said: 'sh: install.sh: command not found', keeps: ['install.sh'] },
  { said: 'config.json with a missing key is rejected', keeps: ['config.json'] },
  { said: 'report.md is empty, and hosts.json lists no host', keeps: ['report.md', 'hosts.json'] },
  { said: 'review-checklist.md and docs/review-process.md are out of date', keeps: ['review-checklist.md', 'docs/review-process.md'] },
  { said: 'the invitation goes to tester@example.md', keeps: ['tester@example.md'] },
  { said: 'repo.json and stack.json are read at startup; logs/app.log is not', keeps: ['repo.json', 'stack.json', 'logs/app.log'] },
  { said: 'docs/plan.md:3 has a broken link', keeps: ['docs/plan.md:3'] },
  { said: 'it could not load /Users/tester/src/shop/fixtures/state.json', keeps: ['/Users/tester/src/shop/fixtures/state.json'], machine: true },
  { said: 'a broken link in /Users/tester/src/shop/docs/plan.md:3', keeps: ['/Users/tester/src/shop/docs/plan.md:3'], machine: true },
  { said: 'it fails in /Users/tester/src/engine/render/draw.ts', keeps: ['/Users/tester/src/engine/render/draw.ts'], machine: true },
  { said: 'GET /orders/42 returns 404 for a deleted order', keeps: ['/orders/42'] },
  { said: 'POST /api/v1/orders answered 500', keeps: ['/api/v1/orders'] },
  { said: '/healthz/ready answered 503; see /orders/42', keeps: ['/healthz/ready', 'see /orders/42'] }
]
// Words the app says for what is Flow's: none of them stands in for something of the person's.
const FLOW_SAID = /Flow’s (?:settings|own files|log|backups|list of machines)|this machine’s settings|how the app runs|the install script|the browser’s log|its log|its progress|the report|the plan|the \w+ review/i
// The wordings that take every path on this machine out, and the one that keeps only a sentence with no code in it.
const NO_PATHS = ['noMachinePaths', 'noPaths', 'the browser pane’s plainError', 'the app that did not start']
const NO_CODE = ['plainReason']

// What must not be in anything shown: a path into Flow's folders or the card's, a file of Flow's by its file name, a
// `flow` command in code marks.
const LEAKS: [string, RegExp][] = [
  ['a path into Flow’s folders', /(?:~|\/[\w.@-]+)\/(?:\.config|\.cache|\.local\/state)\/flow\b|\/engine\/[0-9a-f]{6,}\/|Application Support\/Flow|\/Users\/tester\/work\b/i],
  ['a file of Flow’s by its name', /\b(?:plan|plan-review(?:-[0-9a-f]+)?|findings|deviations|test-report|finish-report|before-report|autofix-report|walkthrough|pr|triage-notes|ui-feedback|STACK|review-[\w@.-]+)\.(?:md|html)\b|\b(?:test-record|progress|state|machine|config|repo|stack|hosts)\.json\b|\.log\b|\.fix-backups/],
  ['a `flow` command', /`flow\b/]
]
const leaks = (shown: string | null | undefined) => LEAKS.filter(([, re]) => re.test(shown ?? '')).map(([what]) => what)

const attempt = (error: string): LastAttempt => ({ command: 'run', why: 'failed', error, ran: 60, log: null, resume: null, startOver: null })
const review = (over: { line?: string; says?: string }) => ({ lane: 'review-security', name: 'security review', ...over })
const exit = (error: string): StreamLine[] => [{ type: 'flow', event: 'exit', code: 1, error } as StreamLine]

// Every wording of engine text the app has, each as the place that shows it calls it.
const WORDERS: Record<string, (said: string) => string | null | undefined> = {
  flowWords,
  engineClause: (s) => engineClause(s),
  engineLine: (s) => engineLine(s),
  engineReason: (s) => engineReason(s),
  noMachinePaths,
  plainReason: (s) => plainReason(s),
  sentence,
  reasonWords,
  endedWith,
  plainError: (s) => plainError(new Error(s)),
  'plainError of a remote method': (s) => plainError(`Error invoking remote method 'intent': Error: ${s}`),
  apiError: (s) => apiError(500, JSON.stringify({ error: s })),
  'apiError with a reason': (s) => apiError(409, JSON.stringify({ error: 'the build did not start', reason: s })),
  couldnt: (s) => couldnt('start the build', s),
  plainStop,
  noPaths,
  'the browser pane’s plainError': appError,
  'the app that did not start': (s) => toAppState({ state: 'failed', error: s }).error,
  'the last attempt’s line': (s) => lastLine(attempt(s), (e) => errorLine(plainStop(e))),
  'a stop’s line': (s) => errorLine(s),
  'a failed review’s line': (s) => failedWhy(review({ line: s })),
  'a failed review’s cause': (s) => failedWhy(review({ says: s })),
  'the failed reviews’ sentence': (s) => failedSays([review({ line: s }), { lane: 'review-impact', name: 'impact review', says: s }]),
  'the base update’s note': (s) => baseLine(toBase({ repos: [{ name: 'shop', base: 'main', base_ref: 'origin/main', primary: true, behind: 2, ahead: 1, conflicts: false, files: [], github: null, fetched_at: 1, fetch_error: null, error: null }], update: { state: 'failed', error: s, repos: [] } }))?.note,
  'the app setup’s line': (s) => setupView(exit(s), false).error,
  'a chat change that did not start': reasonText,
  'a skipped step’s why': (s) => toWorking({ command: 'run', step: 1, of: 2, skipped: [{ step: 2, why: s }] })?.skipped[0]?.why,
  'a machine that was not added': (s) => addError(s).line,
  'a check the app has no words for': (s) => checkWords({ level: 'fail', area: 'gizmo', message: s, fix: null }).title,
  'a replay’s terminal that ended': (s) => { const p = replayPhase(null, { scenario: 'T1', name: 'A coupon is applied once', since: null, at: 0, term: 't1' }, 60_000, false, { gone: true, error: s }); return p.kind === 'ended' ? p.message : '' },
  'a file that was not attached': (s) => failedWith([{ key: 'f1', name: 'shot.png', kind: 'image', state: 'uploading' }], 'f1', new Error(s))[0].error
}

describe('what the engine says for a terminal, shown in the app', () => {
  it('names no path into Flow’s folders, no file of Flow’s and no `flow` command, whichever wording it goes through', () => {
    const through: string[] = []
    for (const [name, words] of Object.entries(WORDERS))
      for (const said of SAID) {
        const shown = words(said)
        for (const what of leaks(shown)) through.push(`${name}: ${what} in ${JSON.stringify(shown)}`)
      }
    expect(through).toEqual([])
  })

  it('leaves what is the person’s as written: their files, their paths and their app’s routes, whichever wording it goes through', () => {
    const changed: string[] = []
    for (const [name, words] of Object.entries(WORDERS)) {
      if (NO_CODE.includes(name)) continue
      for (const { said, keeps, machine } of OWN) {
        const shown = words(said) ?? ''
        if (FLOW_SAID.test(shown)) changed.push(`${name}: said as Flow’s in ${JSON.stringify(shown)}`)
        if (machine && NO_PATHS.includes(name)) continue
        for (const kept of keeps) if (!shown.toLowerCase().includes(kept.toLowerCase())) changed.push(`${name}: ${kept} is gone from ${JSON.stringify(shown)}`)
      }
    }
    expect(changed).toEqual([])
    for (const { said } of OWN) expect(flowWords(said), said).toBe(said)
  })

  it('still says something: the wordings take Flow’s own out, not the message', () => {
    for (const said of SAID) expect(engineLine(said).length, said).toBeGreaterThan(8)
    expect(sentence(SAID[0])).toBe('The plan review failed.')
    expect(couldnt('start the build', SAID[2])).toBe("Couldn't start the build: the implement agent exited with code 1.")
    expect(lastLine(attempt(SAID[4]), (e) => errorLine(plainStop(e)))).toBe('The last build failed: the finish agent did not write the final check')
  })

  it('the check itself knows a leak when it sees one', () => {
    for (const said of SAID) expect(leaks(said).length, said).toBeGreaterThan(0)
    expect(leaks('The plan review failed. Its findings are on the Decisions tab, in /Users/tester/src/shop/src/cart.ts.')).toEqual([])
  })
})

// --------------------------------------------------------------------------------------------- by reading the code

const renderer = join(import.meta.dirname, '..', '..', 'src', 'renderer', 'src')
const sources = readdirSync(renderer, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))

// An engine's or a program's words, shown as they came: `{x.error}` as an element's text or its title, or `${x.error}`
// inside a sentence, with nothing but a fallback after it.
const RAW = /(\$?)\{\s*((?:\([^(){}]*\)|[\w$]+)(?:[?!]?\.[\w$]+|\[\d+\])*[?!]?\.(?:error|message|reason))\s*(?:\?\?\s*(?:'[^']*'|"[^"]*"|`[^`]*`|undefined|null))?\s*\}/g
// The wordings, and a toast, which words its text itself (App.tsx).
const WORDED = /\b(?:toast|sentence|plainError|couldnt|reasonWords|endedWith|proveError|flowWords|engineLine|engineClause|reasonLine)\(/
// A prop that hands the value on is not a place that shows it; these are.
const SHOWN_PROPS = /(?:^|[\s{])(?:title|aria-label|line|label|note|sub|placeholder)=$/

/** The raw ones in a source, as "file: expression". */
function raw(file: string, source: string): string[] {
  const out: string[] = []
  for (const line of source.split('\n')) {
    for (const m of line.matchAll(RAW)) {
      const before = line.slice(0, m.index)
      if (WORDED.test(before)) continue
      if (!m[1] && /[\w-]=$/.test(before) && !SHOWN_PROPS.test(before)) continue
      out.push(`${file.replace(/\\/g, '/')}: ${m[2]}`)
    }
  }
  return out
}

// The places that show one as it came, each for a reason: it is a program's own output shown on purpose, or it was
// put in the app's words where it was made.
const ON_PURPOSE = [
  // a program's own output, as a terminal would show it
  'components/TryIt.tsx: r.error',
  'views/Setup.tsx: l.message',
  // the link's own line, worded in the main process, beside Details (tests/unit/link-words.test.ts)
  'components/RemoteAccess.tsx: said.error',
  'components/RemoteAccess.tsx: notRemoved.error',
  // a request's line, worded where the request is kept (renderer/src/intent.ts)
  'components/review.tsx: error.error',
  'components/review.tsx: st.error',
  // a turn's error, worded where it is kept (Chat.tsx's session)
  'components/Chat.tsx: snap.error',
  'components/StackSetup.tsx: snap.error',
  // worded in shared/: browser.ts toAppState, machines.ts addError, attachments.ts failedWith
  'components/BrowserPane.tsx: app.error',
  'components/Machines.tsx: run.error',
  'components/NewCard.tsx: failed.error',
  // the walkthrough's update, worded where it is kept (behaviour/Behaviour.tsx useUpdate)
  'components/behaviour/HowBuilt.tsx: update.error',
  // a deviation's reason is the record's own text, quoted into the chat as written
  'components/behaviour/HowBuilt.tsx: d.reason'
]

describe('a view shows what the engine said in the app’s words', () => {
  it('never an .error, .message or .reason as it came, outside the places that mean to', () => {
    const found = [...new Set(sources.flatMap((f) => raw(f, readFileSync(join(renderer, f), 'utf8'))))]
    expect(found.filter((x) => !ON_PURPOSE.includes(x))).toEqual([])
  })

  it('the list of places that mean to holds nothing that is gone', () => {
    const found = new Set(sources.flatMap((f) => raw(f, readFileSync(join(renderer, f), 'utf8'))))
    expect(ON_PURPOSE.filter((x) => !found.has(x))).toEqual([])
  })

  it('the reading finds a raw one, and lets a worded one be', () => {
    expect(raw('X.tsx', '<p className="text-failed">{run.error}</p>')).toEqual(['X.tsx: run.error'])
    expect(raw('X.tsx', "<span title={d.check.error ?? undefined}>Not checked</span>")).toEqual(['X.tsx: d.check.error'])
    expect(raw('X.tsx', 'setError(`Couldn’t forget ${name}: ${r.error}`)')).toEqual(['X.tsx: r.error'])
    expect(raw('X.tsx', '<p>{sentence(run.error)}</p>')).toEqual([])
    expect(raw('X.tsx', 'toast(`Couldn’t start it: ${r.error ?? \'it did not start\'}`)')).toEqual([])
    expect(raw('X.tsx', '<TurnError error={t.error} />')).toEqual([])
    expect(sources.length).toBeGreaterThan(100)
  })
})
