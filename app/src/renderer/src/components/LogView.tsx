// One run's log, read from the card's machine (the task's logs folder, through flow-file://), with Copy: what a failed
// chat turn's Details and a review that did not finish (FailedReviews) both open. The end of the log shows first, as
// that is where a tool's last words are.
import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { fileUrl, flow, READ_EACH_TIME } from '../api'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'

export function LogView({ task, log, reason, testid = 'log-view', reasonTestid, className }: {
  task: string
  /** The log's path on the card's machine; read by its name from the task's logs folder. */
  log?: string | null
  /** Why, in a line, above the log. */
  reason?: string | null
  testid?: string
  reasonTestid?: string
  className?: string
}) {
  const [text, setText] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const pre = useRef<HTMLPreElement>(null)
  useEffect(() => {
    setText(null)
    if (!log) return
    let alive = true
    const name = log.split('/').pop() ?? ''
    const read = task && name ? fetch(fileUrl(task, `logs/${name}`, READ_EACH_TIME)).then((r) => (r.ok ? r.text() : null)) : Promise.resolve(null)
    void read.catch(() => null).then((t) => alive && setText(t ?? ''))
    return () => {
      alive = false
    }
  }, [log, task])
  useEffect(() => {
    pre.current?.scrollTo(0, pre.current.scrollHeight)
  }, [text])
  const copy = (value: string) => {
    void flow().copy(value)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }
  return (
    <div className={cn('flex min-w-0 flex-col overflow-hidden rounded-md border border-border bg-surface-2', className)} data-testid={testid}>
      {reason && <p className="m-0 border-b border-border px-3 py-2 text-[12px] text-muted last:border-b-0 [overflow-wrap:anywhere]" data-testid={reasonTestid ?? `${testid}-reason`}>{reason}</p>}
      {log && (
        <>
          <div className="flex h-8 flex-none items-center gap-1 border-b border-border pr-1 pl-3 last:border-b-0">
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={log}>{log.split('/').pop()}</span>
            <Button variant="ghost" size="sm" onClick={() => copy(text || log)} data-testid={`${testid}-copy`}>{copied ? <Check /> : <Copy />}{copied ? 'Copied' : text ? 'Copy' : 'Copy path'}</Button>
          </div>
          {text == null ? (
            <p className="m-0 px-3 py-2 text-[12px] text-muted">Reading the log…</p>
          ) : text ? (
            <pre ref={pre} className="m-0 max-h-64 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-muted [overflow-wrap:anywhere]" data-testid={`${testid}-text`}>{text}</pre>
          ) : (
            <p className="m-0 px-3 py-2 text-[12px] text-muted" data-testid={`${testid}-missing`}>Flow could not open the log here. It is at <span className="font-mono break-all">{log}</span></p>
          )}
        </>
      )}
    </div>
  )
}
