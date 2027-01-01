import { useDisplay } from '../names'

/**
 * Engine text in a row: IDs out, and a code span shown as code rather than with its backticks. Titles
 * and chips, which cannot hold code, take plainText instead.
 */
export function RowText({ text }: { text: string | null | undefined }) {
  const { codeSpans } = useDisplay()
  return (
    <>
      {codeSpans(text).map((p, i) => (p.code ? <code key={i} className="rounded bg-surface-2 px-1 py-px font-mono text-[0.92em]">{p.text}</code> : p.text))}
    </>
  )
}
