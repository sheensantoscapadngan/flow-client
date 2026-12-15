// Repair with Claude (design.md section 13): `flow fix` as a conversation, on This Mac and on each machine whose checks
// fail. It opens in the Ask overlay (InlineAsk) and starts at once from what the checks found; the machine's settings
// are backed up before the first turn. Undo puts them back (`flow fix --undo`, this repair's backup only); Done, or
// closing the panel, runs the checks again. It stays on that machine and never signs in for anyone: where a fix needs
// a sign-in, Claude names the command to run there.
import { useState } from 'react'
import { chatBusy, toChat } from '../../../shared/chat'
import { repairStage, repairTask } from '../../../shared/machines'
import { flow } from '../api'
import { Button } from '../ui/button'
import { finishSession, resetSession, sendTurn, sessionLines, useChatSession } from './Chat'
import { useInlineAsk } from './InlineAsk'

/** What the first turn says for the person: the click is the request. */
export const REPAIR_FIRST = 'Fix what the checks found.'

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
  // Read here so the conversation so far is loaded before the click.
  useChatSession(task, 'repair')
  if (!inline) return null
  const open = (from: Element) => {
    const stage = repairStage(sessionLines(task, 'repair'))
    inline.open(from, {
      key: `repair:${machine ?? 'this'}`, task, quote: { text: problems, where, about: null, item: null }, suggestions: [],
      conversation: { session: 'repair', label: `Repair ${where}`, end: <RepairEnd task={task} onEnded={onEnded} /> },
      onClose: () => void endRepair(task, onEnded)
    })
    // A repair under way reopens; otherwise this is a new one, from what the checks found now.
    if (!stage.started || stage.ended) {
      resetSession(task, 'repair')
      void sendTurn(task, 'repair', REPAIR_FIRST)
    }
  }
  return (
    <Button variant="outline" size="sm" className="flex-none" onClick={(e) => open(e.currentTarget)} data-testid="repair"
      data-machine={machine ?? 'local'} data-palette={`Repair ${where}`} data-palette-icon="repair">
      Repair
    </Button>
  )
}

/** Above the box: that the settings were backed up, Undo, and Done. */
function RepairEnd({ task, onEnded }: { task: string; onEnded: () => void }) {
  const snap = useChatSession(task, 'repair')
  const stage = repairStage(snap.lines)
  const [undo, setUndo] = useState<{ busy: boolean; done: boolean; error: string | null }>({ busy: false, done: false, error: null })
  const busy = snap.running || snap.finishing || chatBusy(toChat(snap.lines))
  if (!stage.started) return null
  const undone = undo.done || stage.undone
  const line = undo.error ? `Couldn't undo: ${undo.error}`
    : undone ? 'Your settings are back as they were before this repair.'
      : stage.ended ? 'Checked again. Say what is still wrong to start another repair.'
        : stage.backup ? 'Your settings were backed up first.' : ''
  return (
    <div className="flex min-h-8 items-center gap-2 pl-3.5" data-testid="repair-end">
      <span className={undo.error ? 'min-w-0 flex-1 text-[12px] text-failed' : 'min-w-0 flex-1 text-[12px] text-muted'} data-testid="repair-line">{line}</span>
      {stage.backup && !undone && (
        <Button variant="ghost" size="sm" loading={undo.busy} disabled={busy} data-testid="repair-undo" title="Put the settings back as they were before this repair"
          onClick={async () => {
            setUndo({ busy: true, done: false, error: null })
            const r = await flow().repairUndo(task)
            setUndo({ busy: false, done: r.ok, error: r.ok ? null : r.error ?? 'it did not finish' })
            if (r.ok) onEnded()
          }}>
          Undo
        </Button>
      )}
      {!stage.ended && (
        <Button variant="outline" size="sm" loading={snap.finishing} disabled={busy} data-testid="repair-done" title="Check this machine again"
          onClick={() => void endRepair(task, onEnded)}>
          Done
        </Button>
      )}
    </div>
  )
}
