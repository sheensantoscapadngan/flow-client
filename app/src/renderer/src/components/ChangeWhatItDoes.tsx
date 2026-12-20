// Change what's built (design.md section 25): after a change is built, nobody changes its plan. The person says in a
// line or two what should be different, in what it does or how it's built; Flow records it as a decision, makes the
// code follow it as a fix (unless it already does) and brings the plan in line, with nothing planned or approved
// again. Over the chat's box, like the chat's proposals; it stays to say how the fix goes until it is made, or the
// person closes it, saying what the decision's own row says (shared/change.ts changeStatus).
import { PencilLine } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { CHANGE_HELP, CHANGE_LABEL, CHANGE_PLACEHOLDER, changeFixOf, changeRequest, changeStatusOf, recordedLine, statusLine, type ChangeFix } from '../../../shared/change'
import { couldnt } from '../../../shared/errors'
import type { TaskStatus } from '../../../shared/types'
import { ask } from '../ask'
import { Button } from '../ui/button'

/** What Change what's built recorded: the decision, its words, and how the engine took it. */
export interface ChangeRecorded {
  id: string
  text: string
  fix: ChangeFix | null
}

/** Records a change after the build through POST /api/decisions (`after_build`): on the record at once (the shared
 * click mechanism, renderer/src/intent.ts). Answers what it recorded, or an error in plain words. */
export async function recordChange(task: string, text: string, from?: { conversation?: string; quote?: string | null; turn?: number | null }): Promise<ChangeRecorded | { error: string }> {
  const req = changeRequest(task, text, from)
  if (!req) return { error: 'Say what should be different.' }
  const r = await ask<{ recorded?: boolean; decision?: unknown }>(task, 'record.decision', { ...req })
  if (!r.ok) return { error: couldnt('record the change', r.error) }
  if (!r.value?.recorded) return { error: "This Flow can't record a change yet. Update Flow, then try again." }
  const d = r.value.decision as { id?: string } | undefined
  return { id: d?.id ?? '', text: req.chosen, fix: changeFixOf(r.value.decision) }
}

export function ChangeWhatItDoes({ task, s, onClose, onRecorded, onNewCard, onHere, initial, done }: {
  task: string
  s: TaskStatus
  onClose: () => void
  /** Recorded: the card keeps it (`done`) and starts the fix when it is due (deciding never blocks). */
  onRecorded: (c: ChangeRecorded) => void
  /** A change of direction: New change with its words; once the new card exists, this change leaves that decision. */
  onNewCard: (text: string, decision: string | null) => void
  /** A change of direction made on this change anyway. */
  onHere: () => void
  /** Words to start from (Claude's "This changes what's built"). */
  initial?: string
  /** What was recorded, kept by the card so it outlives the chat redrawing while the fix runs. */
  done: ChangeRecorded | null
}) {
  const [text, setText] = useState(initial ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => box.current?.focus(), [])
  // The box grows with the text, up to a few lines.
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`
  }, [text])
  const record = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    setError(null)
    const r = await recordChange(task, text)
    setBusy(false)
    if ('error' in r) return setError(r.error)
    onRecorded(r)
  }
  // Where it stands, as the decision's own row says it (changeStatus), else as the engine answered.
  const status = done ? changeStatusOf(s, done.id) : null
  const state = !done ? 'asking' : status ? ({ making: 'recorded', done: 'made', already: 'already', held: 'held' } as const)[status]
    : done.fix === 'held' ? 'held' : done.fix === 'already' ? 'already' : 'recorded'
  // A Flow that took it as a plain decision (no `fix`) never says Flow is making it.
  const says = !done ? '' : done.fix === null ? recordedLine(null, false)
    : status === 'making' && done.fix === 'waiting' ? recordedLine('waiting', false) : status ? statusLine(status) : recordedLine(done.fix, false)
  const held = state === 'held'
  return (
    <div className="mb-2 rounded-[10px] border border-border bg-surface px-3 py-2.5" data-intent-region="" data-testid="change-what" data-state={state}>
      <div className="flex min-w-0 items-start gap-2.5">
        <PencilLine className="mt-[3px] size-3.5 flex-none text-muted" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px] leading-5">
          {done ? (
            <>
              <p className="m-0 [overflow-wrap:anywhere]"><span className="text-muted">{CHANGE_LABEL}: </span>
                <span className="font-medium text-text" data-testid="change-what-text">{done.text}</span></p>
              <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="change-what-says">{says}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {held && (
                  <>
                    <Button variant="default" size="sm" onClick={() => onNewCard(done.text, done.id || null)} data-testid="change-what-new-card">Start a new card</Button>
                    <Button variant="outline" size="sm" onClick={onHere} data-testid="change-what-here">Make it here anyway</Button>
                  </>
                )}
                <Button variant="ghost" size="sm" onClick={onClose} data-testid="change-what-close">Close</Button>
              </div>
            </>
          ) : (
            <>
              <label htmlFor="change-what-box" className="font-medium text-text">{CHANGE_LABEL}</label>
              <textarea id="change-what-box" ref={box} value={text} rows={1} placeholder={CHANGE_PLACEHOLDER}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    void record()
                  } else if (e.key === 'Escape') onClose()
                }}
                className="mt-1.5 block w-full resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] leading-5 text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60"
                data-testid="change-what-box" />
              <p className="m-0 mt-1 text-[12px] text-muted">{CHANGE_HELP}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Button variant="default" size="sm" loading={busy} disabled={!text.trim()} title={text.trim() ? undefined : 'Say what should be different first'}
                  onClick={() => void record()} data-testid="change-what-record" data-intent="record.decision">Record and make it</Button>
                <Button variant="ghost" size="sm" onClick={onClose} data-testid="change-what-cancel">Cancel</Button>
              </div>
            </>
          )}
          {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
        </div>
      </div>
    </div>
  )
}
