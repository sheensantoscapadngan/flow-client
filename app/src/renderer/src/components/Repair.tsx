// Repair with Claude (design.md section 13): `flow fix` as a conversation, on This Mac and on each machine whose checks
// fail. It opens in the Ask overlay (InlineAsk) and starts at once from what the checks found; the machine's settings
// are backed up before the first turn. Undo puts them back (`flow fix --undo`, this repair's backup only); Done, or
// closing the panel, runs the checks again. It stays on that machine and never signs in for anyone: where a fix needs
// a sign-in, Claude names the command to run there.
//
// Fix it with Flow is the same conversation on a card's stop whose cause is Flow's own running (shared/stages.ts
// FixWithFlow): `flow fix --task <card>` on the card's machine, starting from the stop, its error and its logs. When
// the agent says it is fixed, Try again runs the stop's own retry and closes the panel; Done, or closing, leaves the
// card at its stop. The conversation pieces here (the panel, RepairEnd) take what they are about as props, so another
// entry (a general help chat) can open the same assistant.
import { useEffect, useState, type ReactNode } from 'react'
import { chatBusy, toChat } from '../../../shared/chat'
import { repairStage, repairTask } from '../../../shared/machines'
import type { FixWithFlow } from '../../../shared/stages'
import { repairWaitLine } from '../../../shared/waiting'
import { flow } from '../api'
import { Button } from '../ui/button'
import { finishSession, resetSession, sendTurn, sessionLines, stopTurn, useChatSession } from './Chat'
import { InlineAsk, useAskSource, useInlineAsk } from './InlineAsk'
import { useCardEngine } from './Machines'
import { couldnt } from '../../../shared/errors'

/** What the first turn says for the person: the click is the request. */
export const REPAIR_FIRST = 'Fix what the checks found.'
/** Fix it with Flow's first message, on a card. */
export const FIX_FIRST = 'Find out why this stopped, and fix what you can.'

/** Ends the repair if it is under way (Done: the checks again), then tells the page to check the machine again. */
async function endRepair(task: string, onEnded: () => void) {
  const stage = repairStage(sessionLines(task, 'repair'))
  if (stage.started && !stage.ended) await finishSession(task, 'repair')
  onEnded()
}

/**
 * The button, where a machine's checks fail. `machine`: null for this Mac, else its id; `where`: its name, as the
 * page shows it; `problems`: what fails, in the page's words, quoted at the top of the conversation.
 */
export function RepairButton({ machine, where, problems, onEnded }: {
  machine: string | null
  where: string
  problems: string
  /** The conversation ended (Done, closed, or undone): check the machine again. */
  onEnded: () => void
}) {
  const inline = useInlineAsk()
  const task = repairTask(machine)
  const key = `repair:${machine ?? 'this'}`
  // Read here so the conversation so far is loaded before the click.
  useChatSession(task, 'repair')
  const show = (from: Element) => inline?.open(from, {
    key, task, quote: { text: problems, where, about: null, item: null }, suggestions: [],
    conversation: { session: 'repair', label: `Repair ${where}`, end: <RepairEnd task={task} onEnded={onEnded} /> },
    onClose: () => void endRepair(task, onEnded)
  })
  const open = (from: Element) => {
    const stage = repairStage(sessionLines(task, 'repair'))
    show(from)
    // A repair under way reopens; otherwise this is a new one, from what the checks found now.
    if (!stage.started || stage.ended) {
      resetSession(task, 'repair')
      void sendTurn(task, 'repair', REPAIR_FIRST)
    }
  }
  // Its chip on the dock reopens it as it is, through this button.
  const button = useAskSource<HTMLButtonElement>(key, show)
  if (!inline) return null
  return (
    <Button ref={button} variant="outline" size="sm" className="flex-none" onClick={(e) => open(e.currentTarget)} data-testid="repair"
      data-machine={machine ?? 'local'} data-palette={`Repair ${where}`} data-palette-icon="repair">
      Repair
    </Button>
  )
}

/**
 * Where a card's Fix it with Flow can open: the Next panel's own panel host (the card's InlineAsk wraps only its tabs).
 * No highlighting to ask about here: the host has no card of its own (`task` null), as on the Machines page.
 */
export function FixHost({ kind, task, children }: { kind: 'build' | 'review'; task: string; children: ReactNode }) {
  return <InlineAsk task={null} kind={kind} session="discuss" at={{ view: kind === 'review' ? 'review' : 'card', name: task, part: 'next' }} place="Next">{children}</InlineAsk>
}

/**
 * Fix it with Flow, beside the buttons of a card's stop whose cause is Flow's own running. `says` is the stop's sentence,
 * quoted at the top of the conversation; `onTryAgain` runs the stop's own retry (`fix.retry`).
 */
export function FixWithFlowButton<A>(props: FixWithFlowProps<A>) {
  // Only where the card's Flow has the card's repair conversation (shared/fleet.ts NEEDS_API): an older one has no
  // route for it, so the stop keeps only its own Try again.
  const engine = useCardEngine(props.task)
  return engine.has('fixWithFlow') ? <FixWithFlowOffered {...props} /> : null
}

interface FixWithFlowProps<A> {
  task: string
  fix: FixWithFlow<A>
  says: string
  onTryAgain: (retry: A) => void
  disabled?: boolean
}

function FixWithFlowOffered<A>({ task, fix, says, onTryAgain, disabled }: FixWithFlowProps<A>) {
  const inline = useInlineAsk()
  // Read here so a conversation under way is loaded before the click.
  useChatSession(task, 'repair')
  const title = `Fixing: ${fix.title}`
  const key = `fix:${task}`
  const show = (from: Element) => {
    if (!inline) return
    const retry = fix.retry
    // Try again: the panel closes (which ends the conversation), then the step that stopped runs again.
    const tryAgain = retry ? () => (inline.close(key), onTryAgain(retry)) : null
    inline.open(from, {
      key, task, quote: { text: says, where: 'This card', about: null, item: null }, suggestions: [],
      conversation: { session: 'repair', label: title, title, end: <RepairEnd task={task} onEnded={() => {}} card={{ tryAgain }} /> },
      onClose: () => void endRepair(task, () => {})
      // Anchored to the button itself, so only it is marked while the panel is open, not the whole Next panel.
    }, from)
  }
  const open = (from: Element) => {
    const stage = repairStage(sessionLines(task, 'repair'))
    show(from)
    // A conversation under way reopens; otherwise this is a new one, from the stop as it is now.
    if (!stage.started || stage.ended) {
      resetSession(task, 'repair')
      void sendTurn(task, 'repair', FIX_FIRST)
    }
  }
  // Its chip on the dock reopens it as it is, through this button.
  const button = useAskSource<HTMLButtonElement>(key, show)
  if (!inline) return null
  return (
    <Button ref={button} variant="outline" size="sm" disabled={disabled} onClick={(e) => open(e.currentTarget)} data-testid="fix-with-flow"
      data-stop={fix.code} data-palette="Fix it with Flow" data-palette-icon="repair" title={`Flow looks into why ${fix.title}, and fixes what it can`}>
      Fix it with Flow
    </Button>
  )
}

/**
 * Above the box: that the settings were backed up, Undo, and Done; on a card (`card`), Try again once the agent says
 * the stop is fixed. None is ever refused while Flow answers (shared/waiting.ts): Done and Try again go when the reply
 * ends, and Undo stops the reply first (undoing throws its work away); each says so here, with Cancel.
 */
function RepairEnd({ task, onEnded, card }: { task: string; onEnded: () => void; card?: { tryAgain: (() => void) | null } }) {
  const snap = useChatSession(task, 'repair')
  const stage = repairStage(snap.lines)
  const [undo, setUndo] = useState<{ busy: boolean; done: boolean; error: string | null }>({ busy: false, done: false, error: null })
  // A click taken while Flow answers or Done's checks run: it goes once they end.
  const [waiting, setWaiting] = useState<'undo' | 'try' | null>(null)
  const replying = snap.running || chatBusy(toChat(snap.lines))
  const busy = replying || snap.finishing
  const runUndo = async () => {
    setUndo({ busy: true, done: false, error: null })
    const r = await flow().repairUndo(task)
    setUndo({ busy: false, done: r.ok, error: r.ok ? null : r.error ?? 'it did not finish' })
    if (r.ok) onEnded()
  }
  useEffect(() => {
    if (!waiting || busy) return
    setWaiting(null)
    if (waiting === 'undo') void runUndo()
    else card?.tryAgain?.()
  }, [waiting, busy]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!stage.started) return null
  const undone = undo.done || stage.undone
  const tryAgain = card?.tryAgain && stage.fixed && !stage.ended ? card.tryAgain : null
  const clickUndo = () => {
    if (undo.busy || waiting === 'undo') return
    if (!busy) return void runUndo()
    setWaiting('undo')
    if (snap.running) void stopTurn(task, 'repair')
  }
  const clickTry = () => {
    if (!tryAgain || waiting === 'try') return
    if (!busy) return tryAgain()
    setWaiting('try')
  }
  const line = undo.error ? couldnt('undo', undo.error)
    : undone ? (card ? "Flow's settings are back as they were before this conversation." : 'Your settings are back as they were before this repair.')
      : stage.ended ? (card ? 'Ended. The card stays where it stopped. Say what is still wrong to start again.' : 'Checked again. Say what is still wrong to start another repair.')
        : tryAgain ? 'Fixed, Flow says. Try again runs the step that stopped.'
          : stage.backup ? (card ? "Flow's settings were backed up first." : 'Your settings were backed up first.') : ''
  return (
    <div className="flex min-h-8 items-center gap-2 pl-3.5" data-testid="repair-end">
      {waiting ? (
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-[12px] text-muted" role="status" data-testid="repair-waiting" data-waiting={waiting}>
          <span className="min-w-0">{repairWaitLine(waiting, replying ? 'reply' : 'checks')}</span>
          <Button variant="link" size="sm" className="h-auto p-0 text-[12px]" onClick={() => setWaiting(null)} data-testid="repair-waiting-cancel">Cancel</Button>
        </span>
      ) : (
        <span className={undo.error ? 'min-w-0 flex-1 text-[12px] text-failed' : 'min-w-0 flex-1 text-[12px] text-muted'} data-testid="repair-line">{line}</span>
      )}
      {stage.backup && !undone && (
        <Button variant="ghost" size="sm" loading={undo.busy} data-testid="repair-undo" data-phase={waiting === 'undo' ? 'saved' : undefined}
          title="Put the settings back as they were before this repair" onClick={clickUndo}>
          Undo
        </Button>
      )}
      {!stage.ended && (
        // Never refused while Flow answers (as a chat's Done discussing): it says it goes once the reply ends.
        <Button variant="outline" size="sm" loading={snap.finishing && !snap.after} data-testid="repair-done" data-phase={snap.after ? 'saved' : undefined}
          title={card ? 'End this conversation; the card stays where it stopped' : 'Check this machine again'}
          onClick={() => !snap.finishing && void endRepair(task, onEnded)}>
          {snap.after ? 'Done: goes when Flow’s reply ends' : 'Done'}
        </Button>
      )}
      {tryAgain && (
        <Button size="sm" data-testid="repair-try-again" data-phase={waiting === 'try' ? 'saved' : undefined} title="Run the step that stopped again" onClick={clickTry}>
          Try again
        </Button>
      )}
    </div>
  )
}
