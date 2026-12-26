// The Behaviour view's slide-overs, over the right edge of the card's page so the page stays in view: a conversation
// about a part of the change (the card's own chat, with the part quoted), and the code behind a `</>` reference.
import { ExternalLink, FileCode, MessageSquarePlus, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { anchorWords, fileDiff, plain, type CodeRef, type CommentAbout, type CommentDraft, type FileAt } from '../../../../shared/behaviour'
import { defaultSheetWidth, readSheetRatio, sheetArea, SHEET_MIN, SHEET_STEP, sheetWidth } from '../../../../shared/sheet'
import type { PatchEntry } from '../../../../shared/diff'
import { codeChoices } from '../../../../shared/attention'
import type { CardRecord, RecDecision } from '../../../../shared/record'
import { ChoiceWhy } from '../record/ChoiceWhy'
import { couldnt, plainError } from '../../../../shared/errors'
import { flow } from '../../api'
import { Button } from '../../ui/button'
import { cn } from '../../ui/cn'
import { Banner, EmptyState } from '../../ui/feedback'
import { Chat, type Pending } from '../Chat'
import { useAskedHere } from '../InlineAsk'
import type { AskKind, Quote } from './context'
import { useBehaviourSlots } from './slots'
import { useEscape } from '../../ui/escape'
import { useSplitLayout } from '../splitLayout'
import { placeName } from '../CodePlaces'
import { mod } from '../../os'

const windowWidth = () => window.innerWidth
const onResize = (l: () => void) => (window.addEventListener('resize', l), () => window.removeEventListener('resize', l))
const widthKey = (testid: string) => `flow.sheet.${testid}`

function recallRatio(testid: string): number | null {
  try {
    return readSheetRatio(localStorage.getItem(widthKey(testid)))
  } catch {
    return null
  }
}

function rememberRatio(testid: string, ratio: number | null) {
  try {
    if (ratio == null) localStorage.removeItem(widthKey(testid))
    else localStorage.setItem(widthKey(testid), String(ratio))
  } catch {
    // private window, storage off: the sheet still resizes, it just forgets
  }
}

/**
 * The card's area the sheet sits in (shared/sheet.ts sheetArea): with the browser pane open beside the card, the
 * card's column (BrowserPane.tsx's `.browser-left`), followed as the pane is resized; top to bottom, the area the card
 * scrolls in (that column, else App.tsx's `.content`), so a terminals panel docked at the card's foot is never under
 * the sheet, followed as it opens, closes and is resized.
 */
function useSheetArea(self: RefObject<HTMLElement | null>) {
  const win = useSyncExternalStore(onResize, windowWidth)
  const [box, setBox] = useState<Box>({ column: null, page: null, height: window.innerHeight })
  // The pane opened, closed or changed its layout: the column is looked for again (the sheet itself stays).
  const layout = useSplitLayout()
  useLayoutEffect(() => {
    const from = self.current?.parentElement
    const column = from?.closest<HTMLElement>('.browser-left') ?? null
    const content = from?.closest<HTMLElement>('.content') ?? null
    const read = () => {
      // A hidden column (the pane filling the window) is no column.
      const c = column && column.clientWidth > 0 ? column.getBoundingClientRect() : null
      const p = (c ? column : content)?.getBoundingClientRect() ?? null
      const next: Box = { column: c && { left: c.left, right: c.right }, page: p && { top: p.top, bottom: p.bottom }, height: window.innerHeight }
      setBox((b) => (JSON.stringify(b) === JSON.stringify(next) ? b : next))
    }
    read()
    const ro = new ResizeObserver(read)
    for (const el of [column, content]) if (el) ro.observe(el)
    window.addEventListener('resize', read)
    return () => (ro.disconnect(), window.removeEventListener('resize', read))
  }, [self, layout])
  return sheetArea(box.column, box.page, { width: win, height: box.height })
}

type Box = { column: { left: number; right: number } | null; page: { top: number; bottom: number } | null; height: number }

/**
 * A sheet's width (shared/sheet.ts) in the room it has (`span`, the card's column), and its left edge, which drags it
 * wider or narrower, moves it SHEET_STEP px per arrow key and goes back to the default on a double-click. The width the
 * person chose is kept per kind of sheet, as a share of that room.
 */
function useSheetWidth(testid: string, wide: boolean, area: { right: number; span: number }) {
  const win = area.span
  const [ratio, setRatio] = useState(() => recallRatio(testid))
  const [dragging, setDragging] = useState(false)
  const width = sheetWidth(ratio != null ? ratio * win : defaultSheetWidth(win, wide), win)
  const to = (px: number, keep = true) => {
    const next = sheetWidth(px, win) / win
    setRatio(next)
    if (keep) rememberRatio(testid, next)
  }
  const startDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    // The cover goes up only once the pointer moves: a click (or the double-click that resets) stays on the edge.
    let moved = false
    const move = (ev: PointerEvent) => {
      if (!moved) (moved = true, setDragging(true))
      to(window.innerWidth - area.right - ev.clientX, false)
    }
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDragging(false)
      if (moved) to(window.innerWidth - area.right - ev.clientX)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const edge = (
    <>
      <div role="separator" aria-orientation="vertical" aria-label="Resize the panel" tabIndex={0}
        aria-valuenow={width} aria-valuemin={SHEET_MIN} aria-valuemax={sheetWidth(win, win)}
        title="Drag to resize, double-click to reset"
        onPointerDown={startDrag} onDoubleClick={() => (setRatio(null), rememberRatio(testid, null))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') (e.preventDefault(), to(width + SHEET_STEP))
          if (e.key === 'ArrowRight') (e.preventDefault(), to(width - SHEET_STEP))
        }}
        className="group absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize outline-none" data-testid="sheet-resize">
        <span className={cn('absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors duration-150 group-hover:bg-ring group-focus-visible:bg-ring', dragging && 'bg-ring')} />
      </div>
      {/* While dragging, the page under the pointer (a webview in the browser pane) would swallow it. */}
      {dragging && <div className="fixed inset-0 z-50 cursor-col-resize" />}
    </>
  )
  return { width, edge }
}

/**
 * A slide-over on the right edge of the card's page. `wide`: a sheet one reads (the plan, the code) opens at half the window;
 * one that sits beside the page it is about (a quoted part) opens narrow, so the part stays in view. Either resizes by
 * its left edge, and keeps the width chosen. `dismiss`: a layer the person opened only to read (a behaviour's history)
 * also closes on a click on the page outside it, takes focus when it opens and gives it back when it closes; Esc
 * closes every sheet (an overlay the person opens is fine when one step dismisses it), but Esc in one of its fields
 * only leaves the field. It sits in the card's area: on its column, beside the browser pane when that is open, never
 * over it, and above the terminals panel when that is open, never over it.
 */
export function Sheet({ title, sub, onClose, actions, children, testid, dismiss, wide = false }: { title: ReactNode; sub?: ReactNode; onClose: () => void; actions?: ReactNode; children: ReactNode; testid: string; dismiss?: boolean; wide?: boolean }) {
  // Esc in one of its fields (a login being pasted, a check being written, a question) leaves the field; the next closes.
  const self = useRef<HTMLElement>(null)
  useEscape(onClose, true, { fields: 'leave', el: self })
  const area = useSheetArea(self)
  const { width, edge } = useSheetWidth(testid, wide, area)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!dismiss) return
    const was = document.activeElement as HTMLElement | null
    self.current?.focus({ preventScroll: true })
    // Only the page itself: a video playing over the window, a menu or a dialog opened from the sheet keeps it.
    const down = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (self.current?.contains(t) || !t.closest?.('#root') || t.closest('[role=dialog], [role=menu], [role=listbox], .overlay')) return
      close.current()
    }
    document.addEventListener('mousedown', down, true)
    return () => {
      document.removeEventListener('mousedown', down, true)
      if (was?.isConnected) requestAnimationFrame(() => was.focus({ preventScroll: true }))
    }
  }, [dismiss])
  return (
    <aside ref={self} tabIndex={dismiss ? -1 : undefined} role="dialog" aria-label={typeof title === 'string' ? title : undefined} data-testid={testid}
      style={{ width, right: area.right, top: area.top, bottom: area.bottom }}
      className="sheet outline-none fixed z-30 flex min-w-0 flex-col border-l border-border-strong bg-surface-raised shadow-[var(--shadow-raised)]">
      {edge}
      <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-4">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium">{title}</div>
          {sub && <div className="truncate text-[11px] text-muted">{sub}</div>}
        </div>
        {actions}
        <Button variant="ghost" size="icon" aria-label="Close" title="Close (Esc)" onClick={onClose}><X /></Button>
      </div>
      {children}
    </aside>
  )
}

const TITLE: Record<AskKind, string> = { ask: 'Ask about this', comment: 'Comment on this', discuss: 'Discuss', change: 'Change this' }

let nonce = 1

/** What goes in the composer: the part quoted, and what the person wants from the conversation. */
export function askMessage(q: Quote, kind: AskKind): string {
  const quoted = q.text.trim().split('\n').map((l) => '> ' + l).join('\n')
  if (kind === 'discuss') return `About this point (${q.where}):\n\n${quoted}\n\n`
  return `About this part of the change (${q.where}):\n\n${quoted}\n\n`
}

/**
 * A conversation about one part. A walkthrough item (a point worth raising, a disputed claim) has its own thread,
 * which flow opens with the item in view and closes with a decision; anything else goes to the card's own session
 * (the plan before the build, the discussion after), with the part quoted. A decision or piece of evidence passes its
 * own `thread` (its record uid), with the questions that suit it; the box takes focus so the first key types.
 */
export function AskSheet({ task, session, quote, kind, onClose, thread: own, suggestions, preface }: {
  task: string
  session: 'plan' | 'discuss'
  quote: Quote
  kind: AskKind
  onClose: () => void
  thread?: string | null
  suggestions?: string[]
  /** A highlighted passage's own thread: its first message quotes the passage (InlineAsk, where the column is narrow). */
  preface?: string
}) {
  const thread = own ?? (kind === 'discuss' && quote.item ? quote.item : null)
  useAskedHere(thread ? { key: thread, task, quote, suggestions, preface } : null)
  const pending: Pending | null = useMemo(() => (thread ? null : { message: askMessage(quote, kind), nonce: nonce++, send: false }), [quote, kind, thread])
  // The conversation ends with the option to record a decision from it (design.md section 19); the record supplies it.
  const slots = useBehaviourSlots()
  const about = { task, session, thread, quote, kind, about: quote.about ?? null }
  const end = slots.conversationEnd?.(about)
  return (
    <Sheet title={TITLE[kind]} sub={quote.where} onClose={onClose} testid="ask-sheet">
      <blockquote className="m-0 max-h-32 flex-none overflow-hidden border-b border-border px-4 py-3 text-[12px] text-muted [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:5]"
        data-thread={thread ?? undefined}>
        {plain(quote.text)}
      </blockquote>
      <div className="flex min-h-0 flex-1 flex-col">
        <Chat key={thread ?? pending?.nonce} task={task} session={thread ? `thread:${thread}` : session} pending={pending} bare
          suggestions={suggestions} autoFocus={Boolean(own)} preface={preface} atEnd={slots.conversationOffer?.(about)}
          aboveComposer={end ? <div className="pb-2 empty:hidden" data-slot="conversation-end">{end}</div> : undefined}
          empty={own ? 'This has its own conversation. Ask what you want to know; Flow reads the code to answer, and it can end in a decision.'
            : thread ? 'This point has its own conversation. Ask what you want to know; Flow answers with the code in view, and it can end in a decision.'
            : 'Ask what you want to know; Flow reads the code to answer.'} />
      </div>
    </Sheet>
  )
}

/**
 * Comment on this (reviews): flow drafts a review comment on the item or passage, anchored to the line of the PR's
 * diff it is about (POST …/comment-drafts). With words of your own the draft lands in the Comments tab; without,
 * the point is noted and Claude writes it with the other comments.
 */
/** `onDrafted`: told once the comment (or the finding it joins) is kept: commenting is the person's answer to what
 * it quotes (a choice worth a second look leaves that list, components/record/Decisions.tsx). */
export function CommentSheet({ task, quote, onClose, onDrafted }: { task: string; quote: Quote; onClose: () => void; onDrafted?: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<CommentDraft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const byQuote: CommentAbout = { quote: quote.text }
  const drafted = (d: CommentDraft) => (setDone(d), onDrafted?.())
  const send = async () => {
    setBusy(true)
    setError(null)
    const words = text.trim() || null
    try {
      try {
        try {
          drafted(await flow().commentDraft(task, quote.item ?? byQuote, words))
        } catch (e) {
          // flow numbers the items from the page as it wrote it; if this one is not there, the quote still finds it.
          if (!quote.item) throw e
          drafted(await flow().commentDraft(task, byQuote, words))
        }
      } catch (e) {
        // A row the walkthrough page never wrote (the record's own words, a test): a finding of your own about it, with
        // the row quoted, which Flow writes up with your other comments (2026-12-15).
        if (!/not on the walkthrough|no item|no point/i.test(String((e as Error)?.message ?? e))) throw e
        const about = plain(quote.text).replace(/\s+/g, ' ').trim()
        const r = await flow().ownFinding(task, { text: words ? `${words}\n\nAbout: “${about}”` : `About: “${about}”` })
        if (!r.ok || !r.value) throw new Error(r.error ?? 'Flow kept no finding')
        drafted(r.value)
      }
    } catch (e) {
      setError(couldnt('add the finding', e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet title="Raise as finding" sub={quote.where} onClose={onClose} testid="comment-sheet">
      <p className="m-0 flex-none border-b border-border px-4 py-2.5 text-[12px] text-muted" data-testid="comment-what">
        Something you want the author to change. It joins your findings, and Flow drafts it as a comment on the pull
        request. Nothing goes up until you post your review.
      </p>
      <blockquote className="m-0 max-h-32 flex-none overflow-hidden border-b border-border px-4 py-3 text-[12px] text-muted [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:5]">
        {plain(quote.text)}
      </blockquote>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4">
        {done ? (
          <div className="flex flex-col gap-3" data-testid="comment-done">
            <div className="flex items-center gap-1.5 text-[12px] text-muted" data-testid="comment-anchor" data-how={done.anchor.how}>
              <FileCode className="size-3.5 flex-none text-muted" aria-hidden />
              {anchorWords(done.anchor)}
            </div>
            {done.draft ? (
              <>
                <div className="rounded-[10px] border border-border bg-surface px-3 py-2.5 text-[13px] whitespace-pre-wrap" data-testid="comment-body">{done.draft.body}</div>
                <p className="m-0 text-[12px] text-muted">Added to your findings. The comment is in the Comments tab, where you can edit it before anything goes up.</p>
              </>
            ) : (
              <p className="m-0 text-[13px]">Added to your findings. Flow writes the comment with your others, and you edit them before anything goes up.</p>
            )}
            <div><Button size="sm" variant="outline" onClick={onClose}>Done</Button></div>
          </div>
        ) : (
          <>
            <label className="flex flex-col gap-1.5 text-[12px] font-medium text-muted">
              What is wrong?
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} disabled={busy} data-testid="comment-text"
                onKeyDown={(e) => e.key === 'Enter' && mod(e) && (e.preventDefault(), void send())}
                placeholder="In your words. Leave it empty and Flow writes it from the passage."
                className="resize-none rounded-[10px] border border-border bg-surface px-3 py-2 text-[13px] font-normal text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60" />
            </label>
            {error && <Banner testid="comment-error">{error}</Banner>}
            <div className="flex items-center gap-2">
              <Button size="sm" variant="default" loading={busy} onClick={() => void send()} kbd="⌘↵" data-testid="comment-send">
                <MessageSquarePlus />Add finding
              </Button>
              {busy && <span className="text-[12px] text-muted" data-testid="comment-pending">Finding the line it is about…</span>}
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}

const diffs = new Map<string, Promise<PatchEntry[]>>()

/** A line view: numbers, the referenced lines marked, the first in view. */
function Lines({ rows, at, testid }: { rows: { n: number | null; text: string; kind?: 'add' | 'del' | 'hunk' | 'ctx' }[]; at: CodeRef; testid: string }) {
  const mark = useRef<HTMLDivElement>(null)
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [rows, at.line])
  const hit = (n: number | null) => n != null && at.line != null && n >= at.line && n <= (at.end ?? at.line)
  return (
    <div className="min-w-max py-2 font-mono text-[12px] leading-5" data-testid={testid}>
      {rows.map((l, i) => (
        <div key={i} ref={hit(l.n) && !hit(rows[i - 1]?.n ?? null) ? mark : undefined} data-hit={hit(l.n) || undefined}
          className={cn('flex whitespace-pre pr-4', l.kind === 'hunk' && 'mt-2 text-muted', l.kind === 'add' && 'diff-add', l.kind === 'del' && 'diff-del', hit(l.n) && 'bg-needs-soft')}>
          <span className="w-12 flex-none pr-3 text-right text-faint select-none">{l.kind === 'hunk' ? '' : l.n ?? ''}</span>
          <span className="w-4 flex-none text-faint select-none">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
          <span>{l.kind === 'hunk' ? '⋯' : l.text || ' '}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * The code at a reference: that file's diff with the line marked and in view; the whole file at the branch's head
 * (GET …/file) when the diff leaves the line out or the file is unchanged. GitHub is the secondary way out.
 */
export function CodeSheet({ task, at, onClose, decisions, record }: {
  task: string
  at: CodeRef
  onClose: () => void
  /** The card's decisions: "Why it's like this" shows the choices whose code is here (0.5.1). */
  decisions?: RecDecision[]
  /** For each choice's status (whether it is followed). */
  record?: Pick<CardRecord, 'evidence'> | null
}) {
  const [diff, setDiff] = useState<PatchEntry[] | null>(null)
  const [file, setFile] = useState<FileAt | null>(null)
  const [whole, setWhole] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!diffs.has(task)) diffs.set(task, flow().diff(task))
    diffs.get(task)!.then(setDiff, (e) => (diffs.delete(task), setError(plainError(e))))
  }, [task])
  const lines = useMemo(() => (diff == null ? null : fileDiff(diff, at.path, at.repo)), [diff, at.path, at.repo])
  // The diff shows only its hunks: a line outside them, or a file it does not touch, reads from the file itself.
  const inDiff = Boolean(lines && (at.line == null || lines.some((l) => l.new != null && l.new >= at.line! && l.new <= (at.end ?? at.line!))))
  const showFile = diff != null && (whole || !inDiff)
  useEffect(() => {
    if (!showFile || file) return
    flow().fileAt(task, at.path, at.repo ?? '', 'HEAD').then(setFile, (e) => setError(couldnt('read the file', e)))
  }, [showFile, file, task, at.path, at.repo])
  const github = at.github ? <Button variant="ghost" size="sm" onClick={() => void flow().openGithub(at.github!)}><ExternalLink />GitHub</Button> : null
  const why = useMemo(() => codeChoices(decisions ?? [], at.path, at.line, at.end), [decisions, at.path, at.line, at.end])
  return (
    <Sheet title={placeName({ path: at.path })} sub={(at.repo ? at.repo + ': ' : '') + at.path + (at.line ? `:${at.line}` + (at.end ? `-${at.end}` : '') : '')} onClose={onClose} testid="code-sheet" wide
      actions={<>
        {lines && <Button variant="ghost" size="sm" onClick={() => setWhole(!whole)} disabled={!inDiff} data-testid="whole-file">{showFile ? 'The change' : 'Whole file'}</Button>}
        {github}
      </>}>
      {showFile && file && (
        <div className="flex-none border-b border-border px-4 py-1.5 text-[11px] text-muted" data-testid="file-note">
          {lines ? 'The whole file' : 'Unchanged on this branch'}, at {file.commit.slice(0, 7)}{file.truncated ? '; only its first megabyte' : ''}
        </div>
      )}
      {/* The choices that made this code what it is: who chose, what and why. */}
      {why.length > 0 && (
        <div className="flex max-h-[40%] flex-none flex-col gap-2 overflow-y-auto border-b border-border px-4 py-3" data-testid="code-why">
          <h4 className="m-0 text-[11px] font-medium text-muted">Why it’s like this</h4>
          {why.map((d) => <ChoiceWhy key={d.id} d={d} record={record ?? { evidence: [] }} />)}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? <Banner className="m-4">{error}</Banner>
          : diff === null || (showFile && !file) ? <div className="p-4 text-[13px] text-muted">Loading…</div>
          : showFile && file ? (file.binary || file.text == null
            ? <EmptyState title="A binary file" line="It has no text to show here." action={github ?? undefined} />
            : <Lines testid="file-lines" at={at} rows={file.text.split('\n').map((text, i) => ({ n: i + 1, text }))} />)
          : <Lines testid="diff-lines" at={at} rows={lines!.map((l) => ({ n: l.new, text: l.text, kind: l.kind }))} />}
      </div>
    </Sheet>
  )
}
