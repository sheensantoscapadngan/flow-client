// A behaviour's title as a row shows it (issue 31): its label (the screen, version or role it is about) as a small muted
// tag, then the sentence. The label is the record's `where`, else a "<label>: " lead-in a row recorded before it says
// (shared/rowlabel.ts). The words people quote, ask about and search stay the whole title.
import { useDisplay } from '../../names'
import { labelled, type Labelled } from '../../../../shared/rowlabel'
import { Inline } from './Md'

/** A title (`text`, with the label the record keeps for it, `where`) as tag and sentence; `plain` shows the sentence as
 * text, where the place shows no Markdown. */
export function RowTitle({ text, where, plain = false }: { text: string; where?: string | null; plain?: boolean }) {
  return <Parts l={labelled(text, where)} plain={plain} />
}

function Parts({ l, plain }: { l: Labelled; plain: boolean }) {
  const { displayText } = useDisplay()
  return (
    <>
      {l.tag && (
        <>
          <span data-testid="row-tag" className="mr-0.5 inline-flex max-w-full items-center rounded bg-surface-2 px-1.5 align-[1px] text-[11px] font-medium leading-[18px] text-muted">
            {displayText(l.tag)}
          </span>{' '}
        </>
      )}
      {plain ? displayText(l.text) : <Inline text={l.text} />}
    </>
  )
}
