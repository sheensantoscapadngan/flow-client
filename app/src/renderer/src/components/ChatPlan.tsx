// The change's one chat (design.md section 25): no Planning | Discussion switch. Messages go to the plan's conversation
// while the plan is open and to the discussion once it is approved (shared/logic.ts chatSession), and both show as one
// (shared/timeline.ts). Changing an approved plan stays possible and distinct before the build: Claude proposes it
// ("This changes the plan: … · Reopen the plan / Just discuss"), and Change the plan is in the chat's tools and in ⌘K.
// Once the change is built nobody changes the plan: the same proposal reads "This changes what it does: … · Change what
// it does / Just discuss", and the tools offer Change what it does (shared/change.ts, design.md section 25). While the plan is
// open the banner "You're changing the plan" stands in for the Next panel on every tab, with Done changing and Cancel
// (components/Replan.tsx, shared/replan.ts). Nothing goes on the pull request by itself: Claude proposes "Add this to the pull request?",
// drafted and editable, and what the person adds waits for Flow to open the PR or push to it.
import { ChevronRight, GitPullRequest, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ChatProposal, PlanChangeProposal, PullRequestProposal, UpdateBaseProposal } from '../../../shared/draft'
import { REPLAN_OPENING } from '../../../shared/replan'
import { CHANGE_LABEL, canChangeWhatItDoes, isBuilt } from '../../../shared/change'
import { couldnt } from '../../../shared/errors'
import type { PrAddition, TaskStatus } from '../../../shared/types'
import { flow } from '../api'
import { ask } from '../ask'
import { Button } from '../ui/button'
import { cn } from '../ui/cn'
import { ChatDone, sendTurn } from './Chat'
import { isChatSession } from '../../../shared/chats'
import { recordChange, type ChangeRecorded } from './ChangeWhatItDoes'
import { waitingWords, type BaseUpdate } from '../../../shared/base'
import { Confirm } from '../ui/confirm'

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms))

/**
 * Opens the approved plan to change it (`flow plan --reopen`), waits until the card says so, then sends the plan's
 * conversation the person's words, or, from Change the plan, that they want to change it: Claude speaks first, with
 * what the plan does now and what should change (lib/flowreplan.py). Answers an error in plain words, or null.
 */
export async function reopenPlan(task: string, message?: string | null): Promise<string | null> {
  const r = await ask(task, 'start.reopen-plan', {})
  if (!r.ok) return couldnt('reopen the plan', r.error)
  // The action runs on its own; the plan's conversation takes turns once the card says the plan is open.
  for (let waited = 0; waited < 20_000; waited += 300) {
    const s = await flow().task(task).catch(() => null)
    if (s?.replan?.open) {
      void sendTurn(task, 'plan', message?.trim() || REPLAN_OPENING)
      return null
    }
    await sleep(300)
  }
  return "Flow didn't open the plan. Try again in a moment."
}

/** Whether Change the plan is offered: an approved plan, not open already, on a change that is not finished and not
 * built yet. Once it is built nobody changes the plan: Change what it does is offered instead (shared/change.ts), and
 * re-planning from scratch is the ⋯ menu's. */
export function canChangePlan(s: TaskStatus): boolean {
  return Boolean(s.plan?.exists) && !s.replan?.open && s.phase !== 'planning' && s.phase !== 'finished' && s.plan?.approved !== false && !isBuilt(s)
}

// Claude's "This changes the plan" showing, per change: the tools' Change the plan steps aside while it does, so the
// chat never offers changing the plan twice at once (QA fresh P9).
const proposing = new Map<string, number>()
const proposingWatchers = new Set<() => void>()
function setProposing(task: string, by: 1 | -1) {
  proposing.set(task, Math.max(0, (proposing.get(task) ?? 0) + by))
  for (const w of proposingWatchers) w()
}
function useProposing(task: string): boolean {
  return useSyncExternalStore((cb) => (proposingWatchers.add(cb), () => proposingWatchers.delete(cb)), () => (proposing.get(task) ?? 0) > 0)
}

/**
 * A chat's tools, a quiet row over its box: what waits for the pull request, Change the plan, Change what it does, and
 * Done discussing on every chat that may edit the code (design.md section 37: each checks its own edits with the rest;
 * there is no Main chat that alone had it). Change the plan and Change what it does are also ⌘K's (Palette.tsx takes
 * `data-palette` buttons).
 */
export function ChatTools({ task, s, session, edits, onChanged, onChangeWhat }: { task: string; s: TaskStatus
  /** The chat's session: `chat:<id>`, the Plan chat's `plan`, or, on an engine without chats, the discussion. */
  session: string
  /** The chat has edited the code (CardChat `edits`); null when the engine does not say. */
  edits?: boolean | null
  onChanged: () => void
  /** Change what it does, on a built change (components/ChangeWhatItDoes.tsx); null while it is open. */
  onChangeWhat?: (() => void) | null }) {
  const [error, setError] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const waiting = s.pr_additions ?? []
  const proposal = useProposing(task)
  const change = canChangePlan(s) && !proposal
  // After the build: Change what it does, never Change the plan (design.md section 25).
  const what = Boolean(onChangeWhat) && canChangeWhatItDoes(s) && !proposal
  // Done discussing on a chat that may edit, whatever the card is doing (testing, in review): Claude names it whenever
  // the discussion is done (bin/flow app_session_line), so it is never missing when the chat says to click it. An
  // engine without chats keeps it on the discussion while the change is tested.
  const done = isChatSession(session) ? edits !== false && Boolean(s.plan?.approved) && !s.replan?.open && s.phase !== 'finished'
    : session === 'discuss' && ['ready_to_test', 'discussing', 'needs_you'].includes(s.phase ?? '')
  if (!waiting.length && !change && !what && !done && !error) return null
  const reopen = async () => {
    setOpening(true)
    setError(null)
    const e = await reopenPlan(task)
    setOpening(false)
    setError(e)
    onChanged()
  }
  return (
    <div className="mb-2 flex min-w-0 flex-col gap-1.5" data-testid="chat-tools" data-intent-region="">
      <div className="flex min-w-0 items-center gap-1">
        {waiting.length > 0 && <Waiting task={task} items={waiting} />}
        <span className="flex-1" />
        {change && (
          <Button variant="ghost" size="sm" className="text-muted" loading={opening} onClick={() => !opening && void reopen()}
            data-testid="change-plan" data-intent="start.reopen-plan" data-palette="Change the plan">Change the plan</Button>
        )}
        {what && (
          <Button variant="ghost" size="sm" className="text-muted" onClick={() => onChangeWhat?.()}
            title="Say what it should do differently: Flow makes the code do it and brings the plan in line"
            data-testid="change-what-open" data-palette={CHANGE_LABEL}>{CHANGE_LABEL}</Button>
        )}
        {done && <ChatDone task={task} session={session as 'discuss' | `chat:${string}`} onDone={onChanged} />}
      </div>
      {error && <p className="m-0 text-[12px] text-failed" role="alert">{error}</p>}
    </div>
  )
}

/** "2 notes for the pull request": opens to each, with Remove. They go on when Flow opens the PR or pushes to it. */
function Waiting({ task, items }: { task: string; items: PrAddition[] }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Gone from the list at once; a failure brings it back and says why.
  const remove = async (id: string) => {
    setError(null)
    const r = await ask(task, 'pr.addition.drop', { item: id }, { status: (s) => ({ ...s, pr_additions: (s.pr_additions ?? []).filter((a) => a.id !== id) }) })
    if (!r.ok) setError(couldnt('remove it', r.error))
  }
  return (
    <div className="relative min-w-0">
      <Button variant="ghost" size="sm" className="text-muted" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="pr-waiting">
        <GitPullRequest />{items.length === 1 ? '1 note for the pull request' : `${items.length} notes for the pull request`}
        <ChevronRight className={cn('transition-transform duration-150', open && 'rotate-90')} />
      </Button>
      {open && (
        <div className="absolute bottom-full left-0 z-20 mb-1 flex w-[min(520px,80vw)] flex-col rounded-lg border border-border bg-surface p-1 shadow-lg" data-testid="pr-waiting-list">
          <p className="m-0 px-2 pt-1 pb-1.5 text-[12px] text-muted">These go on the pull request when Flow opens it or pushes to it.</p>
          {items.map((a) => (
            <div key={a.id} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover" data-testid="pr-waiting-item">
              <span className="mt-px flex-none text-[12px] text-muted">{a.where === 'description' ? 'Description' : 'Comment'}</span>
              <span className="min-w-0 flex-1 text-[13px] break-words whitespace-pre-wrap text-text">{a.body}</span>
              <button type="button" aria-label="Remove" title="Remove" onClick={() => void remove(a.id)} data-testid="pr-waiting-remove" data-intent="pr.addition.drop"
                className="inline-flex size-5 flex-none cursor-pointer items-center justify-center rounded text-muted hover:bg-hover hover:text-text [&_svg]:size-3">
                <X />
              </button>
            </div>
          ))}
          {error && <p className="m-0 px-2 py-1 text-[12px] text-failed" role="alert">{error}</p>}
        </div>
      )}
    </div>
  )
}

/** One of the chat's own proposals, drawn above the box by RecordDecision's `chatProposal`. */
export function ChatProposalCard({ task, session, p, done, onChanged, base, waiting, built, onChangeRecorded }: { task: string
  /** The chat it was proposed in, which a change in what it does is recorded from. */
  session: string
  p: ChatProposal; done: (answer: 'accepted' | 'dismissed') => void; onChanged: () => void
  /** The change's base branch as people name it (main), for "Bring this change up to date with main?". */
  base?: string
  /** The last update from the base branch, waiting for the person's Push or Undo: offered in place of Update. */
  waiting?: BaseUpdate | null
  /** The change is built: a plan change is a change in what it does, recorded as a decision (design.md section 25). */
  built?: boolean
  onChangeRecorded?: (c: ChangeRecorded) => void }) {
  if (p.kind === 'update_base') return <UpdateBaseCard task={task} p={p} done={done} onChanged={onChanged} base={base ?? 'its base branch'} waiting={waiting ?? null} />
  if (p.kind === 'plan_change' && built) return <BehaviourChangeCard task={task} session={session} p={p} done={done} onChanged={onChanged} onRecorded={onChangeRecorded} />
  return p.kind === 'plan_change'
    ? <PlanChangeCard task={task} p={p} done={done} onChanged={onChanged} />
    : <PullRequestCard task={task} p={p} done={done} onChanged={onChanged} />
}

/** "Bring this change up to date with main? · Update / Not now": Flow's own step, from the person's own words
 * (design.md section 36). Update starts it as the card's Update does; the card's line shows it running. While the last
 * update waits for the person, its Push it and Undo it stand in place of Update (never a refusal). */
function UpdateBaseCard({ task, p, done, onChanged, base, waiting }: { task: string; p: UpdateBaseProposal; done: (answer: 'accepted' | 'dismissed') => void; onChanged: () => void; base: string; waiting: BaseUpdate | null }) {
  const [busy, setBusy] = useState<'update' | 'push' | 'undo' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [undoing, setUndoing] = useState(false)
  const update = async () => {
    setBusy('update')
    setError(null)
    const r = await ask(task, 'start.update-base', {})
    setBusy(null)
    if (!r.ok) return setError(couldnt('bring in the base branch', r.error))
    done('accepted')
    onChanged()
  }
  const settle = async (does: 'push' | 'undo') => {
    setBusy(does)
    setError(null)
    const r = await ask(task, does === 'push' ? 'start.update-base-push' : 'start.update-base-undo', {})
    setBusy(null)
    if (!r.ok) return setError(couldnt(does === 'push' ? 'push the update' : 'undo the update', r.error))
    // Pushed, the branch is up to date: the proposal is done. Undone, Update is offered again.
    if (does === 'push') done('accepted')
    onChanged()
  }
  if (waiting)
    return (
      <Card kind="update_base">
        <span className="font-medium text-text" data-testid="chat-proposal-main">The last update from {base} is waiting for you</span>
        <p className="m-0 mt-0.5 text-[12px] text-muted" data-testid="update-base-waiting">{waitingWords(waiting, base)}. Push it or undo it, then bring in {base} again if you need to.</p>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button variant="default" size="sm" loading={busy === 'push'} onClick={() => !busy && void settle('push')} data-testid="update-base-push" data-intent="start.update-base-push">
            {waiting.hasPr ? 'Push it' : 'Keep it'}
          </Button>
          <Button variant="outline" size="sm" loading={busy === 'undo'} onClick={() => !busy && setUndoing(true)} data-testid="update-base-undo">Undo it</Button>
          <Button variant="ghost" size="sm" onClick={() => done('dismissed')} data-testid="update-base-not-now">Not now</Button>
        </div>
        {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
        {undoing && (
          <Confirm title="Undo the update?" action="Undo" testid="confirm-base-undo" onCancel={() => setUndoing(false)}
            onConfirm={() => (setUndoing(false), void settle('undo'))}>
            The branch goes back to where it was before the update.
          </Confirm>
        )}
      </Card>
    )
  return (
    <Card kind="update_base">
      <span className="font-medium text-text" data-testid="chat-proposal-main">Bring this change up to date with {base}?</span>
      <p className="m-0 mt-0.5 text-[12px] text-muted">Flow brings in the latest {base} and resolves any conflicts. If it had to resolve any, nothing is pushed until you’ve read what it kept.</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button variant="default" size="sm" loading={busy === 'update'} onClick={() => !busy && void update()} data-testid="update-base" data-intent="start.update-base">Update</Button>
        <Button variant="ghost" size="sm" onClick={() => done('dismissed')} data-testid="update-base-not-now">Not now</Button>
      </div>
      {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
    </Card>
  )
}

function Card({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <div className="rounded-[10px] border border-border bg-surface px-3 py-2.5" data-testid="chat-proposal" data-kind={kind} data-intent-region="">
      <div className="flex min-w-0 items-start gap-2.5">
        <Sparkles className="mt-[3px] size-3.5 flex-none text-muted" aria-hidden />
        <div className="min-w-0 flex-1 text-[13px] leading-5">{children}</div>
      </div>
    </div>
  )
}

/** "This changes the plan: … · Reopen the plan / Just discuss". Reopen sends the person's words to the plan. */
function PlanChangeCard({ task, p, done, onChanged }: { task: string; p: PlanChangeProposal; done: (answer: 'accepted' | 'dismissed') => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => (setProposing(task, 1), () => setProposing(task, -1)), [task])
  const reopen = async () => {
    setBusy(true)
    setError(null)
    const e = await reopenPlan(task, p.quote ?? p.summary)
    setBusy(false)
    if (e) return setError(e)
    done('accepted')
    onChanged()
  }
  return (
    <Card kind="plan_change">
      <span className="text-muted">This changes the plan: </span>
      <em className="font-medium text-text not-italic" data-testid="chat-proposal-main">{p.summary}</em>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button variant="default" size="sm" loading={busy} onClick={() => !busy && void reopen()} data-testid="reopen-plan" data-intent="start.reopen-plan">Reopen the plan</Button>
        <Button variant="ghost" size="sm" onClick={() => done('dismissed')} data-testid="just-discuss">Just discuss</Button>
      </div>
      {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
    </Card>
  )
}

/** "This changes what it does: … · Change what it does / Just discuss", on a built change (design.md section 25):
 * recorded as a decision, which Flow makes as a fix with the plan brought in line. Nothing reopens the plan. */
function BehaviourChangeCard({ task, session, p, done, onChanged, onRecorded }: { task: string; session: string; p: PlanChangeProposal; done: (answer: 'accepted' | 'dismissed') => void; onChanged: () => void
  onRecorded?: (c: ChangeRecorded) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => (setProposing(task, 1), () => setProposing(task, -1)), [task])
  const record = async () => {
    setBusy(true)
    setError(null)
    const r = await recordChange(task, p.summary, { conversation: session, quote: p.quote ?? p.summary })
    setBusy(false)
    if ('error' in r) return setError(r.error)
    done('accepted')
    onRecorded?.(r)
    onChanged()
  }
  return (
    <Card kind="behaviour_change">
      <span className="text-muted">This changes what it does: </span>
      <em className="font-medium text-text not-italic" data-testid="chat-proposal-main">{p.summary}</em>
      <p className="m-0 mt-0.5 text-[12px] text-muted">Flow records it as a decision, makes the code do it, and brings the plan in line.</p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button variant="default" size="sm" loading={busy} onClick={() => !busy && void record()} data-testid="change-what-proposal" data-intent="record.decision">{CHANGE_LABEL}</Button>
        <Button variant="ghost" size="sm" onClick={() => done('dismissed')} data-testid="just-discuss">Just discuss</Button>
      </div>
      {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
    </Card>
  )
}

/** "Add this to the pull request? · as a comment / in the description · Add / Not now": Claude's draft, editable. */
function PullRequestCard({ task, p, done, onChanged }: { task: string; p: PullRequestProposal; done: (answer: 'accepted' | 'dismissed') => void; onChanged: () => void }) {
  const [where, setWhere] = useState(p.where)
  const [body, setBody] = useState(p.body)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  // The box grows with the text, up to a few lines; it is the draft itself, edited in place.
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [body])
  const add = async () => {
    if (!body.trim()) return
    setBusy(true)
    setError(null)
    const text = body.trim()
    // Counted with the notes for the pull request at once (the chat's tools); once Flow lists it, it is not added again.
    const r = await ask(task, 'pr.addition', { where, body: text },
      { status: (s) => (s.pr_additions ?? []).some((a) => a.where === where && a.body === text) ? s
        : { ...s, pr_additions: [...(s.pr_additions ?? []), { id: `pending-${Date.now()}`, where, body: text, at: null }] } })
    setBusy(false)
    if (!r.ok) return setError(couldnt('keep it for the pull request', r.error))
    done('accepted')
    onChanged()
  }
  return (
    <Card kind="pull_request">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-muted">Add this to the pull request?</span>
        <div className="segmented small" role="radiogroup" aria-label="Where it goes" data-testid="pr-where">
          <button type="button" role="radio" aria-checked={where === 'comment'} className={where === 'comment' ? 'on' : ''} onClick={() => setWhere('comment')}>As a comment</button>
          <button type="button" role="radio" aria-checked={where === 'description'} className={where === 'description' ? 'on' : ''} onClick={() => setWhere('description')}>In the description</button>
        </div>
      </div>
      <textarea ref={box} value={body} onChange={(e) => setBody(e.target.value)} rows={2} aria-label="What goes on the pull request"
        className="mt-1.5 block w-full resize-none rounded-md border border-border bg-bg px-2.5 py-1.5 text-[13px] leading-5 text-text outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        data-testid="pr-body" />
      {p.why && <p className="m-0 mt-1 text-[12px] text-muted">{p.why}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button variant="default" size="sm" loading={busy} disabled={!body.trim()} title={body.trim() ? undefined : 'Write what goes on the pull request first'}
          onClick={() => !busy && void add()} data-testid="pr-add" data-intent="pr.addition">Add</Button>
        <Button variant="ghost" size="sm" onClick={() => done('dismissed')} data-testid="pr-not-now">Not now</Button>
        <span className="text-[12px] text-muted">Nothing is posted until Flow opens the pull request or pushes to it.</span>
      </div>
      {error && <p className="m-0 mt-1 text-[12px] text-failed" role="alert">{error}</p>}
    </Card>
  )
}
