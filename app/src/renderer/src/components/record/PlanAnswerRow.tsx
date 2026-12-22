// A plan question the person answered on the card (shared/planquestions.ts), on Decisions: folded at the click to
// "Your answer: …" with Change, where the question was (renderer/src/decideFold.ts). While plan.md does not say it yet,
// a line says what becomes of it, from the plan chat's own state: Flow updating the plan with it, the answer waiting
// for Flow's reply to end (with Cancel, which takes it back), its turn failed (Try again), or the plan still not
// saying it (Update the plan). The line goes once plan.md says it.
import { CircleCheck, Loader2 } from 'lucide-react'
import { PLAN_CHAT } from '../../../../shared/chats'
import { displayText } from '../../../../shared/display'
import { answerTurnOf, takingInLine, type PlanAnswer } from '../../../../shared/planquestions'
import { Button } from '../../ui/button'
import { unqueueAnswer, useChatSession } from '../Chat'

const act = 'flex-none cursor-pointer font-medium text-text underline-offset-2 outline-none hover:underline focus-visible:underline'

export function PlanAnswerRow({ task, a, onChange, onResend }: {
  task: string
  a: PlanAnswer
  /** Opens the question again, to answer it otherwise. */
  onChange: () => void
  /** Sends the answer to the plan's conversation again. */
  onResend: () => void
}) {
  const chat = useChatSession(task, PLAN_CHAT)
  const turn = answerTurnOf(chat, a.key)
  const line = takingInLine(a, turn)
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-[10px] border border-border bg-surface px-4 py-2.5 outline-none" data-testid="plan-answer"
      data-entity={a.key} data-answered={a.chosen} data-decision={a.decision} data-turn={line ? turn ?? 'idle' : undefined} data-intent-region="">
      <div className="flex min-w-0 items-center gap-2.5">
        <CircleCheck className="size-3.5 flex-none text-ready" aria-hidden />
        <div className="min-w-0 flex-1 truncate text-[13px] text-muted" data-testid="plan-answer-question">{displayText(a.question)}</div>
        <span className="min-w-0 max-w-[50%] truncate text-[13px] text-muted" data-testid="plan-answer-chosen">
          Your answer: <span className="font-medium text-text">{displayText(a.chosen)}</span>
        </span>
        <Button variant="ghost" size="sm" className="flex-none text-muted" onClick={onChange}
          title="Answer it again: the newest answer is the one that counts" data-testid="plan-answer-change">Change</Button>
      </div>
      {line && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-[12px] text-muted" role="status" data-testid="plan-answer-line">
          {turn === 'running' && <Loader2 className="size-3 flex-none animate-spin motion-reduce:animate-none" aria-hidden />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{displayText(line.text)}</span>
          {line.act === 'cancel' && (
            <button type="button" className={act} onClick={() => unqueueAnswer(task, PLAN_CHAT, a.key)} data-testid="plan-answer-cancel">Cancel</button>
          )}
          {(line.act === 'retry' || line.act === 'resend') && (
            <button type="button" className={act} onClick={onResend} data-testid="plan-answer-resend">{line.act === 'retry' ? 'Try again' : 'Update the plan'}</button>
          )}
        </div>
      )}
    </div>
  )
}
