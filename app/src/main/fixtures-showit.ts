// The demo's stand-in for Show it working (`flow test --show`, shared/showit.ts): Flow writes a test for the behaviours
// asked for (a moment), one per screen they are on as the engine groups them (the record's `screen`), keeps each on the
// card as H1, H2, …, then runs them one after another in the app, each with a recording and a screenshot of its
// screen. A behaviour about escaping what was typed fails, as the sandbox review's heading does; the rest are shown
// working. Its results join the card's record as test evidence on those behaviours. Asked while the card is held, they
// wait in its queue and go as one run once it is free, as the engine's do. Only a click starts it. The tests it writes
// are Flow's (`added_by` "flow").
import type { TaskStatus } from '../shared/types'

interface Shown {
  id: string
  behaviours: string[]
  statement: string
  /** The test's name, as the draft pass would give it. */
  name: string
  result: 'pass' | 'fail'
  shot: string
  at: string
}

interface Run {
  ids: string[]
  cases: Shown[]
  started: number
}

const WRITE_MS = 1500
const STEP_MS = 1200
const VIDEO = 'test-videos/T1.webm'
/** The demo's screenshots of the search review's two screens; any other is its one placeholder. */
const SHOTS: Record<string, string> = { S1: 'test-shots/show-notes.png', S2: 'test-shots/show-results.png' }
const SHOT = 'test-shots/T1-1-end.png'
const ESCAPE = /escapes text|escaped/i

type Row = { id: string; statement?: string; kind?: string; screen?: string }

const screenOf = (b: Row | undefined): string | null => b?.screen ?? (b?.kind === 'screens' ? b.id : null)

/** The card's behaviours, as the engine's are: the record's, and the items its evidence page names (a demo page is built
 * by the engine from fuller data than the demo's record file keeps, and the engine builds both from one list). */
function cardRows(s: TaskStatus): Row[] {
  const rec = (s as { record?: { behaviours?: Row[]; page?: { detail?: Record<string, { title?: string; kind?: string | null }> } } }).record
  const rows = [...(rec?.behaviours ?? [])]
  for (const [id, d] of Object.entries(rec?.page?.detail ?? {}))
    if (!rows.some((b) => b.id === id)) rows.push({ id, statement: d.title, kind: d.kind ?? undefined })
  return rows
}

export class DemoShow {
  private runs = new Map<string, Run>()
  private shown = new Map<string, Shown[]>()

  /** Stop: the run ends, and nothing it would have shown is kept. */
  stop(name: string): void {
    this.runs.delete(name)
  }

  /** The behaviours asked for while the card was held, in the order asked (the engine's show-queue.json). */
  private queued = new Map<string, string[]>()

  running(name: string): boolean {
    return this.runs.has(name)
  }

  /** As the engine does while something holds the card: the behaviours wait, once each, in the order asked. */
  queue(name: string, ids: string[]): void {
    const was = this.queued.get(name) ?? []
    this.queued.set(name, [...was, ...ids.filter((id) => !was.includes(id))])
  }

  clear(name: string): void {
    this.queued.delete(name)
  }

  /** As `flow test --show`: while another run holds the card the behaviours wait their turn (queue); refused for an id
   * the card does not have. The rows on one screen are one test (bin/flow show_scenarios). */
  start(name: string, ids: string[], s: TaskStatus): void {
    if (this.runs.has(name)) return this.queue(name, ids)
    const rows = cardRows(s)
    const unknown = ids.filter((id) => !rows.some((b) => b.id === id))
    if (unknown.length) throw new Error(`--show takes the ids of the card's behaviours; not ${unknown.join(', ')}`)
    const had = this.shown.get(name) ?? []
    let n = had.length
    const groups: string[][] = []
    const at = new Map<string, number>()
    for (const id of ids) {
      const screen = screenOf(rows.find((b) => b.id === id))
      if (screen && at.has(screen)) groups[at.get(screen)!].push(id)
      else (screen && at.set(screen, groups.length), groups.push([id]))
    }
    const cases = groups.map((group) => {
      const was = had.find((x) => x.behaviours.some((b) => group.includes(b)))
      const statement = group.map((id) => rows.find((b) => b.id === id)?.statement ?? id).join('; ')
      const screen = screenOf(rows.find((b) => b.id === group[0]))
      // Named as a drafted test would be: what it shows, in a few words (the first row's, before its colon).
      const first = rows.find((b) => b.id === group[0])?.statement ?? group[0]
      const name = `${first.split(/:\s/)[0].replace(/[.\s]+$/, '').split(/\s+/).slice(0, 6).join(' ')}, in the app`
      return { id: was?.id ?? `H${++n}`, behaviours: group, statement, name, result: ESCAPE.test(statement) ? 'fail' as const : 'pass' as const,
        shot: (screen && SHOTS[screen]) || SHOT, at: '' }
    })
    const run = { ids, cases, started: Date.now() }
    this.runs.set(name, run)
    setTimeout(() => {
      // Stopped meanwhile: nothing it would have shown is kept.
      if (this.runs.get(name) !== run) return
      const at = new Date().toISOString()
      const kept = (this.shown.get(name) ?? []).filter((x) => !cases.some((c) => c.id === x.id))
      this.shown.set(name, [...kept, ...cases.map((c) => ({ ...c, at }))])
      this.runs.delete(name)
    }, WRITE_MS + STEP_MS * cases.length)
  }

  /** The card's status with the run going on and what it showed: the kept cases, their results and the record's
   * evidence for them. */
  over(name: string, s: TaskStatus): TaskStatus {
    // Once nothing holds the card, everything waiting goes as one run (lib/flowapi.py queue_next).
    const waiting = this.queued.get(name) ?? []
    if (waiting.length && !this.runs.has(name) && !(s.running ?? []).length) {
      this.queued.delete(name)
      try {
        this.start(name, waiting, s)
      } catch {
        // As the engine's: a start that fails is the card's failed test stage, not the board's.
      }
    }
    const queue = this.queued.get(name) ?? []
    const run = this.runs.get(name)
    const done = this.shown.get(name) ?? []
    if (!run && !done.length) return queue.length ? { ...s, test: { ...(s.test ?? { status: 'done', skipped: null, failed: [], report: null, scenarios: [] }), show_queue: queue } } : s
    const test = s.test ?? { status: 'done', skipped: null, failed: [], report: null, scenarios: [] }
    const cases = [...done.filter((x) => !run?.cases.some((c) => c.id === x.id)), ...(run?.cases ?? [])]
    const added = { scenarios: [...(test.added?.scenarios ?? []), ...cases.map((c) => ({ id: c.id, status: 'kept' as const, name: c.name, via: 'ui', proves: c.behaviours, added_by: 'flow' as const }))], checks: test.added?.checks ?? [] }
    const raw = '<h1>Results for "<img src=x onerror=alert(1)>"</h1> is sent raw'
    // Tests Flow wrote itself to show a row are Flow's, not the person's (bin/flow show_scenarios).
    const scenarios = [...test.scenarios, ...done.map((c) => ({
      id: c.id, name: c.name, via: 'ui', result: c.result, added_by: 'flow',
      fresh: true, ran_at: c.at, screenshots: [c.shot], video: VIDEO, proves: c.behaviours,
      actual: c.result === 'fail' ? raw : 'As described',
      checks: c.result === 'fail' ? [{ what: 'the heading shows the typed words as text', result: 'fail' }] : [{ what: 'it works as described', result: 'pass' }]
    }))]
    let running = test.running ?? null
    if (run) {
      const elapsed = Date.now() - run.started
      const writing = elapsed < WRITE_MS
      const finished = writing ? 0 : Math.floor((elapsed - WRITE_MS) / STEP_MS)
      running = { only: writing ? [] : run.cases.map((c) => c.id), show: run.ids,
        progress: Object.fromEntries(run.cases.slice(0, finished).map((c) => [c.id, c.result])) }
    }
    const rec = (s as { record?: { evidence?: unknown[] } }).record
    const evidence = done.map((c) => ({
      id: `test:${c.id}`, kind: 'test', scenario: c.id, name: c.name, proves: c.behaviours,
      result: c.result === 'pass' ? 'holds' : 'fails', project_check: false,
      observed: c.result === 'fail' ? raw : 'As described',
      media: { video: VIDEO, screenshots: [c.shot] }, at: c.at, fresh: true
    }))
    return {
      ...s,
      ...(run && !(s.running ?? []).some((r) => r.command === 'test') ? { running: [...(s.running ?? []), { lock: 'run', command: 'test', pid: 1 }] } : {}),
      test: { ...test, scenarios, added, running, ...(queue.length ? { show_queue: queue } : {}) },
      ...(rec ? { record: { ...rec, evidence: [...(rec.evidence ?? []).filter((e) => !evidence.some((x) => x.id === (e as { id?: string }).id)), ...evidence] } } : {})
    } as TaskStatus
  }
}
