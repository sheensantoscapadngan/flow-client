import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { filesToWatch, stamp, watchForUpdate } from '../../src/main/updated'

const dirs: string[] = []
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'flow-app-updated-'))
  dirs.push(d)
  return d
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20))
}

describe('noticing a new build on disk', () => {
  it('watches the archive and Info.plist when packaged, nothing in dev, and the test file when given', () => {
    expect(filesToWatch(true, '/A/Flow.app/Contents/Resources', {})).toEqual(['/A/Flow.app/Contents/Resources/app.asar', '/A/Flow.app/Contents/Info.plist'])
    expect(filesToWatch(false, '/x', {})).toEqual([])
    expect(filesToWatch(false, '/x', { FLOW_APP_WATCH_FILE: '/t/f' })).toEqual(['/t/f'])
  })

  it('fires once when the file is replaced, not while it is missing mid-copy', async () => {
    const f = join(temp(), 'app.asar')
    writeFileSync(f, 'one')
    const seen: string[] = []
    const stop = watchForUpdate([f], (x) => seen.push(x), 10)
    await new Promise((r) => setTimeout(r, 60))
    expect(seen).toEqual([])
    unlinkSync(f)
    await new Promise((r) => setTimeout(r, 60))
    expect(seen).toEqual([])
    writeFileSync(f, 'two, longer')
    await until(() => seen.length > 0)
    writeFileSync(f, 'three')
    await new Promise((r) => setTimeout(r, 60))
    expect(seen).toEqual([f])
    stop()
  })

  it('stamps a missing file as null', () => {
    expect(stamp(join(temp(), 'nope'))).toBeNull()
  })
})
