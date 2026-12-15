import { describe, expect, it } from 'vitest'
import { parseShellEnv } from '../../src/main/flow'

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
