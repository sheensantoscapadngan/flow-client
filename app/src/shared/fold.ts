// Which rows of a list of things to decide are open (design.md section 19, "Deciding folds the row"): the person opens
// and closes them, and their own decisions move them. Deciding a row here folds it at once, where it is, to its one
// line, which says what was decided and keeps the way to change it; where the list is gone through one by one, the
// next row still to decide opens and takes the keyboard. A decision taken back (Undo) or not saved (its overlay rolled
// back, renderer/src/intent.ts) opens its row again, where the row says why: a new one made with Change too, whose row
// has the decision before it back. A decision that arrives from elsewhere (another window, the terminal) moves nothing:
// the rows stay as the person has them. Every list of findings, of plan review findings, of the findings a Behaviour
// row shows and of the faults on Decisions goes through it (renderer/src/decideFold.ts useDecideFold).

/** A row as the fold reads it: its key, and what was decided on it (null while it is still to decide). */
export interface FoldRow {
  key: string
  decided: string | null
}

export interface FoldOptions {
  /** One row open at a time: opening one closes the others. */
  single?: boolean
  /** Deciding a row opens the next one still to decide: the list is gone through one by one. */
  next?: boolean
}

export interface Fold {
  open: readonly string[]
  /** The rows as last read, in the order they show (keepOrder): a decision never moves a row while the list is up. */
  seen: readonly FoldRow[]
  /** The row to give the keyboard to once this shows (the next one opened, or one opened again); a new value each
   * time, so the same row can take it twice. */
  focus: { key: string } | null
}

/** What this window did on a row: a decision it made (its newest request on the row's key, going or done), one that
 * was not saved (that request failed, and its overlay is rolled back), or nothing. */
export type Here = 'made' | 'failed' | null

export const foldOf = (rows: FoldRow[], open: readonly string[]): Fold => ({ open, seen: rows, focus: null })

/** Whether the rows say something new since the fold last read them: a row decided, decided otherwise or taken back,
 * or rows that came or went. A new order alone is nothing new: the rows keep the places they show in. */
export function foldStale(f: Fold, rows: FoldRow[]): boolean {
  const was = new Map(f.seen.map((r) => [r.key, r.decided]))
  return rows.length !== f.seen.length || rows.some((r) => was.get(r.key) !== r.decided || !was.has(r.key))
}

/** The rows in the order they show: each one already shown where it was, whatever order the list now gives (a list
 * by what needs you would move a row the moment it is decided), and each new one after the row before it in the new
 * order (first, when none is). */
export function keepOrder(seen: readonly FoldRow[], rows: readonly FoldRow[]): FoldRow[] {
  const now = new Map(rows.map((r) => [r.key, r]))
  const out = seen.filter((r) => now.has(r.key)).map((r) => now.get(r.key)!)
  rows.forEach((r, i) => {
    if (seen.some((x) => x.key === r.key)) return
    const before = rows.slice(0, i).reverse().find((x) => out.some((y) => y.key === x.key))
    out.splice(before ? out.findIndex((y) => y.key === before.key) + 1 : 0, 0, r)
  })
  return out
}

/** A row opened (`to` true), closed (false) or toggled, by the person. */
export function foldOpen(f: Fold, key: string, to: boolean | undefined, o: FoldOptions = {}): Fold {
  const on = to ?? !f.open.includes(key)
  if (on === f.open.includes(key) && !(on && o.single && f.open.length > 1)) return f
  return { ...f, open: on ? (o.single ? [key] : [...f.open, key]) : f.open.filter((k) => k !== key) }
}

/**
 * The fold once the rows changed. `here`: what this window did on the row (renderer/src/intent.ts); only a decision
 * made here moves a row. Decided, or decided otherwise: folded, and with `next` the next row still to decide opens: the
 * first after it, else the first one. Taken back, or not saved (whatever it had before is back: nothing, or the
 * decision Change was replacing): opened again. Either way the row it opens takes the keyboard.
 */
export function foldStep(f: Fold, rows: FoldRow[], here: (key: string) => Here, o: FoldOptions = {}): Fold {
  const was = new Map(f.seen.map((r) => [r.key, r.decided]))
  let open = [...f.open]
  let focus = f.focus
  const opening = (key: string) => {
    open = o.single ? [key] : open.includes(key) ? open : [...open, key]
    focus = { key }
  }
  const seen = keepOrder(f.seen, rows)
  for (const r of seen) {
    const h = was.has(r.key) && was.get(r.key) !== r.decided ? here(r.key) : null
    if (!h) continue
    if (r.decided === null || h === 'failed') {
      opening(r.key)
      continue
    }
    open = open.filter((k) => k !== r.key)
    if (!o.next) continue
    const next = seen.slice(seen.indexOf(r) + 1).find((x) => x.decided === null)?.key ?? seen.find((x) => x.decided === null)?.key
    if (next) opening(next)
  }
  return { open, seen, focus }
}
