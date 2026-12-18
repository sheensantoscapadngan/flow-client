import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { flowArgs, flowRun, parseShellEnv } from '../../src/main/flow'

const launcher = join(import.meta.dirname, '..', '..', '..', 'lib', 'flowboot.py')

describe('parseShellEnv', () => {
  it('reads the variables after the marker and skips what startup files printed before it', () => {
    const out = 'Welcome back!\nnvm: using v22\n__FLOW_ENV_START__PATH=/Users/x/.nvm/versions/node/v22/bin:/usr/bin\0HOME=/Users/x\0'
    expect(parseShellEnv(out)).toEqual({ PATH: '/Users/x/.nvm/versions/node/v22/bin:/usr/bin', HOME: '/Users/x' })
  })

  it('keeps values that contain = and newlines', () => {
    expect(parseShellEnv('__FLOW_ENV_START__A=b=c\0B=line1\nline2\0')).toEqual({ A: 'b=c', B: 'line1\nline2' })
  })

  it('is null when the marker never came, so the caller falls back', () => {
    expect(parseShellEnv('zsh: command not found: nvm\n')).toBeNull()
  })
})

describe('flowRun', () => {
  it('runs flow without its terminal reminders, so a `run flow sync push` note never stands in for an error (issue #9)', async () => {
    process.env.FLOW_APP_INHERIT_ENV = '1'
    const script = join(mkdtempSync(join(tmpdir(), 'flowrun-')), 'flow')
    writeFileSync(script, 'import os\nprint(os.environ.get("FLOW_NO_UPDATE_NOTICE"))\n')
    expect((await flowRun(script, [])).stdout.trim()).toBe('1')
  })
})

describe('flowArgs', () => {
  /** An engine folder with a bin/flow that prints how it was started, and the launcher when `boot`. */
  function engine(boot: boolean): string {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'flowargs-')))
    mkdirSync(join(root, 'bin'))
    writeFileSync(join(root, 'bin', 'flow'), 'import sys\nprint(__name__, __file__, sys.argv[0], sys.argv[1:])\n')
    if (boot) {
      mkdirSync(join(root, 'lib'))
      copyFileSync(launcher, join(root, 'lib', 'flowboot.py'))
    }
    return root
  }

  it('starts flow through the engine\'s launcher, which keeps bin/flow\'s compiled code in the cache', async () => {
    process.env.FLOW_APP_INHERIT_ENV = '1'
    const root = engine(true)
    const flow = join(root, 'bin', 'flow')
    expect(flowArgs(flow)).toEqual([join(root, 'lib', 'flowboot.py'), flow])
    const cache = join(root, 'cache')
    const r = await flowRun(flow, ['status', '--json'], undefined, { FLOW_CACHE_DIR: cache })
    expect(r.stdout.trim()).toBe(`__main__ ${flow} ${flow} ['status', '--json']`)
    expect(readdirSync(join(cache, 'boot'))).toHaveLength(1)
  })

  it('runs bin/flow itself for an engine without the launcher (an older checkout, a stand-in)', async () => {
    process.env.FLOW_APP_INHERIT_ENV = '1'
    const flow = join(engine(false), 'bin', 'flow')
    expect(flowArgs(flow)).toEqual([flow])
    expect((await flowRun(flow, ['version'])).stdout.trim()).toBe(`__main__ ${flow} ${flow} ['version']`)
  })
})
