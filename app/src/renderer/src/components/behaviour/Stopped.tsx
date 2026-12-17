// The walkthrough's last build left parts unwritten (design.md section 18): one line above the reading saying why, in
// plain words (the reason flow recorded: bin/flow doc_outcome), with Rerun, which writes what is missing; and, in a
// chapter it could not write, that chapter's own reason in place of flow's placeholder. A done card has no Rerun.
import { partStopped, stoppedLine, type Walkthrough } from '../../../../shared/behaviour'
import { Button } from '../../ui/button'
import { Banner } from '../../ui/feedback'

export function Stopped({ w, writing, ended, onRerun, className }: {
  w: Walkthrough
  writing: boolean
  ended: boolean
  onRerun: () => void
  className?: string
}) {
  const line = stoppedLine(w)
  if (!line) return null
  return (
    <Banner tone="needs" busy={writing} className={className} testid="walk-stopped"
      action={ended ? undefined : (
        <Button variant="outline" size="sm" className="flex-none" disabled={writing} onClick={onRerun} data-testid="walk-rerun">
          {writing ? 'Writing…' : 'Rerun'}
        </Button>
      )}>
      <span className="[overflow-wrap:anywhere]">{line}</span>
    </Banner>
  )
}

/** In place of a chapter the last build could not write: why, said once, quietly. */
export function MissingPart({ w, id }: { w: Walkthrough; id: string }) {
  const why = partStopped(w, id)
  return (
    <p className="m-0 text-[13px] text-muted [overflow-wrap:anywhere]" data-testid="chapter-missing">
      This chapter could not be written.{why ? ` ${why}` : ''} Rerun writes it again.
    </p>
  )
}
