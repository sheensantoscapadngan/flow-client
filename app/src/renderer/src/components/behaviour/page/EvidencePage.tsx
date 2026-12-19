// The evidence-led Behaviour page (0.5.0, issue #85; design 4.9 and 4.10): what the change does, shown by what was
// seen running. The change first (0.5.3): the few shifts someone who knew the product before would notice, each a Was
// and a Now, once; with none yet (an older walkthrough), a sentence for what it does and for whom. One strip of counts; the change in action as its key
// frames; a grid of what was seen working; a list of what doesn't work, each with what was seen and what was expected;
// one line for what was never seen running, which opens in place; one line for existing behaviour that still works.
// A row is a title and what was seen; everything else (every frame, the recording, each check, before and after, the
// code, the finding's choices) is in the one pane on the right, read from the page already in hand.
//
// Only what was seen is here (the person's decision, 2026-12-19): what was only read in the code is on Findings or
// Decisions, and a finding a seen failure shows is decided on its broken row here, so it is listed in one place.
// A row that shows a shift says so quietly, and a shift points at its rows: choosing it marks them on the page and
// brings the first into view. The rows stay evidence: no row carries a before or an after of its own.
// "Changed since you looked" marks a row whose results changed after the person opened it; there is no Mark read and
// no counter. ⌘F finds the words of every item, the pane's included (shared/search.ts pageDocs): going to one opens it
// in the pane, its line unfolded when it is in a folded group, and the words are marked where they show.
import { ChevronRight, Play } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { changedSinceLook, lookHash, lookKey, pageEntity, pageItems, shiftMark, shiftNumber, strip, unchangedLine, unseenTag, type Page, type PageFrame, type PageGroup, type PageRow, type PageShift } from '../../../../../shared/page'
import { displayText } from '../../../../../shared/display'
import type { CardRecord } from '../../../../../shared/record'
import { cn } from '../../../ui/cn'
import { useReadMarks } from '../../record/ReadMark'
import { peekFocus, takeFocus, watchFocus } from '../../record/store'
import { FrameView } from './Frame'
import { ItemPane } from './ItemPane'

export function EvidencePage({ task, page, record, ended }: { task: string; page: Page; record: CardRecord | null; ended: boolean }) {
  const items = useMemo(() => pageItems(page), [page])
  const [open, setOpen] = useState<{ key: string; watch: boolean } | null>(null)
  // The item a key opened is gone after a new round: the pane closes rather than show something else.
  const at = open && items.some((x) => x.key === open.key) ? open : null
  const { marks, set } = useReadMarks(task)
  const rows = useMemo(() => new Map([...page.working, ...page.broken].map((r) => [r.key, r])), [page])
  // Opening a row keeps what its results are now (`p:<row key>`): a later round whose results differ says so on it.
  const look = useRef(set)
  look.current = set
  useEffect(() => {
    const row = at ? rows.get(at.key) : null
    if (!row || !marks) return
    const hash = lookHash(page, row)
    if (marks[lookKey(row)] !== hash) void look.current({ key: lookKey(row), hash }, true)
  }, [at, rows, marks, page])
  const openItem = useCallback((key: string, watch = false) => setOpen({ key, watch }), [])
  // Gone to from ⌘F (or anything that opens Behaviour at an item, `page:<key>`): the item opens in the pane, and a line
  // of a folded group unfolds so its words show where they are.
  const [unfold, setUnfold] = useState<{ group: 'unseen' | 'unchanged'; n: number } | null>(null)
  useEffect(() => {
    const go = () => {
      const f = peekFocus(task)
      const it = f?.startsWith('page:') ? items.find((x) => pageEntity(x.key) === f) : null
      if (!it) return
      takeFocus(task)
      setOpen({ key: it.key, watch: false })
      if (it.kind !== 'row') setUnfold((u) => ({ group: it.kind, n: (u?.n ?? 0) + 1 }))
    }
    go()
    return watchFocus((t) => t === task && go())
  }, [task, items])
  const changed = (row: PageRow) => changedSinceLook(marks, page, row)
  const decisions = useMemo(() => new Map((record?.decisions ?? []).filter((d) => !d.superseded_by && d.chosen !== null).map((d) => [d.id, d])), [record])
  const againstOf = (row: PageRow) => row.against.map((id) => decisions.get(id)).filter((d): d is NonNullable<typeof d> => Boolean(d))
  const parts = strip(page)
  const go = (g: PageGroup) => document.querySelector(`[data-testid="evidence-page"] [data-group="${g}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  const action = page.action ? rows.get(page.action.row) ?? null : null
  // The shift whose rows are marked: chosen in The change, cleared by choosing it again. One the page no longer has
  // (a new round) marks nothing.
  const [shown, setShown] = useState<string | null>(null)
  const shift = page.change.find((s) => s.id === shown) ?? null
  const showShift = (s: PageShift) => {
    const on = shown === s.id ? null : s.id
    setShown(on)
    if (on && s.rows[0]) document.querySelector(`[data-testid="evidence-page"] [data-testid="page-item"][data-key="${CSS.escape(s.rows[0])}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  const lit = (r: PageRow) => (shift ? (shift.rows.includes(r.key) ? 'on' : 'off') : undefined)
  // The pane sits beside the page, not over it: while it is open the page keeps clear of it, so every other item
  // stays in view and one click away, and the item a key moved to is scrolled into view.
  const self = useRef<HTMLDivElement>(null)
  const [paneWidth, setPaneWidth] = useState(0)
  const [clear, setClear] = useState(0)
  useLayoutEffect(() => {
    const el = self.current
    if (!el || !at || !paneWidth) return setClear(0)
    setClear(Math.max(0, Math.round(el.getBoundingClientRect().right - (window.innerWidth - paneWidth) + 16)))
  }, [at, paneWidth])
  useEffect(() => {
    if (!at) return
    self.current?.querySelector(`[data-testid="page-item"][data-key="${CSS.escape(at.key)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <div ref={self} className="flex flex-col gap-5 pt-4" style={clear ? { paddingRight: clear } : undefined} data-testid="evidence-page">
      <div className="flex flex-col gap-2">
        {page.change.length > 0
          ? <TheChange task={task} shifts={page.change} shown={shown} onShow={showShift} />
          : page.headline && <p className="m-0 text-[15px] font-medium leading-snug" data-testid="page-headline">{displayText(page.headline)}</p>}
        <nav className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-muted" aria-label="What was seen" data-testid="count-strip">
          {parts.map((p, i) => (
            <span key={p.group} className="inline-flex items-center gap-1.5">
              {i > 0 && <span aria-hidden className="text-faint">·</span>}
              {p.count ? (
                <button type="button" onClick={() => go(p.group)} data-testid="strip-count" data-group={p.group} data-count={p.count}
                  className={cn('cursor-pointer rounded-sm underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60',
                    p.group === 'broken' && 'font-medium text-failed', p.group === 'working' && 'text-text')}>{p.text}</button>
              ) : <span data-testid="strip-count" data-group={p.group} data-count={0}>{p.text}</span>}
            </span>
          ))}
        </nav>
      </div>
      {page.action && action && (
        <section className={cn('rounded-[10px] border px-4 py-3', page.action.broken ? 'border-failed/40 bg-failed-soft/40' : 'border-border')} data-testid="in-action" data-broken={page.action.broken || undefined}>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="m-0 min-w-0 flex-1 truncate text-[12px] font-medium text-muted">{page.action.broken ? "The change in action: it doesn't work" : 'The change in action'}</h3>
            {page.action.video && (
              <button type="button" onClick={() => openItem(page.action!.row, true)} data-testid="watch-action"
                className="inline-flex flex-none cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
                <Play className="size-3.5" aria-hidden />Watch the recording
              </button>
            )}
          </div>
          <ol className="m-0 flex list-none gap-3 overflow-x-auto p-0 pb-1" data-testid="action-frames">
            {(page.action.frames.length ? page.action.frames : action.frames).map((f, i) => (
              <li key={i} className="w-[200px] flex-none">
                <button type="button" onClick={() => openItem(action.key)} className="flex w-full cursor-pointer flex-col gap-1 rounded-md p-0 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="action-frame">
                  <span className="block aspect-[16/10] w-full overflow-hidden rounded-md border border-border"><FrameView task={task} f={f} /></span>
                  <span className="line-clamp-2 text-[12px] text-muted">{displayText(f.caption)}</span>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
      {page.working.length > 0 && (
        <section data-group="working" data-testid="seen-grid">
          <GroupHead text={`Seen working · ${page.working.length}`} />
          <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
            {page.working.map((r) => (
              <button key={r.key} type="button" onClick={() => openItem(r.key)} data-testid="page-item" data-key={r.key} data-entity={pageEntity(r.key)} data-open={at?.key === r.key || undefined} data-shift={lit(r)}
                className={cn('flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-[10px] border border-border bg-surface p-0 text-left outline-none transition-[border-color,opacity] duration-150 hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/60',
                  (at?.key === r.key || lit(r) === 'on') && 'border-ring', lit(r) === 'off' && 'opacity-50')}>
                <span className="block aspect-[16/10] w-full overflow-hidden border-b border-border"><Cover task={task} f={r.frames[0] ?? null} /></span>
                <span className="flex min-h-[3.5rem] flex-col gap-1 px-2.5 py-2">
                  <span className="line-clamp-2 text-[13px] leading-snug" data-testid="item-title">{displayText(r.title)}</span>
                  <Marks row={r} changed={changed(r)} shows={shiftMark(page, r)} />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {page.broken.length > 0 && (
        <section data-group="broken" data-testid="broken-list">
          <GroupHead text={`Doesn't work · ${page.broken.length}`} tone="failed" />
          <div className="flex flex-col divide-y divide-border rounded-[10px] border border-border bg-surface">
            {page.broken.map((r) => (
              <button key={r.key} type="button" onClick={() => openItem(r.key)} data-testid="page-item" data-key={r.key} data-entity={pageEntity(r.key)} data-open={at?.key === r.key || undefined} data-shift={lit(r)}
                className={cn('flex min-w-0 cursor-pointer items-start gap-3 p-3 text-left outline-none transition-[background-color,opacity] duration-150 first:rounded-t-[10px] last:rounded-b-[10px] hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60',
                  (at?.key === r.key || lit(r) === 'on') && 'bg-hover', lit(r) === 'off' && 'opacity-50')}>
                <span className="block aspect-[16/10] w-36 flex-none overflow-hidden rounded-md border border-border"><Cover task={task} f={r.frames[0] ?? null} /></span>
                <span className="flex min-w-0 flex-1 flex-col gap-1 text-[13px]">
                  <span className="font-medium" data-testid="item-title">{displayText(r.title)}</span>
                  <span data-testid="item-saw"><span className="text-muted">Saw: </span>{displayText(r.seen)}</span>
                  {r.expected && <span data-testid="item-expected"><span className="text-muted">Expected: </span>{displayText(r.expected)}</span>}
                  {/* A decision what it saw goes against: said here, and nowhere else (0.5.1). */}
                  {againstOf(r).map((d) => (
                    <span key={d.id} className="text-failed" data-testid="item-against" data-entity={d.id}><span className="font-medium">Goes against: </span>{displayText(d.chosen ?? d.title)}</span>
                  ))}
                  <Marks row={r} changed={changed(r)} shows={shiftMark(page, r)} />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
      {page.unseen.length > 0 && <NeverSeen page={page} open={at?.key ?? null} onOpen={openItem} unfold={unfold?.group === 'unseen' ? unfold.n : 0} />}
      {page.unchanged.items.length > 0 && <Unchanged page={page} open={at?.key ?? null} onOpen={openItem} unfold={unfold?.group === 'unchanged' ? unfold.n : 0} />}
      {at && (
        <ItemPane task={task} page={page} items={items} at={at.key} watch={at.watch} record={record} ended={ended}
          onMove={(key) => setOpen({ key, watch: false })} onClose={() => setOpen(null)} onWidth={setPaneWidth} />
      )}
    </div>
  )
}

function GroupHead({ text, tone }: { text: string; tone?: 'failed' }) {
  return <h3 className={cn('m-0 mb-2 text-[12px] font-medium', tone === 'failed' ? 'text-failed' : 'text-muted')}>{text}</h3>
}

/** A cell's or a line's picture: its first frame, or an empty box of the same size. */
function Cover({ task, f }: { task: string; f: PageFrame | null }) {
  return f ? <FrameView task={task} f={f} /> : <span className="block size-full bg-surface-2" aria-hidden />
}

/** What a row says besides its words: the shift of The change it shows, it ran on older code, and its results changed
 * since the person looked. */
function Marks({ row, changed, shows }: { row: PageRow; changed: boolean; shows: string | null }) {
  if (!row.older && !changed && !shows) return null
  return (
    <span className="flex flex-wrap gap-x-2 text-[11px]">
      {shows && <span className="text-muted" data-testid="item-shift">{shows}</span>}
      {changed && <span className="font-medium text-needs" data-testid="changed-since-look">Changed since you looked</span>}
      {row.older && <span className="text-muted" data-testid="item-older">Ran on older code</span>}
    </span>
  )
}

/**
 * The change, where the headline was: each shift's Was, quietly, and its Now. A Was read in the code says so, so it is
 * never taken for something seen. Each shift points at the rows that show it ("Seen in 2"), which choosing marks on the
 * page; one no row shows says it was not seen running yet. A Was seen running shows that recording, Before and After.
 */
function TheChange({ task, shifts, shown, onShow }: { task: string; shifts: PageShift[]; shown: string | null; onShow: (s: PageShift) => void }) {
  const many = shifts.length > 1
  return (
    <section className="flex flex-col gap-2" aria-label="The change" data-testid="the-change">
      <h3 className="m-0 text-[12px] font-medium text-muted">The change</h3>
      <ol className="m-0 flex list-none flex-col gap-2.5 p-0">
        {shifts.map((s) => (
          <li key={s.id} className="flex gap-2.5" data-testid="shift" data-shown={shown === s.id || undefined}>
            {many && <span className="mt-px w-3 flex-none text-right text-[12px] tabular-nums text-faint" aria-hidden>{shiftNumber({ change: shifts }, s.id)}</span>}
            <div className="grid min-w-0 flex-1 grid-cols-[2.5rem_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5">
              {s.was && (
                <>
                  <span className="text-[12px] text-muted">Was</span>
                  <span className="text-[13px] leading-snug text-muted" data-testid="shift-was">
                    {displayText(s.was)}{s.wasFrom === 'code' && <span className="ml-1.5 text-[11px] text-faint" data-testid="shift-from">from the code</span>}
                  </span>
                </>
              )}
              <span className="text-[12px] font-medium">Now</span>
              <span className="text-[15px] font-medium leading-snug" data-testid="shift-now">{displayText(s.now)}</span>
              {/* A Was seen running: the command on the base branch beside the change's, as recorded. */}
              {s.seen && (
                <>
                  <span />
                  <span className="mt-1 block aspect-[16/7] w-full max-w-[640px] overflow-hidden rounded-md border border-border" data-testid="shift-seen">
                    <FrameView task={task} f={s.seen} />
                  </span>
                </>
              )}
              <span />
              {s.rows.length ? (
                <button type="button" onClick={() => onShow(s)} aria-pressed={shown === s.id} data-testid="shift-rows" data-count={s.rows.length}
                  className="w-fit cursor-pointer rounded-sm text-left text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 aria-pressed:text-text">
                  {shown === s.id ? 'Showing where it was seen' : `Seen in ${s.rows.length === 1 ? '1 place' : `${s.rows.length} places`}`}
                </button>
              ) : <span className="text-[12px] text-faint" data-testid="shift-unseen">Not seen running yet</span>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** "3 never seen running": one line that opens in place to each with its reason. */
function NeverSeen({ page, open, onOpen, unfold }: { page: Page; open: string | null; onOpen: (key: string) => void; unfold: number }) {
  const [shown, setShown] = useState(false)
  useEffect(() => void (unfold && setShown(true)), [unfold])
  const n = page.unseen.length
  return (
    <section data-group="unseen" data-testid="never-seen" className="border-t border-border pt-1">
      <Line open={shown} onToggle={() => setShown((v) => !v)} testid="never-seen-toggle" text={`${n} never seen running`} />
      {shown && (
        <ul className="m-0 flex list-none flex-col p-0 pb-1 pl-5" data-testid="never-seen-list">
          {page.unseen.map((u) => (
            <li key={u.key}>
              <button type="button" onClick={() => onOpen(u.key)} data-testid="page-item" data-key={u.key} data-entity={pageEntity(u.key)} data-open={open === u.key || undefined}
                className={cn('flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-[13px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60', open === u.key && 'bg-hover')}>
                <span className="min-w-0 flex-1" data-testid="item-title">{displayText(u.title)}</span>
                <span className={cn('flex-none rounded-full px-2 text-[11px] leading-5', u.why === 'waits_on_you' ? 'bg-needs-soft text-needs' : 'bg-surface-2 text-muted')} data-testid="unseen-tag">{unseenTag(u)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** "Nothing else changed: 6 checks on existing behaviour, all work": one line, each check a click away. */
function Unchanged({ page, open, onOpen, unfold }: { page: Page; open: string | null; onOpen: (key: string) => void; unfold: number }) {
  const [shown, setShown] = useState(false)
  useEffect(() => void (unfold && setShown(true)), [unfold])
  return (
    <section data-group="unchanged" data-testid="unchanged" className="border-t border-border pt-1">
      <Line open={shown} onToggle={() => setShown((v) => !v)} testid="unchanged-toggle" text={unchangedLine(page.unchanged)} tone={page.unchanged.broken ? 'failed' : undefined} />
      {shown && (
        <ul className="m-0 flex list-none flex-col p-0 pb-1 pl-5" data-testid="unchanged-list">
          {page.unchanged.items.map((id) => {
            const o = page.observations[id]
            const key = `obs:${id}`
            return (
              <li key={id}>
                <button type="button" onClick={() => onOpen(key)} data-testid="page-item" data-key={key} data-entity={pageEntity(key)} data-open={open === key || undefined}
                  className={cn('flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-[13px] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60', open === key && 'bg-hover')}>
                  <span className="min-w-0 flex-1" data-testid="item-title">{displayText(o.caption)}</span>
                  <span className={cn('flex-none text-[11px]', o.result === 'works' ? 'text-muted' : 'text-failed')}>{o.result === 'works' ? 'Works' : "Doesn't work"}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function Line({ open, onToggle, text, testid, tone }: { open: boolean; onToggle: () => void; text: string; testid: string; tone?: 'failed' }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} data-testid={testid}
      className={cn('flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md py-1.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/60', tone === 'failed' && 'text-failed')}>
      <ChevronRight className={cn('size-3 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
      <span className="min-w-0 flex-1">{text}</span>
      <span className="flex-none text-[12px] text-muted">{open ? 'Hide' : 'Show'}</span>
    </button>
  )
}
