import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reviewsLabel, reviewsLabelFor } from '@shared/ledger'
import { conflictsOpen, decisionsOpen, findingSplit, openOf, planFindingsOpen, questionsOpen, tabCount, type OpenItem, type OpenView } from '@shared/open'
import { nextView } from '@shared/stages'
import type { Finding, NeedsYou, TaskStatus } from '@shared/types'
import { demoOpen } from '../../src/main/fixtures-open'

const FIX = join(__dirname, '..', '..', 'fixtures')
const status = (name: string): TaskStatus => JSON.parse(readFileSync(join(FIX, 'status', `${name}.json`), 'utf8'))

const item = (kind: OpenItem['kind'], key: string, needs: boolean, more: Partial<OpenItem> = {}): OpenItem =>
  ({ kind, key, title: `About ${key}`, tab: 'decisions', source: 'current', needs, blocks: [], ...more })

// A card with one item of every kind, as bin/flow open_items lists them (the engine's parity test builds the same mix).
const ITEMS: OpenItem[] = [
  item('finding', 'BUG-1@a1a1a1', true, { blocks: ['finish', 'pr'], severity: 'high' }),
  item('finding', 'IMP-2@b2b2b2', false, { severity: 'medium' }),
  item('finding', 'merge:MRG@c3c3c3', false, { severity: 'high', source: 'merge', verified: 'unchecked' }),
  item('fix', 'SEC-1@d4d4d4', false, { blocks: ['finish', 'pr'], source: 'change' }),
  item('question', 'plan:Q2', true, { id: 'Q2', source: 'plan' }),
  item('choice', 'risk:RK2', true, { source: 'walkthrough', choice: 'risk' }),
  item('conflict', 'D3|D5', true, { source: 'record' }),
  item('fault', 'fault:J2', true, { source: 'walkthrough', ask: 'decision' }),
  item('step', 'T4', true, { tab: 'evidence', id: 'T4', source: 'test' })
]

function counts(items: OpenItem[]): OpenView['counts'] {
  const kinds: OpenView['counts']['kinds'] = {}
  for (const i of items) {
    const k = (kinds[i.kind] ??= { needs: 0, look: 0 })
    if (i.needs) k.needs++
    else k.look++
  }
  return { tabs: { decisions: items.filter((i) => i.needs && i.tab === 'decisions').length, evidence: items.filter((i) => i.needs && i.tab === 'evidence').length },
    needs: items.filter((i) => i.needs).length, look: items.filter((i) => !i.needs && i.kind === 'finding').length, kinds,
    blocks: { approve: 0, finish: 2, pr: 2 } }
}

const OPEN: OpenView = { items: ITEMS, counts: counts(ITEMS), early: [], choices_listed: true }

// The rows the Reviews section lists, as an older engine would have the app count them: they say something else, so
// a label that agrees with the open list is read from it.
const ROWS = [
  { key: 'BUG-1@a1a1a1', pending_fix: false }, { key: 'IMP-2@b2b2b2', pending_fix: false },
  { key: 'merge:MRG@c3c3c3', pending_fix: false }, { key: 'SEC-1@d4d4d4', pending_fix: false }, { key: 'OLD-9@e5e5e5', pending_fix: false }
] as Pick<Finding, 'key' | 'pending_fix'>[]
const BLOCKING = new Set(['BUG-1@a1a1a1', 'SEC-1@d4d4d4', 'OLD-9@e5e5e5'])

/** The stops the engine lists from the same items (bin/flow needs_you_view). */
const stopsOf = (o: OpenView): NeedsYou[] => {
  const serious = o.items.filter((i) => i.kind === 'finding' && i.needs)
  return [{ code: 'high_findings', title: 'High-severity findings need a decision', detail: serious.map((i) => i.key).join(', '), keys: serious.map((i) => i.key), action: 'discuss',
    items: serious.map((i) => ({ key: i.key, label: i.title })) }]
}

describe('one list of what needs you', () => {
  it('reads the open list from the status, and nothing from an engine that sends none', () => {
    expect(openOf({ open: OPEN })).toBe(OPEN)
    expect(openOf({})).toBeNull()
    expect(openOf({ open: { counts: {} } as unknown as OpenView })).toBeNull()
  })

  it('counts each tab from it: what needs the person there, never the findings to look at or the fixes Flow makes', () => {
    expect(tabCount(OPEN, 'decisions')).toBe(5)
    // The engine still names the tests' tab Evidence; that tab is now Behaviour, so its count shows there.
    expect(tabCount(OPEN, 'behaviour')).toBe(1)
    expect(tabCount(OPEN, 'evidence')).toBe(0)
    // The walkthrough's choices the app counted itself join only when the engine could not list them.
    expect(tabCount(OPEN, 'decisions', 3)).toBe(5)
    expect(tabCount({ ...OPEN, choices_listed: false }, 'decisions', 3)).toBe(8)
  })

  it('says the Reviews label from it, whatever the rows would have counted', () => {
    const s = { open: OPEN }
    expect(findingSplit(OPEN)).toEqual({ need: 1, more: 2 })
    expect(reviewsLabelFor(s, ROWS, BLOCKING, false)).toBe('Reviews · 1 needs you, 2 more to look at')
    // An older engine: the rows, as before.
    expect(reviewsLabelFor({}, ROWS, BLOCKING, false)).toBe(reviewsLabel(ROWS, BLOCKING, false))
    expect(reviewsLabelFor(s, ROWS, BLOCKING, false, true)).toBe('Reviews · still running')
  })

  it('agrees with the tab and the Next panel: the same numbers in each place', () => {
    const s: TaskStatus = { ...status('5-needs-you'), open: OPEN }
    s.needs_you = stopsOf(OPEN)
    const v = nextView(s, { open: decisionsOpen(OPEN), conflicts: conflictsOpen(OPEN) })
    const { need, more } = findingSplit(OPEN)
    // The stop says the serious findings the label says need the person.
    expect(v.says).toMatch(new RegExp(`^${need === 1 ? 'A serious finding needs' : `${need} serious findings need`} your decision`))
    // Its notes say the open questions, choices and faults, and the conflicts, as the tab counts them.
    const notes = v.notes.map((n) => n.text)
    expect(notes).toContain(`${questionsOpen(OPEN) + 2} decisions are open`)
    expect(notes).toContain('1 decision conflicts with earlier ones')
    // Everything the panel names, the tab's count holds, and the label's "to look at" is not counted anywhere.
    expect(need + decisionsOpen(OPEN) + conflictsOpen(OPEN) + planFindingsOpen(OPEN)).toBe(tabCount(OPEN, 'decisions'))
    expect(more).toBe(OPEN.counts.look)
  })

  it('stands in for the engine on the demo data by the same rules', () => {
    const s = status('5-needs-you')
    const o = demoOpen({ ...s, findings: { ...s.findings!, open: [...s.findings!.open, { ...s.findings!.open[0], key: 'IMP-7@f6f6f6', severity: 'medium' }] } })
    expect(o.items.map((i) => [i.kind, i.key, i.needs])).toEqual([['finding', 'BUG-1@8bcf29', true], ['finding', 'IMP-7@f6f6f6', false]])
    expect(tabCount(o, 'decisions')).toBe(1)
    // A fix decided and waiting is Flow's to make: no longer a finding to decide, still holding the PR.
    const fixing = demoOpen({ ...s, findings: { ...s.findings!, open: s.findings!.open.map((f) => ({ ...f, pending_fix: true })) } })
    expect(fixing.items.map((i) => [i.kind, i.needs, i.blocks])).toEqual([['fix', false, ['finish', 'pr']]])
    expect(tabCount(fixing, 'decisions')).toBe(0)
  })
})
