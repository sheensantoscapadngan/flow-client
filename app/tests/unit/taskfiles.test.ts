// What a card's files route serves, held to one rule on both sides: the app's (shared/taskfiles.ts, which the demo
// data serves by) against the engine's own (lib/flowhome.py task_file), asked directly.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { FixtureSource } from '../../src/main/fixtures'
import { PAGE_SUFFIXES, servedTaskFile } from '@shared/taskfiles'

const app = join(import.meta.dirname, '..', '..')
const lib = join(app, '..', 'lib')
const tmp = mkdtempSync(join(tmpdir(), 'flow-taskfiles-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

/** Everything a card's folder can hold that the app might ask for, pages and not. */
const PATHS = [
  'plan.md', 'plan-review.md', 'test-report.md', 'test-report.html', 'followup/round-1.html',
  'test-shots/T1-1-export.png', 'test-shots/T1-2-export.JPG', 'before-shots/B1-1-export.jpeg', 'screens/list.webp', 'screens/list.gif',
  'test-videos/T1.webm', 'before-videos/B1.mp4', 'test-casts/T2.cast',
  'attachments/20260101-100000-ab12-screen.png', 'attachments/20260101-100000-ab12-notes.txt', 'attachments/20260101-100000-ab12-screen',
  'logs/discuss-turn-1.log', 'logs/old/discuss-turn-1.log', 'app.log', '.app-logs/run.log',
  'walkthrough.json', 'state.json', 'events.jsonl', 'page-inputs.json', 'test-record.json', 'followup/test-record.json', 'followup/ledger.json', 'test-http/T3-orders.http',
  'prompts/review.txt', 'base-checkout/README.md', 'base-checkout/docs/shot.png', '.md', 'notes'
]

/** The engine's answer for each path that exists in a card's folder: lib/flowhome.py task_file, as the route calls it. */
function engineServes(paths: string[]): Record<string, boolean> {
  const work = join(tmp, 'work')
  const card = join(work, 'orders-export')
  mkdirSync(card, { recursive: true })
  writeFileSync(join(card, 'state.json'), '{}')
  for (const p of paths) {
    mkdirSync(dirname(join(card, p)), { recursive: true })
    writeFileSync(join(card, p), 'x')
  }
  const script = [
    'import json, sys',
    'sys.dont_write_bytecode = True',
    'sys.path.insert(0, sys.argv[1])',
    'import flowhome',
    'paths = json.loads(sys.stdin.read())',
    'print(json.dumps({p: flowhome.task_file(sys.argv[2], "/tasks/orders-export/" + p, logs=True) is not None for p in paths}))'
  ].join('\n')
  return JSON.parse(execFileSync('python3', ['-c', script, lib, work], { input: JSON.stringify(paths), encoding: 'utf8' }))
}

describe('the files route', () => {
  it('serves by the same rule in the app and in the engine', () => {
    const engine = engineServes(PATHS)
    expect(Object.fromEntries(PATHS.map((p) => [p, servedTaskFile(p)]))).toEqual(engine)
    // The rule is not empty either way: pages are served, a card's data is not.
    expect(engine['test-report.md']).toBe(true)
    expect(engine['logs/discuss-turn-1.log']).toBe(true)
    expect(engine['walkthrough.json']).toBe(false)
    // The card's test record is the one data file a page reads, and only at the top of the folder.
    expect([engine['test-record.json'], engine['followup/test-record.json']]).toEqual([true, false])
    expect(engine['state.json']).toBe(false)
  })

  it('knows the suffixes the engine names', () => {
    const src = execFileSync('python3', ['-c', 'import json, sys; sys.dont_write_bytecode = True; sys.path.insert(0, sys.argv[1]); import flowhome; print(json.dumps(sorted(flowhome.PAGE_SUFFIXES)))', lib], { encoding: 'utf8' })
    expect([...PAGE_SUFFIXES].sort()).toEqual(JSON.parse(src))
  })

  it('never reaches outside the card folder', () => {
    for (const p of ['', '../other/plan.md', 'a/../../plan.md', '/etc/x.md', 'a//b.md', './plan.md']) expect(servedTaskFile(p), p).toBe(false)
  })

  it('is what the demo data serves: every demo file answers as a real Flow would', async () => {
    const dir = join(app, 'fixtures')
    const demo = new FixtureSource(dir)
    const walk = (root: string, at = root): string[] => readdirSync(at).flatMap((n) => {
      const p = join(at, n)
      return statSync(p).isDirectory() ? walk(root, p) : [relative(root, p)]
    })
    const cards: [string, string][] = [
      ...(await demo.tasks()).map((t): [string, string] => [t.name, join(dir, t.kind === 'review' ? 'review/task' : 'task')]),
      ...readdirSync(join(dir, 'behaviour')).map((n): [string, string] => [n, join(dir, 'behaviour', n)])
    ]
    let served = 0
    let refused = 0
    for (const [card, root] of cards) {
      for (const path of walk(root)) {
        const r = await demo.file(card, path)
        expect(r.status, `${card}/${path}`).toBe(servedTaskFile(path) ? 200 : 404)
        if (r.ok) served++
        else refused++
      }
    }
    expect(served).toBeGreaterThan(20)
    expect(refused).toBeGreaterThan(5)
    expect((await demo.file('review-fix-average', 'walkthrough.json')).status).toBe(404)
  })
})
