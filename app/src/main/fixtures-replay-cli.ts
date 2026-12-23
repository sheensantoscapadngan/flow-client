// Demo replays of tests that ran commands (design.md section 41; the ones in a page are fixtures-replay.ts). They play for
// real: `lib/flowcommands.py --plan`, what `flow replay` plays a test's commands with, in the terminal the app opened
// for it, so the demo's prompt, pauses, take-over and shell are the engine's own. The program they run is a stand-in for
// acme's `shop`, in a throwaway folder: it prints what the recording of the same command printed.
//
// The card "Export orders as JSON from the command line" (FLOW_APP_DEMO_CLI=1) replays each of its tests from its
// recording, the first as three commands, except one whose script is gone; "Export orders in every format"
// (FLOW_APP_DEMO_MANY=1) replays every recording on its page.
//
// A test moves it by hand (globalThis.flowDemoCommands(op) in the main process), for the replays asked for after:
// 'hold' (each command waits for a line once it printed its orders, and says what it got), 'gap' (a long pause before
// each command but the first), 'queue' / 'free' (it waits its turn for a test pass; it starts), 'gone' (the terminal
// can't start it), 'page' (the test looks at a page first, in a tab of Flow's browser, then runs its commands), 'plain'
// (none of these).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Waits } from '../shared/intent'
import type { CantReplayCode } from '../shared/replay'
import { page } from './fixtures-replay'
import type { ReplayCommand } from './terminals'

/** One command of a test: its step's name, and the recording it comes from (asciicast text). */
export interface DemoCommand {
  name: string
  cast: string
}
type Test = { id: string; name?: string; exchanges?: { kind?: string; cast?: { src?: string } | null }[]; checks?: unknown }

const GONE = { id: 'T10', code: 'cant_replay.script_gone' as CantReplayCode }
const PAGE_STEP = 'The orders page lists the three orders'
const PAGE_MS = 2500
const WAITS: Waits = { res: 'app', what: { code: 'running.test' } }

/** The demo's `shop`: prints what the recording of this command printed, as fast as it did, and exits as it did. */
const SHOP = `#!/usr/bin/env python3
"""shop: acme's shop, for the demo. It prints what the recording of this command printed."""
import json, os, sys, time
here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
cast = json.load(open(os.path.join(here, "casts.json"))).get(" ".join(sys.argv[1:]))
if not cast:
    sys.exit("shop: orders are exported with: shop orders export [--format csv|json]")
lines = cast.splitlines()
at = 0
for when, kind, text in (json.loads(x) for x in lines[1:]):
    if kind == "o":
        time.sleep(min(0.5, max(0, when - at)))
        at = when
        sys.stdout.write(text.replace("\\r\\n", "\\n"))
        sys.stdout.flush()
if os.environ.get("SHOP_ASKS"):
    print("Anything else to export?")
    print("Exporting %s too" % input())
sys.exit(json.loads(lines[0])["flow"]["exit"])
`

/** lib/flowcommands.py, of the engine this app runs or the checkout it was built in. */
function player(): string {
  const near: string[] = [process.env.FLOW_APP_ENGINE ?? '', process.resourcesPath ? join(process.resourcesPath, 'flow') : '']
  for (let dir = __dirname, i = 0; i < 6; i++, dir = dirname(dir)) near.push(dir)
  const found = near.filter(Boolean).map((d) => join(d, 'lib', 'flowcommands.py')).find((p) => existsSync(p))
  if (!found) throw new Error('This demo has no replay player in it.')
  return found
}

interface Run {
  card: string
  scenario: string
  n: number
  state: string
  gate: string | null
  /** Its page step before its commands, and the made-up browser tab that is in. */
  tab: string | null
}
type State = { state: string; step: number; of: number; pid: number; started: string; name?: string; reason?: string; message?: string; differs?: string; after?: string | null }

export class DemoCommandReplay {
  private run: Run | null = null
  private n = 0
  private ops = new Set<string>()
  private folder: string | null = null
  private closed = false

  /** `cast`: a recording of a card, by its path in the card's folder (null: not there); `made`: the tests of a card
   * whose page is made up as it is asked for. */
  constructor(private cast: (card: string, src: string) => string | null, private made: (card: string) => Record<string, DemoCommand[]> | null) {
    ;(globalThis as { flowDemoCommands?: (op: string) => unknown }).flowDemoCommands = (op) => this.hook(op)
  }

  private hook(op: string) {
    if (op === 'plain') this.ops.clear()
    else if (op === 'free') {
      this.ops.delete('queue')
      if (this.run?.gate) writeFileSync(this.run.gate, '')
    } else this.ops.add(op)
    return this.read()
  }

  /** Whether this card's tests ran commands here. */
  covers = (card: string, tests: Test[]): boolean => card === 'shop-cli-export' ? tests.length > 0 : this.made(card) !== null

  private commands(card: string, tests: Test[]): Record<string, { name: string; steps: DemoCommand[] }> {
    const made = this.made(card)
    if (made) return Object.fromEntries(Object.entries(made).map(([id, steps]) => [id, { name: steps[0].name, steps }]))
    const step = (name: string, src: string): DemoCommand[] => {
      const cast = this.cast(card, src)
      return cast ? [{ name, cast }] : []
    }
    return Object.fromEntries(tests.map((t) => {
      const steps = (t.exchanges ?? []).flatMap((x) => (x.kind === 'cli' && x.cast?.src ? step(t.name ?? '', x.cast.src) : []))
      if (t.id === 'T1') steps.push(...step('Only the paid orders are printed', 'test-casts/T4-status.cast'), ...step('An unknown format is refused', 'test-casts/T3-unknown.cast'))
      if (t.id === 'T1' && steps[0]) steps[0] = { ...steps[0], name: 'Every order is printed as JSON' }
      return [t.id, { name: t.name ?? '', steps }]
    }))
  }

  private read(): State | null {
    try {
      const s = this.run ? (JSON.parse(readFileSync(this.run.state, 'utf8')) as State) : null
      // Its page step is before the commands the player counts.
      return s && this.run?.tab ? { ...s, step: s.step + 1, of: s.of + 1 } : s
    } catch {
      return null
    }
  }

  /** As GET /api/tasks/<t>/replay?terminal=1 (lib/flowplay.py view). */
  view(card: string, tests: Test[]) {
    const run = this.run?.card === card ? this.run : null
    const s = run && this.read()
    const listed = Object.entries(this.commands(card, tests)).map(([id, { name, steps }]) => {
      if (id === GONE.id && card === 'shop-cli-export') return [id, { name, replayable: false, reason: { code: GONE.code, fields: {} }, why: '' }]
      if (!steps.length) return [id, { name, replayable: false, reason: { code: 'cant_replay.not_run', fields: {} }, why: '' }]
      const mine = s && run.scenario === id ? run : null
      const page = mine ? Boolean(mine.tab) : this.ops.has('page')
      return [id, { name, replayable: true, steps: [...(page ? [PAGE_STEP] : []), ...steps.map((x) => x.name)], commands: [...(page ? [null] : []), ...steps.map((x) => commandOf(x.cast))], page,
        ...(mine ? { last: { ...s, pid: undefined, run: `demo-commands-${mine.n}`, terminal: true, current: true, ...(mine.tab ? { tab: mine.tab } : {}) } } : {}) }]
    })
    const waits = run?.gate && !run.tab && !existsSync(run.gate) ? { waits: WAITS } : {}
    const now = s?.state === 'playing' ? { state: 'playing', step: s.step, of: s.of, ...waits, ...(run?.tab ? { tab: run.tab } : {}) } : s?.state === 'taken_over' && !this.closed ? { state: 'yours' } : null
    return { offered: true, why_not: null, reason: null, every: true, now: now && { ...now, scenario: run!.scenario, name: '' }, tests: Object.fromEntries(listed) }
  }

  /** As POST /api/tasks/<t>/replay/terminal. */
  start(card: string, scenario: string, tests: Test[]): ReplayCommand {
    if (this.ops.has('gone')) throw new Error('Can’t replay this test: the folder it ran in is gone.')
    const found = this.commands(card, tests)[scenario]
    if (!found?.steps.length) throw new Error('Nothing to replay yet: this test hasn’t run to its end.')
    const folder = (this.folder ??= mkdtempSync(join(tmpdir(), 'flow-demo-shop-')))
    mkdirSync(join(folder, 'bin'), { recursive: true })
    const kept = join(folder, 'casts.json')
    const casts = existsSync(kept) ? (JSON.parse(readFileSync(kept, 'utf8')) as Record<string, string>) : {}
    for (const s of found.steps) casts[commandOf(s.cast).split(' ').slice(1).join(' ')] = s.cast
    writeFileSync(kept, JSON.stringify(casts))
    writeFileSync(join(folder, 'bin', 'shop'), SHOP)
    chmodSync(join(folder, 'bin', 'shop'), 0o755)
    const n = ++this.n
    const tab = this.ops.has('page') ? `demo-commands-page-${n}` : null
    const gate = tab || this.ops.has('queue') ? join(folder, `go-${n}`) : null
    this.run = { card, scenario, n, state: join(folder, `state-${n}.json`), gate, tab }
    if (tab && !this.ops.has('queue')) setTimeout(() => writeFileSync(gate!, ''), PAGE_MS)
    this.closed = false
    const plan = join(folder, `plan-${n}.json`)
    writeFileSync(plan, JSON.stringify({
      state: this.run.state, folder, gate, pace: this.ops.has('gap') ? 600 : 0.8,
      // The shell a take-over gives is plain, with an invented prompt: it never shows this computer's or person's name.
      env: { SHELL: '/bin/sh', PS1: 'tester@build-box shop$ ', ENV: '', ...(this.ops.has('hold') ? { SHOP_ASKS: '1' } : {}) },
      steps: found.steps.map((s) => ({ name: s.name, argv: commandOf(s.cast).split(' '), exit: (JSON.parse(s.cast.slice(0, s.cast.indexOf('\n'))) as { flow: { exit: number } }).flow.exit }))
    }))
    return { argv: ['/usr/bin/env', 'python3', player(), '--plan', plan], cwd: folder }
  }

  /** The invented page a demo replay's page step looks at; null for a tab that is not its own. */
  standIn(card: string, tab: string): { url: string; html: string } | null {
    if (this.run?.card !== card || !tab.startsWith('demo-commands-page-')) return null
    return page('/orders', 'Orders', '<h1>Orders</h1><div class="card"><table><tr><th>Order</th><th>Email</th><th>Total</th></tr>'
      + '<tr><td>ABC-101</td><td>tester@example.com</td><td>42.00</td></tr><tr><td>ABC-102</td><td>ada@example.com</td><td>18.50</td></tr>'
      + '<tr><td>ABC-103</td><td>lin@example.com</td><td>7.25</td></tr></table></div>')
  }

  /** As POST /api/tasks/<t>/replay/stop: the process that plays it is told, as the engine tells its own. */
  stop(card: string, takeOver: boolean): { result: string } {
    const s = this.run?.card === card ? this.read() : null
    if (!s) return { result: 'not running' }
    if (!takeOver) {
      const was = s.state
      this.closed = true
      if (was !== 'playing') return { result: was === 'taken_over' ? 'closed' : 'not running' }
    }
    try {
      process.kill(s.pid, takeOver ? 'SIGUSR1' : 'SIGTERM')
    } catch {
      return { result: 'not running' }
    }
    return { result: takeOver ? 'taken_over' : 'stopped' }
  }
}

/** The command a recording is of. */
const commandOf = (cast: string) => (JSON.parse(cast.slice(0, cast.indexOf('\n'))) as { command: string }).command
