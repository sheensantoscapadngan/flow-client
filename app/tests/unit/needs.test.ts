// One list of what needs the person (shared/open.ts cardNeeds, design.md section 43): every view reads it, so none says
// what another does not. Over every mix of open items, on every demo card, with and without something running: the
// tab counts add up to the total, Your step's tests are the open list's, and the Next panel says "Nothing needed from
// you" exactly when nothing is, never while something waits on the person (#84: the summary said so while Your step
// had one).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cardNeeds, nothingNeeded, type OpenItem, type OpenView } from '@shared/open'
import { nextView } from '@shared/stages'
import type { TaskStatus } from '@shared/types'

const FIX = join(__dirname, '..', '..', 'fixtures', 'status')
const CARDS = readdirSync(FIX).filter((f) => f.endsWith('.json')).map((f) => [f, JSON.parse(readFileSync(join(FIX, f), 'utf8')) as TaskStatus] as const)

const item = (kind: OpenItem['kind'], key: string, needs: boolean, more: Partial<OpenItem> = {}): OpenItem =>
  ({ kind, key, title: `About ${key}`, tab: 'decisions', source: 'current', needs, blocks: [], ...more })

const POOL: OpenItem[] = [
  item('finding', 'BUG-1@a1a1a1', true, { blocks: ['finish', 'pr'], severity: 'high' }),
  item('finding', 'IMP-2@b2b2b2', false, { severity: 'medium' }),
  item('fix', 'SEC-1@d4d4d4', false, { blocks: ['finish', 'pr'], source: 'change' }),
  item('question', 'plan:Q2', true, { id: 'Q2', source: 'plan' }),
  item('choice', 'risk:RK2', true, { source: 'walkthrough', choice: 'risk' }),
  item('step', 'T4', true, { tab: 'evidence', id: 'T4', source: 'test', scenarios: ['T4', 'T5'] }),
  item('comment', 'PRRT_1', true, { source: 'address' })
]

function open(items: OpenItem[]): OpenView {
  const kinds: OpenView['counts']['kinds'] = {}
  for (const i of items) {
    const k = (kinds[i.kind] ??= { needs: 0, look: 0 })
    if (i.needs) k.needs++
    else k.look++
  }
  const on = (tab: string) => items.filter((i) => i.needs && i.tab === tab).length
  return { items, counts: { tabs: { decisions: on('decisions'), evidence: on('evidence') }, needs: items.filter((i) => i.needs).length,
    look: items.filter((i) => !i.needs && i.kind === 'finding').length, kinds, blocks: {} }, early: [], choices_listed: true }
}

/** Every subset of the pool, in a fixed order. */
const MIXES = Array.from({ length: 1 << POOL.length }, (_, m) => POOL.filter((_, i) => m & (1 << i)))

const running = (s: TaskStatus): TaskStatus => ({ ...s, running: [{ lock: 'test', command: 'test', pid: 4242 }], working: null,
  next: s.next ? { ...s.next, state: 'running' } : s.next } as TaskStatus)

describe('one list of what needs you', () => {
  it('adds up: the tabs’ counts are the total, the comments and steps are the list’s', () => {
    for (const items of MIXES) {
      const n = cardNeeds({ open: open(items) })
      const needing = items.filter((i) => i.needs)
      expect(n.total).toBe(needing.length)
      expect(Object.values(n.byTab).reduce((a, b) => a! + b!, 0)).toBe(n.total)
      expect(n.comments).toBe(needing.filter((i) => i.kind === 'comment').length)
      expect(n.steps).toEqual(needing.some((i) => i.kind === 'step') ? ['T4', 'T5'] : [])
      expect(n.nothingNeeded).toBe(needing.length === 0)
      expect(nothingNeeded(n)).toBe(needing.length ? '' : ' Nothing needed from you.')
    }
  })

  it('counts the inbox’s comments only where the engine does not list them', () => {
    expect(cardNeeds({ open: open([]) }, 3)).toMatchObject({ total: 3, comments: 3, byTab: { decisions: 3 } })
    expect(cardNeeds({ open: open([item('comment', 'PRRT_1', true)]) }, 3)).toMatchObject({ total: 1, comments: 1 })
    expect(cardNeeds({}, 2)).toMatchObject({ total: 2, comments: 2, nothingNeeded: false })
    expect(cardNeeds({ needs_you: [{ code: 'test_needs_you', title: 'A test needs you', blocks: true, action: 'test' }] })).toMatchObject({ total: 1 })
  })

  it('says nothing is needed while something runs only when nothing is, on every card', () => {
    for (const [name, card] of CARDS)
      for (const items of MIXES) {
        const s = running({ ...card, open: open(items) })
        const v = nextView(s, { canStop: true })
        const needs = cardNeeds(s)
        expect(v.says.includes('Nothing needed from you'), `${name} with ${items.map((i) => i.key).join(', ') || 'nothing'}`).toBe(needs.nothingNeeded)
      }
  })

  it('leads with what needs the person while a test pass runs, the run under it', () => {
    const card = CARDS.find(([n]) => n.startsWith('6-'))![1]
    const step = item('step', 'T4', true, { tab: 'evidence', id: 'T4', source: 'test' })
    const s = running({ ...card, open: open([step]),
      needs_you: [{ code: 'test_needs_you', title: 'A test needs you', blocks: true, scenarios: ['T4'], action: 'test' } as never] })
    const v = nextView(s, { canStop: true })
    expect(v.state).toBe('needs_you')
    expect(v.says).not.toContain('Nothing needed')
    expect(cardNeeds(s).steps).toEqual(['T4'])
  })
})
