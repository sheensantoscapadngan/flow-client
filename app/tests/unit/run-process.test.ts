// runProcess (src/main/ssh.ts): a child that exits without reading its input must not crash the main process. The
// write's EPIPE used to surface as an uncaught exception (gate 10).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runProcess } from '../../src/main/ssh'

describe('runProcess', () => {
  const uncaught: unknown[] = []
  const hear = (e: unknown) => void uncaught.push(e)
  beforeEach(() => {
    uncaught.length = 0
    process.on('uncaughtException', hear)
    process.on('unhandledRejection', hear)
  })
  afterEach(() => {
    process.off('uncaughtException', hear)
    process.off('unhandledRejection', hear)
  })

  it('resolves with the exit code when the child exits without reading a large input', async () => {
    // Far more than a pipe holds, so the write is still going when the child has gone.
    const input = 'x'.repeat(8 * 1024 * 1024)
    for (let i = 0; i < 5; i++) {
      const r = await runProcess('/bin/sh', ['-c', 'echo gone >&2; exit 3'], process.env, input, 10_000)
      expect(r.code).toBe(3)
      expect(r.stderr).toContain('gone')
    }
    // Any late error from the pipe would land by now.
    await new Promise((r) => setTimeout(r, 100))
    expect(uncaught).toEqual([])
  })

  it('still hands the input to a child that reads it', async () => {
    const r = await runProcess('/bin/sh', ['-c', 'wc -c'], process.env, 'hello', 10_000)
    expect(r.code).toBe(0)
    expect(r.stdout.trim()).toBe('5')
  })
})
