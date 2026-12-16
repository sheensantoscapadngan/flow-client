// A check's own fix on This Mac (SetupRunner's "rest" and "link" steps), run with stand-in commands: the page's Fix
// and the Runs on menu's Fix reach doctor's action whatever step the check belongs to, and a script runs through sh.
import { describe, expect, it } from 'vitest'
import { SetupRunner } from '../../src/main/setup'
import type { SetupProbe } from '../../src/shared/setup'
import type { DoctorItem } from '../../src/shared/types'

const ENGINE = '/Users/tester/Library/Application Support/Flow/engine/abc'
const item = (id: string, level: DoctorItem['level'], argv: string[] | null): DoctorItem =>
  ({ id, level, area: 'install', message: id, fix: null, required: true, action: argv ? { kind: 'command', argv } : null })

class Runner extends SetupRunner {
  ran: string[][] = []
  constructor(private probed: SetupProbe) {
    super({ askpass: '', engine: () => ({ root: probed.engine, error: null }), openExternal: () => {} })
  }
  override async probe(): Promise<SetupProbe> {
    this.last = this.probed
    return this.probed
  }
  protected override async exec(argv: string[]) {
    this.ran.push(argv)
    return { code: 0, out: '' }
  }
}

const probe = (doctor: DoctorItem[], terminalCheckout: string | null = null): SetupProbe =>
  ({ clt: true, engine: ENGINE, doctor, brew: true, containerApp: 'OrbStack', terminalCheckout })

describe("a check's fix on This Mac", () => {
  it("runs doctor's install.sh for Flow in Terminal, through sh", async () => {
    const r = new Runner(probe([item('install.link', 'warn', [`${ENGINE}/install.sh`]), item('tool.git', 'ok', null)]))
    expect(await r.run('rest', { item: 'install.link' }, () => {})).toEqual({ ok: true })
    expect(r.ran).toEqual([['/bin/sh', `${ENGINE}/install.sh`]])
    expect(await r.run('rest', { item: 'tool.git' }, () => {})).toMatchObject({ ok: false })
  })

  it("leaves a developer's checkout alone when it is linked, and runs its own install.sh when its skills aren't", async () => {
    const checkout = '/Users/tester/src/flow'
    const fine = new Runner(probe([item('install.link', 'ok', [`${ENGINE}/install.sh`])], checkout))
    expect(await fine.run('link', {}, () => {})).toEqual({ ok: true })
    expect(fine.ran).toEqual([])
    const skills = new Runner(probe([item('install.link', 'ok', [`${ENGINE}/install.sh`]),
      item('install.skills.claude', 'warn', [`${checkout}/install.sh`])], checkout))
    expect(await skills.run('link', {}, () => {})).toEqual({ ok: true })
    expect(skills.ran).toEqual([['/bin/sh', `${checkout}/install.sh`]])
  })
})
