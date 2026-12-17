// A demo walkthrough whose last build left parts unwritten (bin/flow doc_outcome, design.md section 18). Off unless
// FLOW_APP_DEMO_DOC_STOPPED names a demo card: flow could not save that card's second chapter. With
// FLOW_APP_DEMO_DOC_STOPPED_WHOLE=1 the whole build stopped instead, before it wrote that chapter. Rerun (the stand-in
// rewrite, src/main/behaviour.ts) writes it again: once it has, the walkthrough is whole.

const SAVE_FAILED = "flow could not save it: AttributeError: 'str' object has no attribute 'removesuffix'"
const WHOLE = "the walkthrough stopped: AttributeError: 'str' object has no attribute 'removesuffix'"

export function stoppedDemo(name: string, walkthrough: unknown, rewritten: boolean): unknown {
  if (process.env.FLOW_APP_DEMO_DOC_STOPPED !== name || rewritten || !walkthrough || typeof walkthrough !== 'object') return walkthrough
  const w = walkthrough as { chapters?: { id: string; md: string; missing?: boolean; check?: unknown }[]; stopped?: unknown }
  const ch = w.chapters?.[1] ?? w.chapters?.[0]
  if (!ch) return walkthrough
  const whole = process.env.FLOW_APP_DEMO_DOC_STOPPED_WHOLE === '1'
  const chapters = w.chapters!.map((c) => (c.id === ch.id
    ? { ...c, md: '_This chapter could not be written. Rerun `flow doc` to try again._', missing: true, check: null }
    : c))
  return { ...w, chapters, stopped: whole ? { reason: WHOLE, parts: {} } : { reason: null, parts: { [ch.id]: SAVE_FAILED } } }
}
