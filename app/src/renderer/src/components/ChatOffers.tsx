// What a chat on the person's own change puts in front of them (design.md section 52): under its last reply, the change it
// worked out (Make this change), and each step of Flow's own it was asked for as that step's real button; over its box, the
// edits it keeps until the code is free, with Cancel. The rules are in shared/chatsteps.ts.
import { Clock } from 'lucide-react'
import type { BaseUpdate } from '../../../shared/base'
import { editsUnderWay, editsWaiting, stepButton, type OfferedStep, type StepButton } from '../../../shared/chatsteps'
import { useDisplay } from '../names'
import { startKind } from '../../../shared/intent'
import type { TaskStatus } from '../../../shared/types'
import { answerStep, useOffered } from '../chatSteps'
import { cancelRequest } from '../intent'
import { Button } from '../ui/button'
import { ChangeOffer } from './ChangeThis'
import { ChatDone, useFollowed } from './Chat'
import { UpdateBaseCard } from './ChatPlan'

export interface ChatOffersProps {
  task: string
  s: TaskStatus
  /** The chat's session: `chat:<id>`, `plan` or `discuss`. */
  session: string
  /** The change's base branch as people name it, and its last update when that waits for the person. */
  base: string
  waiting: BaseUpdate | null
  /** Starts a step as the card's own button does. */
  onStep: (act: StepButton['act']) => void
  onChanged: () => void
}

/** Under the last reply: the change it worked out, then the steps it offers. */
export function ChatOffers(p: ChatOffersProps) {
  const steps = useOffered(p.task, p.session)
  return (
    <>
      <ChangeOffer task={p.task} thread={p.session} about={[]} />
      {steps.map((o) => <Step key={o.id} o={o} {...p} />)}
    </>
  )
}

function Step({ o, task, s, session, base, waiting, onStep, onChanged }: ChatOffersProps & { o: OfferedStep }) {
  const gone = () => answerStep(task, session, o)
  if (o.step === 'update_base') return <UpdateBaseCard task={task} base={base} waiting={waiting} done={gone} onChanged={onChanged} />
  if (o.step === 'done_discussing')
    return (
      <Row step={o.step} says={o.then === 'push' ? 'Flow checks the edits made here first. Then you can push.' : 'Flow checks the edits made here.'}>
        <ChatDone task={task} session={session as 'discuss' | `chat:${string}`} onDone={onChanged} />
      </Row>
    )
  const b = stepButton(o.step, s)
  if (!b) return null
  return (
    <Row step={o.step} says={b.says}>
      {/* The card says how it goes from the click, as when its own button starts it. */}
      <Button variant="default" size="sm" onClick={() => (b.act !== 'questions' && gone(), onStep(b.act))} data-testid="chat-step-go"
        data-intent={b.act === 'questions' ? undefined : startKind(b.act)}>{b.label}</Button>
    </Row>
  )
}

function Row({ step, says, children }: { step: string; says: string; children: React.ReactNode }) {
  const { displayText } = useDisplay()
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="chat-step" data-step={step} data-intent-region="">
      {children}
      <span className="min-w-0 text-[12px] text-muted" data-testid="chat-step-says">{displayText(says)}</span>
    </div>
  )
}

/** The edits this chat keeps until the code is free, over its box: what was asked for, when Flow makes it, and Cancel.
 * Once Flow makes them, the chat follows that turn as it runs. */
export function WaitingEdits({ task, s, session }: { task: string; s: TaskStatus; session: string }) {
  const { displayText } = useDisplay()
  useFollowed(task, session, editsUnderWay(s, session))
  const w = editsWaiting(s, session)
  if (!w) return null
  return (
    <div className="mb-2 flex min-w-0 items-start gap-2 rounded-[10px] border border-border bg-surface px-3 py-2 text-[12px] text-muted" role="status" data-testid="chat-edits-waiting" data-intent-region="">
      <Clock className="mt-[3px] size-3 flex-none" aria-hidden />
      <div className="min-w-0 flex-1">
        {w.edits.map((e, i) => (
          <div key={i} className="min-w-0 text-text [overflow-wrap:anywhere]" data-testid="chat-edit-kept">{displayText(e)}</div>
        ))}
        <span data-testid="chat-edits-when">{w.when}</span>
      </div>
      <button type="button" onClick={() => cancelRequest(task, w.id)} data-testid="chat-edits-cancel" data-intent="intent.cancel"
        className="flex-none cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline">Cancel</button>
    </div>
  )
}
