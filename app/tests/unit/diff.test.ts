import { describe, expect, it } from 'vitest'
import { changeFiles, fileTree, isLarge, matchesFilter, parsePatch, repoGroups, totals, treeOrder, treeRows, filesChanged } from '../../src/shared/diff'

const MODIFIED = [
  'diff --git a/src/calc.js b/src/calc.js',
  'index 1111111..2222222 100644',
  '--- a/src/calc.js',
  '+++ b/src/calc.js',
  '@@ -1,4 +1,5 @@ export function average',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  '+const c = 4',
  ' const d = 5',
  ' const e = 6',
  '@@ -20,3 +21,2 @@',
  ' x',
  '-y',
  ' z',
  ''
].join('\n')

describe('parsePatch', () => {
  it('reads a modified file with two hunks, its counts and both sides’ line numbers', () => {
    const [f] = parsePatch(MODIFIED)
    expect(f).toMatchObject({ id: 'src/calc.js', path: 'src/calc.js', status: 'modified', added: 2, removed: 2, binary: false, oldPath: null, repo: null })
    expect(f.hunks).toHaveLength(2)
    expect(f.hunks[0]).toMatchObject({ oldStart: 1, newStart: 1, section: 'export function average' })
    expect(f.hunks[0].lines.map((l) => [l.kind, l.old, l.new, l.text])).toEqual([
      ['ctx', 1, 1, 'const a = 1'],
      ['del', 2, null, 'const b = 2'],
      ['add', null, 2, 'const b = 3'],
      ['add', null, 3, 'const c = 4'],
      ['ctx', 3, 4, 'const d = 5'],
      ['ctx', 4, 5, 'const e = 6']
    ])
    expect(f.hunks[1].lines.map((l) => [l.kind, l.old, l.new])).toEqual([['ctx', 20, 21], ['del', 21, null], ['ctx', 22, 22]])
  })

  it('reads several files, added and deleted ones from /dev/null', () => {
    const text = [
      'diff --git a/new.txt b/new.txt', 'new file mode 100644', 'index 0000000..e69de29', '--- /dev/null', '+++ b/new.txt', '@@ -0,0 +1,2 @@', '+one', '+two',
      'diff --git a/gone.txt b/gone.txt', 'deleted file mode 100644', '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye', ''
    ].join('\n')
    const files = parsePatch(text)
    expect(files.map((f) => [f.path, f.status, f.added, f.removed])).toEqual([['new.txt', 'added', 2, 0], ['gone.txt', 'deleted', 0, 1]])
    expect(files[1].hunks[0].lines[0]).toMatchObject({ kind: 'del', old: 1, new: null })
  })

  it('reads a rename, with and without edits, and keeps the old path', () => {
    const text = [
      'diff --git a/docs/old.md b/docs/new.md', 'similarity index 100%', 'rename from docs/old.md', 'rename to docs/new.md',
      'diff --git a/a.js b/lib/a.js', 'similarity index 90%', 'rename from a.js', 'rename to lib/a.js', 'index 1..2 100644', '--- a/a.js', '+++ b/lib/a.js',
      '@@ -1 +1 @@', '-x', '+y', ''
    ].join('\n')
    const [pure, edited] = parsePatch(text)
    expect(pure).toMatchObject({ path: 'docs/new.md', oldPath: 'docs/old.md', status: 'renamed', added: 0, removed: 0, hunks: [] })
    expect(edited).toMatchObject({ path: 'lib/a.js', oldPath: 'a.js', status: 'renamed', added: 1, removed: 1 })
  })

  it('reads a binary file and a mode change, which have no lines', () => {
    const text = [
      'diff --git a/logo.png b/logo.png', 'new file mode 100644', 'index 0000000..abc', 'Binary files /dev/null and b/logo.png differ',
      'diff --git a/run.sh b/run.sh', 'old mode 100644', 'new mode 100755', ''
    ].join('\n')
    const [png, sh] = parsePatch(text)
    expect(png).toMatchObject({ path: 'logo.png', status: 'added', binary: true, hunks: [] })
    expect(sh).toMatchObject({ path: 'run.sh', status: 'modified', mode: { old: '100644', new: '100755' }, hunks: [] })
  })

  it('marks a line with no newline at the end, on either side', () => {
    const text = ['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1 +1 @@', '-old', '\\ No newline at end of file', '+new', '\\ No newline at end of file', ''].join('\n')
    const [f] = parsePatch(text)
    expect(f.hunks[0].lines).toEqual([
      { kind: 'del', text: 'old', old: 1, new: null, noNewline: true },
      { kind: 'add', text: 'new', old: null, new: 1, noNewline: true }
    ])
    expect([f.added, f.removed]).toEqual([1, 1])
  })

  it('reads lines that look like headers inside a hunk as lines, and quoted paths and paths with spaces', () => {
    const text = ['diff --git a/notes b/notes', '--- a/notes', '+++ b/notes', '@@ -1,2 +1,2 @@', '--- a/x', '+++ b/y', '-- two', '++ two', ''].join('\n')
    const [f] = parsePatch(text)
    expect(f.hunks[0].lines.map((l) => [l.kind, l.text])).toEqual([['del', '-- a/x'], ['add', '++ b/y'], ['del', '- two'], ['add', '+ two']])
    expect(parsePatch('diff --git "a/caf\\303\\251 menu.txt" "b/caf\\303\\251 menu.txt"\nnew file mode 100644\n')[0].path).toBe('café menu.txt')
    expect(parsePatch('diff --git a/my file.txt b/my file.txt\nold mode 100644\nnew mode 100755\n')[0].path).toBe('my file.txt')
  })

  it('reads a diff with no diff --git line, and leaves out what is not a diff', () => {
    const [f] = parsePatch('Some words first\n--- a/x.py\n+++ b/x.py\n@@ -1 +1,2 @@\n a\n+b\n… (cut: too long to show)\n')
    expect(f).toMatchObject({ path: 'x.py', status: 'modified', added: 1, removed: 0 })
    expect(f.hunks[0].lines).toHaveLength(2)
    expect(parsePatch('')).toEqual([])
  })

  it('tags a linked repository’s files with its name', () => {
    expect(parsePatch(MODIFIED, 'cli')[0]).toMatchObject({ id: 'cli:src/calc.js', repo: 'cli', path: 'src/calc.js' })
  })
})

describe('changeFiles', () => {
  it('reads each entry of flow diff --json, keeping a generated file and a cut one', () => {
    const files = changeFiles([
      { path: 'src/calc.js', status: 'M', patch: MODIFIED, truncated: true },
      { path: 'package-lock.json', status: 'M', patch: null, skim: true },
      { path: 'cli:src/login.ts', status: 'A', repo: 'cli', patch: 'diff --git a/src/login.ts b/src/login.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/login.ts\n@@ -0,0 +1 @@\n+go\n' },
      { path: 'cli:dist/out.js', status: 'D', repo: 'cli', patch: null, skim: true }
    ])
    expect(files.map((f) => [f.id, f.status, f.truncated, f.note])).toEqual([
      ['src/calc.js', 'modified', true, null],
      ['package-lock.json', 'modified', false, 'A generated file, not shown.'],
      ['cli:src/login.ts', 'added', false, null],
      ['cli:dist/out.js', 'deleted', false, 'A generated file, not shown.']
    ])
    expect(files[3].path).toBe('dist/out.js')
    expect(totals(files)).toEqual({ files: 4, added: 3, removed: 2 })
    expect(filesChanged(1)).toBe('1 file changed')
    expect(filesChanged(4)).toBe('4 files changed')
  })
})

describe('the file tree', () => {
  const files = changeFiles([
    { path: 'src/members/export.ts', patch: 'diff --git a/src/members/export.ts b/src/members/export.ts\n--- a/src/members/export.ts\n+++ b/src/members/export.ts\n@@ -1 +1 @@\n-a\n+b\n' },
    { path: 'src/members/csv.ts', patch: null, status: 'A' },
    { path: 'src/api/routes.ts', patch: null, status: 'M' },
    { path: 'README.md', patch: null, status: 'M' },
    { path: 'web/ui/components/Button.tsx', patch: null, status: 'M' }
  ])

  it('puts folders first, joins folders that hold only one folder, and sorts by name', () => {
    const tree = fileTree(files)
    expect(tree.folders.map((d) => d.name)).toEqual(['src', 'web/ui/components'])
    expect(tree.folders[0].folders.map((d) => d.name)).toEqual(['api', 'members'])
    expect(tree.folders[0].folders[1].files.map((f) => f.path)).toEqual(['src/members/csv.ts', 'src/members/export.ts'])
    expect(treeOrder(tree).map((f) => f.path)).toEqual(['src/api/routes.ts', 'src/members/csv.ts', 'src/members/export.ts', 'web/ui/components/Button.tsx', 'README.md'])
  })

  it('draws rows with depth, and leaves out what is in a closed folder', () => {
    const tree = fileTree(files)
    const all = treeRows(tree, new Set())
    expect(all.map((r) => (r.kind === 'folder' ? `${r.depth}:${r.folder.name}/` : `${r.depth}:${r.file.path.split('/').pop()}`))).toEqual([
      '0:src/', '1:api/', '2:routes.ts', '1:members/', '2:csv.ts', '2:export.ts', '0:web/ui/components/', '1:Button.tsx', '0:README.md'
    ])
    const closed = treeRows(tree, new Set([':src']))
    expect(closed.map((r) => (r.kind === 'folder' ? r.folder.name + (r.open ? '' : ' (closed)') : r.file.path))).toEqual([
      'src (closed)', 'web/ui/components', 'web/ui/components/Button.tsx', 'README.md'
    ])
  })

  it('groups by repository, the card’s own first, each in tree order with its counts', () => {
    const multi = changeFiles([
      { path: 'cli:b.ts', repo: 'cli', patch: 'diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -1 +1,2 @@\n x\n+y\n' },
      { path: 'z.ts', patch: null },
      { path: 'cli:a/a.ts', repo: 'cli', patch: null },
      { path: 'dashboard:c.ts', repo: 'dashboard', patch: null }
    ])
    const groups = repoGroups(multi)
    expect(groups.map((g) => [g.repo, g.files.map((f) => f.path), g.added])).toEqual([[null, ['z.ts'], 0], ['cli', ['a/a.ts', 'b.ts'], 1], ['dashboard', ['c.ts'], 0]])
    // The same folder name in two repositories is two folders.
    expect(fileTree(multi.filter((f) => f.repo === 'cli'), 'cli').folders[0].key).toBe('cli:a')
  })

  it('filters by every word in the path, any case', () => {
    expect(files.filter((f) => matchesFilter(f, 'MEMBERS ts')).map((f) => f.path)).toEqual(['src/members/export.ts', 'src/members/csv.ts'])
    expect(files.filter((f) => matchesFilter(f, '')).length).toBe(5)
  })

  it('calls a file over a thousand changed lines large', () => {
    const big = parsePatch(`diff --git a/big b/big\n--- a/big\n+++ b/big\n@@ -0,0 +1,1001 @@\n${'+x\n'.repeat(1001)}`)[0]
    expect(big.added).toBe(1001)
    expect(isLarge(big)).toBe(true)
    expect(isLarge(files[0])).toBe(false)
  })
})

describe('the demo changes', () => {
  it('reads every kind of file in the demo card, and the card across repositories by repository', async () => {
    const { demoDiff } = await import('../../src/main/fixtures-diff')
    const files = changeFiles(demoDiff('login-rate-limit', 'build'))
    expect(Object.fromEntries(files.map((f) => [f.path, f.status]))).toEqual({
      'api/auth/login.ts': 'modified', 'api/auth/rate-limit.ts': 'added', 'api/auth/rate-limit.test.ts': 'added', 'config/limits.json': 'modified',
      'docs/auth/login.md': 'renamed', 'api/legacy/throttle.js': 'deleted', 'web/public/locked.png': 'added', 'scripts/reset-limits.sh': 'modified',
      'api/auth/blocklist.txt': 'added', 'package-lock.json': 'modified'
    })
    expect(totals(files)).toEqual({ files: 10, added: 1255, removed: 14 })
    expect(files.find((f) => f.path === 'config/limits.json')!.hunks[0].lines.find((l) => l.noNewline)).toMatchObject({ kind: 'del', text: '}' })
    process.env.FLOW_APP_DEMO_MULTI = '1'
    expect(repoGroups(changeFiles(demoDiff('members-csv', 'build'))).map((g) => [g.repo, g.files.length])).toEqual([[null, 3], ['dashboard', 2], ['cli', 1]])
    delete process.env.FLOW_APP_DEMO_MULTI
  })
})
