// A behaviour's label apart from its sentence (issue 31): the screen, version, role or place a row is about shows as a
// small muted tag in front of the sentence, never as words of it. The record keeps a row's label as `where` since
// 2026-12-17 (lib/flowrecord.py WHERE); rows recorded before say both in their statement, as "<label>: <sentence>",
// and `splitLabel` takes those apart for showing. Stored data is never changed.

export interface Labelled {
  /** The label, shown as a tag: "Invite dialog v2, member". Null when the row has none. */
  tag: string | null
  /** The sentence, read on its own. */
  text: string
}

/** A label is a few words: a longer lead-in before a colon is a sentence of its own. */
const LABEL_WORDS = 6
/** Words that make a lead-in a sentence ("An admin sees: Save and Cancel"), not a label. */
const VERB = /\b(?:is|are|was|were|be|been|can|cannot|can't|will|won't|must|should|may|does|do|did|has|have|had|sees?|gets?|shows?|says?|opens?|asks?|tells?|lists?|reads?|takes?|makes?|keeps?|goes|stays?|returns?|answers?|means?)\b/i
/** Only a plain lower-case word takes a capital: never a name like "v2" or "iOS". */
const capital = (t: string) => (/^[a-z]+\b(?![\d-])/.test(t) ? t.charAt(0).toUpperCase() + t.slice(1) : t)

/**
 * A row recorded as "<label>: <sentence>" as its label and sentence: "Invite dialog v2, member: No invites yet" is the
 * tag "Invite dialog v2, member" and "No invites yet". A lead-in of more than six words, or one with a verb, a quote or
 * code in it, is part of the sentence, and so is a colon with no space after it (a time, a link).
 */
export function splitLabel(text: string): Labelled {
  const t = text.trim()
  const m = /^([^:\n]+?):\s+(\S[\s\S]*)$/.exec(t)
  if (!m) return { tag: null, text: t }
  const head = m[1].trim()
  if (!head || head.split(/\s+/).length > LABEL_WORDS || VERB.test(head) || /["“”‘’`]/.test(head)) return { tag: null, text: t }
  return { tag: head, text: capital(m[2].trim()) }
}

/**
 * A row's label and sentence: the record's own label (`where`) when it has one, with the sentence after it when the
 * text repeats it in front ("<where>: <sentence>"); else what `splitLabel` finds in the text.
 */
export function labelled(text: string, where?: string | null): Labelled {
  const t = text.trim()
  const w = (where ?? '').trim()
  if (!w) return splitLabel(t)
  return { tag: w, text: t.startsWith(`${w}: `) ? t.slice(w.length + 2).trim() : t }
}

/** Tag and sentence on one line, where only plain text fits (a select's option): "Invite dialog · Shows “Send”". */
export function labelLine(l: Labelled): string {
  return l.tag ? `${l.tag} · ${l.text}` : l.text
}
