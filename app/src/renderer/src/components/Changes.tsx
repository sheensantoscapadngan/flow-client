// The change, file by file (design.md section 27): how many files and lines it changes, the files as a tree to click
// through (by repository when the card spans several), and every file's diff stacked beside it, each under a header
// that stays in view. View changes in the card's `⋯` menu opens it over the card's body; Esc closes it.
import { code as shiki } from '@streamdown/code'
import { ChevronRight, FileDiff, FileMinus, FilePlus, FileSymlink, Folder, Search, X } from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { ThemedToken } from 'shiki'
import {
  baseName, changeFiles, filesChanged, isLarge, matchesFilter, repoGroups, totals, treeRows,
  type DiffFile, type DiffLine, type FileStatus, type PatchEntry
} from '../../../shared/diff'
import { plainError } from '../../../shared/errors'
import { languageOf } from '../ai-elements/code-block'
import { flow } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { Column } from '../ui/column'
import { typingIn, useEscape } from '../ui/escape'
import { Banner, EmptyState } from '../ui/feedback'

/** An earlier round to see the changes since (design.md section 29): the commit it reviewed, and how it is named
 * ("Since your last review", "Since sam's review") with how many commits came after. */
export interface SinceRound {
  label: string
  since: string
  commits?: number | null
}

/** The branch's changes over the card's body. `own`: the card's own repository's name, for a card across several.
 * `round`: an earlier review round, for the switch between all changes and only what changed since it. */
export function Changes({ task, own, onClose, round, startSince }: { task: string; own?: string | null; onClose: () => void; round?: SinceRound | null; startSince?: boolean }) {
  const [mode, setMode] = useState<'all' | 'since'>(round && startSince ? 'since' : 'all')
  const [loaded, setLoaded] = useState<Partial<Record<'all' | 'since', { entries: PatchEntry[] | null; error: string | null }>>>({})
  const since = mode === 'since' && round ? round.since : null
  useEffect(() => {
    let live = true
    flow().diff(task, since).then((d) => live && setLoaded((m) => ({ ...m, [mode]: { entries: d, error: null } })),
      (e) => live && setLoaded((m) => ({ ...m, [mode]: { entries: null, error: plainError(e) } })))
    return () => {
      live = false
    }
  }, [task, since, mode])
  const entries = loaded[mode]?.entries ?? null
  const error = loaded[mode]?.error ?? null
  useEscape(onClose)
  const files = useMemo(() => (entries ? changeFiles(entries) : null), [entries])
  const sum = files ? totals(files) : null
  const repos = files ? new Set(files.map((f) => f.repo)).size : 0
  return (
    <div className="fixed inset-x-0 top-10 bottom-0 z-20 flex flex-col bg-bg" role="dialog" aria-label="Changes" data-testid="changes">
      <div className="flex h-10 flex-none items-center gap-3 border-b border-border px-4">
        <h2 className="m-0 text-[13px] font-medium">Changes</h2>
        {round && (
          <div className="segmented small" role="radiogroup" aria-label="Which changes" data-testid="changes-since">
            <button type="button" role="radio" aria-checked={mode === 'all'} className={mode === 'all' ? 'on' : ''} onClick={() => setMode('all')} data-testid="changes-all">All changes</button>
            <button type="button" role="radio" aria-checked={mode === 'since'} className={mode === 'since' ? 'on' : ''} onClick={() => setMode('since')} data-testid="changes-since-round">
              {round.label}{round.commits ? ` (${round.commits} commit${round.commits === 1 ? '' : 's'})` : ''}
            </button>
          </div>
        )}
        {sum && sum.files > 0 && (
          <span className="flex items-center gap-2 text-[12px] text-muted" data-testid="changes-summary">
            <span>{filesChanged(sum.files)}{repos > 1 ? ` in ${repos} repositories` : ''}</span>
            <Counts added={sum.added} removed={sum.removed} />
          </span>
        )}
        <span className="flex-1" />
        <span className="hidden text-[12px] text-faint sm:inline">
          <kbd className="font-sans">J</kbd> <kbd className="font-sans">K</kbd> next and previous file · <kbd className="font-sans">Esc</kbd> to close
        </span>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X /></Button>
      </div>
      <div className="flex min-h-0 flex-1">
        {error ? <Banner className="m-4 h-fit flex-1">{error}</Banner>
          : files === null ? <div className="p-4 text-[13px] text-muted">Loading…</div>
          : files.length === 0 ? (mode === 'since'
            ? <EmptyState className="flex-1" title="Nothing changed since" line="No new commits touch the code since that review." />
            : <EmptyState className="flex-1" title="No changes yet" line="This branch has no changes from its base." />)
          : <Explorer key={mode} files={files} own={own ?? null} />}
      </div>
    </div>
  )
}

function Counts({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn('inline-flex flex-none gap-1.5 font-mono text-[11.5px] tabular-nums', className)} data-testid="counts">
      <span className="text-ready">+{added.toLocaleString()}</span>
      <span className="text-failed">−{removed.toLocaleString()}</span>
    </span>
  )
}

const STATUS_ICON: Record<FileStatus, { icon: typeof FileDiff; tone: string; label: string }> = {
  added: { icon: FilePlus, tone: 'text-ready', label: 'Added' },
  deleted: { icon: FileMinus, tone: 'text-failed', label: 'Deleted' },
  modified: { icon: FileDiff, tone: 'text-needs', label: 'Changed' },
  renamed: { icon: FileSymlink, tone: 'text-muted', label: 'Moved' }
}

function StatusIcon({ status }: { status: FileStatus }) {
  const s = STATUS_ICON[status]
  return <s.icon className={cn('size-3.5 flex-none', s.tone)} aria-label={s.label} />
}

/** The tree on the left and the stacked diffs on the right. */
function Explorer({ files, own }: { files: DiffFile[]; own: string | null }) {
  const [filter, setFilter] = useState('')
  const [closed, setClosed] = useState<Set<string>>(() => new Set())
  // Files folded by hand, and large files opened by hand (they start folded).
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const [opened, setOpened] = useState<Set<string>>(() => new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const pane = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // Where the pane was put to show a file chosen by click or key: its own scroll event, when it comes, is that jump and
  // never a scroll of the person's (a later scroll anywhere else is theirs at once, however soon it follows).
  const jumpedTo = useRef<number | null>(null)

  const groups = useMemo(() => repoGroups(filter.trim() ? files.filter((f) => matchesFilter(f, filter)) : files), [files, filter])
  const multi = groups.length > 1 || groups.some((g) => g.repo !== null)
  const stacked = useMemo(() => groups.flatMap((g) => g.files), [groups])
  // While filtering, every folder is open.
  const rows = useMemo(() => groups.map((g) => ({ group: g, rows: treeRows(g.tree, filter.trim() ? new Set() : closed) })), [groups, closed, filter])
  const order = useMemo(() => rows.flatMap((r) => r.rows.flatMap((row) => (row.kind === 'file' ? [row.file.id] : []))), [rows])
  const current = selected && stacked.some((f) => f.id === selected) ? selected : (stacked[0]?.id ?? null)

  const isFolded = (f: DiffFile) => folded.has(f.id) || (isLarge(f) && !opened.has(f.id))

  /** Selects a file and brings its diff to the top of the pane, open. */
  const go = (id: string) => {
    setSelected(id)
    setFolded((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : s))
    requestAnimationFrame(() => {
      const el = pane.current?.querySelector<HTMLElement>(`[data-file-id="${CSS.escape(id)}"]`)
      if (el && pane.current) {
        pane.current.scrollTop = el.offsetTop
        jumpedTo.current = pane.current.scrollTop
      }
      const row = list.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)
      row?.scrollIntoView({ block: 'nearest' })
      // Moving with ↑ and ↓ in the list, focus goes with the file.
      if (row && list.current?.contains(document.activeElement)) row.focus({ preventScroll: true })
    })
  }
  const step = (by: 1 | -1) => {
    if (!order.length) return
    const at = current ? order.indexOf(current) : -1
    const next = order[Math.min(order.length - 1, Math.max(0, at < 0 ? 0 : at + by))]
    if (next) go(next)
  }
  const stepRef = useRef(step)
  stepRef.current = step

  // J and K anywhere in the view except while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return
      if (e.key === 'j' || e.key === 'k') {
        e.preventDefault()
        stepRef.current(e.key === 'j' ? 1 : -1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // ↑ and ↓ in the list and in the filter box.
  const arrows = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    step(e.key === 'ArrowDown' ? 1 : -1)
  }

  // The file whose diff is at the top of the pane is the one marked in the list.
  const onScroll = () => {
    if (!pane.current) return
    const p = pane.current
    const jump = jumpedTo.current
    jumpedTo.current = null
    if (jump !== null && Math.abs(p.scrollTop - jump) < 1) return
    const top = p.scrollTop + 4
    let id: string | null = null
    for (const el of p.querySelectorAll<HTMLElement>('[data-file-id]')) {
      if (el.offsetTop > top) break
      id = el.dataset.fileId!
    }
    if (p.scrollTop + p.clientHeight >= p.scrollHeight - 2 && current && order.includes(current)) return
    if (id && id !== current) {
      setSelected(id)
      list.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' })
    }
  }

  const toggle = (set: (f: (s: Set<string>) => Set<string>) => void, key: string) =>
    set((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  return (
    <>
      <Column id="changes-files" label="Resize the list of files" className="flex flex-col border-r border-border bg-sidebar" data-testid="changes-files">
        <div className="flex-none p-2">
          <label className="flex h-8 items-center gap-2 rounded-md border border-border bg-surface px-2.5 focus-within:border-ring">
            <Search className="size-3.5 flex-none text-faint" aria-hidden />
            <input type="text" value={filter} placeholder="Find a file" aria-label="Find a file" spellCheck={false} autoComplete="off" data-testid="changes-filter"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                arrows(e)
                if (e.key === 'Escape' && filter) {
                  e.preventDefault()
                  setFilter('')
                }
              }}
              className="h-full min-w-0 flex-1 border-0 bg-transparent p-0 text-[13px] text-text shadow-none outline-none placeholder:text-faint focus:border-0 focus:shadow-none" />
          </label>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" role="tree" aria-label="Changed files" tabIndex={-1} onKeyDown={arrows}>
          {stacked.length === 0 && <div className="px-2 py-3 text-[12px] text-muted" data-testid="changes-no-match">No file matches “{filter.trim()}”.</div>}
          {rows.map(({ group, rows: rs }) => (
            <div key={group.repo ?? ''} role="group" data-testid="changes-repo" data-repo={group.repo ?? own ?? ''}>
              {multi && (
                <div className="flex h-7 items-center gap-2 px-2 pt-2 text-[11px] font-medium text-muted">
                  <span className="min-w-0 flex-1 truncate">{group.repo ?? own ?? 'This repository'}</span>
                  <Counts added={group.added} removed={group.removed} className="text-[11px]" />
                </div>
              )}
              {rs.map((row) =>
                row.kind === 'folder' ? (
                  <button key={row.folder.key} type="button" role="treeitem" aria-expanded={row.open} tabIndex={-1} data-testid="changes-folder"
                    onClick={() => toggle(setClosed, row.folder.key)} title={row.folder.name}
                    className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] text-muted hover:bg-hover hover:text-text"
                    style={{ paddingLeft: 6 + row.depth * 12 }}>
                    <ChevronRight className={cn('size-3 flex-none transition-transform duration-150', row.open && 'rotate-90')} aria-hidden />
                    <Folder className="size-3.5 flex-none" aria-hidden />
                    <span className="min-w-0 truncate">{row.folder.name}</span>
                  </button>
                ) : (
                  <button key={row.file.id} type="button" role="treeitem" aria-selected={row.file.id === current} tabIndex={row.file.id === current ? 0 : -1}
                    data-testid="changes-file" data-row-id={row.file.id} data-path={row.file.path} onClick={() => go(row.file.id)}
                    title={(row.file.oldPath ? row.file.oldPath + ' → ' : '') + row.file.path}
                    className={cn('flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-[12.5px] hover:bg-hover',
                      row.file.id === current ? 'bg-hover text-text' : 'text-text/90')}
                    style={{ paddingLeft: 6 + row.depth * 12 + 16 }}>
                    <StatusIcon status={row.file.status} />
                    <span className={cn('min-w-0 flex-1 truncate', row.file.status === 'deleted' && 'line-through decoration-faint')}>{baseName(row.file)}</span>
                    {(row.file.added > 0 || row.file.removed > 0) && <Counts added={row.file.added} removed={row.file.removed} className="text-[11px]" />}
                  </button>
                )
              )}
            </div>
          ))}
        </div>
      </Column>
      <div ref={pane} className="relative min-h-0 min-w-0 flex-1 overflow-y-auto" onScroll={onScroll} data-testid="changes-diffs">
        <div aria-hidden className="h-3" />
        {stacked.map((f) => (
          <FileDiffView key={f.id} file={f} multi={multi} current={f.id === current} folded={isFolded(f)}
            large={isLarge(f) && !opened.has(f.id)}
            onFold={() => (isLarge(f) && !opened.has(f.id) ? toggle(setOpened, f.id) : toggle(setFolded, f.id))}
            onShow={() => toggle(setOpened, f.id)} />
        ))}
        {/* Room after the last file, so any file can be brought to the top. */}
        <div aria-hidden className="h-[calc(100%-64px)]" />
      </div>
    </>
  )
}

/** One file: a header that stays at the top while its diff is in view, then its hunks. */
const FileDiffView = memo(function FileDiffView({ file: f, multi, current, folded, large, onFold, onShow }: {
  file: DiffFile; multi: boolean; current: boolean; folded: boolean; large: boolean; onFold: () => void; onShow: () => void
}) {
  const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : ''
  return (
    <section className="mx-4 mb-3 rounded-lg border border-border bg-surface" data-testid="diff-file" data-file-id={f.id} data-path={f.path} data-folded={folded}
      aria-current={current || undefined}>
      <header className={cn('sticky top-0 z-[1] flex h-9 min-w-0 items-center gap-2 rounded-t-lg bg-surface px-2.5', !folded && 'border-b border-border', folded && 'rounded-b-lg')}>
        <button type="button" onClick={onFold} aria-expanded={!folded} aria-label={folded ? 'Show this file' : 'Fold this file'} data-testid="diff-fold"
          className="flex size-6 flex-none cursor-pointer items-center justify-center rounded-md text-muted hover:bg-hover hover:text-text">
          <ChevronRight className={cn('size-3.5 transition-transform duration-150', !folded && 'rotate-90')} aria-hidden />
        </button>
        <StatusIcon status={f.status} />
        {multi && f.repo && <span className="flex-none rounded-[4px] border border-border px-1.5 text-[11px] leading-[18px] text-muted">{f.repo}</span>}
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={f.path} data-testid="diff-file-path">
          {f.oldPath && <><span className="text-muted">{f.oldPath}</span><span className="text-faint"> → </span></>}
          <span className="text-muted">{dir}</span><span className="font-medium text-text">{baseName(f)}</span>
        </span>
        {f.binary && <span className="flex-none text-[11px] text-muted">Binary</span>}
        {(f.added > 0 || f.removed > 0) && <Counts added={f.added} removed={f.removed} />}
      </header>
      {!folded && <FileBody f={f} />}
      {folded && large && (
        <div className="flex items-center gap-3 border-t border-border px-3 py-2.5 text-[12px] text-muted" data-testid="diff-large">
          <span>A large change: {(f.added + f.removed).toLocaleString()} lines.</span>
          <Button size="sm" onClick={onShow} data-testid="diff-show">Show diff</Button>
        </div>
      )}
    </section>
  )
})

function Note({ children }: { children: ReactNode }) {
  return <div className="px-3 py-2.5 text-[12px] text-muted" data-testid="diff-note">{children}</div>
}

function FileBody({ f }: { f: DiffFile }) {
  const tokens = useHighlight(f)
  if (f.note) return <Note>{f.note}</Note>
  if (f.binary) return <Note>A binary file; there are no lines to show.</Note>
  if (!f.hunks.length) {
    if (f.mode) return <Note>Only its permissions changed ({f.mode.old} → {f.mode.new}).</Note>
    if (f.status === 'renamed') return <Note>Moved, with nothing inside it changed.</Note>
    if (f.status === 'added') return <Note>An empty file.</Note>
    return <Note>Nothing to show for this file.</Note>
  }
  return (
    <div className="code-block overflow-x-auto rounded-b-lg" data-testid="diff-body">
      <div className="w-max min-w-full py-1 font-mono text-[12px] leading-5">
        {f.mode && <div className="px-3 py-1 font-sans text-[12px] text-muted">Its permissions changed too ({f.mode.old} → {f.mode.new}).</div>}
        {f.hunks.map((h, hi) => (
          <div key={hi}>
            <div className="flex bg-surface-2/60 text-muted" data-testid="diff-hunk">
              <span className="w-[108px] flex-none select-none" />
              <span className="pr-4 whitespace-pre">{h.header.replace(/ @@.*$/, ' @@')}{h.section && <span className="text-faint"> {h.section}</span>}</span>
            </div>
            {h.lines.map((l, li) => <Row key={li} l={l} tokens={tokens?.get(l)} />)}
          </div>
        ))}
        {f.truncated && <div className="px-3 py-1.5 font-sans text-[12px] text-muted">The rest is cut: it is too long to show here.</div>}
      </div>
    </div>
  )
}

function Row({ l, tokens }: { l: DiffLine; tokens?: ThemedToken[] }) {
  return (
    <>
      <div className={cn('flex', l.kind === 'add' ? 'diff-add' : l.kind === 'del' ? 'diff-del' : '')} data-kind={l.kind}>
        <span className="w-11 flex-none select-none pr-2 text-right text-faint tabular-nums">{l.old ?? ''}</span>
        <span className="w-11 flex-none select-none pr-2 text-right text-faint tabular-nums">{l.new ?? ''}</span>
        <span className={cn('w-5 flex-none select-none text-center', l.kind === 'add' ? 'text-ready' : l.kind === 'del' ? 'text-failed' : 'text-faint')}>
          {l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}
        </span>
        <span className="pr-4 whitespace-pre">
          {tokens ? tokens.map((t, i) => <span key={i} style={{ color: t.color, ...(t.htmlStyle as CSSProperties) }}>{t.content}</span>) : l.text || ' '}
        </span>
      </div>
      {l.noNewline && (
        <div className="flex text-faint">
          <span className="w-[108px] flex-none" />
          <span className="font-sans text-[11px] italic">No newline at the end of the file</span>
        </div>
      )}
    </>
  )
}

const THEMES: ['github-light', 'github-dark'] = ['github-light', 'github-dark']
/** Past this many lines a file is shown plain: highlighting it would hold up the view. */
const HIGHLIGHT_MAX = 3000

/** Each line's coloured tokens, once the highlighter has them: each side of the file highlighted as one text, so
 * what spans lines (a comment, a string) reads right; a context line takes the new side's. */
function useHighlight(f: DiffFile): Map<DiffLine, ThemedToken[]> | null {
  const [map, setMap] = useState<Map<DiffLine, ThemedToken[]> | null>(null)
  const lang = languageOf(f.path)
  useLayoutEffect(() => {
    setMap(null)
    const lines = f.hunks.flatMap((h) => h.lines)
    if (!lang || f.binary || lines.length > HIGHLIGHT_MAX || !shiki.supportsLanguage(lang)) return
    let live = true
    const sides = { old: lines.filter((l) => l.kind !== 'add'), new: lines.filter((l) => l.kind !== 'del') }
    const got: Partial<Record<'old' | 'new', ThemedToken[][]>> = {}
    const settle = () => {
      if (!live || !got.old || !got.new) return
      const m = new Map<DiffLine, ThemedToken[]>()
      sides.old.forEach((l, i) => l.kind === 'del' && got.old![i] && m.set(l, got.old![i]))
      sides.new.forEach((l, i) => got.new![i] && m.set(l, got.new![i]))
      setMap(m)
    }
    for (const side of ['old', 'new'] as const) {
      const code = sides[side].map((l) => l.text).join('\n')
      const done = (r: { tokens: ThemedToken[][] }) => ((got[side] = r.tokens), settle())
      const now = shiki.highlight({ code, language: lang, themes: THEMES }, done)
      if (now) done(now)
    }
    return () => {
      live = false
    }
  }, [f, lang])
  return map
}
