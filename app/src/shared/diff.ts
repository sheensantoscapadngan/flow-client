// The change as the Changes view shows it (design.md section 27): `flow diff --json`'s files, each patch read from git's
// unified diff into files, hunks and numbered lines, and the files as a folder tree. Pure, so the view only draws.

/** One file as `flow diff --json` lists it. `patch` is null when flow leaves it out (a generated file). A linked
 * repository's file has `repo`, its `path` is `repo:path`, and the paths inside its patch are that repository's own. */
export interface PatchEntry {
  path: string
  repo?: string | null
  /** git's status letter: A, M, D, R. */
  status?: string
  patch: string | null
  skim?: boolean
  truncated?: boolean
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed'

export interface DiffLine {
  kind: 'add' | 'del' | 'ctx'
  text: string
  /** The line's number before and after the change; null on the side it is not on. */
  old: number | null
  new: number | null
  /** git's "\ No newline at end of file" after this line. */
  noNewline?: boolean
}

export interface Hunk {
  /** The `@@ -a,b +c,d @@` line as git wrote it. */
  header: string
  /** What git names after the range: the function or block the hunk is in, often empty. */
  section: string
  oldStart: number
  newStart: number
  lines: DiffLine[]
}

export interface DiffFile {
  /** Unique across the change: the repository's name, then the path. */
  id: string
  /** The linked repository the file is in; null for the card's own. */
  repo: string | null
  path: string
  /** The path before a rename. */
  oldPath: string | null
  status: FileStatus
  binary: boolean
  /** A changed file mode (100644 → 100755). */
  mode: { old: string; new: string } | null
  added: number
  removed: number
  hunks: Hunk[]
  /** Why there is no patch to show (a generated file). */
  note: string | null
  /** The patch was cut, too long to show in full. */
  truncated: boolean
}

const STATUS: Record<string, FileStatus> = { A: 'added', D: 'deleted', R: 'renamed', C: 'added' }

/** A path git quoted ("a/f\303\266o bar") back as it is; others as they are. */
function unquote(p: string): string {
  if (!p.startsWith('"') || !p.endsWith('"')) return p
  const bytes: number[] = []
  const body = p.slice(1, -1)
  const ESC: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 }
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c !== '\\') {
      bytes.push(...new TextEncoder().encode(c))
      continue
    }
    const oct = /^[0-7]{3}/.exec(body.slice(i + 1))
    if (oct) {
      bytes.push(parseInt(oct[0], 8))
      i += 3
    } else {
      bytes.push(ESC[body[i + 1]] ?? body.charCodeAt(i + 1))
      i++
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

/** A `---`/`+++` or rename path without its a/ or b/ prefix; null for /dev/null. */
function side(raw: string): string | null {
  const p = unquote(raw.replace(/\t.*$/, '').trim())
  if (p === '/dev/null') return null
  return /^[abciow]\//.test(p) ? p.slice(2) : p
}

/** The two paths of a `diff --git a/x b/y` line. Unquoted paths with spaces are split where both halves agree. */
function gitPaths(rest: string): [string, string] | null {
  if (rest.includes('"')) {
    const q = /^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/.exec(rest)
    return q ? [side(q[1])!, side(q[2])!] : null
  }
  // a/one two b/one two: the " b/" where both sides name the same file; else (a rename) the last one.
  const cuts = [...rest.matchAll(/ b\//g)].map((m) => m.index!)
  const at = cuts.find((i) => rest.slice(2, i) === rest.slice(i + 3)) ?? cuts.pop()
  return at == null ? null : [rest.slice(2, at), rest.slice(at + 3)]
}

function blank(repo: string | null, path: string): DiffFile {
  return { id: '', repo, path, oldPath: null, status: 'modified', binary: false, mode: null, added: 0, removed: 0, hunks: [], note: null, truncated: false }
}

/** The file once all its lines are read. Its paths: a rename's lines first, then ---/+++ (null: /dev/null), then the
 * `diff --git` line; a side that is /dev/null makes it added or deleted. */
function done(f: DiffFile, head: [string, string] | null, from: string | null | undefined, to: string | null | undefined): DiffFile {
  const before = from !== undefined ? from : (head?.[0] ?? null)
  const after = to !== undefined ? to : (head?.[1] ?? null)
  f.path = after ?? before ?? f.path
  if (f.status === 'modified') {
    if (before == null && after != null) f.status = 'added'
    else if (after == null && before != null) f.status = 'deleted'
    else if (before != null && before !== after) f.status = 'renamed'
  }
  if (f.status === 'renamed' && before !== f.path) f.oldPath = before
  f.id = (f.repo ? f.repo + ':' : '') + f.path
  return f
}

/**
 * Every file in a unified diff (`git diff`, any number of files), with its status, counts and numbered lines. A file
 * has `repo` when the diff is a linked repository's. Lines that are not part of a file or a hunk are skipped.
 */
export function parsePatch(text: string, repo: string | null = null): DiffFile[] {
  const out: DiffFile[] = []
  const lines = text.split('\n')
  let f: DiffFile | null = null
  let head: [string, string] | null = null
  let from: string | null | undefined
  let to: string | null | undefined
  let renameFrom: string | null = null
  let renameTo: string | null = null
  let hunk: Hunk | null = null
  let oldLeft = 0
  let newLeft = 0
  let o = 0
  let n = 0
  const finish = () => {
    if (!f) return
    out.push(done(f, head, renameFrom ?? from, renameTo ?? to))
    f = null
    hunk = null
  }
  const start = () => {
    finish()
    f = blank(repo, '')
    head = null
    from = to = undefined
    renameFrom = renameTo = null
  }
  for (const raw of lines) {
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const h: Hunk = hunk
      const c = l[0]
      if (c === '+') {
        h.lines.push({ kind: 'add', text: l.slice(1), old: null, new: n++ })
        f!.added++
        newLeft--
        continue
      }
      if (c === '-') {
        h.lines.push({ kind: 'del', text: l.slice(1), old: o++, new: null })
        f!.removed++
        oldLeft--
        continue
      }
      if (c === ' ' || l === '') {
        h.lines.push({ kind: 'ctx', text: l.slice(1), old: o++, new: n++ })
        oldLeft--
        newLeft--
        continue
      }
      if (c === '\\') {
        const last = h.lines[h.lines.length - 1]
        if (last) last.noNewline = true
        continue
      }
      // Anything else ends the hunk early (a diff cut short); it is read below as what it is.
      oldLeft = newLeft = 0
    }
    if (l.startsWith('\\') && hunk) {
      const h: Hunk = hunk
      const last = h.lines[h.lines.length - 1]
      if (last) last.noNewline = true
      continue
    }
    if (l.startsWith('diff --git ')) {
      start()
      head = gitPaths(l.slice('diff --git '.length))
      continue
    }
    // A diff with no `diff --git` line (`diff -u`): a file starts at its --- line.
    if (l.startsWith('--- ') && (!f || hunk)) start()
    if (!f) continue
    const file: DiffFile = f
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(l)
    if (m) {
      o = Number(m[1])
      n = Number(m[3])
      oldLeft = m[2] == null ? 1 : Number(m[2])
      newLeft = m[4] == null ? 1 : Number(m[4])
      hunk = { header: l, section: m[5].trim(), oldStart: o, newStart: n, lines: [] }
      file.hunks.push(hunk)
      continue
    }
    if (hunk) continue
    if (l.startsWith('--- ')) from = side(l.slice(4))
    else if (l.startsWith('+++ ')) to = side(l.slice(4))
    else if (l.startsWith('new file mode ')) file.status = 'added'
    else if (l.startsWith('deleted file mode ')) file.status = 'deleted'
    else if (l.startsWith('old mode ')) file.mode = { old: l.slice(9).trim(), new: file.mode?.new ?? '' }
    else if (l.startsWith('new mode ')) file.mode = { old: file.mode?.old ?? '', new: l.slice(9).trim() }
    else if (l.startsWith('rename from ')) (renameFrom = unquote(l.slice(12)), (file.status = 'renamed'))
    else if (l.startsWith('rename to ')) (renameTo = unquote(l.slice(10)), (file.status = 'renamed'))
    else if (l.startsWith('copy from ')) renameFrom = unquote(l.slice(10))
    else if (l.startsWith('copy to ')) (renameTo = unquote(l.slice(8)), (file.status = 'added'))
    else if (l.startsWith('Binary files ') || l === 'GIT binary patch') file.binary = true
  }
  finish()
  return out
}

/**
 * The change's files from `flow diff --json`: each entry's patch read, and a file flow lists without one (a generated
 * file) kept, with why it has nothing to show.
 */
export function changeFiles(entries: PatchEntry[]): DiffFile[] {
  const out: DiffFile[] = []
  for (const e of entries) {
    const repo = e.repo || null
    const parsed = e.patch ? parsePatch(e.patch, repo) : []
    if (parsed.length) {
      for (const f of parsed) out.push({ ...f, truncated: Boolean(e.truncated) })
      continue
    }
    const path = repo && e.path.startsWith(repo + ':') ? e.path.slice(repo.length + 1) : e.path
    if (!path) continue
    const f = blank(repo, path)
    f.id = (repo ? repo + ':' : '') + path
    f.status = STATUS[(e.status ?? 'M')[0]] ?? 'modified'
    f.note = e.skim ? 'A generated file, not shown.' : 'Nothing to show for this file.'
    out.push(f)
  }
  return out
}

/** How many files changed and how many lines were added and removed. */
export function totals(files: DiffFile[]): { files: number; added: number; removed: number } {
  return files.reduce((t, f) => ({ files: t.files + 1, added: t.added + f.added, removed: t.removed + f.removed }), { files: 0, added: 0, removed: 0 })
}

/** Past this many changed lines a file starts folded, with Show diff. */
export const LARGE_FILE = 1000

export const isLarge = (f: DiffFile): boolean => f.added + f.removed > LARGE_FILE

/** "3 files changed", "1 file changed". */
export const filesChanged = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'} changed`

/** Whether a file's path has every word of the filter in it (any case, in any order). */
export function matchesFilter(f: DiffFile, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  const hay = `${f.repo ?? ''}:${f.path} ${f.oldPath ?? ''}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

// ------------------------------------------------------------------------------------------------ the folder tree

export interface Folder {
  /** Unique: the repository's name, then the folder's path. */
  key: string
  /** The folder's name, or several folders that hold only each other, as one ("src/members"). */
  name: string
  folders: Folder[]
  files: DiffFile[]
}

/** The files as folders, folders first and then files, each by name; a chain of folders with one child is one row. */
export function fileTree(files: DiffFile[], repo: string | null = null): Folder {
  const root: Folder = { key: (repo ?? '') + ':', name: '', folders: [], files: [] }
  for (const f of files) {
    const parts = f.path.split('/')
    let at = root
    for (let i = 0; i < parts.length - 1; i++) {
      const key = (repo ?? '') + ':' + parts.slice(0, i + 1).join('/')
      let next = at.folders.find((d) => d.key === key)
      if (!next) at.folders.push((next = { key, name: parts[i], folders: [], files: [] }))
      at = next
    }
    at.files.push(f)
  }
  const tidy = (d: Folder): Folder => {
    let cur = d
    // A folder holding only one folder joins it.
    while (cur !== root && cur.files.length === 0 && cur.folders.length === 1) {
      const only: Folder = cur.folders[0]
      cur = { ...only, name: cur.name + '/' + only.name }
    }
    return {
      ...cur,
      folders: cur.folders.map(tidy).sort((a, b) => a.name.localeCompare(b.name)),
      files: [...cur.files].sort((a, b) => baseName(a).localeCompare(baseName(b)))
    }
  }
  return tidy(root)
}

/** The file's own name, without its folders. */
export const baseName = (f: DiffFile): string => f.path.split('/').pop()!

export type TreeRow = { kind: 'folder'; folder: Folder; depth: number; open: boolean } | { kind: 'file'; file: DiffFile; depth: number }

/** The tree as rows to draw, top to bottom, leaving out what is inside a closed folder. */
export function treeRows(root: Folder, closed: ReadonlySet<string>, depth = 0): TreeRow[] {
  const rows: TreeRow[] = []
  for (const d of root.folders) {
    const open = !closed.has(d.key)
    rows.push({ kind: 'folder', folder: d, depth, open })
    if (open) rows.push(...treeRows(d, closed, depth + 1))
  }
  for (const f of root.files) rows.push({ kind: 'file', file: f, depth })
  return rows
}

/** Every file in tree order (folders first, by name), whatever is closed: the order the diffs are stacked in. */
export function treeOrder(root: Folder): DiffFile[] {
  return [...root.folders.flatMap(treeOrder), ...root.files]
}

export interface RepoGroup {
  /** null: the card's own repository. */
  repo: string | null
  files: DiffFile[]
  tree: Folder
  added: number
  removed: number
}

/** The files by repository, the card's own first, each as a tree and in tree order. */
export function repoGroups(files: DiffFile[]): RepoGroup[] {
  const names: (string | null)[] = []
  for (const f of files) if (!names.includes(f.repo)) names.push(f.repo)
  names.sort((a, b) => (a === null ? -1 : b === null ? 1 : 0))
  return names.map((repo) => {
    const tree = fileTree(files.filter((f) => f.repo === repo), repo)
    const mine = treeOrder(tree)
    const t = totals(mine)
    return { repo, files: mine, tree, added: t.added, removed: t.removed }
  })
}
