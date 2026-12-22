// An API call a test made (an exchange of kind http: lib/flowhttp.py, or written down by the tester; shared/exchange.ts),
// as a network panel shows one: one line by default, `POST /orders/42 → 201 Created · 84 ms`, and, opened, the request
// beside its response (stacked when the column is narrow), each body pretty-printed, the headers behind their own
// "Headers", a long body cut with "Show all". A call seen before the change too has Before and After as a toggle over
// the same view, the words that differ from the other side marked. Nothing is formatted until it is opened, so a page
// of calls costs a line each. Contracts (behaviour/Parts.tsx ContractView) show their request and response the same way.
import { ChevronRight } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import type { BundledLanguage } from 'shiki'
import { BODY_LINES, callSummary, callTime, cutLines, prettyBody, splitHttp, statusTone, type HttpSide } from '../../../shared/exchange'
import { beforeAfter, type DiffLine } from '../../../shared/worddiff'
import type { Exchange } from '../../../shared/types'
import { CodeBlock } from '../ai-elements/code-block'
import { cn } from '../ui/cn'

const TONE_DOT = { ready: 'bg-ready', needs: 'bg-needs', failed: 'bg-failed', neutral: 'bg-faint' } as const

/** Before and After, as a pair of small buttons: which side the view shows. */
export function SideToggle({ side, onSide, beforeLabel = 'Before', className }: { side: 'before' | 'after'; onSide: (s: 'before' | 'after') => void; beforeLabel?: string; className?: string }) {
  return (
    <span className={cn('flex flex-none rounded-md bg-surface-2 p-0.5', className)} role="group" aria-label="Before or after the change">
      {(['before', 'after'] as const).map((s) => (
        <button key={s} type="button" aria-pressed={side === s} onClick={(e) => (e.stopPropagation(), onSide(s))} data-testid="side-toggle" data-side={s}
          className={cn('h-5 cursor-pointer rounded-[5px] px-1.5 text-[11px] text-muted outline-none transition-colors duration-150 hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60',
            side === s && 'bg-surface text-text shadow-[0_0_0_1px_var(--border)]')}>{s === 'before' ? beforeLabel : 'After'}</button>
      ))}
    </span>
  )
}

/** A call's one line, as a network panel's row: the method, the path, the status in words and its time. */
function SummaryLine({ x }: { x: Exchange }) {
  const s = callSummary(x)
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5" data-testid="exchange-summary">
      <span className="flex min-w-0 items-baseline gap-2">
        {s.method && <span className="flex-none font-mono text-[11px] font-medium" data-testid="exchange-method">{s.method}</span>}
        <span className="min-w-0 truncate font-mono text-[12px]" data-testid="exchange-path">{s.path}</span>
      </span>
      {(s.words || s.ms !== null) && (
        <span className="flex flex-none items-baseline gap-1.5 text-[12px] text-muted">
          <span aria-hidden className="text-faint">→</span>
          {s.words && <span className="inline-flex items-center gap-1.5 text-text" data-testid="exchange-status" data-status={s.status ?? undefined}><span className={cn('size-1.5 rounded-full', TONE_DOT[statusTone(s.status)])} aria-hidden />{s.words}</span>}
          {s.ms !== null && <span data-testid="exchange-time">· {callTime(s.ms)}</span>}
        </span>
      )}
    </span>
  )
}

/** A body's lines with the words that differ from the other side marked (shared/worddiff.ts), as text. */
function MarkedLines({ lines, tone }: { lines: DiffLine[]; tone: 'add' | 'del' }) {
  const mark = tone === 'add' ? 'diff-add-word' : 'diff-del-word'
  return (
    <pre className="m-0 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap [overflow-wrap:anywhere]">
      {lines.map((l, i) => (
        <span key={i} className={cn('block min-h-[1lh]', l.changed && (tone === 'add' ? 'diff-add' : 'diff-del'))} data-changed={l.changed || undefined}>
          {[...l.code, ...(l.comment ?? [])].map((g, j) => (g.on ? <mark key={j} className={mark} data-testid="diff-word">{g.text}</mark> : <span key={j}>{g.text}</span>))}
        </span>
      ))}
    </pre>
  )
}

/** A body, pretty-printed (JSON highlighted), cut at BODY_LINES with "Show all"; with `against`, the other side's body,
 * the words that differ marked instead. */
function Body({ text, against, tone, empty, language }: { text: string; against?: string | null; tone?: 'add' | 'del'; empty: string; language?: BundledLanguage | null }) {
  const [all, setAll] = useState(false)
  const pretty = useMemo(() => prettyBody(text), [text])
  const other = useMemo(() => (against != null ? prettyBody(against) : null), [against])
  const marked = useMemo(() => (other !== null ? beforeAfter(tone === 'del' ? pretty : other, tone === 'del' ? other : pretty) : null), [pretty, other, tone])
  if (!pretty.trim()) return <p className="m-0 text-[12px] text-faint" data-testid="exchange-empty">{empty}</p>
  const lines = marked ? (tone === 'del' ? marked.before : marked.after) : null
  const cut = cutLines(pretty)
  const more = all ? 0 : cut.more
  return (
    <div className="min-w-0" data-testid="exchange-body">
      {lines
        ? <MarkedLines lines={more ? lines.slice(0, BODY_LINES) : lines} tone={tone ?? 'add'} />
        : <CodeBlock code={more ? cut.shown : pretty} language={language !== undefined ? language : /^[[{]/.test(pretty.trim()) ? 'json' : null} className="overflow-x-visible whitespace-pre-wrap [overflow-wrap:anywhere]" />}
      {more > 0 && (
        <button type="button" onClick={() => setAll(true)} data-testid="exchange-show-all"
          className="mt-1 cursor-pointer rounded-sm text-[12px] text-muted underline-offset-2 outline-none hover:text-text hover:underline focus-visible:ring-2 focus-visible:ring-ring/60">
          Show all · {more} more {more === 1 ? 'line' : 'lines'}
        </button>
      )}
    </div>
  )
}

/** A side's headers, behind "Headers (2)". */
function Headers({ headers }: { headers: [string, string][] }) {
  const [open, setOpen] = useState(false)
  if (!headers.length) return null
  return (
    <div className="mb-1.5" data-testid="exchange-headers">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="exchange-headers-toggle"
        className="inline-flex cursor-pointer items-center gap-1 rounded-sm text-[11px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
        <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} aria-hidden />Headers ({headers.length})
      </button>
      {open && (
        <dl className="m-0 mt-1 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 font-mono text-[11px] leading-[1.6]">
          {headers.map(([k, v], i) => <div key={i} className="contents"><dt className="text-muted">{k}</dt><dd className="m-0 [overflow-wrap:anywhere]">{v}</dd></div>)}
        </dl>
      )}
    </div>
  )
}

/** One side of a call, or of a contract: its label, its headers apart, and its body (highlighted as `language`, by
 * default JSON when it is JSON). */
export function Pane({ label, side, against, tone, empty = 'No body', language, testid }: {
  label: ReactNode; side: HttpSide; against?: string | null; tone?: 'add' | 'del'; empty?: string; language?: BundledLanguage | null; testid?: string
}) {
  return (
    <div className="min-w-0 rounded-[10px] border border-border bg-surface-2/50 px-3 py-2" data-testid={testid}>
      <div className="mb-1 text-[11px] font-medium text-muted">{label}</div>
      <Headers headers={side.headers} />
      <Body text={side.body} against={against} tone={tone} empty={empty} language={language} />
    </div>
  )
}

/** Two panes side by side, stacked when the column is narrow (the card's container, `narrow:`). */
export function Panes({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 narrow:grid-cols-1" data-testid="exchange-panes">{children}</div>
}

/** A call opened: the request beside its response; a request with no body is one line over the response, which then
 * takes the width (most reads send only a header or two). */
function Opened({ x, other, side }: { x: Exchange; other: Exchange | null; side: 'before' | 'after' }) {
  const req = useMemo(() => splitHttp(x.request, 'request'), [x.request])
  const res = useMemo(() => splitHttp(x.response, 'response'), [x.response])
  const otherReq = useMemo(() => (other ? splitHttp(other.request, 'request').body : null), [other])
  const otherRes = useMemo(() => (other ? splitHttp(other.response, 'response').body : null), [other])
  const tone = side === 'before' ? 'del' : 'add'
  const response = <Pane label={x.response.startsWith('No answer') ? 'No answer' : 'Response'} side={res} against={otherRes} tone={tone} empty="An empty answer" testid="exchange-response" />
  if (!req.body && !otherReq) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline gap-x-3 px-1 text-[12px] text-muted" data-testid="exchange-request" data-body="none">
          <span>Request: no body</span>
          <Headers headers={req.headers} />
        </div>
        {response}
      </div>
    )
  }
  return (
    <Panes>
      <Pane label="Request" side={req} against={otherReq} tone={tone} testid="exchange-request" />
      {response}
    </Panes>
  )
}

/**
 * An API call (frame kind `exchange`): its one line, which opens it. `cell`: a tile's picture of it, its line and the
 * first lines of its answer, nothing to press (a tile is a button of its own). `before`: the same call before the
 * change, shown by the toggle on its line. `startOpen`: opened from the start, for a call opened to be read (the one
 * call of a checklist's line, Checklist.tsx).
 */
export function ExchangeView({ x, before = null, beforeLabel = 'Before', size = 'full', className, startOpen = false }: {
  x: Exchange; before?: Exchange | null; beforeLabel?: string; size?: 'cell' | 'full'; className?: string; startOpen?: boolean
}) {
  const [open, setOpen] = useState(startOpen)
  const [side, setSide] = useState<'before' | 'after'>('after')
  const shown = side === 'before' && before ? before : x
  if (size === 'cell') {
    const body = splitHttp(x.response, 'response').body.split('\n').slice(0, 6).join('\n')
    return (
      <div className={cn('flex size-full min-w-0 flex-col gap-1 overflow-hidden bg-surface-2/60 px-2 py-1.5 text-[11px] leading-[15px]', className)} data-testid="frame" data-kind="exchange">
        <SummaryLine x={x} />
        <pre className="m-0 min-h-0 flex-1 overflow-hidden font-mono text-[11px] text-muted whitespace-pre-wrap [overflow-wrap:anywhere]">{body}</pre>
      </div>
    )
  }
  return (
    <div className={cn('min-w-0 rounded-[10px] border border-border bg-surface', className)} data-testid="frame" data-kind="exchange" data-open={open || undefined} data-side={side} data-pair={before ? 'true' : undefined}>
      <div className="flex min-w-0 items-center gap-2 py-1.5 pr-2 pl-1.5">
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="exchange-open"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md p-1 text-left outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60">
          <ChevronRight className={cn('size-3.5 flex-none text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <SummaryLine x={shown} />
        </button>
        {before && <SideToggle side={side} onSide={setSide} beforeLabel={beforeLabel} />}
      </div>
      {open && <div className="border-t border-border p-2"><Opened x={shown} other={before ? (side === 'before' ? x : before) : null} side={side} /></div>}
    </div>
  )
}
