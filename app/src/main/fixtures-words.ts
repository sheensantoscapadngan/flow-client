// The demo's findings as a confirmation writes them now (skills/confirm-findings, "Words a person reads"): what this
// part of the product does, what goes wrong, who it hits and how often, and the fix in plain words first. The status
// snapshots under fixtures/ keep the words an earlier Flow wrote, as a card made before this has them; the stand-in
// lays these over them, so the demo shows findings a reviewer with no context can read. All names are invented.
import type { Finding, TaskStatus } from '../shared/types'

type Words = Pick<Finding, 'context' | 'failure_scenario' | 'who' | 'fix'>

export const READER_WORDS: Record<string, Words> = {
  // Your own change's finding (Build card).
  'BUG-1@8bcf29': {
    context: 'The dashboard shows the average of an account’s order totals.',
    failure_scenario: 'An account with one order sees an average of 0 instead of that order’s total.',
    who: 'Every account with exactly one order, on every visit to the dashboard',
    fix: 'Count every order in the average, the first one included. The loop in `average` starts at index 1 and should start at 0.'
  },
  // The review of someone else's PR.
  'BUG-1@69097f': {
    context: 'The dashboard shows each account’s average order value, worked out from its orders.',
    failure_scenario: 'An account with no orders yet opens the dashboard and sees NaN where its average should be.',
    who: 'Every new account, until its first order',
    fix: 'Show 0, or a dash, when there are no orders to average. In `average`, return before dividing by an empty list.'
  },
  'CDX-1@c16a1c': {
    context: 'Reports round each average to whole cents, and customers check them against their own books.',
    failure_scenario: 'An average that ends in exactly half a cent now rounds to the even cent, so a report can show a cent less than before.',
    who: 'Any report with an average that ends in half a cent; finance teams who check reports notice it',
    fix: 'Keep rounding halves up, as reports did before, unless finance agrees to the change. The new rounding call goes back to `Math.round`.'
  },
  'SEC-1@cd3500': {
    context: 'A shared report shows its owner’s name in its title, and anyone with the link can open it.',
    failure_scenario: 'Someone who puts a piece of script in their name runs it for everyone who opens their shared report.',
    who: 'Anyone who opens a shared report; it takes one person who edits their own name',
    fix: 'Show the name as plain text in the report’s title. The existing `escapeHtml` helper does this.'
  },
  'CON-1@87c03d': {
    context: 'The functions in this file are named in camelCase, the codebase’s style for JavaScript.',
    who: 'Nobody who uses the product; the next person who edits this file',
    fix: 'Name the new helper the way the file names its other functions. In camelCase it is `sumValues`.'
  },
  'IMP-1@95965f': {
    context: 'The monthly report and the CSV export both ask for averages with two decimals.',
    failure_scenario: 'Both now show averages with four decimals, because the change ignores the number of decimals they ask for.',
    who: 'Everyone who reads the monthly report or downloads the export, from the next nightly run',
    fix: 'Keep showing the number of decimals a caller asks for, or change both callers. They are in `reports/monthly.js` and `export.js`.'
  },
  'UX-1@4d4dac': {
    context: 'Most of the text on this page is shown in each user’s own language.',
    failure_scenario: 'A user who reads the app in another language sees the message for an empty page, “No data yet”, in English.',
    who: 'Users who read the app in a language other than English, if this page is translated at all',
    fix: 'Translate the message like the rest of the page’s text, if the page is translated. That means wrapping it in `t()`.'
  },
  'ROB-1@e7ee3f': {
    context: 'Reports add up every row before they work out an average, and they stop at 10,000 rows today.',
    failure_scenario: 'A report with millions of rows could show an average that is off in its last digit.',
    who: 'Nobody today: reports stop at 10,000 rows, far below where this shows',
    fix: 'Nothing to do while reports stop at 10,000 rows. If that limit goes, add the rows up in a way that keeps the error small (a compensated sum).'
  },
  'QUA-1@e53d2b': {
    context: 'The average and the median both round their result to two decimals before the page shows it.',
    who: 'Nobody who uses the product; the next person who changes how numbers are rounded',
    fix: 'Round numbers for display in one shared place, so a change to it is made once.'
  }
}

/** A status snapshot with the demo's findings in today's words; anything not listed keeps its own. */
export function withReaderWords(s: TaskStatus): TaskStatus {
  const over = (f: Finding): Finding => (READER_WORDS[f.key] ? { ...f, ...READER_WORDS[f.key] } : f)
  if (s.findings) s.findings.open = s.findings.open.map(over)
  return s
}
