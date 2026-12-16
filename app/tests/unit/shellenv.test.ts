import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { flowRun, parseShellEnv } from '../../src/main/flow'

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
