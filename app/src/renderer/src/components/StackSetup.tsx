// Setting up how a repository runs, in the browser pane (qa #5, STACK.md "Setting it up"). Claude reads the
// repository, writes its stack profile and proves it; the view shows that as plain steps. The box to answer appears
// only when Claude asks something only the person knows (where the env file is, where baseline data comes from,
// "Start empty" being one answer). When it is ready, flow checks the profile and the app starts in the pane. The
// conversation behind it is never shown (design.md "Progress, not machinery"): only Claude's question, and on a
// failure what it ran, under Details.
import { Check, ChevronRight, Loader2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { asksForData, FIRST_MESSAGE, leftForYou, setupFailed, setupLog, setupView, START_EMPTY, type SetupView } from '../../../shared/stacksetup'
import type { StreamLine } from '../../../shared/types'
import { finishSession, sendTurn, stopTurn, useChatSession } from './Chat'
import { Markdown } from './Markdown'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'

const SESSION = 'stack-init'

// ------------------------------------------------------------------------------------------------ open from anywhere

const OPEN_EVENT = 'flow:stack-setup'
const open = new Set<string>()
const started = new Set<string>()

/** Shows the setup in this card's pane: the no_stack stop on the card, and the pane's own "Set up how it runs". */
export function openStackSetup(task: string) {
  open.add(task)
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: task }))
}

function closeStackSetup(task: string) {
  open.delete(task)
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: task }))
}

/** Whether the pane shows the setup for this card. It stays until the app starts, whatever the app's state does. */
export function useStackSetupOpen(task: string): boolean {
  const [, redraw] = useState(0)
  useEffect(() => {
    const l = (e: Event) => (e as CustomEvent<string>).detail === task && redraw((n) => n + 1)
    window.addEventListener(OPEN_EVENT, l)
    return () => window.removeEventListener(OPEN_EVENT, l)
  }, [task])
  return open.has(task)
}

/** Whether this card's setup is under way: asked for, or begun (before a restart, or from another window). */
export function useStackSetupUnderway(task: string): boolean {
  const snap = useChatSession(task, SESSION)
  const wanted = useStackSetupOpen(task)
  return wanted || Boolean(snap.lines.length) || snap.running
}

// ------------------------------------------------------------------------------------------------ after it

/** On the card that set the app up: what the setup left for the person, one quiet line. */
export function SetupLeft({ left }: { left: string[] }) {
  const line = leftForYou(left)
  if (!line) return null
  return (
    <div className="mb-3 text-[12px] leading-5 text-muted" data-testid="setup-left">
      <span className="text-text">It runs here</span>
      <span aria-hidden className="text-faint"> · </span>
      {line}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the pane's empty state

/** The pane when the repo has no stack: one line and the button, or the setup already under way. */
export function NoStack({ task, onReady }: { task: string; onReady: () => void }) {
  // A setup that has begun picks up where it is.
  if (useStackSetupUnderway(task)) return <StackSetup task={task} onReady={onReady} />
  return (
    <div className="flex w-full max-w-[340px] flex-col items-center gap-1.5 text-center" data-testid="app-no-setup">
      <div className="text-[13px] font-medium text-text">Flow can't run this yet</div>
      <div className="text-xs leading-relaxed text-muted">
        Flow works out how its app starts, asks only what it can't find out, and starts it here.
      </div>
      <div className="mt-2">
        <Button variant="outline" size="sm" onClick={() => openStackSetup(task)} data-testid="setup">Set up how it runs</Button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ the setup

export function StackSetup({ task, onReady }: { task: string; onReady: () => void }) {
  const snap = useChatSession(task, SESSION)
  const v = useMemo(() => setupView(snap.lines, snap.running), [snap.lines, snap.running])

  // Shown is kept open (a setup picked up after a restart too): the app's state may change under it as the profile
  // lands, and the view stays until the app starts.
  useEffect(() => void open.add(task), [task])

  // The first turn goes out on its own: the person asked for the setup by opening it.
  useEffect(() => {
    if (!snap.loaded || snap.lines.length || snap.running || started.has(task)) return
    started.add(task)
    void sendTurn(task, SESSION, FIRST_MESSAGE)
  }, [task, snap.loaded, snap.lines.length, snap.running])

  // Ready by the agent's word: flow checks the profile (done); ready by flow's, the app starts.
  const finishing = useRef(false)
  useEffect(() => {
    if (v.state !== 'ready' || v.running || v.outcome || snap.finishing || finishing.current) return
    finishing.current = true
    void finishSession(task, SESSION).finally(() => (finishing.current = false))
  }, [task, v.state, v.running, v.outcome, snap.finishing])
  const readied = useRef(false)
  useEffect(() => {
    if (v.outcome !== 'ready' || readied.current) return
    readied.current = true
    closeStackSetup(task)
    onReady()
  }, [task, v.outcome, onReady])

  const asking = !v.running && !snap.finishing && (v.state === 'needs_you' || v.state === 'failed' || v.outcome === 'no_stack' || Boolean(v.error))
  const send = (text: string) => void sendTurn(task, SESSION, text)

  return (
    <div className="absolute inset-0 flex justify-center overflow-y-auto bg-bg px-4 pt-12 pb-6" data-testid="stack-setup" data-state={v.outcome === 'ready' ? 'ready' : v.state}>
      <div className="flex w-full max-w-[440px] flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <div className="text-[13px] font-medium text-text">Setting up how it runs</div>
          {v.running && (
            <Button variant="ghost" size="sm" className="-mr-2" disabled={snap.stopping} onClick={() => void stopTurn(task, SESSION)} data-testid="setup-stop">
              Stop
            </Button>
          )}
        </div>
        <Steps v={v} finishing={snap.finishing} />
        {asking && <Ask task={task} v={v} lines={snap.lines} onSend={send} />}
        {snap.error && !v.error && <div className="text-xs text-failed" role="alert">{snap.error}</div>}
      </div>
    </div>
  )
}

/** The steps Claude reported, then where it is now. */
function Steps({ v, finishing }: { v: SetupView; finishing: boolean }) {
  // A step left running when the turn ended (stopped, or it broke off) did not finish: no check mark.
  const rows: { key: string; text: string; status: 'done' | 'current' | 'failed' | 'left'; since?: string }[] = v.steps.map((s, i) => ({
    key: `${i}:${s.was ?? s.step}`,
    text: s.step,
    status: s.state === 'failed' ? 'failed' : s.state === 'done' ? 'done' : v.running ? 'current' : 'left',
    since: s.since
  }))
  if (v.running && !rows.some((r) => r.status === 'current'))
    rows.push({ key: 'working', text: rows.length ? 'Working' : 'Reading the repository', status: 'current' })
  if (finishing) rows.push({ key: 'checking', text: 'Checking the setup', status: 'current' })
  if (v.outcome === 'ready') rows.push({ key: 'ready', text: v.summary ?? 'Ready', status: 'done' })
  return (
    <div className="flex flex-col" role="list" data-testid="setup-steps">
      {rows.map((r) => (
        <div key={r.key} role="listitem" data-status={r.status} data-testid="setup-step"
          className={cn('flex min-h-7 items-start gap-2.5 py-1 text-[13px] leading-5', r.status === 'failed' ? 'text-failed' : r.status === 'left' ? 'text-muted' : 'text-text')}>
          <span className="inline-flex h-5 w-3.5 flex-none items-center justify-center">
            {r.status === 'done' ? <Check className="size-3.5" />
              : r.status === 'failed' ? <X className="size-3.5" />
              : r.status === 'left' ? <span className="size-1.5 rounded-full bg-faint" />
              : <Loader2 className="size-3.5 animate-spin text-muted" />}
          </span>
          <span className="min-w-0">
            {r.text}
            {r.status === 'current' && r.since && <Elapsed since={r.since} />}
          </span>
        </div>
      ))}
    </div>
  )
}

/** How long a step flow reports (a build) has run so far: " · 1:05", counting up. */
function Elapsed({ since }: { since: string }) {
  const start = Date.parse(since)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  if (Number.isNaN(start)) return null
  const s = Math.max(0, Math.floor((now - start) / 1000))
  return (
    <span className="text-muted tabular-nums" data-testid="setup-elapsed">
      <span aria-hidden className="text-faint"> · </span>
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </span>
  )
}

/**
 * What Claude needs from the person. The box to answer shows only when Claude asks (stack-setup.json's state is
 * needs_you); a failed step, a stopped turn, or a done that found no profile get one line and Try again.
 */
function Ask({ task, v, lines, onSend }: { task: string; v: SetupView; lines: StreamLine[]; onSend: (text: string) => void }) {
  const [text, setText] = useState('')
  const [details, setDetails] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => box.current?.focus(), [task, v.question])
  const send = (t: string) => {
    if (!t.trim()) return
    onSend(t.trim())
    setText('')
  }
  const key = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send(text)
    }
  }
  if (v.state !== 'needs_you') {
    // Why, in a line: how the turn ended, or Claude's own first words on the failed step.
    const said = v.state === 'failed' && v.reply ? v.reply.split(/\n\s*\n/)[0] : ''
    const lead = v.error ?? (v.outcome === 'no_stack' ? "Flow didn't find a way to run it yet." : said || "Flow couldn't finish this step.")
    // What it ran, only when it failed: a Stop is the person's own, and a question is answered in the box.
    const log = setupFailed(v) ? setupLog(lines) : ''
    return (
      <div className="flex flex-col gap-2 rounded-[10px] border border-border bg-surface p-3" data-testid="setup-ask">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 text-[13px] text-text [&_p]:m-0" data-testid="setup-why">{said && !v.error ? <Markdown text={lead} /> : lead}</div>
          {log && (
            <button type="button" onClick={() => setDetails((x) => !x)} aria-expanded={details} data-testid="setup-details"
              className="inline-flex flex-none cursor-pointer items-center gap-1 rounded-sm text-[12px] text-muted outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring/60">
              <ChevronRight className={cn('size-3 transition-transform duration-150', details && 'rotate-90')} aria-hidden />
              Details
            </button>
          )}
          <Button variant="outline" size="sm" onClick={() => onSend('Try again.')} data-testid="setup-retry">Try again</Button>
        </div>
        {details && log && (
          <pre className="m-0 max-h-60 overflow-auto rounded-md border border-border bg-surface-2 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words select-text" data-testid="setup-log">{log}</pre>
        )}
      </div>
    )
  }
  const data = asksForData(v)
  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-border bg-surface p-3" data-testid="setup-ask">
      {v.reply && (
        <div className="text-[13px] leading-relaxed text-text [&_li]:my-1 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5" data-testid="setup-question"><Markdown text={v.reply} /></div>
      )}
      <textarea ref={box} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={key} rows={3}
        placeholder="Your answer" aria-label="Your answer"
        className="min-h-[72px] resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] text-text outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/60"
        data-testid="setup-answer" />
      <div className="flex items-center gap-2">
        {data && (
          <Button variant="outline" size="sm" onClick={() => send(START_EMPTY)} title="No baseline data: the database starts empty" data-testid="setup-start-empty">
            Start empty
          </Button>
        )}
        <span className="flex-1" />
        <Button size="sm" disabled={!text.trim()} onClick={() => send(text)} data-testid="setup-send">Send</Button>
      </div>
    </div>
  )
}
